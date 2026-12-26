# Ling’er Talking Video — Modal Serverless L4 + Ditto Deployment Guide

Target scale: **~500 registered users**, each with their own static Ling’er portrait photo.

## Architecture

- **Frontend (`holiness.uk`)**: Already wired in `JdtChat.jsx` (`JdtTalkingVideo.js`, `JdtTalkingVideoPlayer.jsx`). Calls `POST /api/v1/digital-human/talking-video` in parallel after `/api/tts` returns audio; silently falls back to browser-side `HeadAudio` (`$0`) on unavailable/timeout/429/error.
- **Backend adapter (`api/talking_video.py` + literal Vercel entrypoints `api/v1/digital-human/talking-video/{index.py,avatars/bake.py,avatars/me.py,clips/index.py}`)**:
  - `POST /api/v1/digital-human/talking-video` forwards `multipart/form-data` to `TALKING_VIDEO_ENDPOINT` with `Authorization: Bearer <TALKING_VIDEO_API_KEY>`.
  - `GET /api/v1/digital-human/talking-video/clips?clip=<32-hex>.mp4` (canonicalized automatically from worker `/clips/<32-hex>.mp4` responses) proxies generated MP4 clips back on the **same origin** via a literal Vercel filesystem route so `vercel.json` CSP (`media-src 'self' blob: https://cdn.holiness.uk`) and pinned `rewrites` require **zero** modification.
  - Passes HTTP `429` (`DAILY_QUOTA_REACHED`) through cleanly so quota limits degrade softly without fake errors.
- **GPU Worker (`scripts/talking_video/modal_ditto_app.py`)**:
  - Model: **Ant Group `ditto-talkinghead`** (`ditto_trt_Ampere_Plus` + `v0.4_hubert_cfg_trt.pkl`) on **NVIDIA L4**.
  - Per-user pre-baked `source_info` stored in Modal Volume `linger-ditto-avatars` via `scripts/talking_video/ditto_cache.py` (`manifest.json` + `tensors.npz`, **no `pickle.load`**).
  - Opaque owner key: `u_<sha256(salt + owner)[:24]>`, where `owner` comes only from the `X-Linger-Owner` header set by the authenticated gateway proxy (`api/talking_video.py` verifies the session via `TALKING_VIDEO_AUTH_ME_URL`). Browser-supplied `ownerId` form fields are ignored. `DELETE /avatars/me` wipes all cached data for the calling user.
  - Audio normalization: magic-byte sniffing handles `edge-tts` MP3 even when uploaded as `reply.wav`, transcoding to 16 kHz mono PCM WAV via `ffmpeg`.
  - Video delivery: H.264 `yuv420p` + `+faststart` MP4 (Safari/iOS/Chrome ready). Uploads to Cloudflare R2 (`cdn.holiness.uk`) if `R2_*` vars are configured, otherwise stores TTL-bounded clips (`DITTO_CLIP_TTL_SEC`, default `3600s`) in Modal Volume.

## Cost Controls (Critical for ~500 Users)

- `DITTO_SCALEDOWN_WINDOW=8` (default `8s`, NOT Modal’s expensive `60s` default).
- `enable_memory_snapshot=True` + `experimental_options={"enable_gpu_snapshot": True}` for fast cold resume.
- `DITTO_MAX_CONTAINERS=4` hard ceiling against traffic spikes.
- `DITTO_DAILY_QUOTA=60` per-owner UTC-day soft cap (returns `429`, frontend stays on `HeadAudio`).
- Configure a hard **monthly budget alert** in the Modal Dashboard.

## Deployment Steps (Run on Your Machine with a Modal Account)

1. Install & authenticate Modal:
   ```bash
   pip install modal
   modal token new
   ```
2. Create the server-side secret (never commit or expose in `VITE_*`):
   ```bash
   API_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
   SALT="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
   modal secret create linger-ditto-secret \
     TALKING_VIDEO_API_KEY="$API_KEY" \
     OWNER_HASH_SALT="$SALT"
   ```
   *(Optional: add `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BASE_URL=https://cdn.holiness.uk` to serve clips directly from CDN instead of proxying through `api/talking_video.py`.)*
3. Deploy the GPU worker:
   ```bash
   modal deploy scripts/talking_video/modal_ditto_app.py
   ```
   Note the printed ASGI URL, e.g. `https://<workspace>--linger-ditto-talking-video-dittoservice-api.modal.run`.
4. Pre-bake the default Ling’er portrait once (`JDT_PORTRAIT_URL` is a relative path `/assets/digital-human/xiaodi/linger.webp`):
   ```bash
   curl -X POST "https://<modal-url>/bake" \
     -H "Authorization: Bearer $API_KEY" \
     -H "X-Linger-Owner: default" \
     -F "portrait=@public/assets/digital-human/xiaodi/linger.webp"
   ```
   For each user’s custom portrait, the gateway calls `POST /bake` once upon upload/update (owner from the verified session via `X-Linger-Owner`) with the image file, and `DELETE /avatars/me` on portrait replacement, account deletion, or when the user presses “删除我的口型视频数据” on `/linger`.
5. Configure the backend host (`stephenzao-biblesphere.hf.space` secrets):
   ```env
   TALKING_VIDEO_PROVIDER=custom_gpu
   TALKING_VIDEO_ENDPOINT=https://<modal-url>/render
   TALKING_VIDEO_API_KEY=<same API_KEY>
   ```
6. Verify health & TensorRT engine compatibility on L4:
   ```bash
   curl "https://<modal-url>/health"
   ```
   *Note:* `ditto_trt_Ampere_Plus` targets Ampere/Ada (including L4). If TensorRT prints a version/arch deserialization error on first run, build engines for the L4 image using upstream Ditto’s `scripts/cvt_onnx_to_trt.py --onnx_dir ./checkpoints/ditto_onnx --trt_dir ./checkpoints/ditto_trt_custom`.

## Privacy & Data Minimization

- Raw user IDs, portrait URLs, reply text, and confessions are **never** stored in the volume cache or logged.
- Per-user cached tensors are keyed by `(owner_key, portrait_sha256)` and integrity-verified with SHA-256 on every load.
- Deletion calls `DELETE /avatars/me` through the gateway (signed-in session required; the worker is bearer-authenticated and trusts only the gateway’s `X-Linger-Owner`).
- Guests are not served: the gateway returns `401 SIGN_IN_REQUIRED` without a verified session.

## Rollback

- Remove `TALKING_VIDEO_ENDPOINT` on the backend host (returns `503 TALKING_VIDEO_NOT_CONFIGURED`; `/linger` immediately falls back to `HeadAudio` / 3D preview).
- Optionally stop Modal billing/endpoints with `modal app stop linger-ditto-talking-video`.

## Current Verification Status

- Locally verified: `tests/test_ditto_cache.py` (6/6 with numpy 1.24.0), `tests/test_talking_video_api.py`, and Python syntax compilation.
- **Not executed locally**: `modal deploy` and live L4 GPU inference (no `modal` CLI / account token on this machine).
