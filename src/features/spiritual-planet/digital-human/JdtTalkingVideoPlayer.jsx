import { useEffect, useRef } from 'react'

/**
 * Accessible turn-based talking video player for Ling'er's photo lip-sync clip.
 * Always falls back cleanly via `onError` if playback or decoding fails.
 */
export default function JdtTalkingVideoPlayer({
  videoUrl,
  posterUrl,
  status = 'READY',
  lang = 'zh',
  muted = false,
  onEnded,
  onError,
}) {
  const videoRef = useRef(null)
  const english = lang === 'en'

  useEffect(() => {
    const node = videoRef.current
    if (!node || !videoUrl) return undefined
    let cancelled = false
    node.currentTime = 0
    const playPromise = node.play?.()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((error) => {
        if (!cancelled) onError?.(error)
      })
    }
    return () => {
      cancelled = true
      try {
        node.pause?.()
      } catch {
        /* ignore */
      }
    }
  }, [videoUrl, onError])

  if (!videoUrl && status !== 'GENERATING') return null

  return (
    <figure className="jdt-3d-stage" data-talking-video={status}>
      {videoUrl && (
        <div
          className="jdt-3d-canvas"
          style={{ aspectRatio: '1', width: '100%', maxWidth: 320, marginInline: 'auto', overflow: 'hidden', borderRadius: 16 }}
        >
          <video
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
