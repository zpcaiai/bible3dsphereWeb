# Ling’er Turn-Based HD Photo Lip-Sync Video (Backend Adapter Guide)

## Status
- **Slice 1 (PR #114)**: Frontend client, URL/response validation, bounded LRU cache, and accessible `<video>` player (`JdtTalkingVideo.js`, `JdtTalkingVideoPlayer.jsx`).
- **Slice 2**: Parallel non-blocking wiring in `JdtChat.jsx` immediately after `/api/tts` returns audio. Video plays muted while TTS `<audio>` plays (zero echo, zero added audio latency) and silently falls back to Ling’er’s photo/3D preview on any unavailable/error/timeout state.
- **Slice 3**: Fail-closed Python backend adapter (`api/talking_video.py`) matching `api/tts.py`. Returns HTTP `503 TALKING_VIDEO_NOT_CONFIGURED` until GPU provider credentials are supplied server-side.

## Required Server Environment Variables
Configure in Vercel Server Environment Variables (for the same-origin `api/v1/digital-human/talking-video/*` Python serverless gateway) and/or on the backend host (`https://stephenzao-biblesphere.hf.space`) — **never** in `VITE_*`:
- `TALKING_VIDEO_PROVIDER`: `custom_gpu` | `fal` | `replicate` | `aliyun`
- `TALKING_VIDEO_ENDPOINT`: HTTPS URL of the Chinese-capable audio-driven lip-sync GPU service (no embedded credentials)
- `TALKING_VIDEO_API_KEY`: Bearer token for the provider (required for hosted APIs)
- `TALKING_VIDEO_AUTH_ME_URL` (optional): HTTPS session-verification endpoint; defaults to `https://stephenzao-biblesphere.hf.space/api/auth/me`

## API Contract (`POST /api/v1/digital-human/talking-video`)
Request: `multipart/form-data` (`audio`, `lang`, `portrait`, `portraitSha256`, `portraitUrl`, `voiceId`, `text`) or JSON metadata (max `6 MB`). Requires a signed-in session (cookie or `Authorization: Bearer`); the owner is derived server-side and never accepted from the request body. Guests receive `401 SIGN_IN_REQUIRED`.

Other literal Vercel filesystem routes: `POST .../avatars/bake` (pre-bake portrait), `DELETE .../avatars/me` (delete the caller’s cached portrait data), `GET .../clips?clip=<32-hex>.mp4` (same-origin clip proxy canonicalized automatically by `api/talking_video.py`).

Timeout: the browser allows 15 s plus ~3x the estimated spoken duration of the reply, capped at 90 s.

Response (`200 OK`):
```json
{
  "videoUrl": "/api/v1/digital-human/talking-video/clip-123.mp4",
  "mimeType": "video/mp4",
  "durationSec": 4.2,
  "sha256": "<optional-64-hex>",
  "provider": "musetalk",
  "cacheHit": false
}
```

## CSP Note (`vercel.json`)
`media-src` currently permits `'self' blob: https://cdn.holiness.uk`.
To avoid widening CSP, the backend should either:
1. Proxy/serve generated clips from same-origin `/api/v1/digital-human/talking-video/<id>`, or
2. Upload generated clips to `https://cdn.holiness.uk`.

## Recommended Chinese Lip-Sync GPU Options
- **Managed API (fastest to ship)**: fal.ai / Replicate / Aliyun Bailian talking-portrait API.
- **Self-hosted GPU**: MuseTalk / Ditto / EchoMimic deployed on HF Spaces GPU, Modal, or RunPod.

## Rollback
Revert the Slice 2/3 PR; `/linger` immediately returns to portrait/3D preview with no backend dependency.
