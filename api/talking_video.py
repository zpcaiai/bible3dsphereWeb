"""Fail-closed backend adapter for turn-based HD photo lip-sync video.

Intended for the server-side runtime (HF Space backend or Python serverless) behind
`POST /api/v1/digital-human/talking-video`.

Required environment variables (never expose in frontend VITE_* variables):
  - TALKING_VIDEO_PROVIDER: e.g. "custom_gpu", "fal", "replicate", or "aliyun"
  - TALKING_VIDEO_ENDPOINT: HTTPS URL of the configured GPU lip-sync service
  - TALKING_VIDEO_API_KEY:  Bearer API key for the provider (optional only if explicitly omitted by custom internal GPU gateway)

If unconfigured, responds with HTTP 503 so the frontend silently falls back to Ling'er's
photo/3D preview without errors or fake video output.
"""

from http.server import BaseHTTPRequestHandler
from http.client import HTTPSConnection
from urllib.parse import urlparse
import json
import os
import re

MAX_POST_BYTES = 6 * 1024 * 1024  # 6 MB ceiling for multipart audio upload
MAX_CLIP_BYTES = 20 * 1024 * 1024  # 20 MB ceiling for proxied MP4 clip playback
DEFAULT_TIMEOUT_SEC = 25
ALLOWED_MIME_TYPES = {"video/mp4", "video/webm", "video/quicktime"}
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
CLIP_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?clips/([a-f0-9]{32})\.mp4$")
AVATAR_BAKE_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?avatars/bake$")
AVATAR_DELETE_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?avatars/([a-f0-9]{16,64})$")


def extract_owner_key(path: str):
    """Strictly extract an opaque hex owner key from an avatar delete request path."""
    if not isinstance(path, str):
        return None
    clean_path = urlparse(path).path
    match = AVATAR_DELETE_PATH_RE.match(clean_path)
    return match.group(1) if match else None


def is_avatar_bake_path(path: str) -> bool:
    if not isinstance(path, str):
        return False
    return bool(AVATAR_BAKE_PATH_RE.match(urlparse(path).path))


def build_avatar_upstream_url(endpoint: str, owner_key: str | None = None):
    """Derive the provider /avatars/bake or /avatars/<owner_key> URL on the same HTTPS origin."""
    if not is_safe_https_url(endpoint):
        return None
    parsed = urlparse(endpoint.strip())
    base_path = parsed.path.rstrip("/")
    if base_path.endswith("/render"):
        base_path = base_path[: -len("/render")]
    if owner_key is None:
        sub_path = f"{base_path}/avatars/bake" if base_path else "/avatars/bake"
    else:
        if not isinstance(owner_key, str) or not re.match(r"^[a-f0-9]{16,64}$", owner_key):
            return None
        sub_path = f"{base_path}/avatars/{owner_key}" if base_path else f"/avatars/{owner_key}"
    port_suffix = f":{parsed.port}" if parsed.port and parsed.port != 443 else ""
    return f"https://{parsed.hostname}{port_suffix}{sub_path}"


def extract_clip_id(path: str):
    """Strictly extract a 32-hex clip ID from a clip playback request path."""
    if not isinstance(path, str):
        return None
    clean_path = urlparse(path).path
    match = CLIP_PATH_RE.match(clean_path)
    return match.group(1) if match else None


def build_clip_upstream_url(endpoint: str, clip_id: str):
    """Derive the provider clip URL on the same HTTPS origin as the render endpoint."""
    if not is_safe_https_url(endpoint) or not isinstance(clip_id, str) or not re.match(r"^[a-f0-9]{32}$", clip_id):
        return None
    parsed = urlparse(endpoint.strip())
    base_path = parsed.path.rstrip("/")
    if base_path.endswith("/render"):
        base_path = base_path[: -len("/render")]
    clip_path = f"{base_path}/clips/{clip_id}.mp4" if base_path else f"/clips/{clip_id}.mp4"
    port_suffix = f":{parsed.port}" if parsed.port and parsed.port != 443 else ""
    return f"https://{parsed.hostname}{port_suffix}{clip_path}"


def is_safe_https_url(value: str) -> bool:
    if not isinstance(value, str):
        return False
    raw = value.strip()
    if not raw or len(raw) > 4096:
        return False
    parsed = urlparse(raw)
    return (
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
    )


def is_safe_video_url(value: str) -> bool:
    if not isinstance(value, str):
        return False
    raw = value.strip()
    if not raw or len(raw) > 4096:
        return False
    if raw.startswith("/"):
        return not raw.startswith("//")
    return is_safe_https_url(raw)


def load_provider_config(env=None):
    source = os.environ if env is None else env
    provider = (source.get("TALKING_VIDEO_PROVIDER") or "").strip().lower()
    endpoint = (source.get("TALKING_VIDEO_ENDPOINT") or "").strip()
    api_key = (source.get("TALKING_VIDEO_API_KEY") or "").strip()
    if not provider or not is_safe_https_url(endpoint):
        return None
    if provider != "custom_gpu" and not api_key:
        return None
    return {
        "provider": provider,
        "endpoint": endpoint,
        "api_key": api_key,
    }


def validate_provider_response(payload, provider_name: str):
    if not isinstance(payload, dict):
        return None
    video_url = payload.get("videoUrl") or payload.get("video_url")
    if not is_safe_video_url(video_url):
        return None
    mime_type = str(payload.get("mimeType") or payload.get("mime_type") or "video/mp4").strip().lower()
    if mime_type not in ALLOWED_MIME_TYPES:
        return None
    duration_raw = payload.get("durationSec", payload.get("duration_sec"))
    duration_sec = None
    if duration_raw is not None:
        try:
            duration_sec = float(duration_raw)
        except (TypeError, ValueError):
            return None
        if not (0 < duration_sec <= 180):
            return None
    sha256_raw = str(payload.get("sha256") or "").strip().lower()
    sha256 = sha256_raw if SHA256_RE.match(sha256_raw) else None
    return {
        "videoUrl": video_url.strip(),
        "mimeType": mime_type,
        "durationSec": duration_sec,
        "sha256": sha256,
        "provider": provider_name[:64],
        "cacheHit": bool(payload.get("cacheHit") or payload.get("cache_hit")),
    }


def _forward_to_provider(config, body_bytes: bytes, content_type: str, timeout_sec=DEFAULT_TIMEOUT_SEC):
    parsed = urlparse(config["endpoint"])
    port = parsed.port or 443
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    headers = {
        "Content-Type": content_type or "application/octet-stream",
        "Accept": "application/json",
    }
    if config["api_key"]:
        headers["Authorization"] = f"Bearer {config['api_key']}"
    conn = HTTPSConnection(parsed.hostname, port, timeout=timeout_sec)
    try:
        conn.request("POST", path, body=body_bytes, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(2 * 1024 * 1024)
        return resp.status, raw
    finally:
        conn.close()


def _fetch_provider_clip(config, clip_id: str, timeout_sec=DEFAULT_TIMEOUT_SEC):
    clip_url = build_clip_upstream_url(config["endpoint"], clip_id)
    if not clip_url:
        return 400, "", b""
    parsed = urlparse(clip_url)
    port = parsed.port or 443
    headers = {"Accept": "video/mp4"}
    if config["api_key"]:
        headers["Authorization"] = f"Bearer {config['api_key']}"
    conn = HTTPSConnection(parsed.hostname, port, timeout=timeout_sec)
    try:
        conn.request("GET", parsed.path, headers=headers)
        resp = conn.getresponse()
        content_type = (resp.headers.get_content_type() or "").lower()
        if resp.status != 200:
            return resp.status, content_type, b""
        raw = resp.read(MAX_CLIP_BYTES + 1)
        if not raw or len(raw) > MAX_CLIP_BYTES:
            return 502, content_type, b""
        return 200, content_type, raw
    finally:
        conn.close()


def _delete_provider_avatar(config, owner_key: str, timeout_sec=DEFAULT_TIMEOUT_SEC):
    target_url = build_avatar_upstream_url(config["endpoint"], owner_key)
    if not target_url:
        return 400, b""
    parsed = urlparse(target_url)
    port = parsed.port or 443
    headers = {"Accept": "application/json"}
    if config["api_key"]:
        headers["Authorization"] = f"Bearer {config['api_key']}"
    conn = HTTPSConnection(parsed.hostname, port, timeout=timeout_sec)
    try:
        conn.request("DELETE", parsed.path, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(256 * 1024)
        return resp.status, raw
    finally:
        conn.close()


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        clip_id = extract_clip_id(self.path)
        if not clip_id:
            self._send_json(404, {"error": "CLIP_NOT_FOUND"})
            return
        config = load_provider_config()
        if config is None:
            self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
            return
        try:
            status, content_type, data = _fetch_provider_clip(config, clip_id)
        except Exception:
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return
        if status == 404:
            self._send_json(404, {"error": "CLIP_NOT_FOUND"})
            return
        if status != 200 or content_type not in ALLOWED_MIME_TYPES:
            self._send_json(502, {"error": "PROVIDER_CLIP_ERROR"})
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "private, max-age=3600")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self):
        owner_key = extract_owner_key(self.path)
        if not owner_key:
            self._send_json(404, {"error": "AVATAR_NOT_FOUND"})
            return
        config = load_provider_config()
        if config is None:
            self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
            return
        try:
            status, _ = _delete_provider_avatar(config, owner_key)
        except OSError:
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return
        if status == 404:
            self._send_json(404, {"error": "AVATAR_NOT_FOUND"})
            return
        if status < 200 or status >= 300:
            self._send_json(502, {"error": "PROVIDER_ERROR", "upstreamStatus": status})
            return
        self._send_json(200, {"ok": True, "deleted": True})

    def do_POST(self):
        config = load_provider_config()
        if config is None:
            self._send_json(503, {
                "error": "TALKING_VIDEO_NOT_CONFIGURED",
                "message": "Talking video GPU provider is not configured.",
            })
            return

        length_header = self.headers.get("Content-Length", "0")
        try:
            content_length = int(length_header)
        except ValueError:
            self._send_json(400, {"error": "INVALID_CONTENT_LENGTH"})
            return

        if content_length <= 0 or content_length > MAX_POST_BYTES:
            self._send_json(413 if content_length > MAX_POST_BYTES else 400, {
                "error": "INVALID_PAYLOAD_SIZE",
            })
            return

        body_bytes = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "application/json")
        if is_avatar_bake_path(self.path):
            bake_url = build_avatar_upstream_url(config["endpoint"])
            if not bake_url:
                self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
                return
            bake_config = {**config, "endpoint": bake_url}
            try:
                status, raw = _forward_to_provider(bake_config, body_bytes, content_type)
            except OSError:
                self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
                return
            if status < 200 or status >= 300:
                self._send_json(502, {"error": "PROVIDER_ERROR", "upstreamStatus": status})
                return
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(502, {"error": "PROVIDER_INVALID_JSON"})
                return
            if not isinstance(parsed, dict):
                self._send_json(502, {"error": "PROVIDER_INVALID_RESPONSE"})
                return
            self._send_json(200, parsed)
            return
        try:
            status, raw = _forward_to_provider(config, body_bytes, content_type)
        except Exception:
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return

        if status == 429:
            self._send_json(429, {"error": "DAILY_QUOTA_REACHED"})
            return
        if status < 200 or status >= 300:
            self._send_json(502, {"error": "PROVIDER_ERROR", "upstreamStatus": status})
            return

        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send_json(502, {"error": "PROVIDER_INVALID_JSON"})
            return

        validated = validate_provider_response(parsed, config["provider"])
        if validated is None:
            self._send_json(502, {"error": "PROVIDER_INVALID_RESPONSE"})
            return

        self._send_json(200, validated)
