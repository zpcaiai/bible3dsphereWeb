import { webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TALKING_VIDEO_STORAGE_KEY,
  MAX_TALKING_VIDEO_TIMEOUT_MS,
  MIN_TALKING_VIDEO_TIMEOUT_MS,
  createSyntheticMediaClock,
  createTalkingVideoCache,
  deleteMyTalkingVideoData,
  estimateSpeechSeconds,
  isValidVideoUrl,
  prepareTalkingVideoGrant,
  requestTalkingVideo,
  talkingVideoCacheKey,
  talkingVideoTimeoutMs,
  validateTalkingVideoResponse,
} from '../digital-human/JdtTalkingVideo'

describe('JdtTalkingVideo', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('validates allowed and disallowed video URLs strictly', () => {
    expect(isValidVideoUrl('/api/v1/digital-human/talking-video/abc.mp4')).toBe(true)
    expect(isValidVideoUrl('https://cdn.example.com/linger/clip.mp4')).toBe(true)
    expect(isValidVideoUrl('blob:https://holiness.uk/1234-5678')).toBe(true)

    expect(isValidVideoUrl('http://insecure.example.com/clip.mp4')).toBe(false)
    expect(isValidVideoUrl('//cdn.example.com/clip.mp4')).toBe(false)
    expect(isValidVideoUrl('/\\cdn.example.com/clip.mp4')).toBe(false)
    expect(isValidVideoUrl('javascript:alert(1)')).toBe(false)
    expect(isValidVideoUrl('data:video/mp4;base64,AAAA')).toBe(false)
    expect(isValidVideoUrl('https://user:pass@cdn.example.com/clip.mp4')).toBe(false)
    expect(isValidVideoUrl('')).toBe(false)
    expect(isValidVideoUrl(null)).toBe(false)
  })

  it('validates talking-video response payloads', () => {
    const valid = validateTalkingVideoResponse({
      videoUrl: 'https://cdn.example.com/linger.mp4',
      mimeType: 'video/mp4',
      durationSec: 4.2,
      sha256: 'a'.repeat(64),
      provider: 'musetalk',
      cacheHit: false,
    })
    expect(valid).toEqual({
      ok: true,
      videoUrl: 'https://cdn.example.com/linger.mp4',
      mimeType: 'video/mp4',
      durationSec: 4.2,
      sha256: 'a'.repeat(64),
      provider: 'musetalk',
      cacheHit: false,
    })

    expect(validateTalkingVideoResponse({ videoUrl: 'http://bad.example.com/a.mp4' }).ok).toBe(false)
    expect(validateTalkingVideoResponse({ videoUrl: 'https://cdn.example.com/a.mp4', mimeType: 'text/html' }).ok).toBe(false)
    expect(validateTalkingVideoResponse({ videoUrl: 'https://cdn.example.com/a.mp4', durationSec: 999 }).ok).toBe(false)
    expect(validateTalkingVideoResponse(null).ok).toBe(false)
  })

  it('produces deterministic cache keys without storing raw reply text and isolates owners/portraits', () => {
    const k1 = talkingVideoCacheKey({ text: '你好   灵儿', voiceId: 'v1', lang: 'ZH', portraitUrl: '/linger.webp', ownerId: 'u1', portraitSha256: 'a'.repeat(64) })
    const k2 = talkingVideoCacheKey({ text: '你好 灵儿', voiceId: 'v1', lang: 'zh', portraitUrl: '/linger.webp', ownerId: 'u1', portraitSha256: 'a'.repeat(64) })
    const k3 = talkingVideoCacheKey({ text: '另一句话', voiceId: 'v1', lang: 'zh', portraitUrl: '/linger.webp', ownerId: 'u1', portraitSha256: 'a'.repeat(64) })
    const kOtherOwner = talkingVideoCacheKey({ text: '你好 灵儿', voiceId: 'v1', lang: 'zh', portraitUrl: '/linger.webp', ownerId: 'u2', portraitSha256: 'a'.repeat(64) })
    const kOtherPortrait = talkingVideoCacheKey({ text: '你好 灵儿', voiceId: 'v1', lang: 'zh', portraitUrl: '/linger.webp', ownerId: 'u1', portraitSha256: 'b'.repeat(64) })
    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
    expect(k1).not.toBe(kOtherOwner)
    expect(k1).not.toBe(kOtherPortrait)
    expect(k1).not.toContain('你好')
  })

  it('never sends a browser-chosen owner id; sends session auth, portrait hash and blob instead', async () => {
    let capturedInit = null
    const fetchImpl = vi.fn(async (_url, init) => {
      capturedInit = init
      return {
        ok: true,
        status: 200,
        json: async () => ({ videoUrl: '/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4', mimeType: 'video/mp4' }),
      }
    })
    const audioBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' })
    const portraitBlob = new Blob([new Uint8Array([4, 5, 6])], { type: 'image/webp' })
    const sha = 'c'.repeat(64)
    const result = await requestTalkingVideo({
      audioBlob,
      portraitBlob,
      portraitSha256: sha,
      cacheScope: 'user-42',
      headers: { Authorization: 'Bearer session-token' },
      text: '平安',
      lang: 'zh',
      portraitUrl: '/linger.webp',
      fetchImpl,
    })
    expect(result.ok).toBe(true)
    const body = capturedInit.body
    expect(body).toBeInstanceOf(FormData)
    expect(body.get('ownerId')).toBeNull()
    expect(body.get('userId')).toBeNull()
    expect(body.get('portraitSha256')).toBe(sha)
    expect(body.get('portrait')).toBeTruthy()
    expect(body.get('audio')).toBeTruthy()
    expect([...body.keys()].sort()).toEqual(['audio', 'lang', 'portrait', 'portraitSha256'])
    expect(capturedInit.headers).toEqual({ Authorization: 'Bearer session-token' })
    expect(capturedInit.credentials).toBe('same-origin')

    // Cross-realm Blob-like objects (e.g. Node 20 undici Response.blob() under jsdom FormData) are normalized cleanly.
    const crossRealmAudio = {
      size: 3,
      type: 'audio/wav',
      arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer,
    }
    const crossRealmPortrait = {
      size: 2,
      type: 'image/webp',
      arrayBuffer: async () => new Uint8Array([4, 5]).buffer,
    }
    const crossResult = await requestTalkingVideo({
      audioBlob: crossRealmAudio,
      portraitBlob: crossRealmPortrait,
      text: '跨上下文测试',
      fetchImpl,
    })
    expect(crossResult.ok).toBe(true)
    expect(capturedInit.body.get('audio')).toBeInstanceOf(Blob)
    expect(capturedInit.body.get('portrait')).toBeInstanceOf(Blob)
  })

  it('maps 401/403 to SIGN_IN_REQUIRED and 429 to QUOTA', async () => {
    for (const [status, reason] of [[401, 'SIGN_IN_REQUIRED'], [403, 'SIGN_IN_REQUIRED'], [429, 'QUOTA']]) {
      const fetchImpl = vi.fn(async () => ({ ok: false, status }))
      expect(await requestTalkingVideo({ text: '测试', fetchImpl })).toEqual({ ok: false, reason, status })
    }
  })

  it('scales the generation timeout with reply length within 15-90 s', () => {
    expect(estimateSpeechSeconds('')).toBe(0)
    expect(estimateSpeechSeconds('平安喜乐')).toBeCloseTo(4 / 4.5, 5)
    expect(estimateSpeechSeconds('peace be with you')).toBeCloseTo(4 / 2.5, 5)
    expect(talkingVideoTimeoutMs('')).toBe(MIN_TALKING_VIDEO_TIMEOUT_MS)
    // 45 CJK chars ~ 10 s of speech -> 15 s + 30 s
    expect(talkingVideoTimeoutMs('灵'.repeat(45))).toBe(45000)
    expect(talkingVideoTimeoutMs('灵'.repeat(2000))).toBe(MAX_TALKING_VIDEO_TIMEOUT_MS)
  })

  it('deletes only the caller\'s own data via DELETE /avatars/me with session auth', async () => {
    let captured = null
    const fetchImpl = vi.fn(async (url, init) => {
      captured = { url, init }
      return { ok: true, status: 200, json: async () => ({ ok: true, deleted: true }) }
    })
    const ok = await deleteMyTalkingVideoData({
      endpoint: '/api/v1/digital-human/talking-video/',
      headers: { Authorization: 'Bearer t' },
      fetchImpl,
    })
    expect(ok).toEqual({ ok: true })
    expect(captured.url).toBe('/api/v1/digital-human/talking-video/avatars/me')
    expect(captured.init).toMatchObject({ method: 'DELETE', credentials: 'same-origin', headers: { Authorization: 'Bearer t' } })

    for (const [status, reason] of [[503, 'UNAVAILABLE'], [404, 'UNAVAILABLE'], [401, 'SIGN_IN_REQUIRED'], [500, 'ERROR']]) {
      const result = await deleteMyTalkingVideoData({ fetchImpl: vi.fn(async () => ({ ok: false, status })) })
      expect(result.reason).toBe(reason)
    }
    expect((await deleteMyTalkingVideoData({ fetchImpl: vi.fn(async () => { throw new TypeError('offline') }) })).reason).toBe('ERROR')
  })

  it('evicts least-recently-used entries and revokes blob URLs', () => {
    const revoke = vi.fn()
    const cache = createTalkingVideoCache({ maxEntries: 2, revokeObjectUrl: revoke })
    cache.set('k1', { videoUrl: 'blob:https://holiness.uk/1' })
    cache.set('k2', { videoUrl: 'blob:https://holiness.uk/2' })
    expect(cache.get('k1')).toEqual({ videoUrl: 'blob:https://holiness.uk/1' }) // refresh k1
    cache.set('k3', { videoUrl: 'blob:https://holiness.uk/3' }) // evicts k2
    expect(cache.size).toBe(2)
    expect(cache.get('k2')).toBeNull()
    expect(revoke).toHaveBeenCalledWith('blob:https://holiness.uk/2')
    cache.clear()
    expect(cache.size).toBe(0)
    expect(revoke).toHaveBeenCalledWith('blob:https://holiness.uk/1')
    expect(revoke).toHaveBeenCalledWith('blob:https://holiness.uk/3')
  })

  it('persists non-blob entries in sessionStorage with TTL, excludes blobs, and wipes storage on clear', () => {
    const store = new Map()
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    }
    let clock = 1_000_000
    const revoke = vi.fn()
    const keyHttps = talkingVideoCacheKey({ text: '平安', lang: 'zh', ownerId: 'u1' })
    const keyBlob = talkingVideoCacheKey({ text: '临时', lang: 'zh', ownerId: 'u1' })

    const first = createTalkingVideoCache({
      maxEntries: 8,
      storage,
      ttlMs: 10_000,
      now: () => clock,
      revokeObjectUrl: revoke,
    })
    first.set(keyHttps, { videoUrl: '/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4', mimeType: 'video/mp4', durationSec: 3.2 })
    first.set(keyBlob, { videoUrl: 'blob:https://holiness.uk/temp-1', mimeType: 'video/mp4' })
    expect(store.get(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBeTruthy()
    expect(store.get(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).not.toContain('blob:')
    expect(store.get(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).not.toContain('平安')

    // Unmount revokes in-memory blobs without wiping persisted sessionStorage entries.
    first.revokeBlobs()
    expect(revoke).toHaveBeenCalledWith('blob:https://holiness.uk/temp-1')
    expect(first.get(keyBlob)).toBeNull()
    expect(store.has(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBe(true)

    // Reload within TTL restores the replayable clip URL.
    clock += 4_000
    const reloaded = createTalkingVideoCache({
      maxEntries: 8,
      storage,
      ttlMs: 10_000,
      now: () => clock,
    })
    expect(reloaded.get(keyHttps)).toMatchObject({
      videoUrl: '/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4',
      mimeType: 'video/mp4',
      durationSec: 3.2,
    })

    // Past TTL: entry expires and storage is pruned.
    clock += 20_000
    expect(reloaded.get(keyHttps)).toBeNull()
    expect(store.has(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBe(false)

    // Corrupt or unsafe stored payloads are ignored safely, and clear() wipes storage.
    store.set(DEFAULT_TALKING_VIDEO_STORAGE_KEY, JSON.stringify([[keyHttps, clock, { videoUrl: 'javascript:alert(1)' }]]))
    const afterCorrupt = createTalkingVideoCache({ storage, now: () => clock })
    expect(afterCorrupt.size).toBe(0)
    afterCorrupt.set(keyHttps, { videoUrl: 'https://cdn.holiness.uk/clip.mp4', mimeType: 'video/mp4' })
    expect(store.has(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBe(true)
    afterCorrupt.clear()
    expect(store.has(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBe(false)
  })

  it('provides an HTMLMediaElement-compatible synthetic clock for Web Audio and speechSynthesis', () => {
    let audioCtxTime = 0
    const events = []
    const clock = createSyntheticMediaClock({ getTimeSec: () => audioCtxTime })
    clock.addEventListener('play', () => events.push('play'))
    clock.addEventListener('pause', () => events.push('pause'))
    clock.addEventListener('ended', () => events.push('ended'))

    expect(clock.paused).toBe(true)
    expect(clock.ended).toBe(false)
    expect(clock.currentTime).toBe(0)

    clock.notifyPlay()
    audioCtxTime = 1.75
    expect(clock.paused).toBe(false)
    expect(clock.currentTime).toBeCloseTo(1.75, 3)

    clock.notifyPause()
    expect(clock.paused).toBe(true)

    clock.notifyEnded()
    expect(clock.ended).toBe(true)
    expect(clock.paused).toBe(true)
    expect(events).toEqual(['play', 'pause', 'ended'])
  })

  it('requires a deletion receipt and distinguishes no prior media from failed requests', async () => {
    for (const value of [{}, { ok: false, deleted: true }, { ok: true, deleted: 1 }, null]) {
      const result = await deleteMyTalkingVideoData({ fetchImpl: async () => ({ ok: true, json: async () => value }) })
      expect(result.ok).toBe(false)
    }
    const empty = await deleteMyTalkingVideoData({
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, deleted: false })),
    })
    expect(empty).toEqual({ ok: true, empty: true })
    const html = await deleteMyTalkingVideoData({ fetchImpl: async () => new Response('<html>') })
    expect(html.ok).toBe(false)
  })

  it('only reuses a video for identical audio bytes in one owner and portrait scope', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      videoUrl: '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4',
      durationSec: 2,
    })))
    const cache = createTalkingVideoCache()
    const turn = (bytes, cacheScope = 'tenant-a.user-7', portraitSha256 = 'd'.repeat(64)) => requestTalkingVideo({
      text: '相同的回答', voiceId: 'zh-CN', audioBlob: new Blob([new Uint8Array(bytes)]),
      cache, cacheScope, portraitSha256, fetchImpl,
    })
    const one = await turn([0, 1, 2])
    expect(one.ok).toBe(true)
    expect(one.cacheKey).not.toContain('tenant-a.user-7')
    expect(one.cacheKey).not.toContain('相同的回答')
    expect((await turn([0, 1, 2])).cacheHit).toBe(true)
    expect((await turn([0, 2, 1])).cacheHit).toBe(false)
    expect((await turn([0, 1, 2], 'tenant-b.user-7')).cacheHit).toBe(false)
    expect((await turn([0, 1, 2], undefined, 'c'.repeat(64))).cacheHit).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    vi.stubGlobal('crypto', {})
    expect((await turn([0, 1, 2])).cacheHit).toBe(false)
    expect((await turn([0, 1, 2])).cacheHit).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(6)
  })

  it('does not repopulate the cache if a response finishes after cancellation', async () => {
    const abort = new AbortController()
    const cache = createTalkingVideoCache()
    const save = vi.spyOn(cache, 'set')
    const result = await requestTalkingVideo({
      cache, text: '稍后', signal: abort.signal,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => {
          abort.abort()
          return { videoUrl: '/video.mp4', durationSec: 1 }
        },
      }),
    })
    expect(result).toEqual({ ok: false, reason: 'ABORTED' })
    expect(save).not.toHaveBeenCalled()
  })

  it('does not transfer private audio or session headers to other endpoints or accept a text substitute', async () => {
    const fetchImpl = vi.fn()
    const headers = { Authorization: 'Bearer t', 'X-Linger-Video-Consent': 'audio-portrait-v1' }
    const endpoint = 'https://foreign.example.org/send'
    expect((await requestTalkingVideo({ audioBlob: new Blob(['private']), endpoint, headers, fetchImpl })).ok).toBe(false)
    expect((await requestTalkingVideo({ text: '秘密', headers, fetchImpl })).ok).toBe(false)
    expect((await deleteMyTalkingVideoData({ endpoint, headers, fetchImpl })).ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('obtains a bodyless opt-in before upload and never renews an expired generation for that choice', async () => {
    const endpoint = '/api/v1/digital-human/talking-video'
    const revision = 'a'.repeat(32)
    const headers = { 'X-Linger-Video-Consent': 'audio-portrait-v1' }
    const fetchImpl = vi.fn(async (url) => url.endsWith('/avatars/me')
      ? Response.json({ revision }) : new Response('', { status: 409 }))
    const args = { mediaGrant: {}, audioBlob: new Blob(['voice']), headers, fetchImpl, cacheScope: 'alice' }
    expect(await requestTalkingVideo(args)).toMatchObject({ ok: false, reason: 'EXPIRED', status: 409 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenNthCalledWith(1, endpoint + '/avatars/me', expect.objectContaining({
      method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin', headers,
    }))
    expect(fetchImpl.mock.calls[0][1].body).toBeUndefined()
    expect(fetchImpl).toHaveBeenNthCalledWith(2, endpoint, expect.objectContaining({
      method: 'POST', headers: { ...headers, 'X-Linger-Media-Revision': revision }, body: expect.any(FormData),
    }))
    expect(await requestTalkingVideo(args)).toMatchObject({ ok: false, reason: 'EXPIRED' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    await requestTalkingVideo({ ...args, mediaGrant: {} })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['expired', 'EXPIRED'], ['substituted', 'EXPIRED'], ['unconfirmed', 'INVALID'],
    ['malformed', 'INVALID'], ['dropped', 'ERROR'], ['cancelled', 'ABORTED'],
    ['signed out', 'SIGN_IN_REQUIRED'],
  ])('keeps both files local when a previously bound grant is %s', async (outcome, expected) => {
    const revision = 'c'.repeat(32)
    const headers = { Authorization: 'Bearer session', 'X-Linger-Video-Consent': 'audio-portrait-v1' }
    const mediaGrant = {}
    const controller = new AbortController()
    const fetchImpl = vi.fn(async () => {
      if (outcome === 'expired') return new Response('', { status: 409 })
      if (outcome === 'signed out') return new Response('', { status: 401 })
      if (outcome === 'substituted') return Response.json({ current: true, revision: 'd'.repeat(32) })
      if (outcome === 'unconfirmed') return Response.json({ revision, current: 'true' })
      if (outcome === 'malformed') return new Response('not JSON')
      if (outcome === 'dropped') throw new TypeError('offline')
      controller.abort()
      return Response.json({ current: true, revision })
    })
    fetchImpl.mockResolvedValueOnce(Response.json({ revision }))
    vi.stubGlobal('fetch', fetchImpl)
    const args = { mediaGrant, headers, signal: controller.signal }
    expect(await prepareTalkingVideoGrant(args)).toEqual({ ok: true })
    const turn = () => requestTalkingVideo({ ...args, audioBlob: new Blob(['voice']), portraitBlob: new Blob(['face']) })
    expect(await turn()).toMatchObject({ ok: false, reason: expected })
    if (expected === 'EXPIRED') expect(await turn()).toMatchObject({ ok: false, reason: 'EXPIRED' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenNthCalledWith(2, '/api/v1/digital-human/talking-video/avatars/me', expect.objectContaining({
      method: 'GET', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
      headers: { ...headers, 'X-Linger-Media-Revision': revision },
    }))
    for (const [, init] of fetchImpl.mock.calls) expect(init.body).toBeUndefined()
    expect(fetchImpl.mock.calls[1][1].signal.aborted).toBe(outcome === 'cancelled')
  })

  it('never reactivates a grant on a delayed check after another turn has seen expiry', async () => {
    const revision = 'a'.repeat(32)
    const args = { mediaGrant: {}, headers: { 'X-Linger-Video-Consent': 'audio-portrait-v1' }, signal: new AbortController().signal }
    let release
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({ revision }))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce(new Response('', { status: 409 }))
    vi.stubGlobal('fetch', fetchImpl)
    expect(await prepareTalkingVideoGrant(args)).toEqual({ ok: true })
    const turn = () => requestTalkingVideo({ ...args, audioBlob: new Blob(['voice']) })
    const pending = turn()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect((await turn()).reason).toBe('EXPIRED')
    release(Response.json({ current: true, revision }))
    expect((await pending).reason).toBe('EXPIRED')
    expect((await turn()).reason).toBe('EXPIRED')
    expect(fetchImpl.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET'])
    for (const [, init] of fetchImpl.mock.calls) expect(init.body).toBeUndefined()
  })

  it('sends no audio if grant acquisition fails, is malformed or was cancelled', async () => {
    for (const outcome of ['denied', 'invalid', 'aborted']) {
      const controller = new AbortController()
      const headers = { 'X-Linger-Video-Consent': 'audio-portrait-v1' }
      const fetchImpl = vi.fn(async () => {
        if (outcome === 'denied') return new Response('', { status: 401 })
        if (outcome === 'invalid') return Response.json({ revision: 'wrong' })
        controller.abort()
        return Response.json({ revision: 'a'.repeat(32) })
      })
      const result = await requestTalkingVideo({ audioBlob: new Blob(['voice']), headers, fetchImpl, signal: controller.signal })
      expect(result.reason).toBe({ denied: 'SIGN_IN_REQUIRED', invalid: 'INVALID', aborted: 'ABORTED' }[outcome])
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(fetchImpl.mock.calls[0][1].body).toBeUndefined()
    }
  })

  it.each([true, false])('rejects a non-video or mismatched clip without caching, bearer=%s', async (bearer) => {
    vi.stubGlobal('crypto', webcrypto)
    const headers = { ...(bearer ? { Authorization: 'Bearer t' } : {}), 'X-Linger-Video-Consent': 'audio-portrait-v1' }
    const cache = createTalkingVideoCache()
    for (const type of ['video/mp4', 'text/html']) {
      const fetchImpl = vi.fn(async (_url, init) => init.method === 'POST'
        ? new Response(JSON.stringify({
          videoUrl: '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4',
          durationSec: null, sha256: 'a'.repeat(64),
        }))
        : new Response(new Uint8Array([0, 1, 2]), { headers: { 'Content-Type': type } }))
      fetchImpl.mockResolvedValueOnce(Response.json({ revision: 'a'.repeat(32) }))
      expect((await requestTalkingVideo({ audioBlob: new Blob(['audio']), headers, cache, fetchImpl })).reason).toBe('INVALID')
      expect(fetchImpl).toHaveBeenCalledTimes(3)
      expect(fetchImpl.mock.calls[2][1].headers).toEqual(bearer ? { Authorization: 'Bearer t' } : {})
      expect(cache.size).toBe(0)
    }
  })

  it('loads a private clip with the bearer only through its same-origin proxy and rechecks cached reads', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const createObjectURL = vi.fn(() => 'blob:https://holiness.uk/clip')
    vi.stubGlobal('URL', class extends URL { static createObjectURL = createObjectURL })
    const path = '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4'
    const headers = { Authorization: 'Bearer session', 'X-Linger-Video-Consent': 'audio-portrait-v1' }
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/avatars/me')) return Response.json({ revision: 'a'.repeat(32) })
      if (init.method === 'POST') return new Response(JSON.stringify({ videoUrl: path, durationSec: 1 }))
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4' } })
    })
    const args = { audioBlob: new Blob(['voice']), mediaGrant: {}, cacheScope: 'alice', headers, fetchImpl, cache: createTalkingVideoCache() }
    const result = await requestTalkingVideo(args)
    expect(result).toMatchObject({ ok: true, videoUrl: 'blob:https://holiness.uk/clip', revoke: true })
    expect(fetchImpl).toHaveBeenLastCalledWith(path, expect.objectContaining({
      method: 'GET', headers: { Authorization: 'Bearer session' }, redirect: 'error', cache: 'no-store',
    }))
    expect(args.cache.get(result.cacheKey).videoUrl).toBe(path)
    fetchImpl.mockResolvedValueOnce(new Response('', { status: 401 }))
    expect((await requestTalkingVideo(args)).reason).toBe('SIGN_IN_REQUIRED')
    expect(args.cache.get(result.cacheKey)).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    fetchImpl.mockResolvedValueOnce(Response.json({ current: true, revision: 'a'.repeat(32) }))
    fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ videoUrl: 'https://cdn.example.org/clip.mp4' })))
    expect((await requestTalkingVideo(args)).ok).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(6)
    expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith('/avatars/me')).map(([, init]) => init.method)).toEqual(['POST', 'GET'])
    expect(fetchImpl.mock.calls[4][1].headers['X-Linger-Media-Revision']).toBe('a'.repeat(32))
    expect(fetchImpl.mock.calls[5][1].headers['X-Linger-Media-Revision']).toBe('a'.repeat(32))
    expect(fetchImpl.mock.calls[5][1].body).toBeInstanceOf(FormData)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('fetches, caches, and serves cached talking-video responses', async () => {
    const cache = createTalkingVideoCache({ maxEntries: 4 })
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ videoUrl: 'https://cdn.example.com/reply.mp4', mimeType: 'video/mp4', durationSec: 3.1 }),
    }))
    const first = await requestTalkingVideo({
      text: '平安',
      lang: 'zh',
      portraitUrl: '/linger.webp',
      cache,
      fetchImpl,
    })
    expect(first).toMatchObject({ ok: true, videoUrl: 'https://cdn.example.com/reply.mp4', cacheHit: false })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const second = await requestTalkingVideo({
      text: '平安',
      lang: 'zh',
      portraitUrl: '/linger.webp',
      cache,
      fetchImpl,
    })
    expect(second).toMatchObject({ ok: true, videoUrl: 'https://cdn.example.com/reply.mp4', cacheHit: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('returns UNAVAILABLE when the backend endpoint is unconfigured (404/501/503)', async () => {
    for (const status of [404, 501, 503]) {
      const fetchImpl = vi.fn(async () => ({ ok: false, status }))
      const result = await requestTalkingVideo({ text: '测试', fetchImpl })
      expect(result).toEqual({ ok: false, reason: 'UNAVAILABLE', status })
    }
  })

  it('returns ABORTED when cancelled and INVALID on malformed backend payload', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await requestTalkingVideo({ text: '测试', signal: controller.signal })).toEqual({ ok: false, reason: 'ABORTED' })

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ videoUrl: 'javascript:alert(1)' }),
    }))
    const invalid = await requestTalkingVideo({ text: '测试', fetchImpl })
    expect(invalid.ok).toBe(false)
    expect(invalid.reason).toBe('INVALID')
  })

  it('times out cleanly instead of hanging', async () => {
    const fetchImpl = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })))
    }))
    const result = await requestTalkingVideo({ text: '超时', timeoutMs: 25, fetchImpl })
    expect(result).toEqual({ ok: false, reason: 'TIMEOUT' })
  })
})
