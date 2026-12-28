import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { JDT_PORTRAIT_URL } from './jdtPortrait'
import {
  TALKING_VIDEO_CONSENT,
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
  enabled = false,
  onDeleteConfirmed,
  onMediaExpired,
  user = null,
  lang = 'zh',
  lipEnabled = false,
  portraitUrl = JDT_PORTRAIT_URL,
} = {}) {
  const [talkingVideo, setTalkingVideo] = useState(null)
  const [talkingVideoDeleteState, setTalkingVideoDeleteState] = useState('')
  const talkingVideoCacheRef = useRef(null)
  const portraitAssetRef = useRef(null)
  const active = useRef(null)
  const deletion = useRef(null)
  const currentGrant = useRef(null)
  const owner = user?.id || user?.email
  const cacheScope = signedIn && owner ? JSON.stringify([user?.tenantId ?? user?.tenant_id ?? '', owner]) : ''
  // A re-enabled permission must not revive callbacks captured by a previous turn.
  const grant = useMemo(() => enabled === true && !lipEnabled && cacheScope ? { cacheScope, portraitUrl } : null,
    [enabled, lipEnabled, cacheScope, portraitUrl])
  // 'unknown' until the backend answers; 'available' after a real clip; 'off' once it says it cannot
  // serve this session (unconfigured, signed out) so we stop sending requests that will only fail.
  const talkingVideoServiceRef = useRef('unknown')

  if (!talkingVideoCacheRef.current) {
    let sessionStore = null
    try { sessionStore = globalThis.sessionStorage || null } catch { sessionStore = null }
    talkingVideoCacheRef.current = createTalkingVideoCache({ maxEntries: 16, storage: sessionStore })
  }

  const releaseActive = useCallback(() => {
    const turn = active.current
    active.current = null
    if (!turn) return
    turn.detach()
    turn.controller.abort()
    if (turn.objectUrl) URL.revokeObjectURL(turn.objectUrl)
  }, [])

  const clearTalkingVideo = useCallback(() => {
    releaseActive()
    setTalkingVideo(null)
  }, [releaseActive])

  const invalidateTalkingVideo = useCallback(() => {
    if (active.current?.cacheKey) talkingVideoCacheRef.current.delete(active.current.cacheKey)
    clearTalkingVideo()
  }, [clearTalkingVideo])

  useLayoutEffect(() => {
    currentGrant.current = grant
    talkingVideoServiceRef.current = 'unknown'
    if (grant && !deletion.current) setTalkingVideoDeleteState('')
    setTalkingVideo(null)
    return () => {
      currentGrant.current = null
      releaseActive()
      portraitAssetRef.current = null
      talkingVideoCacheRef.current.revokeBlobs()
    }
  }, [grant, releaseActive])

  useLayoutEffect(() => {
    setTalkingVideoDeleteState('')
    if (!cacheScope) talkingVideoCacheRef.current.clear()
    return () => {
      deletion.current?.abort()
      deletion.current = null
    }
  }, [cacheScope])

  const launchTurnTalkingVideo = useCallback(({
    audioBlob = null,
    text,
    langCode,
    voiceName = '',
    signal,
    mediaElement,
    isCurrent = () => true,
  }) => {
    if (!grant || currentGrant.current !== grant || deletion.current || talkingVideoServiceRef.current === 'off' ||
        !audioBlob?.size || signal?.aborted || mediaElement?.ended || !isCurrent()) return
    clearTalkingVideo()
    const controller = new AbortController()
    const turn = { controller, detach: () => signal?.removeEventListener('abort', cancel) }
    const cancel = () => {
      if (active.current === turn) clearTalkingVideo()
    }
    active.current = turn
    signal?.addEventListener('abort', cancel, { once: true })
    const live = () => active.current === turn && currentGrant.current === grant &&
      !controller.signal.aborted && !mediaElement?.ended && isCurrent()
    setTalkingVideo({ status: 'GENERATING' })
    // Bound the entire wait, including the portrait and private clip download. A
    // slow provider may ignore abort, so release the audio caller independently.
    const waitMs = Math.min(talkingVideoTimeoutMs(text), 30000)
    const deadline = setTimeout(cancel, waitMs)
    const cancelled = new Promise((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const prepared = (async () => {
      if (!portraitAssetRef.current || portraitAssetRef.current.url !== portraitUrl) {
        const loaded = await loadPortraitAsset(portraitUrl, { signal: controller.signal })
        if (!live() || !loaded) return cancel()
        portraitAssetRef.current = { url: portraitUrl, ...loaded }
      }
      if (!live()) return cancel()
      const asset = portraitAssetRef.current
      const video = await requestTalkingVideo({
        audioBlob,
        portraitBlob: asset?.blob || null,
        portraitSha256: asset?.sha256 || '',
        cacheScope,
        mediaGrant: grant,
        headers: bearerHeaders(getToken(), { 'X-Linger-Video-Consent': TALKING_VIDEO_CONSENT }),
        text,
        lang: langCode,
        portraitUrl,
        voiceId: voiceName,
        signal: controller.signal,
        timeoutMs: waitMs,
        cache: talkingVideoCacheRef.current,
      })
      if (!live()) {
        if (video.revoke) URL.revokeObjectURL(video.videoUrl)
        return cancel()
      }
      if ((video.reason === 'UNAVAILABLE' && video.status !== 404) ||
          video.reason === 'SIGN_IN_REQUIRED' || video.reason === 'EXPIRED') {
        talkingVideoServiceRef.current = 'off'
      }
      if (video.reason === 'EXPIRED') {
        portraitAssetRef.current = null
        talkingVideoCacheRef.current.clear()
        setTalkingVideoDeleteState('EXPIRED')
        onMediaExpired?.()
      }
      if (!video.ok) return cancel()
      talkingVideoServiceRef.current = 'available'
      turn.cacheKey = video.cacheKey
      if (video.revoke) turn.objectUrl = video.videoUrl
      setTalkingVideo({ url: video.videoUrl, status: 'READY', mediaElement })
    })().catch(cancel)
    return Promise.race([prepared, cancelled]).finally(() => clearTimeout(deadline))
  }, [grant, portraitUrl, cacheScope, clearTalkingVideo, onMediaExpired])

  const deleteTalkingVideoData = useCallback(async () => {
    if (!cacheScope || deletion.current) return
    const ok = globalThis.confirm?.(lang === 'en'
      ? 'Turn off photo video and delete the portraits and clips stored for your account?'
      : '关闭口型视频，并删除为你账号保存的头像和口型视频？')
    if (!ok) return
    const controller = new AbortController()
    deletion.current = controller
    currentGrant.current = null
    clearTalkingVideo()
    setTalkingVideoDeleteState('DELETING')
    talkingVideoCacheRef.current?.clear()
    portraitAssetRef.current = null
    onDeleteConfirmed?.()
    const timeout = setTimeout(() => controller.abort(), 30000)
    try {
      const result = await deleteMyTalkingVideoData({
        headers: bearerHeaders(getToken()),
        signal: controller.signal,
      })
      if (deletion.current !== controller) return
      if (result.ok) setTalkingVideoDeleteState(result.empty ? 'EMPTY' : 'DELETED')
      else setTalkingVideoDeleteState(result.reason === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'ERROR')
    } finally {
      clearTimeout(timeout)
      if (deletion.current === controller) deletion.current = null
    }
  }, [cacheScope, clearTalkingVideo, lang, onDeleteConfirmed])

  return {
    talkingVideo: talkingVideo?.status === 'READY' ? talkingVideo : null,
    preparingTalkingVideo: talkingVideo?.status === 'GENERATING',
    talkingVideoDeleteState,
    clearTalkingVideo,
    invalidateTalkingVideo,
    launchTurnTalkingVideo,
    deleteTalkingVideoData,
  }
}
