# Cloud neural TTS (Microsoft edge-tts, no API key) — served same-origin at /api/tts
# Default voice: zh-CN-YunjianNeural (云健 · 铿锵有力的男声)
# Other good male voices: zh-CN-YunyangNeural (云扬·播报), zh-CN-YunxiNeural (云希), zh-CN-YunzeNeural (云泽)
from http.server import BaseHTTPRequestHandler
from http.client import HTTPException, HTTPSConnection
from urllib.parse import urlparse, parse_qs
import asyncio
import json
from aiohttp import ClientError
import edge_tts
from edge_tts.exceptions import EdgeTTSException

TTS_BACKEND = "stephenzao-biblesphere.hf.space"
MAX_POST_BYTES = 32768
MAX_AUDIO_BYTES = 2 * 1024 * 1024
DEFAULT_VOICE = "zh-CN-YunjianNeural"
ALLOWED = {
    "zh-CN-YunjianNeural", "zh-CN-YunyangNeural", "zh-CN-YunxiNeural",
    "zh-CN-YunzeNeural", "zh-CN-YunjieNeural", "zh-CN-XiaoxiaoNeural",
    "zh-CN-XiaoyiNeural", "zh-HK-WanLungNeural", "zh-TW-YunJheNeural",
}


async def _synth(text, voice, rate, pitch):
    kwargs = {}
    if rate:
        kwargs["rate"] = rate
    if pitch:
        kwargs["pitch"] = pitch
    comm = edge_tts.Communicate(text, voice, **kwargs)
    buf = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            buf.extend(chunk["data"])
    return bytes(buf)


def _post_tts(body):
    """Relay JSON to the same fixed upstream as the site's API rewrite."""
    connection = HTTPSConnection(TTS_BACKEND, timeout=18)
    try:
        connection.request("POST", "/api/tts", body, {
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        })
        with connection.getresponse() as response:
            if response.status != 200:
                status = response.status if response.status in (400, 413, 422, 429, 503) else 502
                return status, b""
            if response.headers.get_content_type() != "audio/mpeg":
                return 502, b""
            audio = response.read(MAX_AUDIO_BYTES + 1)
            return (200, audio) if 0 < len(audio) <= MAX_AUDIO_BYTES else (502, b"")
    finally:
        connection.close()


class handler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")

    def _json(self, code, obj, *, private=False):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if private:
            self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def _allow_origin(self):
        ref = self.headers.get("Referer") or self.headers.get("Origin") or ""
        if not ref:
            return True
        try:
            host = (urlparse(ref).hostname or "").lower()
        except ValueError:
            return False
        return (
            host == "holiness.uk"
            or host.endswith(".holiness.uk")
            or host.endswith(".vercel.app")
            or host in ("localhost", "127.0.0.1")
        )

    def do_POST(self):
        if not self._allow_origin():
            self._json(403, {"detail": "Forbidden origin"}, private=True)
            return
        if self.headers.get_content_type() != "application/json":
            self._json(415, {"detail": "JSON is required"}, private=True)
            return
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal():
            self._json(400, {"detail": "Invalid request length"}, private=True)
            return
        if len(lengths[0]) > len(str(MAX_POST_BYTES)) or int(lengths[0]) > MAX_POST_BYTES:
            self._json(413, {"detail": "Audio request too large"}, private=True)
            return
        size = int(lengths[0])
        body = self.rfile.read(size)
        if not body or len(body) != size:
            self._json(400, {"detail": "Invalid request body"}, private=True)
            return
        try:
            status, audio = _post_tts(body)
        except (OSError, HTTPException) as error:
            self.log_error("TTS origin transport error (%s)", type(error).__name__)
            self._json(502, {"detail": "Voice playback is temporarily unavailable"}, private=True)
            return
        if status != 200:
            self.log_error("TTS origin response rejected (%d)", status)
            self._json(status, {"detail": "Voice playback could not be completed"}, private=True)
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(audio)))
        self._cors()
        self.end_headers()
        self.wfile.write(audio)

    def do_GET(self):
        if not self._allow_origin():
            self._json(403, {"ok": False, "error": "forbidden origin"})
            return
        q = parse_qs(urlparse(self.path).query)
        text = (q.get("text", [""])[0] or "")[:800].strip()
        voice = q.get("voice", [DEFAULT_VOICE])[0] or DEFAULT_VOICE
        if voice not in ALLOWED:
            voice = DEFAULT_VOICE
        rate = q.get("rate", [""])[0]
        pitch = q.get("pitch", [""])[0]
        probe = q.get("probe", [""])[0]
        if not text:
            self._json(200, {"ok": True, "service": "edge-tts", "voice": DEFAULT_VOICE})
            return
        try:
            audio = asyncio.run(_synth(text, voice, rate, pitch))
        except (ClientError, EdgeTTSException, OSError, ValueError) as error:
            self.log_error("Edge TTS transport or input error (%s)", type(error).__name__)
            self._json(502, {"ok": False, "error": "voice playback unavailable"})
            return
        if not audio:
            self._json(502, {"ok": False, "error": "empty audio"})
            return
        if probe:
            self._json(200, {"ok": True, "bytes": len(audio), "voice": voice})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Cache-Control", "public, max-age=604800, immutable")
        self._cors()
        self.end_headers()
        self.wfile.write(audio)
