"""Operator checks use isolated environments, no real credentials or provider calls."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

from api.talking_video import load_provider_config, resolve_owner_identity


class LingerSettingsTest(unittest.TestCase):
    def run_role(self, role, config, expected, state):
        env = {name: os.environ[name] for name in ("PATH", "SYSTEMROOT", "TMPDIR") if name in os.environ}
        result = subprocess.run(
            [sys.executable, "-B", "-m", "scripts.talking_video.check_linger_config", role],
            cwd=Path(__file__).resolve().parents[1], env={**env, **config}, capture_output=True,
            timeout=15, check=False,
        )
        self.assertEqual(result.returncode, expected)
        self.assertEqual(result.stderr, b"")
        for value in config.values():
            if value and len(value) > 6:
                self.assertNotIn(value.encode(), result.stdout)
        data = json.loads(result.stdout)
        self.assertEqual(set(data), {"role", "state", "fields", "providerCalls", "runtimeVerified"})
        self.assertEqual(data["role"], role)
        self.assertEqual(data["state"], state)
        self.assertEqual(data["providerCalls"], 0)
        self.assertIs(data["runtimeVerified"], False)
        self.assertEqual(data["fields"], sorted(set(data["fields"])))
        return data["fields"]

    def gateway(self):
        return {
            "TALKING_VIDEO_PROVIDER": "custom_gpu",
            "TALKING_VIDEO_ENDPOINT": "https://isolated-test.modal.run/render",
            "TALKING_VIDEO_API_KEY": "local-operator-check-opaque",
            "VITE_API_BASE": "/api",
        }

    def test_web_off_and_incomplete_are_distinct(self):
        self.assertIn("TALKING_VIDEO_ENDPOINT", self.run_role("web", {}, 2, "DISABLED"))
        for missing in ("TALKING_VIDEO_PROVIDER", "TALKING_VIDEO_ENDPOINT", "TALKING_VIDEO_API_KEY"):
            config = self.gateway()
            config[missing] = ""
            self.assertEqual(self.run_role("web", config, 2, "INCOMPLETE"), [missing])

    def test_web_only_accepts_the_active_private_adapter_and_same_origin_client(self):
        self.assertEqual(self.run_role("web", self.gateway(), 0, "LOCAL_CONFIG_OK"), [])
        for field, value in [
            ("TALKING_VIDEO_PROVIDER", "replicate"),
            ("TALKING_VIDEO_ENDPOINT", "https://isolated-test.modal.run"),
            ("TALKING_VIDEO_ENDPOINT", "https://isolated-test.modal.run/render?access=forbidden"),
            ("TALKING_VIDEO_ENDPOINT", "https://invalid:bad/render"),
            ("TALKING_VIDEO_AUTH_ME_URL", "http://internal/auth/me"),
            ("TALKING_VIDEO_AUTH_ME_URL", "https://service.example.org/me?token=hidden"),
            ("TALKING_VIDEO_API_KEY", "<replace-with-key>"),
            ("VITE_API_BASE", "https://frontend.invalid/api"),
            ("VITE_TALKING_VIDEO_API_KEY", "never-send-to-client"),
            ("VITE_OWNER_HASH_SALT", "never-send-salt"),
            ("VITE_ELEVENLABS_API_KEY", "never-send-voice-key"),
        ]:
            with self.subTest(field=field):
                fields = self.run_role("web", {**self.gateway(), field: value}, 2, "INVALID")
                self.assertIn(field, fields)

    def test_auth_url_must_have_the_same_effect_in_status_lookup_and_offline_validation(self):
        auth = "TALKING_VIDEO_AUTH_ME_URL"
        base = "https://service.example.org/api/auth/me"
        seen = []

        def observe(url, cookie, authorization):
            seen.append(url)
            return 200, b'{"ok":true,"user":{"id":23}}'

        valid = {**self.gateway(), auth: base}
        self.assertEqual(self.run_role("web", valid, 0, "LOCAL_CONFIG_OK"), [])
        self.assertIsNotNone(load_provider_config(valid))
        self.assertEqual(resolve_owner_identity("test-session", "", env=valid, fetch=observe), "23")
        for suffix in ("?mode=internal", "#identity", ";version=2", "?", "#", ";"):
            with self.subTest(suffix=suffix):
                config = {**valid, auth: base + suffix}
                self.assertIsNone(load_provider_config(config))
                self.assertIsNone(resolve_owner_identity("test-session", "", env=config, fetch=observe))
                self.assertEqual(self.run_role("web", config, 2, "INVALID"), [auth])
        self.assertEqual(seen, [base])

    def test_worker_rejects_deployment_values_that_change_the_intended_limits(self):
        valid = {
            "TALKING_VIDEO_API_KEY": "operator-test-only",
            "OWNER_HASH_SALT": "private-operator-test-only",
            "DITTO_MAX_CONTAINERS": "1",
            "DITTO_SCALEDOWN_WINDOW": "2",
            "DITTO_CLIP_TTL_SEC": "300",
            "DITTO_DAILY_QUOTA": "1",
        }
        self.assertEqual(self.run_role("worker", valid, 0, "LOCAL_CONFIG_OK"), [])
        invalid = {
            "DITTO_MAX_CONTAINERS": "2",
            "DITTO_SCALEDOWN_WINDOW": "1",
            "DITTO_CLIP_TTL_SEC": "299",
            "DITTO_DAILY_QUOTA": "0",
        }
        self.assertEqual(self.run_role("worker", {**valid, **invalid}, 2, "INVALID"), sorted(invalid))
        for name in invalid:
            for value in ("", "-1", "1.5", "non-numeric"):
                with self.subTest(name=name, value=value):
                    self.assertEqual(self.run_role("worker", {**valid, name: value}, 2, "INVALID"), [name])

    def test_worker_needs_distinct_private_inputs_without_printing_them(self):
        key = "server-transport-local-only"
        self.assertEqual(self.run_role("worker", {}, 2, "DISABLED"), ["OWNER_HASH_SALT", "TALKING_VIDEO_API_KEY"])
        partial = {"TALKING_VIDEO_API_KEY": key}
        self.assertEqual(self.run_role("worker", partial, 2, "INCOMPLETE"), ["OWNER_HASH_SALT"])
        for value in ("your_secret", "placeholder", key):
            fields = self.run_role("worker", {**partial, "OWNER_HASH_SALT": value}, 2, "INVALID")
            self.assertIn("OWNER_HASH_SALT", fields)
        valid = {**partial, "OWNER_HASH_SALT": "different-server-salt"}
        self.assertEqual(self.run_role("worker", valid, 0, "LOCAL_CONFIG_OK"), [])
        self.assertEqual(self.run_role("worker", {**valid, "TALKING_VIDEO_API_KEY": "invalid key"},
                                       2, "INVALID"), ["TALKING_VIDEO_API_KEY"])


if __name__ == "__main__":
    unittest.main()
