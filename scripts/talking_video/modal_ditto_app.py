"""Modal Serverless L4 worker running Ant Group's Ditto talking-head model.

Architecture (~500 registered users, each with a private Ling'er static portrait):
- One-time per-user avatar registration (`source_info`) baked into a persistent
  Modal Volume under an opaque `(owner_key, portrait_sha256)` path using safe
  JSON + NPZ storage (no pickle deserialization).
- Aggressive cost control: NVIDIA L4 + `scaledown_window=8s` (override via
  `DITTO_SCALEDOWN_WINDOW`), memory/GPU snapshot, max container cap, and
  per-owner daily turn quota so sporadic traffic stays near Modal's $30/mo credit.
- CSP-safe output: uploads to R2/CDN (`cdn.holiness.uk`) if R2 env vars exist,
  otherwise writes a TTL-bounded clip to Modal Volume and returns a same-origin
  proxy path `/api/v1/digital-human/talking-video/clips/<clip_id>.mp4`.

Deploy:
    pip install modal
    modal token new
    modal secret create linger-ditto-secret TALKING_VIDEO_API_KEY="<strong-random-token>"
    modal deploy scripts/talking_video/modal_ditto_app.py
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import socket
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import modal

VOLUME_NAME = "linger-ditto-avatars"
VOLUME_ROOT = "/vol"
SECRET_NAME = "linger-ditto-secret"
DITTO_REPO_DIR = "/app/ditto"
DITTO_CHECKPOINT_DIR = f"{DITTO_REPO_DIR}/checkpoints"
DITTO_DATA_ROOT = f"{DITTO_CHECKPOINT_DIR}/ditto_trt_Ampere_Plus"
DITTO_CFG_PKL = f"{DITTO_CHECKPOINT_DIR}/ditto_cfg/v0.4_hubert_cfg_trt.pkl"

SCALEDOWN_WINDOW_SEC = max(2, int(os.environ.get("DITTO_SCALEDOWN_WINDOW", "8")))
MAX_CONTAINERS = max(1, int(os.environ.get("DITTO_MAX_CONTAINERS", "4")))
CLIP_TTL_SEC = max(300, int(os.environ.get("DITTO_CLIP_TTL_SEC", "3600")))
DAILY_QUOTA_PER_OWNER = max(1, int(os.environ.get("DITTO_DAILY_QUOTA", "60")))

LOCAL_CACHE_HELPER = Path(__file__).resolve().parent / "ditto_cache.py"

app = modal.App("linger-ditto-talking-video")
avatar_volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)


def _download_ditto_checkpoints() -> None:
    """Bake Ditto config + TensorRT Ampere+ weights into the container image."""
    from huggingface_hub import snapshot_download

    snapshot_download(
        repo_id="digital-avatar/ditto-talkinghead",
        local_dir=DITTO_CHECKPOINT_DIR,
        allow_patterns=[
            "ditto_cfg/v0.4_hubert_cfg_trt.pkl",
            "ditto_trt_Ampere_Plus/*",
            "ditto_trt_Ampere_Plus/**/*",
        ],
    )


ditto_image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.1.1-cudnn8-runtime-ubuntu22.04",
        add_python="3.10",
    )
    .apt_install(
        "ffmpeg",
        "git",
        "libgl1",
        "libglib2.0-0",
        "libsndfile1",
    )
    .pip_install(
        "torch==2.5.1",
        "torchvision==0.20.1",
        "torchaudio==2.5.1",
        "tensorrt==8.6.1",
        "cuda-python",
        "librosa",
        "tqdm",
        "filetype",
        "imageio",
        "imageio-ffmpeg",
        "opencv-python-headless",
        "scikit-image",
        "cython",
        "colored",
        "polygraphy",
        "numpy==2.0.1",
        "huggingface_hub",
        "fastapi[standard]",
        "python-multipart",
        "httpx",
        "boto3",
    )
    .run_commands(
        f"git clone --depth 1 https://github.com/antgroup/ditto-talkinghead.git {DITTO_REPO_DIR}"
    )
    .run_function(_download_ditto_checkpoints)
    .add_local_file(str(LOCAL_CACHE_HELPER), remote_path="/app/ditto_cache.py")
)


def _is_safe_public_https_url(url: str) -> bool:
    """Reject non-HTTPS URLs and private/loopback/link-local hosts (SSRF defense)."""
    if not isinstance(url, str):
        return False
    parsed = urlparse(url.strip())
    if parsed.scheme != "https" or not parsed.hostname:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    host = parsed.hostname.lower()
    if host in {"localhost", "127.0.0.1", "::1"} or host.endswith(".local"):
        return False
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        return False
    for info in infos:
        addr = info[4][0]
        ip = ipaddress.ip_address(addr)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


MAX_OWNER_ID_CHARS = 256


def _trusted_owner(header_value: str | None) -> str | None:
    """Owner identity set by the authenticated gateway proxy (X-Linger-Owner). Required, bounded."""
    if not isinstance(header_value, str):
        return None
    value = header_value.strip()
    if not value or len(value) > MAX_OWNER_ID_CHARS or any(ord(ch) < 32 for ch in value):
        return None
    return value


def _verify_bearer(auth_header: str | None) -> bool:
    expected = (os.environ.get("TALKING_VIDEO_API_KEY") or "").strip()
    if not expected:
        return False
    if not auth_header or not auth_header.startswith("Bearer "):
        return False
    provided = auth_header[len("Bearer "):].strip()
    return bool(provided) and hmac.compare_digest(provided, expected)


def _transcode_audio_to_wav(src_path: Path, dst_path: Path, max_duration_sec: float = 180.0) -> float:
    """Convert any audio container (MP3/WAV/OGG/M4A/WebM) to 16 kHz mono WAV and return duration."""
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(src_path),
        "-t",
        str(max_duration_sec),
        "-ar",
        "16000",
        "-ac",
        "1",
        "-acodec",
        "pcm_s16le",
        str(dst_path),
    ]
    subprocess.run(cmd, check=True, timeout=30)
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(dst_path),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=10,
    )
    duration = float(probe.stdout.strip())
    if not (0 < duration <= max_duration_sec + 0.5):
        raise ValueError(f"Unsupported audio duration: {duration}")
    return duration


def _finalize_mp4_for_web(src_mp4: Path, dst_mp4: Path) -> None:
    """Ensure H.264 yuv420p + faststart moov atom for Safari/iOS/Chrome playback."""
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(src_mp4),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-shortest",
        str(dst_mp4),
    ]
    subprocess.run(cmd, check=True, timeout=60)


def _upload_to_r2_if_configured(clip_id: str, mp4_bytes: bytes) -> str | None:
    """Optionally upload finished MP4 to Cloudflare R2 (`cdn.holiness.uk`)."""
    bucket = (os.environ.get("R2_BUCKET") or "").strip()
    endpoint = (os.environ.get("R2_ENDPOINT") or "").strip()
    access_key = (os.environ.get("R2_ACCESS_KEY_ID") or "").strip()
    secret_key = (os.environ.get("R2_SECRET_ACCESS_KEY") or "").strip()
    public_base = (os.environ.get("R2_PUBLIC_BASE_URL") or "").strip().rstrip("/")
    if not all([bucket, endpoint, access_key, secret_key, public_base]):
        return None
    if not public_base.startswith("https://"):
        return None
    import boto3

    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
    )
    object_key = f"talking-video/{clip_id}.mp4"
    client.put_object(
        Bucket=bucket,
        Key=object_key,
        Body=mp4_bytes,
        ContentType="video/mp4",
        CacheControl="private, max-age=86400",
    )
    return f"{public_base}/{object_key}"


@app.cls(
    image=ditto_image,
    gpu="L4",
    scaledown_window=SCALEDOWN_WINDOW_SEC,
    max_containers=MAX_CONTAINERS,
    timeout=120,
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
    volumes={VOLUME_ROOT: avatar_volume},
    secrets=[modal.Secret.from_name(SECRET_NAME)],
)
class DittoService:
    @modal.enter(snap=True)
    def load_model(self) -> None:
        import sys

        if DITTO_REPO_DIR not in sys.path:
            sys.path.insert(0, DITTO_REPO_DIR)
        if "/app" not in sys.path:
            sys.path.insert(0, "/app")

        from stream_pipeline_offline import StreamSDK

        self.sdk = StreamSDK(DITTO_CFG_PKL, DITTO_DATA_ROOT)
        self._lock = threading.Lock()
        self._mem_cache: dict[str, dict[str, Any]] = {}

    def _get_or_bake_source_info(
        self,
        owner_key: str,
        portrait_bytes: bytes | None,
        portrait_sha256: str | None,
    ) -> tuple[str, dict[str, Any], bool]:
        import ditto_cache as dc

        if portrait_bytes is not None:
            digest = dc.hash_bytes_sha256(portrait_bytes)
        else:
            digest = dc.normalize_sha256(portrait_sha256)
        if not digest:
            raise ValueError("portrait_sha256 or portrait image bytes required")

        mem_key = f"{owner_key}:{digest}"
        if mem_key in self._mem_cache:
            return digest, self._mem_cache[mem_key], True

        avatar_volume.reload()
        cached = dc.load_source_info_bundle(VOLUME_ROOT, owner_key, digest)
        if cached is not None:
            if len(self._mem_cache) >= 32:
                self._mem_cache.pop(next(iter(self._mem_cache)))
            self._mem_cache[mem_key] = cached
            return digest, cached, True

        if portrait_bytes is None:
            raise FileNotFoundError("AVATAR_NOT_BAKED")
        img_ext = dc.sniff_image_extension(portrait_bytes)
        if not img_ext:
            raise ValueError("Unsupported portrait image format (expected JPG/PNG/WebP)")

        with tempfile.TemporaryDirectory() as tmp:
            img_path = Path(tmp) / f"portrait{img_ext}"
            img_path.write_bytes(portrait_bytes)
            source_info = self.sdk.avatar_registrar(
                source_path=str(img_path),
                max_dim=1024,
                n_frames=-1,
            )

        dc.save_source_info_bundle(VOLUME_ROOT, owner_key, digest, source_info)
        avatar_volume.commit()
        if len(self._mem_cache) >= 32:
            self._mem_cache.pop(next(iter(self._mem_cache)))
        self._mem_cache[mem_key] = source_info
        return digest, source_info, False

    def _run_with_cached_source_info(
        self,
        source_info: dict[str, Any],
        wav_path: Path,
        out_raw_mp4: Path,
    ) -> None:
        """Reuse Ditto's `StreamSDK.setup` & `run` while bypassing repeat face registration."""
        original_registrar = self.sdk.avatar_registrar

        def _cached_registrar(**_kwargs: Any) -> dict[str, Any]:
            return source_info

        with tempfile.TemporaryDirectory() as tmp:
            dummy_source = Path(tmp) / "cached.png"
            dummy_source.write_bytes(b"")
            self.sdk.avatar_registrar = _cached_registrar
            try:
                self.sdk.setup(str(dummy_source), str(out_raw_mp4))
            finally:
                self.sdk.avatar_registrar = original_registrar
            self.sdk.run(str(wav_path), str(out_raw_mp4))

    @modal.asgi_app()
    def api(self):
        import httpx
        from fastapi import FastAPI, Header, Request
        from fastapi.responses import FileResponse, JSONResponse

        import ditto_cache as dc

        web = FastAPI(title="Ling'er Ditto Talking Video Worker")

        @web.get("/health")
        async def health():
            return {"ok": True, "provider": "ditto-modal-l4"}

        @web.get("/clips/{clip_filename}")
        async def get_clip(clip_filename: str, authorization: str | None = Header(default=None)):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            if not clip_filename.endswith(".mp4"):
                return JSONResponse(status_code=400, content={"error": "INVALID_CLIP_ID"})
            clip_id = clip_filename[:-4]
            if not dc.is_valid_clip_id(clip_id):
                return JSONResponse(status_code=400, content={"error": "INVALID_CLIP_ID"})
            avatar_volume.reload()
            clip_path = Path(VOLUME_ROOT) / "clips" / f"{clip_id}.mp4"
            if not clip_path.is_file():
                return JSONResponse(status_code=404, content={"error": "CLIP_NOT_FOUND"})
            return FileResponse(
                path=str(clip_path),
                media_type="video/mp4",
                headers={"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"},
            )

        @web.delete("/avatars/me")
        async def delete_avatar(
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=os.environ.get("OWNER_HASH_SALT", ""))
            with self._lock:
                for key in [k for k in self._mem_cache if k.startswith(f"{owner_key}:")]:
                    self._mem_cache.pop(key, None)
                avatar_volume.reload()
                deleted = dc.delete_owner_avatars(VOLUME_ROOT, owner_key)
                if deleted:
                    avatar_volume.commit()
            return {"ok": True, "deleted": deleted}

        @web.post("/bake")
        async def bake_avatar(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            salt = os.environ.get("OWNER_HASH_SALT", "")
            form = await request.form()
            portrait_upload = form.get("portrait")
            if portrait_upload is None:
                return JSONResponse(status_code=400, content={"error": "MISSING_OWNER_OR_PORTRAIT"})
            portrait_bytes = await portrait_upload.read()
            if not portrait_bytes or len(portrait_bytes) > dc.MAX_PORTRAIT_BYTES:
                return JSONResponse(status_code=413, content={"error": "INVALID_PORTRAIT_SIZE"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=salt)
            try:
                with self._lock:
                    digest, _info, cache_hit = self._get_or_bake_source_info(
                        owner_key, portrait_bytes, None
                    )
            except ValueError as err:
                return JSONResponse(status_code=400, content={"error": str(err)})
            return {
                "ok": True,
                "ownerKey": owner_key,
                "portraitSha256": digest,
                "cacheHit": cache_hit,
            }

        @web.post("/render")
        async def render(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            trusted_owner = _trusted_owner(x_linger_owner)
            if trusted_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})

            salt = os.environ.get("OWNER_HASH_SALT", "")
            content_type = (request.headers.get("content-type") or "").lower()
            audio_bytes: bytes | None = None
            portrait_bytes: bytes | None = None
            portrait_url = ""
            portrait_sha256: str | None = None
            raw_owner = ""

            if "multipart/form-data" in content_type:
                form = await request.form()
                audio_part = form.get("audio")
                if audio_part is not None and hasattr(audio_part, "read"):
                    audio_bytes = await audio_part.read()
                portrait_part = form.get("portrait")
                if portrait_part is not None and hasattr(portrait_part, "read"):
                    portrait_bytes = await portrait_part.read()
                portrait_url = str(form.get("portraitUrl") or "").strip()
                portrait_sha256 = str(form.get("portraitSha256") or "").strip() or None
                # Never trust a browser-supplied ownerId: the gateway proxy derives it from the session.
                raw_owner = trusted_owner
            else:
                return JSONResponse(status_code=400, content={"error": "MULTIPART_AUDIO_REQUIRED"})

            if not audio_bytes or len(audio_bytes) > dc.MAX_AUDIO_BYTES:
                return JSONResponse(status_code=413 if audio_bytes else 400, content={"error": "INVALID_AUDIO_SIZE"})

            audio_ext = dc.sniff_audio_extension(audio_bytes)
            if not audio_ext:
                return JSONResponse(status_code=415, content={"error": "UNSUPPORTED_AUDIO_FORMAT"})

            owner_key = dc.derive_owner_hash(raw_owner, salt=salt)
            avatar_volume.reload()
            allowed, used_today = dc.check_and_record_turn_quota(
                VOLUME_ROOT, owner_key, daily_limit=DAILY_QUOTA_PER_OWNER
            )
            if not allowed:
                return JSONResponse(
                    status_code=429,
                    content={"error": "DAILY_QUOTA_REACHED", "usedToday": used_today},
                )

            if portrait_bytes is not None and len(portrait_bytes) > dc.MAX_PORTRAIT_BYTES:
                return JSONResponse(status_code=413, content={"error": "INVALID_PORTRAIT_SIZE"})

            if portrait_bytes is None and not portrait_sha256 and portrait_url:
                if not _is_safe_public_https_url(portrait_url):
                    return JSONResponse(status_code=400, content={"error": "INVALID_PORTRAIT_URL"})
                async with httpx.AsyncClient(timeout=8.0, follow_redirects=False) as client:
                    resp = await client.get(portrait_url)
                    if resp.status_code != 200 or len(resp.content) > dc.MAX_PORTRAIT_BYTES:
                        return JSONResponse(status_code=400, content={"error": "PORTRAIT_FETCH_FAILED"})
                    portrait_bytes = resp.content

            started = time.monotonic()
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    tmp_dir = Path(tmp)
                    src_audio = tmp_dir / f"input{audio_ext}"
                    wav_audio = tmp_dir / "input_16k.wav"
                    raw_mp4 = tmp_dir / "raw.mp4"
                    final_mp4 = tmp_dir / "final.mp4"
                    src_audio.write_bytes(audio_bytes)

                    duration_sec = _transcode_audio_to_wav(src_audio, wav_audio, dc.MAX_DURATION_SEC)
                    with self._lock:
                        _digest, source_info, cache_hit = self._get_or_bake_source_info(
                            owner_key, portrait_bytes, portrait_sha256
                        )
                        self._run_with_cached_source_info(source_info, wav_audio, raw_mp4)
                    _finalize_mp4_for_web(raw_mp4, final_mp4)
                    mp4_bytes = final_mp4.read_bytes()
            except FileNotFoundError:
                return JSONResponse(status_code=404, content={"error": "AVATAR_NOT_BAKED"})
            except ValueError as err:
                return JSONResponse(status_code=400, content={"error": str(err)})
            except subprocess.CalledProcessError:
                return JSONResponse(status_code=500, content={"error": "TRANSCODE_FAILED"})

            clip_id = uuid.uuid4().hex
            mp4_sha256 = hashlib.sha256(mp4_bytes).hexdigest()
            video_url = _upload_to_r2_if_configured(clip_id, mp4_bytes)

            if video_url is None:
                clips_dir = Path(VOLUME_ROOT) / "clips"
                clips_dir.mkdir(parents=True, exist_ok=True)
                clip_path = clips_dir / f"{clip_id}.mp4"
                clip_path.write_bytes(mp4_bytes)
                dc.cleanup_expired_clips(VOLUME_ROOT, ttl_sec=CLIP_TTL_SEC)
                video_url = f"/api/v1/digital-human/talking-video/clips/{clip_id}.mp4"

            avatar_volume.commit()
            _elapsed_ms = int((time.monotonic() - started) * 1000)

            return {
                "videoUrl": video_url,
                "mimeType": "video/mp4",
                "durationSec": round(duration_sec, 3),
                "sha256": mp4_sha256,
                "provider": "ditto",
                "cacheHit": cache_hit,
                "renderMs": _elapsed_ms,
            }

        return web
