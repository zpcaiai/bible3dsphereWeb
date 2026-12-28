"""Modal Serverless L4 worker running Ant Group's Ditto talking-head model.

Architecture for a private, signed-in portrait and speech clip:
- One-time per-user avatar registration (`source_info`) baked into a persistent
  Modal Volume under an opaque `(owner_key, portrait_sha256)` path using safe
  JSON + NPZ storage (no pickle deserialization).
- One writer per volume. The same authenticated owner is required for render,
  playback and deletion. Local animation stays available while the GPU is off.

Deploy:
    python3.11 -m pip install modal==1.7.1
    modal token new
    # Configure TALKING_VIDEO_API_KEY and OWNER_HASH_SALT in linger-ditto-secret first.
    modal deploy scripts/talking_video/modal_ditto_app.py
"""

import hashlib
import hmac
import os
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import modal

# The legacy owner scheme cannot identify a tenant safely. Keep its data offline.
VOLUME_NAME = "linger-ditto-private-v2"
VOLUME_ROOT = "/vol"
SECRET_NAME = "linger-ditto-secret"
DITTO_REPO_DIR = "/app/ditto"
DITTO_CHECKPOINT_DIR = f"{DITTO_REPO_DIR}/checkpoints"
DITTO_DATA_ROOT = f"{DITTO_CHECKPOINT_DIR}/ditto_trt_Ampere_Plus"
DITTO_CFG_PKL = f"{DITTO_CHECKPOINT_DIR}/ditto_cfg/v0.4_hubert_cfg_trt.pkl"

SCALEDOWN_WINDOW_SEC = max(2, int(os.environ.get("DITTO_SCALEDOWN_WINDOW", "8")))
# An in-process lock cannot serialize deletes and volume writes across containers.
MAX_CONTAINERS = int(os.environ.get("DITTO_MAX_CONTAINERS", "1"))
if MAX_CONTAINERS != 1:
    raise ValueError("This private volume requires DITTO_MAX_CONTAINERS=1")
CLIP_TTL_SEC = max(300, int(os.environ.get("DITTO_CLIP_TTL_SEC", "3600")))
DAILY_QUOTA_PER_OWNER = max(1, int(os.environ.get("DITTO_DAILY_QUOTA", "60")))

LOCAL_CACHE_HELPER = Path(__file__).resolve().parent / "ditto_cache.py"
LOCAL_INFERENCE_HELPER = Path(__file__).resolve().parent / "ditto_inference.py"
LOCAL_ASSETS_HELPER = Path(__file__).resolve().parent / "ditto_assets.py"
DITTO_REVISION = "c3e47eee2e626500017a0556b470d6d4182f85e8"

app = modal.App("linger-ditto-talking-video")
avatar_volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)


def _download_ditto_checkpoints() -> None:
    """Bake Ditto config + TensorRT Ampere+ weights into the container image."""
    import sys

    from huggingface_hub import snapshot_download

    sys.path.insert(0, "/app")
    from ditto_assets import CHECKPOINTS, MODEL_REVISION, verify_checkpoints

    snapshot_download(
        repo_id="digital-avatar/ditto-talkinghead",
        revision=MODEL_REVISION,
        local_dir=DITTO_CHECKPOINT_DIR,
        allow_patterns=list(CHECKPOINTS),
    )
    verify_checkpoints(Path(DITTO_CHECKPOINT_DIR))


ditto_image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.1.1-cudnn8-runtime-ubuntu22.04@sha256:f4d8e1264366940438f0353da6f289c7bef069d993d111f8106086ccd18c4a30",
        add_python="3.11",
    )
    .apt_install(
        "build-essential",
        "ffmpeg",
        "git",
        "libgl1",
        "libglib2.0-0",
        "libsndfile1",
    )
    .pip_install(
        "torch==2.5.1+cu121",
        "torchvision==0.20.1+cu121",
        "torchaudio==2.5.1+cu121",
        extra_index_url="https://download.pytorch.org/whl/cu121",
    )
    .pip_install(
        "tensorrt==8.6.1", "tensorrt-bindings==8.6.1", "tensorrt-libs==8.6.1",
        extra_index_url="https://pypi.nvidia.com",
    )
    .pip_install(
        "cuda-python==12.6.2.post1",
        "librosa==0.10.2.post1",
        "tqdm==4.67.1",
        "filetype==1.2.0",
        "imageio==2.36.1",
        "imageio-ffmpeg==0.5.1",
        "opencv-python-headless==4.10.0.84",
        "scikit-image==0.25.0",
        "cython==3.0.11",
        "colored",
        "polygraphy",
        "numpy==2.0.1",
        "huggingface_hub",
        "fastapi[standard]",
        "python-multipart",
    )
    .run_commands(
        f"git init {DITTO_REPO_DIR} && cd {DITTO_REPO_DIR} && "
        f"git fetch --depth 1 https://github.com/antgroup/ditto-talkinghead.git {DITTO_REVISION} && "
        f"git checkout --detach {DITTO_REVISION} && "
        'python -c "from core.utils.blend import blend_images_cy; from cuda import cuda, cudart, nvrtc"'
    )
    .add_local_file(str(LOCAL_ASSETS_HELPER), remote_path="/app/ditto_assets.py", copy=True)
    .run_function(_download_ditto_checkpoints)
    # Deployment-time settings are not implicitly present in new containers.
    .env({
        "DITTO_DAILY_QUOTA": str(DAILY_QUOTA_PER_OWNER),
        "DITTO_CLIP_TTL_SEC": str(CLIP_TTL_SEC),
        "DITTO_MAX_CONTAINERS": str(MAX_CONTAINERS),
        "DITTO_SCALEDOWN_WINDOW": str(SCALEDOWN_WINDOW_SEC),
    })
    .add_local_file(str(LOCAL_CACHE_HELPER), remote_path="/app/ditto_cache.py")
    .add_local_file(str(LOCAL_INFERENCE_HELPER), remote_path="/app/ditto_inference.py")
)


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
    if not expected or not (os.environ.get("OWNER_HASH_SALT") or "").strip():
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
        "-an",
        str(dst_mp4),
    ]
    subprocess.run(cmd, check=True, timeout=60)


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

        from ditto_assets import verify_checkpoints

        verify_checkpoints(Path(DITTO_CHECKPOINT_DIR))
        from stream_pipeline_offline import StreamSDK

        self.sdk = StreamSDK(DITTO_CFG_PKL, DITTO_DATA_ROOT)
        self._lock = threading.Lock()

    def _get_or_bake_source_info(
        self,
        owner_key: str,
        portrait_bytes: bytes | None,
        portrait_sha256: str | None,
    ) -> tuple[str, dict[str, Any], bool]:
        import ditto_cache as dc

        if portrait_bytes is not None:
            digest = dc.hash_bytes_sha256(portrait_bytes)
            if portrait_sha256 and dc.normalize_sha256(portrait_sha256) != digest:
                raise ValueError("Portrait digest mismatch")
        else:
            digest = dc.normalize_sha256(portrait_sha256)
        if not digest:
            raise ValueError("portrait_sha256 or portrait image bytes required")

        cached = dc.load_source_info_bundle(VOLUME_ROOT, owner_key, digest)
        if cached is not None:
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
        return digest, source_info, False

    @modal.asgi_app()
    def api(self):
        from fastapi import FastAPI, Header, Request
        from fastapi.responses import JSONResponse, Response
        from starlette.datastructures import UploadFile

        import ditto_cache as dc
        from ditto_inference import render_cached_offline

        web = FastAPI(title="Ling'er Ditto Talking Video Worker")

        @web.get("/health")
        async def health(authorization: str | None = Header(default=None)):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            return {"ok": True, "provider": "ditto-modal-l4"}

        @web.get("/clips/{clip_filename}")
        async def get_clip(
            clip_filename: str,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            if not clip_filename.endswith(".mp4"):
                return JSONResponse(status_code=400, content={"error": "INVALID_CLIP_ID"})
            clip_id = clip_filename[:-4]
            if not dc.is_valid_clip_id(clip_id):
                return JSONResponse(status_code=400, content={"error": "INVALID_CLIP_ID"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=os.environ["OWNER_HASH_SALT"])
            with self._lock:
                avatar_volume.reload()
                data = dc.read_owner_clip(VOLUME_ROOT, owner_key, clip_id, ttl_sec=CLIP_TTL_SEC)
            if data is None:
                return JSONResponse(status_code=404, content={"error": "CLIP_NOT_FOUND"})
            return Response(
                content=data,
                media_type="video/mp4",
                headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
            )

        @web.post("/avatars/me")
        async def open_media_session(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            async for chunk in request.stream():
                if chunk:
                    return JSONResponse(status_code=400, content={"error": "BODY_NOT_ALLOWED"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=os.environ["OWNER_HASH_SALT"])
            with self._lock:
                avatar_volume.reload()
                revision = dc.open_media_revision(VOLUME_ROOT, owner_key)
                avatar_volume.commit()
            return JSONResponse(content={"revision": revision}, headers={"Cache-Control": "private, no-store"})

        @web.post("/avatars/check")
        async def check_media_session(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
            x_linger_media_revision: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            async for chunk in request.stream():
                if chunk:
                    return JSONResponse(status_code=400, content={"error": "BODY_NOT_ALLOWED"})
            if not dc.is_valid_media_revision(x_linger_media_revision):
                return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_REQUIRED"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=os.environ["OWNER_HASH_SALT"])
            with self._lock:
                avatar_volume.reload()
                stored = dc.confirm_media_revision(VOLUME_ROOT, owner_key, x_linger_media_revision)
            if stored is None:
                return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_EXPIRED"})
            return JSONResponse(
                content={"current": True, "revision": stored}, headers={"Cache-Control": "private, no-store"},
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
                avatar_volume.reload()
                deleted = dc.delete_owner_media(VOLUME_ROOT, owner_key)
                # A previous commit may have failed after local removal.
                avatar_volume.commit()
            return {"ok": True, "deleted": deleted}

        @web.post("/bake")
        async def bake_avatar(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
            x_linger_media_revision: str | None = Header(default=None),
        ):
            if not _verify_bearer(authorization):
                return JSONResponse(status_code=401, content={"error": "UNAUTHORIZED"})
            raw_owner = _trusted_owner(x_linger_owner)
            if raw_owner is None:
                return JSONResponse(status_code=401, content={"error": "OWNER_REQUIRED"})
            salt = os.environ.get("OWNER_HASH_SALT", "")
            async with request.form(max_files=1) as form:
                portrait_upload = form.get("portrait")
                if not isinstance(portrait_upload, UploadFile):
                    return JSONResponse(status_code=400, content={"error": "MISSING_OWNER_OR_PORTRAIT"})
                portrait_bytes = await portrait_upload.read(dc.MAX_PORTRAIT_BYTES + 1)
            if not portrait_bytes or len(portrait_bytes) > dc.MAX_PORTRAIT_BYTES:
                return JSONResponse(status_code=413, content={"error": "INVALID_PORTRAIT_SIZE"})
            if not x_linger_media_revision:
                return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_REQUIRED"})
            owner_key = dc.derive_owner_hash(raw_owner, salt=salt)
            try:
                with self._lock:
                    avatar_volume.reload()
                    if not dc.current_media_revision(VOLUME_ROOT, owner_key, x_linger_media_revision):
                        return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_EXPIRED"})
                    digest, _info, cache_hit = self._get_or_bake_source_info(
                        owner_key, portrait_bytes, None
                    )
            except ValueError as err:
                return JSONResponse(status_code=400, content={"error": str(err)})
            return {
                "ok": True,
                "portraitSha256": digest,
                "cacheHit": cache_hit,
            }

        @web.post("/render")
        async def render(
            request: Request,
            authorization: str | None = Header(default=None),
            x_linger_owner: str | None = Header(default=None),
            x_linger_media_revision: str | None = Header(default=None),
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
            portrait_sha256: str | None = None

            if "multipart/form-data" in content_type:
                async with request.form(max_files=2) as form:
                    audio_part = form.get("audio")
                    if isinstance(audio_part, UploadFile):
                        audio_bytes = await audio_part.read(dc.MAX_AUDIO_BYTES + 1)
                    portrait_part = form.get("portrait")
                    if isinstance(portrait_part, UploadFile):
                        portrait_bytes = await portrait_part.read(dc.MAX_PORTRAIT_BYTES + 1)
                    portrait_sha256 = str(form.get("portraitSha256") or "").strip() or None
            else:
                return JSONResponse(status_code=400, content={"error": "MULTIPART_AUDIO_REQUIRED"})

            if not audio_bytes or len(audio_bytes) > dc.MAX_AUDIO_BYTES:
                return JSONResponse(status_code=413 if audio_bytes else 400, content={"error": "INVALID_AUDIO_SIZE"})

            audio_ext = dc.sniff_audio_extension(audio_bytes)
            if not audio_ext:
                return JSONResponse(status_code=415, content={"error": "UNSUPPORTED_AUDIO_FORMAT"})

            if portrait_bytes is not None and len(portrait_bytes) > dc.MAX_PORTRAIT_BYTES:
                return JSONResponse(status_code=413, content={"error": "INVALID_PORTRAIT_SIZE"})
            if not portrait_bytes and not dc.normalize_sha256(portrait_sha256):
                return JSONResponse(status_code=400, content={"error": "PORTRAIT_REQUIRED"})
            if not x_linger_media_revision:
                return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_REQUIRED"})
            owner_key = dc.derive_owner_hash(trusted_owner, salt=salt)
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
                        avatar_volume.reload()
                        # A DELETE may have completed while this upload was in transit or transcoding.
                        if not dc.current_media_revision(VOLUME_ROOT, owner_key, x_linger_media_revision):
                            return JSONResponse(status_code=409, content={"error": "MEDIA_REVISION_EXPIRED"})
                        allowed, used_today = dc.check_and_record_turn_quota(
                            VOLUME_ROOT, owner_key, daily_limit=DAILY_QUOTA_PER_OWNER
                        )
                        if not allowed:
                            return JSONResponse(
                                status_code=429,
                                content={"error": "DAILY_QUOTA_REACHED", "usedToday": used_today},
                            )
                        avatar_volume.commit()
                        _digest, source_info, cache_hit = self._get_or_bake_source_info(
                            owner_key, portrait_bytes, portrait_sha256
                        )
                        render_cached_offline(self.sdk, source_info, wav_audio, raw_mp4)
                        _finalize_mp4_for_web(raw_mp4, final_mp4)
                        if final_mp4.stat().st_size > dc.MAX_CLIP_BYTES:
                            return JSONResponse(status_code=413, content={"error": "VIDEO_TOO_LARGE"})
                        mp4_bytes = final_mp4.read_bytes()
                        clip_id = uuid.uuid4().hex
                        dc.save_owner_clip(VOLUME_ROOT, owner_key, clip_id, mp4_bytes)
                        dc.cleanup_expired_clips(VOLUME_ROOT, ttl_sec=CLIP_TTL_SEC)
                        avatar_volume.commit()
            except FileNotFoundError:
                return JSONResponse(status_code=404, content={"error": "AVATAR_NOT_BAKED"})
            except ValueError as err:
                return JSONResponse(status_code=400, content={"error": str(err)})
            except subprocess.CalledProcessError:
                return JSONResponse(status_code=500, content={"error": "TRANSCODE_FAILED"})

            mp4_sha256 = hashlib.sha256(mp4_bytes).hexdigest()
            video_url = f"/api/v1/digital-human/talking-video/clips/{clip_id}.mp4"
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
