"""Fail-closed backend adapter for turn-based HD photo lip-sync video.

Vercel filesystem function for `/api/v1/digital-human/talking-video`.
GET reports configuration only, without a provider call or any credential data.

Required environment variables (never expose in frontend VITE_* variables):
  - TALKING_VIDEO_PROVIDER: "custom_gpu" implementing owner-scoped revisions and private clips
  - TALKING_VIDEO_ENDPOINT: HTTPS URL of the configured GPU lip-sync service
  - TALKING_VIDEO_API_KEY:  Bearer API key for the provider (optional only if explicitly omitted by custom internal GPU gateway)

If unconfigured, responds with HTTP 503 so the frontend silently falls back to Ling'er's
photo/3D preview without errors or fake video output.

Owner identity is never taken from the browser. Render, bake, read and delete require a signed-in
session, verified against TALKING_VIDEO_AUTH_ME_URL (default: the HF Space /api/auth/me), and the
scoped account hash is forwarded in the X-Linger-Owner header. Guests get 401.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler
from http.client import HTTPException, HTTPSConnection
from urllib.parse import parse_qs, urlparse
import hashlib
import json
import os
import re

MAX_POST_BYTES = 4 * 1024 * 1024
MAX_CLIP_BYTES = 4 * 1024 * 1024
MAX_OWNER_ID_CHARS = 256
DEFAULT_TIMEOUT_SEC = 90
AUTH_TIMEOUT_SEC = 8
DEFAULT_AUTH_ME_URL = "https://stephenzao-biblesphere.hf.space/api/auth/me"
OWNER_HEADER = "X-Linger-Owner"
REVISION_HEADER = "X-Linger-Media-Revision"
REVISION_RE = re.compile(r"[a-f0-9]{32}")
ALLOWED_MIME_TYPES = {"video/mp4", "video/webm", "video/quicktime"}
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
CLIP_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?clips/([a-f0-9]{32})\.mp4$")
AVATAR_BAKE_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?avatars/bake$")
AVATAR_DELETE_PATH_RE = re.compile(r"^/(?:api/v1/digital-human/talking-video/)?avatars/me$")
RENDER_POST_PATH_RE = re.compile(r"^/(?:api/talking_video|api/v1/digital-human/talking-video)/?$|^/$")
REWRITE_ENTRY_PATHS = frozenset({
    "/",
    "/api/talking_video",
    "/api/talking_video/",
    "/api/v1/digital-human/talking-video",
    "/api/v1/digital-human/talking-video/",
})


def resolve_effective_path(path: str) -> str | None:
    """Resolve direct, Vercel dynamic (?clip=...), or rewritten (?subpath=...) paths fail-closed."""
    if not isinstance(path, str) or not path or len(path) > 4096:
        return None
    if "\\" in path or any(ord(ch) < 32 for ch in path):
        return None
    parsed = urlparse(path)
    clean_path = parsed.path or ""
    if ".." in clean_path.split("/"):
        return None
    query_params = parse_qs(parsed.query, keep_blank_values=True)
    if "clip" in query_params and "subpath" in query_params:
        return None
    if "clip" in query_params:
        clip_values = query_params["clip"]
        if len(clip_values) != 1:
            return None
        raw_clip = clip_values[0].strip("/")
        if not raw_clip or "/" in raw_clip or "\\" in raw_clip or any(ord(ch) < 32 for ch in raw_clip):
            return None
        filename = raw_clip if raw_clip.endswith(".mp4") else f"{raw_clip}.mp4"
        canonical_clip = f"/api/v1/digital-human/talking-video/clips/{filename}"
        allowed_clip_entries = REWRITE_ENTRY_PATHS | {
            "/api/v1/digital-human/talking-video/clips",
            "/api/v1/digital-human/talking-video/clips/",
            "/clips",
            "/clips/",
            canonical_clip,
            f"/clips/{filename}",
        }
        return canonical_clip if clean_path in allowed_clip_entries else None
    if "subpath" not in query_params:
        return clean_path
    values = query_params["subpath"]
    if len(values) != 1:
        return None
    raw_sub = values[0].strip("/")
    if not raw_sub:
        return clean_path if clean_path in REWRITE_ENTRY_PATHS else None
    if "\\" in raw_sub or any(ord(ch) < 32 for ch in raw_sub) or ".." in raw_sub.split("/"):
        return None
    canonical = f"/api/v1/digital-human/talking-video/{raw_sub}"
    if clean_path in REWRITE_ENTRY_PATHS or clean_path in (canonical, f"/{raw_sub}"):
        return canonical
    return None


def is_render_post_path(path: str) -> bool:
    effective = resolve_effective_path(path)
    return bool(effective and RENDER_POST_PATH_RE.match(effective))


def is_avatar_delete_path(path: str) -> bool:
    """Only the caller's own data can be deleted; there is no owner key in the URL to spoof."""
    effective = resolve_effective_path(path)
    return bool(effective and AVATAR_DELETE_PATH_RE.match(effective))


def is_avatar_bake_path(path: str) -> bool:
    effective = resolve_effective_path(path)
    return bool(effective and AVATAR_BAKE_PATH_RE.match(effective))


def parse_identity_payload(payload) -> str | None:
    """Extract a bounded user identity from an /auth/me response ({ok, user: {id|email}})."""
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        return None
    user = payload.get("user")
    if not isinstance(user, dict):
        return None
    tenants = [user[k] for k in ("tenant_id", "tenantId") if k in user and user[k] is not None]
    if any(not isinstance(t, str) or not t.strip() or len(t) > 300 or t != tenants[0] for t in tenants):
        return None
    for field in ("id", "email"):
        value = user.get(field)
        if isinstance(value, (str, int)) and not isinstance(value, bool):
            text = str(value).strip()
            if text and len(text) <= MAX_OWNER_ID_CHARS and all(ord(ch) >= 32 for ch in text):
                if tenants:
                    return json.dumps([tenants[0], field, text], separators=(",", ":"))
                return text
    return None


def _fetch_auth_me(auth_me_url: str, cookie: str, authorization: str, timeout_sec=AUTH_TIMEOUT_SEC):
    parsed = urlparse(auth_me_url)
    headers = {"Accept": "application/json"}
    if cookie:
        headers["Cookie"] = cookie
    if authorization:
        headers["Authorization"] = authorization
    conn = HTTPSConnection(parsed.hostname, parsed.port or 443, timeout=timeout_sec)
    try:
        conn.request("GET", parsed.path or "/", headers=headers)
        resp = conn.getresponse()
        return resp.status, resp.read(64 * 1024)
    finally:
        conn.close()


def resolve_owner_identity(cookie, authorization, *, env=None, fetch=_fetch_auth_me) -> str | None:
    """Verify the caller's session against the auth service. None for guests or any failure."""
    cookie = cookie.strip() if isinstance(cookie, str) else ""
    authorization = authorization.strip() if isinstance(authorization, str) else ""
    if not cookie and not authorization:
        return None
    source = os.environ if env is None else env
    auth_me_url = (source.get("TALKING_VIDEO_AUTH_ME_URL") or DEFAULT_AUTH_ME_URL).strip()
    if not is_safe_auth_url(auth_me_url):
        return None
    try:
        status, raw = fetch(auth_me_url, cookie, authorization)
    except (OSError, HTTPException):
        return None
    if status != 200:
        return None
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return parse_identity_payload(payload)


def build_avatar_upstream_url(endpoint: str, action: str):
    """Derive one of the worker's fixed media actions on the same HTTPS origin."""
    if not is_safe_https_url(endpoint) or action not in ("bake", "me", "check"):
        return None
    parsed = urlparse(endpoint.strip())
    base_path = parsed.path.rstrip("/")
    if base_path.endswith("/render"):
        base_path = base_path[: -len("/render")]
    sub_path = f"{base_path}/bake" if action == "bake" else f"{base_path}/avatars/{action}"
    port_suffix = f":{parsed.port}" if parsed.port and parsed.port != 443 else ""
    return f"https://{parsed.hostname}{port_suffix}{sub_path}"


def extract_clip_id(path: str):
    """Strictly extract a 32-hex clip ID from a clip playback request path."""
    effective = resolve_effective_path(path)
    if not effective:
        return None
    match = CLIP_PATH_RE.match(effective)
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
    if any(ch in '<>\\' or ch.isspace() or ord(ch) < 32 for ch in raw):
        return False
    try:
        parsed = urlparse(raw)
        if parsed.port == 0:
            return False
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
    )


def is_safe_auth_url(value: str) -> bool:
    """The credentialed lookup sends only the HTTPS host and path."""
    return is_safe_https_url(value) and not any(delimiter in value for delimiter in ("?", "#", ";"))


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
    auth_url = (source.get("TALKING_VIDEO_AUTH_ME_URL") or DEFAULT_AUTH_ME_URL).strip()
    if provider != "custom_gpu":
        return None
    if not is_safe_https_url(endpoint) or not is_safe_auth_url(auth_url):
        return None
    target = urlparse(endpoint)
    if target.fragment or target.query or target.params:
        return None
    internal = target.hostname.endswith(".internal")
    if not api_key and not internal:
        return None
    if any(ord(ch) < 33 or ord(ch) > 126 or ch in "<>" for ch in api_key):
        return None
    if not target.path.endswith("/render"):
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
    clean_video_url = video_url.strip()
    if clean_video_url.startswith("/"):
        clip_id = extract_clip_id(clean_video_url)
        if clip_id:
            clean_video_url = f"/api/v1/digital-human/talking-video/clips?clip={clip_id}.mp4"
    return {
        "videoUrl": clean_video_url,
        "mimeType": mime_type,
        "durationSec": duration_sec,
        "sha256": sha256,
        "provider": provider_name[:64],
        "cacheHit": bool(payload.get("cacheHit") or payload.get("cache_hit")),
    }


def _forward_to_provider(config, body_bytes: bytes, content_type: str, owner: str,
                         timeout_sec=DEFAULT_TIMEOUT_SEC, *, revision: str | None = None):
    parsed = urlparse(config["endpoint"])
    port = parsed.port or 443
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    headers = {
        "Content-Type": content_type or "application/octet-stream",
        "Accept": "application/json",
        OWNER_HEADER: owner,
    }
    if revision is not None:
        headers[REVISION_HEADER] = revision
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


def _fetch_provider_clip(config, clip_id: str, owner: str, timeout_sec=DEFAULT_TIMEOUT_SEC):
    clip_url = build_clip_upstream_url(config["endpoint"], clip_id)
    if not clip_url:
        return 400, "", b""
    parsed = urlparse(clip_url)
    port = parsed.port or 443
    headers = {"Accept": "video/mp4", OWNER_HEADER: owner}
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


def _delete_provider_avatar(config, owner: str, timeout_sec=DEFAULT_TIMEOUT_SEC):
    target_url = build_avatar_upstream_url(config["endpoint"], "me")
    if not target_url:
        return 400, b""
    parsed = urlparse(target_url)
    port = parsed.port or 443
    headers = {"Accept": "application/json", OWNER_HEADER: owner}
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

    def _resolve_owner(self):
        identity = resolve_owner_identity(self.headers.get("Cookie"), self.headers.get("Authorization"))
        if identity is None:
            return None
        return hashlib.sha256(identity.encode("utf-8")).hexdigest()

    def do_GET(self):
        if is_render_post_path(self.path):
            self._send_json(200, {"schema": "linger-video/v1", "configured": load_provider_config() is not None})
            return
        clip_id = extract_clip_id(self.path)
        checking = is_avatar_delete_path(self.path)
        if not clip_id and not checking:
            self._send_json(404, {"error": "CLIP_NOT_FOUND"})
            return
        config = load_provider_config()
        if config is None:
            self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
            return
        owner = self._resolve_owner()
        if owner is None:
            self._send_json(401, {"error": "SIGN_IN_REQUIRED"})
            return
        if checking:
            if self.headers.get_all("Content-Length", ["0"]) != ["0"] or "Transfer-Encoding" in self.headers:
                self._send_json(400, {"error": "BODY_NOT_ALLOWED"})
                return
            if self.headers.get_all("X-Linger-Video-Consent") != ["audio-portrait-v1"]:
                self._send_json(403, {"error": "VIDEO_CONSENT_REQUIRED"})
                return
            revisions = self.headers.get_all(REVISION_HEADER, [])
            if len(revisions) != 1 or not REVISION_RE.fullmatch(revisions[0]):
                self._send_json(409, {"error": "MEDIA_REVISION_REQUIRED"})
                return
            self._media_session(config, owner, expected=revisions[0])
            return
        try:
            status, content_type, data = _fetch_provider_clip(config, clip_id, owner)
        except (OSError, HTTPException):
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
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self):
        if not is_avatar_delete_path(self.path):
            self._send_json(404, {"error": "AVATAR_NOT_FOUND"})
            return
        config = load_provider_config()
        if config is None:
            self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
            return
        owner = self._resolve_owner()
        if owner is None:
            self._send_json(401, {"error": "SIGN_IN_REQUIRED"})
            return
        try:
            status, raw = _delete_provider_avatar(config, owner)
        except (OSError, HTTPException):
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return
        if status == 404:
            self._send_json(404, {"error": "AVATAR_NOT_FOUND"})
            return
        if status < 200 or status >= 300:
            self._send_json(502, {"error": "PROVIDER_ERROR", "upstreamStatus": status})
            return
        try:
            receipt = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            receipt = None
        if (not isinstance(receipt, dict) or receipt.get("ok") is not True
                or not isinstance(receipt.get("deleted"), bool)):
            self._send_json(502, {"error": "PROVIDER_INVALID_DELETE_RECEIPT"})
            return
        self._send_json(200, {"ok": True, "deleted": receipt["deleted"]})

    def _media_session(self, config, owner, *, expected=None):
        # A check must never fall through to the operation that can create a grant.
        action = "check" if expected is not None else "me"
        target = build_avatar_upstream_url(config["endpoint"], action)
        if not target:
            self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
            return
        try:
            status, raw = _forward_to_provider({**config, "endpoint": target}, b"", "", owner, revision=expected)
        except (OSError, HTTPException):
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return
        if expected is not None and status == 409:
            self._send_json(409, {"error": "MEDIA_REVISION_EXPIRED"})
            return
        try:
            receipt = json.loads(raw.decode("utf-8")) if status == 200 else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            receipt = None
        revision = receipt.get("revision") if isinstance(receipt, dict) else None
        if not isinstance(revision, str) or not REVISION_RE.fullmatch(revision):
            self._send_json(502, {"error": "PROVIDER_INVALID_REVISION"})
            return
        if expected is not None:
            if revision != expected or receipt.get("current") is not True:
                self._send_json(502, {"error": "PROVIDER_INVALID_REVISION"})
                return
            self._send_json(200, {"current": True, "revision": revision})
            return
        self._send_json(200, {"revision": revision})

    def do_POST(self):
        is_bake = is_avatar_bake_path(self.path)
        is_open = is_avatar_delete_path(self.path)
        if not is_open and not is_bake and not is_render_post_path(self.path):
            self._send_json(404, {"error": "NOT_FOUND"})
            return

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

        if is_open and (content_length != 0 or self.headers.get("Transfer-Encoding")):
            self._send_json(400, {"error": "BODY_NOT_ALLOWED"})
            return
        if not is_open and not (0 < content_length <= MAX_POST_BYTES):
            self._send_json(413 if content_length > MAX_POST_BYTES else 400, {
                "error": "INVALID_PAYLOAD_SIZE",
            })
            return

        owner = self._resolve_owner()
        if owner is None:
            self._send_json(401, {"error": "SIGN_IN_REQUIRED"})
            return
        if self.headers.get("X-Linger-Video-Consent") != "audio-portrait-v1":
            self._send_json(403, {"error": "VIDEO_CONSENT_REQUIRED"})
            return
        if is_open:
            self._media_session(config, owner)
            return
        revision = self.headers.get(REVISION_HEADER, "")
        if not REVISION_RE.fullmatch(revision):
            self._send_json(409, {"error": "MEDIA_REVISION_REQUIRED"})
            return
        content_type = self.headers.get("Content-Type", "")
        if self.headers.get_content_type() != "multipart/form-data" or not self.headers.get_boundary():
            self._send_json(415, {"error": "MULTIPART_REQUIRED"})
            return
        body_bytes = self.rfile.read(content_length)
        if len(body_bytes) != content_length:
            self._send_json(400, {"error": "TRUNCATED_PAYLOAD"})
            return
        if is_bake:
            bake_url = build_avatar_upstream_url(config["endpoint"], "bake")
            if not bake_url:
                self._send_json(503, {"error": "TALKING_VIDEO_NOT_CONFIGURED"})
                return
            config = {**config, "endpoint": bake_url}
        try:
            status, raw = _forward_to_provider(config, body_bytes, content_type, owner, revision=revision)
        except (OSError, HTTPException):
            self._send_json(502, {"error": "PROVIDER_UNREACHABLE"})
            return

        if status == 409:
            self._send_json(409, {"error": "MEDIA_REVISION_EXPIRED"})
            return
        if status == 429:
            self._send_json(429, {"error": "DAILY_QUOTA_REACHED"})
            return
        if status < 200 or status >= 300:
            self._send_json(502, {"error": "PROVIDER_ERROR", "upstreamStatus": status})
            return

        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(502, {"error": "PROVIDER_INVALID_JSON"})
            return

        if is_bake:
            digest = parsed.get("portraitSha256") if isinstance(parsed, dict) else None
            if (not isinstance(digest, str) or not SHA256_RE.fullmatch(digest)
                    or parsed.get("ok") is not True or not isinstance(parsed.get("cacheHit"), bool)):
                self._send_json(502, {"error": "PROVIDER_INVALID_RESPONSE"})
                return
            self._send_json(200, {"ok": True, "portraitSha256": digest, "cacheHit": parsed["cacheHit"]})
            return
        validated = validate_provider_response(parsed, config["provider"])
        if validated is None or not re.fullmatch(
                r"/api/v1/digital-human/talking-video/clips\?clip=[a-f0-9]{32}\.mp4", validated["videoUrl"]):
            self._send_json(502, {"error": "PROVIDER_INVALID_RESPONSE"})
            return

        self._send_json(200, validated)
