import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE, bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { JDT_PORTRAIT_URL } from './jdtPortrait'
import {
  createTalkingVideoCache,
  deleteMyTalkingVideoData,
  loadPortraitAsset,
  requestTalkingVideo,
  talkingVideoTimeoutMs,
} from './JdtTalkingVideo'

/**
 * Manages turn-based HD photo lip-sync video generation, sessionStorage/in-memory caching,
 * fail-closed circuit-breaking when the backend is unconfigured or unauthenticated, and
 * user-initiated portrait cache deletion (`DELETE .../avatars/me`).
 */
export function useJdtTalkingVideo({
  signedIn = false,
  user = null,
  lang = 'zh',
  lipEnabled = false,
  portraitUrl = JDT_PORTRAIT_URL,
} = {}) {
  const [talkingVideo, setTalkingVideo] = useState(null)
  const [talkingVideoDeleteState, setTalkingVideoDeleteState] = useState('')
  const talkingVideoCacheRef = useRef(null)
  const portraitAssetRef = useRef(null)
  // 'unknown' until the backend answers; 'available' after a real clip; 'off' once it says it cannot
  // serve this session (unconfigured, signed out) so we stop sending requests that will only fail.
  const talkingVideoServiceRef = useRef('unknown')

  if (!talkingVideoCacheRef.current) {
    let sessionStore = null
    try { sessionStore = globalThis.sessionStorage || null } catch { sessionStore = null }
    talkingVideoCacheRef.current = createTalkingVideoCache({ maxEntries: 16, storage: sessionStore })
  }

  useEffect(() => () => {
    talkingVideoCacheRef.current?.revokeBlobs()
  }, [])

  const clearTalkingVideo = useCallback(() => {
    setTalkingVideo(null)
  }, [])

  const cacheScope = user?.id || user?.email || ''

  const launchTurnTalkingVideo = useCallback(({
    audioBlob = null,
    text,
    langCode,
    voiceName = '',
    signal,
    mediaElement,
    isCurrent = () => true,
  }) => {
    if (!signedIn || talkingVideoServiceRef.current === 'off' || lipEnabled) return
    void (async () => {
      if (talkingVideoServiceRef.current === 'available') {
        setTalkingVideo({ url: null, status: 'GENERATING', mediaElement })
      }
      if (!portraitAssetRef.current || portraitAssetRef.current.url !== portraitUrl) {
        const loaded = await loadPortraitAsset(portraitUrl, { signal }).catch(() => null)
        portraitAssetRef.current = loaded ? { url: portraitUrl, ...loaded } : null
      }
      if (!isCurrent() || signal?.aborted) return
      const asset = portraitAssetRef.current
      const video = await requestTalkingVideo({
        audioBlob,
        portraitBlob: asset?.blob || null,
        portraitSha256: asset?.sha256 || '',
        cacheScope,
        headers: bearerHeaders(getToken()),
        text,
        lang: langCode,
        portraitUrl,
        voiceId: voiceName,
        signal,
        timeoutMs: talkingVideoTimeoutMs(text),
        endpoint: `${API_BASE}/v1/digital-human/talking-video`,
        cache: talkingVideoCacheRef.current,
      })
      if (video?.reason === 'UNAVAILABLE' || video?.reason === 'SIGN_IN_REQUIRED') {
        talkingVideoServiceRef.current = 'off'
      }
      if (video?.ok) talkingVideoServiceRef.current = 'available'
      if (!isCurrent()) return
      if (!video?.ok || signal?.aborted || mediaElement?.ended) {
        setTalkingVideo((current) => (current?.mediaElement === mediaElement && !current.url ? null : current))
        return
      }
      setTalkingVideo({ url: video.videoUrl, status: 'READY', mediaElement })
    })().catch(() => {
      setTalkingVideo((current) => (current?.mediaElement === mediaElement && !current.url ? null : current))
    })
  }, [signedIn, lipEnabled, portraitUrl, cacheScope])

  const deleteTalkingVideoData = useCallback(async () => {
    const ok = globalThis.confirm?.(lang === 'en'
      ? 'Delete the talking-video portrait data stored for your account? Future replies may need to rebuild it.'
      : '删除为你账号保存的口型视频肖像数据？之后的回复可能需要重新生成。')
    if (!ok) return
    setTalkingVideoDeleteState('DELETING')
    const result = await deleteMyTalkingVideoData({
      endpoint: `${API_BASE}/v1/digital-human/talking-video`,
      headers: bearerHeaders(getToken()),
    })
    talkingVideoCacheRef.current?.clear()
    portraitAssetRef.current = null
    setTalkingVideo(null)
    setTalkingVideoDeleteState(result.ok ? 'DELETED' : (result.reason === 'UNAVAILABLE' ? 'NONE' : 'ERROR'))
  }, [lang])

  return {
    talkingVideo,
    talkingVideoDeleteState,
    clearTalkingVideo,
    launchTurnTalkingVideo,
    deleteTalkingVideoData,
  }
}
