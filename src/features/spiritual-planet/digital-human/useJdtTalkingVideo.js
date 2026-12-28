import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { JDT_PORTRAIT_URL } from './jdtPortrait'
import {
  TALKING_VIDEO_CONSENT,
  createTalkingVideoCache,
  deleteMyTalkingVideoData,
  loadPortraitAsset,
  prepareTalkingVideoGrant,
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
  const selectedGrant = useRef(undefined)
  const activation = useRef(null)
  const onExpired = useRef(onMediaExpired)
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

  useLayoutEffect(() => { onExpired.current = onMediaExpired }, [onMediaExpired])

  useLayoutEffect(() => {
    // A change of account or portrait while enabled is not a new opt-in.
    if (!enabled) selectedGrant.current = undefined
    else if (selectedGrant.current === undefined) selectedGrant.current = grant
    const allowed = grant && grant === selectedGrant.current && !deletion.current
    currentGrant.current = allowed ? grant : null
    talkingVideoServiceRef.current = 'unknown'
    setTalkingVideo(null)
    const controller = new AbortController()
    if (allowed) {
      setTalkingVideoDeleteState('')
      // Issue this page's revision at selection time. Do not renew it when a
      // different page has deleted the data before this page's first turn.
      const timeout = setTimeout(() => controller.abort(), 15000)
      const ready = prepareTalkingVideoGrant({
        mediaGrant: grant,
        headers: bearerHeaders(getToken(), { 'X-Linger-Video-Consent': TALKING_VIDEO_CONSENT }),
        signal: controller.signal,
      }).then((result) => {
        clearTimeout(timeout)
        if (currentGrant.current !== grant || activation.current?.controller !== controller) return false
        if (result.ok && !controller.signal.aborted) return true
        talkingVideoServiceRef.current = 'off'
        setTalkingVideoDeleteState(result.reason === 'EXPIRED' ? 'EXPIRED' : 'GRANT_FAILED')
        onExpired.current?.()
        return false
      })
      activation.current = { controller, ready }
    }
    return () => {
      currentGrant.current = null
      activation.current = null
      controller.abort()
      releaseActive()
      portraitAssetRef.current = null
      talkingVideoCacheRef.current.revokeBlobs()
    }
  }, [enabled, grant, releaseActive])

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
    // Bound everything through the first decoded frame, including player loading. A
    // slow provider may ignore abort, so release the audio caller independently.
    const waitMs = Math.min(talkingVideoTimeoutMs(text), 30000)
    const deadline = setTimeout(cancel, waitMs)
    const cancelled = new Promise((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const prepared = (async () => {
      if (!await activation.current?.ready || !live()) return cancel()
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
      // A downloaded blob can still be waiting on a lazy chunk or the decoder.
      // Keep skip, stop and the original deadline alive until this exact player
      // has a frame. A stale callback must never release another turn's audio.
      return new Promise((resolve) => {
        const onFirstFrame = () => {
          if (!live()) return cancel()
          controller.signal.removeEventListener('abort', resolve)
          setTalkingVideo((current) => current?.onFirstFrame === onFirstFrame
            ? { ...current, status: 'READY' } : current)
          resolve()
        }
        controller.signal.addEventListener('abort', resolve, { once: true })
        setTalkingVideo({ url: video.videoUrl, status: 'DECODING', mediaElement, onFirstFrame })
      })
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
    activation.current?.controller.abort()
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
    talkingVideo: talkingVideo?.url ? talkingVideo : null,
    preparingTalkingVideo: talkingVideo?.status === 'GENERATING' || talkingVideo?.status === 'DECODING',
    talkingVideoDeleteState,
    clearTalkingVideo,
    invalidateTalkingVideo,
    launchTurnTalkingVideo,
    deleteTalkingVideoData,
  }
}
