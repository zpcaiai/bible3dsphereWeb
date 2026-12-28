"""Pure, zero-GPU core helpers for per-user Ditto avatar caching and guardrails.

Designed for ~500 registered users, each with a private Ling'er portrait:
- Opaque tenant/owner keys prevent cross-user leakage and path traversal.
- Safe JSON + NPZ serialization avoids untrusted pickle deserialization.
- Magic-byte audio sniffing handles MP3/WAV/OGG/M4A/WebM regardless of filename.
- Lightweight per-owner daily quota prevents runaway serverless GPU spend.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import time
from pathlib import Path
from typing import Any

OWNER_KEY_RE = re.compile(r"^u_[a-f0-9]{24}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
CLIP_ID_RE = re.compile(r"^[a-f0-9]{32}$")
CACHE_SCHEMA_VERSION = "ditto-avatar-cache/v1"
MAX_AUDIO_BYTES = 6 * 1024 * 1024
MAX_PORTRAIT_BYTES = 8 * 1024 * 1024
MAX_CLIP_BYTES = 4 * 1024 * 1024
MAX_DURATION_SEC = 180.0
DEFAULT_CLIP_TTL_SEC = 3600
DEFAULT_DAILY_QUOTA = 60


def normalize_sha256(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    raw = value.strip().lower()
    return raw if SHA256_RE.match(raw) else None


def hash_bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def derive_owner_hash(owner_id: str, salt: str = "") -> str:
    """Derive a stable, opaque 24-hex owner identifier without exposing raw user IDs."""
    if not isinstance(owner_id, str) or not owner_id.strip():
        raise ValueError("owner_id must be a non-empty string")
    payload = f"{salt}\x1f{owner_id.strip()}".encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()[:24]
    return f"u_{digest}"


def is_valid_owner_key(value: str | None) -> bool:
    return isinstance(value, str) and bool(OWNER_KEY_RE.match(value))


def is_valid_clip_id(value: str | None) -> bool:
    return isinstance(value, str) and bool(CLIP_ID_RE.match(value))


def _owner_dir(volume_root: str | os.PathLike[str], area: str, owner_key: str) -> Path:
    if not is_valid_owner_key(owner_key):
        raise ValueError("Invalid owner_key")
    target = Path(volume_root).resolve() / area / owner_key
    if target.resolve() != target:
        raise ValueError("Unexpected link in media directory")
    return target


def _media_revision(path: Path) -> str | None:
    if path.is_symlink():
        raise ValueError("Linked media revision")
    try:
        with path.open("rb") as stream:
            data = stream.read(33)
    except FileNotFoundError:
        return None
    if not re.fullmatch(rb"[0-9a-f]{32}", data):
        raise ValueError("Corrupt media revision")
    return data.decode("ascii")


def open_media_revision(volume_root: str | os.PathLike[str], owner_key: str) -> str:
    """Open the current generation under the writer lock. Deletion also removes this file."""
    path = _owner_dir(volume_root, "avatars", owner_key) / ".revision"
    existing = _media_revision(path)
    if existing is not None:
        return existing
    path.parent.mkdir(parents=True, exist_ok=True)
    revision = secrets.token_hex(16)
    with path.open("xb") as stream:
        stream.write(revision.encode("ascii"))
    return revision


def is_valid_media_revision(revision: str | None) -> bool:
    return isinstance(revision, str) and bool(re.fullmatch(r"[0-9a-f]{32}", revision))


def confirm_media_revision(
    volume_root: str | os.PathLike[str], owner_key: str, revision: str | None,
) -> str | None:
    """Read back only a matching generation. Never create or refresh a grant."""
    path = _owner_dir(volume_root, "avatars", owner_key) / ".revision"
    if not is_valid_media_revision(revision):
        return None
    existing = _media_revision(path)
    return existing if existing == revision else None


def current_media_revision(
    volume_root: str | os.PathLike[str], owner_key: str, revision: str | None,
) -> bool:
    """Always check again under the writer lock when accepting an upload."""
    return confirm_media_revision(volume_root, owner_key, revision) is not None


def avatar_cache_dir(volume_root: str | os.PathLike[str], owner_key: str, portrait_sha256: str) -> Path:
    owner_dir = _owner_dir(volume_root, "avatars", owner_key)
    digest = normalize_sha256(portrait_sha256)
    if digest is None:
        raise ValueError("Invalid portrait_sha256")
    target = owner_dir / digest
    if target.is_symlink():
        raise ValueError("Unexpected link in avatar directory")
    return target


def sniff_audio_extension(data: bytes) -> str | None:
    """Detect real audio container from magic bytes; never trust upload filenames."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < 12:
        return None
    head = bytes(data[:16])
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return ".wav"
    if head[:3] == b"ID3":
        return ".mp3"
    # MPEG Audio Frame Sync (MP3 without ID3 header): 11 set bits
    if head[0] == 0xFF and (head[1] & 0xE0) == 0xE0 and (head[1] & 0x18) != 0x08:
        return ".mp3"
    if head[:4] == b"OggS":
        return ".ogg"
    if head[:4] == b"fLaC":
        return ".flac"
    if head[4:8] == b"ftyp":
        return ".m4a"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return ".webm"
    return None


def sniff_image_extension(data: bytes) -> str | None:
    """Detect supported static portrait image types from magic bytes."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < 12:
        return None
    head = bytes(data[:16])
    if head[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    return None


def _encode_value(value: Any, arrays: dict[str, Any], counter: list[int]) -> Any:
    """Recursively encode Ditto `source_info` into JSON + numpy array slots (no pickle)."""
    # Detect numpy arrays/scalars without requiring numpy as a hard import at module load time.
    type_module = type(value).__module__
    if type_module.startswith("numpy"):
        if hasattr(value, "shape") and hasattr(value, "dtype"):
            if getattr(value, "ndim", 0) == 0:
                return {"__np_scalar__": value.item(), "dtype": str(value.dtype)}
            if getattr(value.dtype, "kind", None) == "O":
                raise ValueError("Refusing to serialize numpy object dtype array")
            key = f"a_{counter[0]}"
            counter[0] += 1
            arrays[key] = value
            return {"__np_array__": key}
        return value.item()
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(k): _encode_value(v, arrays, counter) for k, v in value.items()}
    if isinstance(value, tuple):
        return {"__tuple__": [_encode_value(v, arrays, counter) for v in value]}
    if isinstance(value, list):
        return [_encode_value(v, arrays, counter) for v in value]
    raise ValueError(f"Unsupported value type in source_info cache: {type(value).__name__}")


def _decode_value(node: Any, npz: Any, np_mod: Any) -> Any:
    if isinstance(node, dict):
        if "__np_array__" in node and len(node) == 1:
            return npz[node["__np_array__"]]
        if "__np_scalar__" in node and "dtype" in node and len(node) == 2:
            return np_mod.array(node["__np_scalar__"], dtype=node["dtype"]).item()
        if "__tuple__" in node and len(node) == 1:
            return tuple(_decode_value(v, npz, np_mod) for v in node["__tuple__"])
        return {k: _decode_value(v, npz, np_mod) for k, v in node.items()}
    if isinstance(node, list):
        return [_decode_value(v, npz, np_mod) for v in node]
    return node


def save_source_info_bundle(
    volume_root: str | os.PathLike[str],
    owner_key: str,
    portrait_sha256: str,
    source_info: dict[str, Any],
    *,
    np_mod: Any | None = None,
) -> Path:
    """Atomically persist Ditto `source_info` as manifest.json + tensors.npz (no pickle)."""
    if np_mod is None:
        import numpy
        np_api = numpy
    else:
        np_api = np_mod
    target = avatar_cache_dir(volume_root, owner_key, portrait_sha256)
    target.mkdir(parents=True, exist_ok=True)
    arrays: dict[str, Any] = {}
    counter = [0]
    encoded = _encode_value(source_info, arrays, counter)
    tensors_path = target / "tensors.npz"
    manifest_path = target / "manifest.json"
    tmp_tensors = target / "tensors.tmp.npz"
    tmp_manifest = target / "manifest.tmp.json"

    with open(tmp_tensors, "wb") as f:
        np_api.savez(f, **arrays)
    tensors_sha = hash_bytes_sha256(tmp_tensors.read_bytes())
    manifest = {
        "schema": CACHE_SCHEMA_VERSION,
        "ownerKey": owner_key,
        "portraitSha256": normalize_sha256(portrait_sha256),
        "tensorsSha256": tensors_sha,
        "createdAt": int(time.time()),
        "arrayCount": len(arrays),
        "structure": encoded,
    }
    tmp_manifest.write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp_tensors, tensors_path)
    os.replace(tmp_manifest, manifest_path)
    return target


def load_source_info_bundle(
    volume_root: str | os.PathLike[str],
    owner_key: str,
    portrait_sha256: str,
    *,
    np_mod: Any | None = None,
) -> dict[str, Any] | None:
    """Load and integrity-verify cached `source_info`. Returns None on miss or tampering."""
    if np_mod is None:
        import numpy
        np_api = numpy
    else:
        np_api = np_mod
    try:
        target = avatar_cache_dir(volume_root, owner_key, portrait_sha256)
    except ValueError:
        return None
    manifest_path = target / "manifest.json"
    tensors_path = target / "tensors.npz"
    if not manifest_path.is_file() or not tensors_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("schema") != CACHE_SCHEMA_VERSION:
            return None
        if manifest.get("ownerKey") != owner_key:
            return None
        if manifest.get("portraitSha256") != normalize_sha256(portrait_sha256):
            return None
        actual_sha = hash_bytes_sha256(tensors_path.read_bytes())
        if actual_sha != manifest.get("tensorsSha256"):
            return None
        with np_api.load(tensors_path, allow_pickle=False) as npz:
            decoded = _decode_value(manifest["structure"], npz, np_api)
            return decoded if isinstance(decoded, dict) else None
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
        return None


def delete_owner_avatars(volume_root: str | os.PathLike[str], owner_key: str) -> bool:
    """Delete every pre-baked avatar bundle for a single owner key (privacy/deletion)."""
    owner_dir = _owner_dir(volume_root, "avatars", owner_key)
    if not owner_dir.exists():
        return False
    shutil.rmtree(owner_dir)
    return True


def _clip_path(volume_root: str | os.PathLike[str], owner_key: str, clip_id: str) -> Path:
    if not is_valid_clip_id(clip_id):
        raise ValueError("Invalid clip id")
    path = _owner_dir(volume_root, "clips", owner_key) / f"{clip_id}.mp4"
    if path.is_symlink():
        raise ValueError("Unexpected link in clip directory")
    return path


def save_owner_clip(volume_root: str | os.PathLike[str], owner_key: str, clip_id: str, data: bytes) -> Path:
    """Write once under the model lock. The worker commits the volume before returning the URL."""
    if not 0 < len(data) <= MAX_CLIP_BYTES:
        raise ValueError("Invalid clip size")
    path = _clip_path(volume_root, owner_key, clip_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(data)
    return path


def read_owner_clip(
    volume_root: str | os.PathLike[str], owner_key: str, clip_id: str, *,
    ttl_sec: int = DEFAULT_CLIP_TTL_SEC, now_ts: float | None = None,
) -> bytes | None:
    """Enforce expiry on reads even when the worker has not rendered another turn."""
    path = _clip_path(volume_root, owner_key, clip_id)
    now = time.time() if now_ts is None else now_ts
    try:
        with path.open("rb") as stream:
            stat = os.fstat(stream.fileno())
            if not 0 <= now - stat.st_mtime < ttl_sec or not 0 < stat.st_size <= MAX_CLIP_BYTES:
                return None
            data = stream.read(MAX_CLIP_BYTES + 1)
            return data if len(data) == stat.st_size else None
    except FileNotFoundError:
        return None


def delete_owner_media(volume_root: str | os.PathLike[str], owner_key: str) -> bool:
    """Remove both kinds of private media, leaving the per-day quota intact."""
    clips = _owner_dir(volume_root, "clips", owner_key)
    removed = delete_owner_avatars(volume_root, owner_key)
    if clips.exists():
        shutil.rmtree(clips)
        removed = True
    return removed


def check_and_record_turn_quota(
    volume_root: str | os.PathLike[str],
    owner_key: str,
    *,
    daily_limit: int = DEFAULT_DAILY_QUOTA,
    now_ts: int | None = None,
) -> tuple[bool, int]:
    """Simple per-owner UTC-day quota guard stored in volume metadata (no reply text)."""
    if not is_valid_owner_key(owner_key):
        raise ValueError("Invalid owner_key")
    if daily_limit <= 0:
        return False, 0
    now = int(time.time()) if now_ts is None else int(now_ts)
    day_bucket = time.strftime("%Y%m%d", time.gmtime(now))
    root = Path(volume_root).resolve()
    quota_dir = (root / "quotas").resolve()
    if root not in quota_dir.parents:
        raise ValueError("Resolved quota directory escapes volume root")
    quota_dir.mkdir(parents=True, exist_ok=True)
    record_path = quota_dir / f"{owner_key}.json"
    count = 0
    if record_path.is_file():
        try:
            current = json.loads(record_path.read_text(encoding="utf-8"))
            if current.get("day") == day_bucket:
                count = int(current.get("count", 0))
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            count = 0
    if count >= daily_limit:
        return False, count
    next_count = count + 1
    tmp_path = quota_dir / f"{owner_key}.tmp"
    tmp_path.write_text(
        json.dumps({"day": day_bucket, "count": next_count}, separators=(",", ":")),
        encoding="utf-8",
    )
    os.replace(tmp_path, record_path)
    return True, next_count


def cleanup_expired_clips(
    volume_root: str | os.PathLike[str],
    *,
    ttl_sec: int = DEFAULT_CLIP_TTL_SEC,
    now_ts: float | None = None,
) -> int:
    """Remove expired temporary MP4 clips so volume storage stays bounded."""
    root = Path(volume_root).resolve()
    clips_dir = root / "clips"
    if clips_dir.is_symlink() or not clips_dir.is_dir():
        return 0
    cutoff = (time.time() if now_ts is None else now_ts) - max(60, ttl_sec)
    removed = 0
    # The top level may contain ownerless pre-upgrade clips. Expire them, never serve them.
    directories = [clips_dir]
    directories.extend(d for d in clips_dir.iterdir()
                       if is_valid_owner_key(d.name) and not d.is_symlink() and d.is_dir())
    for directory in directories:
        for item in directory.glob("*.mp4"):
            if item.is_symlink() or not item.is_file():
                continue
            try:
                if item.stat().st_mtime <= cutoff:
                    item.unlink()
                    removed += 1
            except FileNotFoundError:
                continue
    return removed
