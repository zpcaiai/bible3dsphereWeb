import { useEffect, useRef } from 'react'

const SYNC_DRIFT_SEC = 0.12

/**
 * Accessible turn-based talking video player for Ling'er's photo lip-sync clip.
 * When `mediaElement` (the active TTS <audio>) is provided, aligns `video.currentTime`
 * to the live audio clock, mirrors play/pause/ended, and bails out if audio already ended.
 * Always falls back cleanly via `onError` if playback or decoding fails.
 */
export default function JdtTalkingVideoPlayer({
  videoUrl,
  posterUrl,
  mediaElement = null,
  status = 'READY',
  lang = 'zh',
  muted = false,
  onFirstFrame,
  onEnded,
  onError,
}) {
  const videoRef = useRef(null)
  const announced = useRef(null)
  const english = lang === 'en'

  useEffect(() => {
    const node = videoRef.current
    if (!node || !videoUrl) return undefined
    let cancelled = false

    const alignTime = () => {
      if (!mediaElement) return
      const target = Number(mediaElement.currentTime)
      if (!Number.isFinite(target) || target < 0) return
      const duration = Number(node.duration)
      const clamped = Number.isFinite(duration) && duration > 0
        ? Math.min(target, Math.max(0, duration - 0.05))
        : target
      if (Math.abs((Number(node.currentTime) || 0) - clamped) > SYNC_DRIFT_SEC) {
        try {
          node.currentTime = clamped
        } catch {
          /* ignore seek before metadata is ready */
        }
      }
    }

    const startPlayback = () => {
      if (cancelled) return
      if (mediaElement?.ended) {
        onEnded?.()
        return
      }
      alignTime()
      if (mediaElement?.paused) {
        try { node.pause?.() } catch { /* ignore */ }
        return
      }
      const playPromise = node.play?.()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((error) => {
          if (!cancelled) onError?.(error)
        })
      }
    }

    const onAudioPlay = () => startPlayback()
    const onAudioPause = () => {
      if (!cancelled) {
        try { node.pause?.() } catch { /* ignore */ }
      }
    }
    const onAudioSeeked = () => alignTime()
    const onAudioEnded = () => {
      if (!cancelled) onEnded?.()
    }
    const onLoadedMetadata = () => startPlayback()
    const announceFrame = () => {
      if (cancelled || !onFirstFrame || mediaElement?.ended || announced.current === node ||
          node.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !node.videoWidth || !node.videoHeight) return
      announced.current = node
      onFirstFrame()
    }

    if (mediaElement?.ended) {
      onEnded?.()
      return undefined
    }

    node.addEventListener?.('loadedmetadata', onLoadedMetadata)
    node.addEventListener('loadeddata', announceFrame)
    node.addEventListener('canplay', announceFrame)
    if (mediaElement) {
      mediaElement.addEventListener?.('play', onAudioPlay)
      mediaElement.addEventListener?.('pause', onAudioPause)
      mediaElement.addEventListener?.('seeked', onAudioSeeked)
      mediaElement.addEventListener?.('ended', onAudioEnded)
    }

    if (!mediaElement) {
      try { node.currentTime = 0 } catch { /* ignore */ }
    }
    startPlayback()
    // Blob URLs may have decoded a frame before this effect subscribed.
    announceFrame()

    return () => {
      cancelled = true
      node.removeEventListener?.('loadedmetadata', onLoadedMetadata)
      node.removeEventListener('loadeddata', announceFrame)
      node.removeEventListener('canplay', announceFrame)
      if (mediaElement) {
        mediaElement.removeEventListener?.('play', onAudioPlay)
        mediaElement.removeEventListener?.('pause', onAudioPause)
        mediaElement.removeEventListener?.('seeked', onAudioSeeked)
        mediaElement.removeEventListener?.('ended', onAudioEnded)
      }
      try {
        node.pause?.()
      } catch {
        /* ignore */
      }
    }
  }, [videoUrl, mediaElement, onFirstFrame, onEnded, onError])

  if (!videoUrl && status !== 'GENERATING') return null

  return (
    <figure className="jdt-3d-stage" data-talking-video={status}>
      {videoUrl && (
        <div
          className="jdt-3d-canvas"
          style={{ aspectRatio: '1', width: '100%', maxWidth: 320, marginInline: 'auto', overflow: 'hidden', borderRadius: 16 }}
        >
          <video
            key={videoUrl}
            ref={videoRef}
            src={videoUrl}
            poster={posterUrl}
            playsInline
            muted={muted}
            preload="auto"
            aria-label={english ? 'Ling’er talking video' : '灵儿说话视频'}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onEnded={() => onEnded?.()}
            onError={(event) => onError?.(event)}
          />
        </div>
      )}
      {status === 'GENERATING' && (
        <p role="status">
          {english ? 'Generating talking video…' : '正在生成口型视频…'}
        </p>
      )}
    </figure>
  )
}
