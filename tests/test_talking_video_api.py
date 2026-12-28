import json
import importlib.util
import os
import pathlib
import threading
import unittest
from http.client import HTTPConnection
from http.server import HTTPServer
from unittest.mock import patch

MODULE_PATH = pathlib.Path(__file__).resolve().parents[1] / "api" / "talking_video.py"
spec = importlib.util.spec_from_file_location("talking_video", MODULE_PATH)
tv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tv)


class TalkingVideoAdapterTests(unittest.TestCase):
    def test_safe_urls(self):
        self.assertTrue(tv.is_safe_https_url("https://gpu.example.com/v1/render"))
        self.assertFalse(tv.is_safe_https_url("http://gpu.example.com/v1/render"))
        self.assertFalse(tv.is_safe_https_url("https://user:pass@gpu.example.com/v1"))
        self.assertTrue(tv.is_safe_video_url("/api/v1/digital-human/talking-video/123.mp4"))
        self.assertFalse(tv.is_safe_video_url("//cdn.example.com/a.mp4"))
        self.assertFalse(tv.is_safe_video_url("javascript:alert(1)"))

    def test_load_provider_config_fail_closed(self):
        self.assertIsNone(tv.load_provider_config({}))
        self.assertIsNone(tv.load_provider_config({
            "TALKING_VIDEO_PROVIDER": "fal",
            "TALKING_VIDEO_ENDPOINT": "https://fal.run/example",
        }))  # missing API key
        self.assertIsNone(tv.load_provider_config({
            "TALKING_VIDEO_PROVIDER": "fal",
            "TALKING_VIDEO_ENDPOINT": "http://insecure.example.com",
            "TALKING_VIDEO_API_KEY": "secret",
        }))  # insecure HTTP
        cfg = tv.load_provider_config({
            "TALKING_VIDEO_PROVIDER": "custom_gpu",
            "TALKING_VIDEO_ENDPOINT": "https://gpu.internal/render",
        })
        self.assertEqual(cfg["provider"], "custom_gpu")

    def test_validate_provider_response(self):
        valid = tv.validate_provider_response({
            "video_url": "/api/v1/digital-human/talking-video/ok.mp4",
            "mime_type": "video/mp4",
            "duration_sec": 3.5,
            "sha256": "a" * 64,
            "cache_hit": True,
        }, "musetalk")
        self.assertEqual(valid, {
            "videoUrl": "/api/v1/digital-human/talking-video/ok.mp4",
            "mimeType": "video/mp4",
            "durationSec": 3.5,
            "sha256": "a" * 64,
            "provider": "musetalk",
            "cacheHit": True,
        })
        self.assertIsNone(tv.validate_provider_response({"videoUrl": "http://bad.example.com/x.mp4"}, "fal"))
        self.assertIsNone(tv.validate_provider_response({"videoUrl": "https://ok.example.com/x.mp4", "mimeType": "text/html"}, "fal"))
        self.assertIsNone(tv.validate_provider_response({"videoUrl": "https://ok.example.com/x.mp4", "durationSec": 999}, "fal"))

    def test_clip_id_extraction_and_upstream_url(self):
        clip_id = "0123456789abcdef0123456789abcdef"
        self.assertEqual(tv.extract_clip_id(f"/api/v1/digital-human/talking-video/clips/{clip_id}.mp4"), clip_id)
        self.assertEqual(tv.extract_clip_id(f"/clips/{clip_id}.mp4?foo=1"), clip_id)
        self.assertIsNone(tv.extract_clip_id("/api/v1/digital-human/talking-video/clips/../../secret.mp4"))
        self.assertIsNone(tv.extract_clip_id("/api/v1/digital-human/talking-video/clips/not-hex.mp4"))

        self.assertEqual(
            tv.build_clip_upstream_url("https://ws--linger-ditto.modal.run/render", clip_id),
            f"https://ws--linger-ditto.modal.run/clips/{clip_id}.mp4",
        )
        self.assertEqual(
            tv.build_clip_upstream_url("https://ws--linger-ditto.modal.run/v1/render", clip_id),
            f"https://ws--linger-ditto.modal.run/v1/clips/{clip_id}.mp4",
        )
        self.assertIsNone(tv.build_clip_upstream_url("http://insecure.example.com/render", clip_id))
        self.assertIsNone(tv.build_clip_upstream_url("https://ws--linger-ditto.modal.run/render", "bad"))

    def test_avatar_bake_and_delete_helpers(self):
        self.assertTrue(tv.is_avatar_bake_path("/api/v1/digital-human/talking-video/avatars/bake"))
        self.assertTrue(tv.is_avatar_bake_path("/avatars/bake?retry=1"))
        self.assertFalse(tv.is_avatar_bake_path("/avatars/other"))

        # Delete only targets the caller's own data; an owner key in the URL is no longer accepted.
        self.assertTrue(tv.is_avatar_delete_path("/api/v1/digital-human/talking-video/avatars/me"))
        self.assertTrue(tv.is_avatar_delete_path("/avatars/me"))
        self.assertFalse(tv.is_avatar_delete_path("/avatars/a1b2c3d4e5f60718293a4b5c6d7e8f90"))
        self.assertFalse(tv.is_avatar_delete_path("/avatars/../../etc/passwd"))

        # The Modal worker exposes POST /bake and DELETE /avatars/me.
        self.assertEqual(
            tv.build_avatar_upstream_url("https://ws--linger-ditto.modal.run/render", "bake"),
            "https://ws--linger-ditto.modal.run/bake",
        )
        self.assertEqual(
            tv.build_avatar_upstream_url("https://ws--linger-ditto.modal.run/v1/render", "me"),
            "https://ws--linger-ditto.modal.run/v1/avatars/me",
        )
        self.assertIsNone(tv.build_avatar_upstream_url("https://ws--linger-ditto.modal.run/render", "other"))
        self.assertIsNone(tv.build_avatar_upstream_url("http://insecure.example.com/render", "bake"))

    def test_parse_identity_payload(self):
        self.assertEqual(tv.parse_identity_payload({"ok": True, "user": {"id": 42, "email": "a@b.c"}}), "42")
        self.assertEqual(tv.parse_identity_payload({"ok": True, "user": {"email": "a@b.c"}}), "a@b.c")
        self.assertIsNone(tv.parse_identity_payload({"ok": False, "user": {"id": 42}}))
        self.assertIsNone(tv.parse_identity_payload({"ok": True, "user": None}))
        self.assertIsNone(tv.parse_identity_payload({"ok": True, "user": {"id": True}}))
        self.assertIsNone(tv.parse_identity_payload({"ok": True, "user": {"id": "x" * 300}}))
        self.assertIsNone(tv.parse_identity_payload({"ok": True, "user": {"id": "a\nb"}}))
        self.assertIsNone(tv.parse_identity_payload([]))

    def test_resolve_owner_identity_verifies_session_and_rejects_guests(self):
        calls = []

        def fake_fetch(url, cookie, authorization):
            calls.append((url, cookie, authorization))
            return 200, json.dumps({"ok": True, "user": {"id": "user-7"}}).encode("utf-8")

        # Guest: no cookie, no bearer -> never calls the auth service.
        self.assertIsNone(tv.resolve_owner_identity("", "", env={}, fetch=fake_fetch))
        self.assertEqual(calls, [])

        self.assertEqual(
            tv.resolve_owner_identity("session=abc", "Bearer t", env={}, fetch=fake_fetch),
            "user-7",
        )
        self.assertEqual(calls[-1], (tv.DEFAULT_AUTH_ME_URL, "session=abc", "Bearer t"))

        def rejecting_fetch(url, cookie, authorization):
            return 401, b'{"ok": false}'

        self.assertIsNone(tv.resolve_owner_identity("session=expired", "", env={}, fetch=rejecting_fetch))

        def html_fetch(url, cookie, authorization):
            return 200, b"<html>login</html>"

        self.assertIsNone(tv.resolve_owner_identity("session=abc", "", env={}, fetch=html_fetch))

        def broken_fetch(url, cookie, authorization):
            raise OSError("connection reset")

        self.assertIsNone(tv.resolve_owner_identity("session=abc", "", env={}, fetch=broken_fetch))

        # An insecure auth URL is refused rather than leaking session cookies over plain HTTP.
        self.assertIsNone(tv.resolve_owner_identity(
            "session=abc", "", env={"TALKING_VIDEO_AUTH_ME_URL": "http://evil.example.com/me"}, fetch=fake_fetch,
        ))

    def test_vercel_filesystem_entrypoints_and_subpath_resolution(self):
        clip_id = "0123456789abcdef0123456789abcdef"
        # Direct, literal clip query (?clip=...), and rewritten (?subpath=...) paths resolve deterministically
        self.assertEqual(tv.extract_clip_id(f"/api/talking_video?subpath=clips/{clip_id}.mp4"), clip_id)
        self.assertEqual(tv.extract_clip_id(f"/api/v1/digital-human/talking-video/clips?clip={clip_id}.mp4"), clip_id)
        self.assertEqual(tv.extract_clip_id(f"/?clip={clip_id}.mp4"), clip_id)
        self.assertTrue(tv.is_avatar_bake_path("/api/talking_video?subpath=avatars/bake"))
        self.assertTrue(tv.is_avatar_delete_path("/api/talking_video?subpath=avatars/me"))
        self.assertTrue(tv.is_render_post_path("/api/talking_video"))
        self.assertTrue(tv.is_render_post_path("/api/v1/digital-human/talking-video"))
        self.assertTrue(tv.is_render_post_path("/api/talking_video?subpath="))

        # Provider clip paths canonicalize to the literal Vercel filesystem route /clips?clip=<32-hex>.mp4
        canonical_resp = tv.validate_provider_response(
            {"video_url": f"/api/v1/digital-human/talking-video/clips/{clip_id}.mp4", "mime_type": "video/mp4"},
            "custom_gpu",
        )
        self.assertEqual(canonical_resp["videoUrl"], f"/api/v1/digital-human/talking-video/clips?clip={clip_id}.mp4")

        # Tampering, traversal, conflicting/duplicate query params, and unknown POST subpaths fail closed
        self.assertIsNone(tv.extract_clip_id(f"/api/talking_video?subpath=../../clips/{clip_id}.mp4"))
        self.assertIsNone(tv.extract_clip_id(f"/?clip=../{clip_id}.mp4"))
        self.assertIsNone(tv.extract_clip_id(f"/?clip={clip_id}.mp4&clip={clip_id}.mp4"))
        self.assertIsNone(tv.resolve_effective_path(f"/api/talking_video?clip={clip_id}.mp4&subpath=avatars/me"))
        self.assertIsNone(tv.resolve_effective_path("/api/talking_video?subpath=avatars/me&subpath=avatars/bake"))
        self.assertIsNone(tv.resolve_effective_path("/other/route?subpath=avatars/me"))
        self.assertFalse(tv.is_render_post_path("/api/talking_video?subpath=unknown"))
        self.assertFalse(tv.is_render_post_path("/api/v1/digital-human/talking-video/unknown"))

        repo_root = pathlib.Path(__file__).resolve().parents[1]
        # Verify literal Vercel filesystem entrypoints exist at the exact v1 paths (taking precedence over rewrites)
        entrypoints = [
            repo_root / "api" / "v1" / "digital-human" / "talking-video" / "index.py",
            repo_root / "api" / "v1" / "digital-human" / "talking-video" / "avatars" / "bake.py",
            repo_root / "api" / "v1" / "digital-human" / "talking-video" / "avatars" / "me.py",
            repo_root / "api" / "v1" / "digital-human" / "talking-video" / "clips" / "index.py",
        ]
        for ep in entrypoints:
            self.assertTrue(ep.is_file(), f"Missing Vercel filesystem entrypoint: {ep}")
            ep_spec = importlib.util.spec_from_file_location(f"ep_{ep.parent.name}_{ep.stem}", ep)
            ep_mod = importlib.util.module_from_spec(ep_spec)
            ep_spec.loader.exec_module(ep_mod)
            self.assertTrue(issubclass(ep_mod.handler, tv.BaseHTTPRequestHandler))

        # vercel.json preserves its pinned two-rule rewrites contract untouched
        vercel_cfg = json.loads((repo_root / "vercel.json").read_text("utf-8"))
        self.assertEqual(vercel_cfg.get("rewrites"), [
            {"source": "/api/:path*", "destination": "https://stephenzao-biblesphere.hf.space/api/:path*"},
            {"source": "/(.*)", "destination": "/index.html"},
        ])


class TalkingVideoGatewayTests(unittest.TestCase):
    route = "/api/v1/digital-human/talking-video"
    clip_id = "0123456789abcdef0123456789abcdef"
    config = {
        "TALKING_VIDEO_PROVIDER": "custom_gpu",
        "TALKING_VIDEO_ENDPOINT": "https://worker.modal.run/render",
        "TALKING_VIDEO_API_KEY": "gateway-test-only",
    }

    def setUp(self):
        server = HTTPServer(("127.0.0.1", 0), tv.handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        self.address = server.server_address
        env = patch.dict(os.environ, self.config, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def request(self, method, path="", headers=None, body=None):
        conn = HTTPConnection(*self.address, timeout=3)
        try:
            conn.request(method, self.route + path, body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def test_status_exposes_only_configuration_and_never_starts_a_render(self):
        with patch.object(tv, "_forward_to_provider", side_effect=AssertionError("unexpected render")):
            for key in ("", "TALKING_VIDEO_API_KEY", "TALKING_VIDEO_ENDPOINT", "TALKING_VIDEO_PROVIDER"):
                with patch.dict(os.environ, {key: ""} if key else {}):
                    status, headers, raw = self.request("GET")
                    self.assertEqual(status, 200)
                    self.assertEqual(headers["Cache-Control"], "no-store")
                    self.assertEqual(json.loads(raw), {"schema": "linger-video/v1", "configured": not key})
        for endpoint in ("https://worker.modal.run", "https://worker.modal.run:bad/render",
                         "https://<workspace>.modal.run/render", "https://worker.modal.run/render?access=example"):
            self.assertIsNone(tv.load_provider_config({**self.config, "TALKING_VIDEO_ENDPOINT": endpoint}))
        self.assertIsNone(tv.load_provider_config({**self.config, "TALKING_VIDEO_AUTH_ME_URL": "http://invalid/me"}))
        self.assertIsNone(tv.load_provider_config({**self.config, "TALKING_VIDEO_PROVIDER": "unknown"}))
        for provider in ("fal", "replicate", "aliyun"):
            with patch.dict(os.environ, {"TALKING_VIDEO_PROVIDER": provider,
                                         "TALKING_VIDEO_ENDPOINT": "https://gpu.example.org/render"}):
                self.assertEqual(json.loads(self.request("GET")[2]), {"schema": "linger-video/v1", "configured": False})
                self.assertEqual(self.request("POST", "/avatars/me")[0], 503)
        self.assertIsNone(tv.load_provider_config({**self.config, "TALKING_VIDEO_ENDPOINT": "https://gpu.example.org"}))

    def test_open_requires_auth_consent_no_upload_and_a_real_revision_receipt(self):
        headers = {"X-Linger-Video-Consent": "audio-portrait-v1", tv.OWNER_HEADER: "browser"}
        self.assertEqual(self.request("POST", "/avatars/me", headers)[0], 401)
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_forward_to_provider") as forward:
            self.assertEqual(self.request("POST", "/avatars/me")[0], 403)
            self.assertEqual(self.request("POST", "/avatars/me", headers, b"audio")[0], 400)
            forward.assert_not_called()
            for bad in (b"{}", b"null", b"invalid", b'{"revision":1}', b'{"revision":"expired"}'):
                forward.return_value = (200, bad)
                self.assertEqual(self.request("POST", "/avatars/me", headers)[0], 502)
            forward.return_value = (200, json.dumps({"revision": "a" * 32, "owner": "private"}).encode())
            status, response_headers, data = self.request("POST", "/avatars/me", headers)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(data), {"revision": "a" * 32})
            self.assertIn("no-store", response_headers["Cache-Control"])
            config, body, _, owner = forward.call_args.args
            self.assertEqual(config["endpoint"], "https://worker.modal.run/avatars/me")
            self.assertEqual(body, b"")
            self.assertRegex(owner, r"^[0-9a-f]{64}$")
            self.assertNotEqual(owner, "browser")
            forward.side_effect = OSError("closed")
            self.assertEqual(self.request("POST", "/avatars/me", headers)[0], 502)

    def test_confirmation_only_accepts_a_matching_worker_check_without_forwarding_content(self):
        path = "/avatars/me"
        consent = {"X-Linger-Video-Consent": "audio-portrait-v1"}
        headers = {**consent, tv.REVISION_HEADER: self.clip_id, tv.OWNER_HEADER: "untrusted-browser"}
        self.assertEqual(self.request("GET", path, headers)[0], 401)
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_forward_to_provider") as forward:
            self.assertEqual(self.request("GET", path, {tv.REVISION_HEADER: self.clip_id})[0], 403)
            self.assertEqual(self.request("GET", path, consent)[0], 409)
            self.assertEqual(self.request("GET", path, {**consent, tv.REVISION_HEADER: "invalid"})[0], 409)
            self.assertEqual(self.request("GET", path, headers, b"not-empty")[0], 400)
            self.assertEqual(self.request("GET", path, {**headers, "Transfer-Encoding": "chunked"})[0], 400)
            forward.assert_not_called()
            accepted = {"current": True, "revision": self.clip_id}
            forward.return_value = (200, json.dumps({**accepted, "internal": "redact"}).encode())
            status, response_headers, raw = self.request("GET", path, headers)
            self.assertEqual((status, json.loads(raw)), (200, accepted))
            self.assertIn("no-store", response_headers["Cache-Control"])
            config, body, _, owner = forward.call_args.args
            self.assertEqual(body, b"")
            self.assertEqual(config["endpoint"], "https://worker.modal.run/avatars/check")
            self.assertEqual(forward.call_args.kwargs["revision"], self.clip_id)
            self.assertRegex(owner, r"^[a-f0-9]{64}$")
            self.assertNotEqual(owner, headers[tv.OWNER_HEADER])
            forward.return_value = (409, b"upstream-private")
            status, _, data = self.request("GET", path, headers)
            self.assertEqual((status, json.loads(data)), (409, {"error": "MEDIA_REVISION_EXPIRED"}))
            for bad in (None, [], {"revision": self.clip_id}, {**accepted, "current": 1},
                        {**accepted, "revision": "0" * 32}, {**accepted, "current": False}):
                forward.return_value = (200, json.dumps(bad).encode())
                self.assertEqual(self.request("GET", path, headers)[0], 502)
            for malformed in ((200, b"bad JSON"), (404, b""), (503, b"not configured")):
                forward.return_value = malformed
                self.assertEqual(self.request("GET", path, headers)[0], 502)
            forward.side_effect = OSError("unreachable")
            self.assertEqual(self.request("GET", path, headers)[0], 502)

    def test_literal_me_function_handles_root_path_for_get_post_and_delete(self):
        path = MODULE_PATH.parent / "v1/digital-human/talking-video/avatars/me.py"
        spec = importlib.util.spec_from_file_location("me_entry", path)
        entry = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(entry)
        server = HTTPServer(("127.0.0.1", 0), entry.handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        self.address = server.server_address
        self.route = "/"
        with patch.object(entry._ADAPTER, "resolve_owner_identity", return_value="user-17"), \
                patch.object(entry._ADAPTER, "_forward_to_provider", return_value=(
                    200, json.dumps({"revision": self.clip_id, "current": True}).encode())), \
                patch.object(entry._ADAPTER, "_delete_provider_avatar", return_value=(
                    200, b'{"ok":true,"deleted":true}')):
            headers = {"X-Linger-Video-Consent": "audio-portrait-v1"}
            self.assertEqual(json.loads(self.request("POST", headers=headers)[2]), {"revision": self.clip_id})
            status, _, body = self.request("GET", headers={**headers, tv.REVISION_HEADER: self.clip_id})
            self.assertEqual((status, json.loads(body)), (200, {"current": True, "revision": self.clip_id}))
            self.assertEqual(json.loads(self.request("DELETE")[2]), {"ok": True, "deleted": True})

    def test_expired_revision_is_never_renewed_by_an_upload(self):
        headers = {"X-Linger-Video-Consent": "audio-portrait-v1", "Content-Type": "multipart/form-data; boundary=x"}
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_forward_to_provider", return_value=(409, b"expired upstream")) as forward:
            for path in ("", "/avatars/bake"):
                for rev in ("", "b" * 31, "x" * 32, "0" * 33):
                    headers["X-Linger-Media-Revision"] = rev
                    self.assertEqual(self.request("POST", path, headers, b"audio")[0], 409)
            forward.assert_not_called()
            headers["X-Linger-Media-Revision"] = "b" * 32
            for path in ("", "/avatars/bake"):
                status, _, data = self.request("POST", path, headers, b"audio")
                self.assertEqual(status, 409)
                self.assertEqual(json.loads(data), {"error": "MEDIA_REVISION_EXPIRED"})
                self.assertEqual(forward.call_args.kwargs["revision"], "b" * 32)
            self.assertEqual(forward.call_count, 2)
        with patch.object(tv, "HTTPSConnection") as transport:
            tv._forward_to_provider(tv.load_provider_config(), b"audio", headers["Content-Type"], "user-17",
                                    revision="b" * 32)
            sent = transport.return_value.request.call_args.kwargs["headers"]
            self.assertEqual(sent["X-Linger-Media-Revision"], "b" * 32)

    def test_clip_requires_verified_owner_and_forwards_their_scope_without_caching(self):
        path = "/clips?clip=" + self.clip_id + ".mp4"
        with patch.object(tv, "_fetch_provider_clip", side_effect=AssertionError("no guest playback")):
            self.assertEqual(self.request("GET", path, {tv.OWNER_HEADER: "untrusted"})[0], 401)
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_fetch_provider_clip", return_value=(200, "video/mp4", b"test media")) as fetch:
            status, headers, data = self.request("GET", path, {tv.OWNER_HEADER: "another"})
            self.assertEqual((status, data), (200, b"test media"))
            self.assertIn("no-store", headers["Cache-Control"])
            owner = fetch.call_args.args[2]
            self.assertNotIn("user-17", owner)
            self.assertNotIn("another", owner)
            self.assertEqual(fetch.call_args.args[1], self.clip_id)
        with patch.object(tv, "HTTPSConnection") as transport:
            transport.return_value.getresponse.return_value.status = 404
            tv._fetch_provider_clip(tv.load_provider_config(), self.clip_id, owner)
            self.assertEqual(transport.return_value.request.call_args.kwargs["headers"][tv.OWNER_HEADER], owner)

    def test_tenant_scopes_disjoint_and_ambiguous_identity_rejected(self):
        def identity(**fields):
            return tv.parse_identity_payload({"ok": True, "user": {"id": 12, **fields}})
        self.assertNotEqual(identity(tenantId="A"), identity(tenantId="B"))
        self.assertEqual(identity(tenantId="A"), identity(tenant_id="A"))
        self.assertIsNone(identity(tenantId="A", tenant_id="B"))
        self.assertIsNone(identity(tenant_id=[]))

    def test_upload_requires_sign_in_and_an_explicit_video_choice(self):
        headers = {"Content-Type": "multipart/form-data; boundary=x"}
        self.assertEqual(self.request("POST", headers=headers, body=b"audio")[0], 401)
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_forward_to_provider", return_value=(200, json.dumps({
                    "videoUrl": "/clips/" + self.clip_id + ".mp4", "durationSec": 2,
                }).encode())) as forward:
            for path in ("", "/avatars/bake"):
                status, _, data = self.request("POST", path, headers, b"audio")
                self.assertEqual(status, 403)
                self.assertEqual(json.loads(data)["error"], "VIDEO_CONSENT_REQUIRED")
            forward.assert_not_called()
            headers["X-Linger-Video-Consent"] = "audio-portrait-v1"
            headers["X-Linger-Media-Revision"] = "a" * 32
            status, _, data = self.request("POST", headers=headers, body=b"audio")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(data)["videoUrl"], self.route + "/clips?clip=" + self.clip_id + ".mp4")
            forward.assert_called_once()
            self.assertEqual(forward.call_args.kwargs["revision"], "a" * 32)
            forward.return_value = (200, json.dumps({
                "videoUrl": "https://cdn.example.org/clips/" + self.clip_id + ".mp4",
            }).encode())
            self.assertEqual(self.request("POST", headers=headers, body=b"audio")[0], 502)
            headers["Content-Type"] = "application/json"
            self.assertEqual(self.request("POST", headers=headers, body=b"{}")[0], 415)
            self.assertEqual(forward.call_count, 2)

    def test_bake_validates_and_limits_receipts(self):
        headers = {"X-Linger-Video-Consent": "audio-portrait-v1", "X-Linger-Media-Revision": self.clip_id,
                   "Content-Type": "multipart/form-data; boundary=x"}
        receipt = {"ok": True, "portraitSha256": "c" * 64, "cacheHit": False}
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"), \
                patch.object(tv, "_forward_to_provider") as forward:
            for bad in ([], {}, {**receipt, "portraitSha256": "bad"}, {**receipt, "ok": False},
                        {**receipt, "cacheHit": 1}):
                forward.return_value = (200, json.dumps(bad).encode())
                self.assertEqual(self.request("POST", "/avatars/bake", headers, b"portrait")[0], 502)
            forward.return_value = (200, json.dumps({**receipt, "extra": "unknown"}).encode())
            status, _, data = self.request("POST", "/avatars/bake", headers, b"portrait")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(data), receipt)
            self.assertEqual(forward.call_args.args[0]["endpoint"], "https://worker.modal.run/bake")

    def test_delete_requires_a_concrete_acknowledgement_even_on_http_200(self):
        with patch.object(tv, "resolve_owner_identity", return_value="user-17"):
            for raw in [b"<html>", b"{}", b'{"ok":false,"deleted":true}', b'{"ok":true,"deleted":1}']:
                with patch.object(tv, "_delete_provider_avatar", return_value=(200, raw)):
                    self.assertEqual(self.request("DELETE", "/avatars/me")[0], 502)
            for deleted in (True, False):
                expected = {"ok": True, "deleted": deleted}
                raw = json.dumps(expected).encode()
                with patch.object(tv, "_delete_provider_avatar", return_value=(200, raw)):
                    status, _, data = self.request("DELETE", "/avatars/me")
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(data), expected)


if __name__ == "__main__":
    unittest.main()
