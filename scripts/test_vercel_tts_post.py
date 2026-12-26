"""Regress the actual Vercel TTS HTTP handler on an ephemeral local port."""
import http.client
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from api import tts


class VercelTtsPostTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), tts.handler)
        self.worker = Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.worker.join)
        self.addCleanup(self.server.shutdown)

    def request(self, method, body=None, headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            connection.request(method, "/api/tts", body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def test_post_preserves_json_bytes_and_returns_private_audio(self):
        request = b'{"text":"Hello","language_code":"en-US","voice_name":"en-US-GuyNeural"}'
        with patch.object(tts, "_post_tts", return_value=(200, b"fixture-audio"), create=True) as upstream:
            status, headers, audio = self.request("POST", request, {"Content-Type": "application/json"})
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], "audio/mpeg")
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(audio, b"fixture-audio")
            upstream.assert_called_once_with(request)

    def test_post_preserves_rate_limit_and_drops_upstream_details(self):
        with patch.object(tts, "_post_tts", return_value=(429, b"private-details"), create=True):
            status, headers, body = self.request("POST", b"{}", {"Content-Type": "application/json"})
            self.assertEqual(status, 429)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertNotIn(b"private-details", body)

    def test_wrong_type_oversize_and_foreign_origin_never_reach_upstream(self):
        with patch.object(tts, "_post_tts", create=True) as upstream:
            self.assertEqual(self.request("POST", b"{}", {"Content-Type": "text/plain"})[0], 415)
            self.assertEqual(self.request("POST", None, {
                "Content-Type": "application/json", "Content-Length": "999999",
            })[0], 413)
            self.assertEqual(self.request("POST", b"{}", {
                "Content-Type": "application/json", "Origin": "https://unrelated.example",
            })[0], 403)
            upstream.assert_not_called()

    def test_existing_get_and_preflight_remain_available(self):
        status, _, body = self.request("GET")
        self.assertEqual(status, 200)
        self.assertIn(b"edge-tts", body)
        self.assertIn("POST", self.request("OPTIONS")[1]["Access-Control-Allow-Methods"])


if __name__ == "__main__":
    unittest.main()
