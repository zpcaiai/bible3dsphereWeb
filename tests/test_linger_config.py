"""Operator checks use isolated environments, no real credentials or provider calls."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest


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
