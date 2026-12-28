import { webcrypto } from 'node:crypto'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import JdtChat from '../digital-human/JdtChat'
import { DEFAULT_TALKING_VIDEO_STORAGE_KEY } from '../digital-human/JdtTalkingVideo'
import { useJdtTalkingVideo } from '../digital-human/useJdtTalkingVideo'
import { setRuntimeLang } from '../../../i18n/runtime'

function setupAudioAndMediaMocks() {
  const createdAudios = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.currentTime = 0.6
      this.duration = 3.2
      this.paused = false
      this.ended = false
      this.readyState = 4
      this.onended = null
      this.onerror = null
      this._listeners = new Map()
      createdAudios.push(this)
    }
    play() { this.playAttempts = (this.playAttempts || 0) + 1; return Promise.resolve() }
    pause() { this.paused = true }
    load() {}
    removeAttribute(attr) { if (attr === 'src') this.src = '' }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set())
      this._listeners.get(type).add(fn)
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn)
    }
    finish() {
      this.ended = true
      this.paused = true
      this.onended?.()
      for (const fn of this._listeners.get('ended') || []) fn()
    }
  }
  vi.stubGlobal('Audio', FakeAudio)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn((blob) => blob.type === 'video/mp4'
      ? 'blob:https://holiness.uk/verified-clip' : 'blob:https://holiness.uk/fake-tts')
    static revokeObjectURL = vi.fn()
  })
  return createdAudios
}

async function decodeFrame(video) {
  Object.defineProperties(video, {
    readyState: { value: 2 },
    videoWidth: { value: 64 },
    videoHeight: { value: 64 },
  })
  await act(async () => { fireEvent.loadedData(video) })
}

describe('JdtChat talking-video end-to-end integration', () => {
  beforeAll(async () => {
    await import('../digital-human/JdtTalkingVideoPlayer')
  })

  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto)
    setRuntimeLang('zh')
    sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    sessionStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('plays talking video synced to TTS audio, caches in sessionStorage, and deletes via /avatars/me', async () => {
    const createdAudios = setupAudioAndMediaMocks()
    let talkingVideoPosts = 0
    let deleteCalls = 0
    let configChecks = 0
    let sent
    const clipUrl = '/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4'
    const revision = 'b'.repeat(32)
    const bytes = new Uint8Array([0, 1, 2, 3])

    const fetchMock = vi.fn(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      const method = (init.method || 'GET').toUpperCase()
      if (url.includes('/assets/digital-human/expressive/manifest.json')) {
        return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
      }
      if (url.includes('/assets/digital-human/xiaodi/linger-preview.json')) {
        return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
      }
      if (url.includes('linger.webp') || url.includes('/portraits') || url.endsWith('.webp')) {
        return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'Content-Type': 'image/webp' } })
      }
      if (url.endsWith('/agent/meta')) {
        return new Response(JSON.stringify({ jdtConfigured: true, jdt: { voiceSelection: false } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/agent/chat') || url.includes('/agent/jdt/guest/chat')) {
        return new Response(JSON.stringify({
          agent: 'jdt',
          reply: '愿平安与喜乐常与你同在。',
          state: 'DRAFT',
          sources: [],
          contentReviewState: 'UNREVIEWED_AI_DRAFT',
          speechApproved: false,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/tts')) {
        // Minimal valid RIFF WAVE header bytes so toPlayableAudioSource accepts it
        const wav = new Uint8Array([
          0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
          0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
          0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
          0x40, 0x1f, 0x00, 0x00, 0x80, 0x3e, 0x00, 0x00,
          0x02, 0x00, 0x10, 0x00, 0x64, 0x61, 0x74, 0x61,
          0x00, 0x00, 0x00, 0x00,
        ])
        return new Response(wav, { status: 200, headers: { 'Content-Type': 'audio/wav' } })
      }
      if (url === clipUrl && method === 'GET') {
        return new Response(bytes, { headers: { 'Content-Type': 'video/mp4' } })
      }
      if (url.endsWith('/talking-video/avatars/me') && method === 'POST') return Response.json({ revision })
      if (url.endsWith('/talking-video/avatars/me') && method === 'GET') return Response.json({ current: true, revision })
      if (url.endsWith('/v1/digital-human/talking-video/avatars/me') && method === 'DELETE') {
        deleteCalls += 1
        return new Response(JSON.stringify({ ok: true, deleted: true }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/v1/digital-human/talking-video') && method === 'GET') {
        configChecks += 1
        return new Response(JSON.stringify({ schema: 'linger-video/v1', configured: true }))
      }
      if (url.endsWith('/v1/digital-human/talking-video') && method === 'POST') {
        sent = init
        talkingVideoPosts += 1
        return new Response(JSON.stringify({
          videoUrl: clipUrl,
          mimeType: 'video/mp4',
          durationSec: 3.2,
          provider: 'ditto',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', vi.fn(() => true))

    render(<JdtChat user={{ id: 'user-77', email: 'u77@example.com' }} />)

    const consentCheckbox = await screen.findByRole('checkbox')
    fireEvent.click(consentCheckbox)

    const input = screen.getByLabelText('发给灵儿的消息')
    fireEvent.change(input, { target: { value: '你好灵儿' } })
    fireEvent.submit(input.closest('form'))

    await waitFor(() => expect(screen.getAllByRole('button', { name: /朗读/ }).length).toBeGreaterThanOrEqual(2))
    fireEvent.click(screen.getAllByRole('button', { name: /朗读/ }).at(-1))

    await waitFor(() => expect(createdAudios).toHaveLength(1))
    expect(talkingVideoPosts).toBe(0)
    expect(configChecks).toBe(0)
    act(() => { createdAudios[0].finish() })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    const grant = await screen.findByRole('checkbox', { name: /灵儿头像和朗读音频/ })
    await waitFor(() => expect(grant.disabled).toBe(false))
    expect(grant.checked).toBe(false)
    expect(configChecks).toBe(1)
    fireEvent.click(grant)
    expect(grant.checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getAllByRole('button', { name: /朗读/ }).at(-1))
    const video = await screen.findByLabelText('灵儿说话视频', {}, { timeout: 4000 })
    expect(createdAudios[1].playAttempts || 0).toBe(0)
    await decodeFrame(video)
    expect(createdAudios[1].playAttempts).toBe(1)
    expect(fetchMock).toHaveBeenCalledWith(clipUrl, expect.objectContaining({
      method: 'GET', credentials: 'same-origin', headers: {}, cache: 'no-store', redirect: 'error',
    }))
    expect(video.getAttribute('src')).toBe('blob:https://holiness.uk/verified-clip')
    const [clipBlob] = URL.createObjectURL.mock.calls.find(([blob]) => blob.type === 'video/mp4')
    expect(new Uint8Array(await clipBlob.arrayBuffer())).toEqual(bytes)
    expect(video.currentTime).toBeCloseTo(0.6, 2)
    expect(talkingVideoPosts).toBe(1)
    expect(sent.headers['X-Linger-Video-Consent']).toBe('audio-portrait-v1')
    expect(sent.headers['X-Linger-Media-Revision']).toBe(revision)
    expect([...sent.body.keys()].sort()).toEqual(['audio', 'lang', 'portrait', 'portraitSha256'])

    // Persisted under opaque key without raw reply text
    const persisted = sessionStorage.getItem(DEFAULT_TALKING_VIDEO_STORAGE_KEY)
    expect(persisted).toBeTruthy()
    expect(persisted).toContain(clipUrl)
    expect(persisted).not.toContain(revision)
    expect(persisted).not.toContain('blob:')
    expect(persisted).not.toContain('愿平安与喜乐')

    // When TTS audio finishes, the video player unmounts cleanly back to portrait/3D
    act(() => { createdAudios[1].finish() })
    await waitFor(() => {
      expect(screen.queryByLabelText('灵儿说话视频')).toBeNull()
    })

    // Second read-aloud of the same reply hits the cache (no second POST)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:https://holiness.uk/verified-clip')
    fireEvent.click(screen.getAllByRole('button', { name: /朗读/ }).at(-1))
    const replay = await screen.findByLabelText('灵儿说话视频', {}, { timeout: 4000 })
    expect(createdAudios[2].playAttempts || 0).toBe(0)
    await decodeFrame(replay)
    expect(createdAudios[2].playAttempts).toBe(1)
    expect(talkingVideoPosts).toBe(1)
    expect(fetchMock.mock.calls.filter(([url]) => url === clipUrl)).toHaveLength(2)
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/avatars/me')).map(([, init]) => init.method)).toEqual(['POST', 'GET'])
    act(() => { createdAudios[2].finish() })

    // Signed-in user deletes their talking-video data
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除我的口型视频数据' }))
    await screen.findByText('已删除你的口型视频数据。')
    expect(deleteCalls).toBe(1)
    expect(sessionStorage.getItem(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBeNull()
    expect(screen.getByRole('checkbox', { name: /灵儿头像和朗读音频/ }).checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: /灵儿头像和朗读音频/ }))
    expect(screen.queryByText('已删除你的口型视频数据。')).toBeNull()
    expect(deleteCalls).toBe(1)
    expect(talkingVideoPosts).toBe(1)
  })

  it('binds both pages at opt-in so a deletion also invalidates a page with no earlier reads', async () => {
    const original = 'a'.repeat(32)
    let current = original
    const attempted = []
    const checked = []
    const fetchImpl = vi.fn(async (url, init) => {
      if (init.method === 'DELETE') {
        current = 'b'.repeat(32)
        return Response.json({ ok: true, deleted: true })
      }
      if (url.endsWith('/avatars/me') && init.method === 'GET') {
        const expected = init.headers['X-Linger-Media-Revision']
        checked.push(expected)
        expect(init.body).toBeUndefined()
        return expected === current ? Response.json({ current: true, revision: current }) : new Response('', { status: 409 })
      }
      if (url.endsWith('/avatars/me') && init.method === 'POST') return Response.json({ revision: current })
      if (url.endsWith('.webp')) return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/webp' } })
      const revision = init.headers['X-Linger-Media-Revision']
      attempted.push(revision)
      return new Response('', { status: revision === current ? 429 : 409 })
    })
    vi.stubGlobal('fetch', fetchImpl)
    vi.stubGlobal('confirm', () => true)
    const options = { signedIn: true, enabled: true, user: { id: 'alice' } }
    const page = renderHook(() => useJdtTalkingVideo(options))
    const other = renderHook((props) => useJdtTalkingVideo(props), { initialProps: options })
    await act(async () => {})
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(url).toBe('/api/v1/digital-human/talking-video/avatars/me')
      expect(init).toMatchObject({
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'X-Linger-Video-Consent': 'audio-portrait-v1' },
      })
      expect(init.body).toBeUndefined()
    }
    await act(async () => { await page.result.current.deleteTalkingVideoData() })
    expect(page.result.current.talkingVideoDeleteState).toBe('DELETED')
    const speak = () => other.result.current.launchTurnTalkingVideo({ audioBlob: new Blob(['first']) })
    await act(async () => { await speak() })
    expect(other.result.current.talkingVideoDeleteState).toBe('EXPIRED')
    expect(checked).toEqual([original])
    expect(attempted).toEqual([])
    await act(async () => { await speak() })
    expect(checked).toEqual([original])
    expect(attempted).toEqual([])
    other.rerender({ ...options, enabled: false })
    other.rerender(options)
    await act(async () => { await speak() })
    expect(checked).toEqual([original, current])
    expect(attempted).toEqual([current])
    expect(fetchImpl.mock.calls.filter(([url, init]) => url.endsWith('/avatars/me') && init.method === 'POST')).toHaveLength(3)
  })

  it.each(['unavailable', 'malformed', 'timeout', 'cancel'])(
    'does not upload or renew a grant when activation ends with %s', async (outcome) => {
      vi.useFakeTimers()
      try {
        let settle
        const fetchImpl = vi.fn(() => new Promise((resolve) => { settle = resolve }))
        const onMediaExpired = vi.fn()
        vi.stubGlobal('fetch', fetchImpl)
        const options = { signedIn: true, enabled: true, user: { id: 'alice' }, onMediaExpired }
        const hook = renderHook((props) => useJdtTalkingVideo(props), { initialProps: options })
        await act(async () => {})
        expect(fetchImpl).toHaveBeenCalledTimes(1)
        const [url, init] = fetchImpl.mock.calls[0]
        expect(url).toMatch(/\/avatars\/me$/)
        expect(init.body).toBeUndefined()
        const launch = hook.result.current.launchTurnTalkingVideo
        let waiting
        act(() => { waiting = launch({ audioBlob: new Blob(['hello']) }) })
        if (outcome === 'cancel') hook.rerender({ ...options, enabled: false })
        if (outcome === 'timeout') await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
        if (outcome === 'cancel' || outcome === 'timeout') {
          expect(init.signal.aborted).toBe(true)
          await act(async () => { settle(Response.json({ revision: 'a'.repeat(32) })) })
        } else {
          await act(async () => { settle(outcome === 'unavailable' ? new Response('', { status: 503 }) : Response.json({})) })
        }
        await act(async () => { await waiting })
        expect(onMediaExpired).toHaveBeenCalledTimes(outcome === 'cancel' ? 0 : 1)
        expect(hook.result.current.talkingVideoDeleteState).toBe(outcome === 'cancel' ? '' : 'GRANT_FAILED')
        await act(async () => { await launch({ audioBlob: new Blob(['again']) }) })
        expect(fetchImpl).toHaveBeenCalledTimes(1)
        expect(hook.result.current.preparingTalkingVideo).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('keeps each grant until expiry, stops retries, and opens a new generation only on fresh consent', async () => {
    const revisions = []
    let opened = 0
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('.webp')) return new Response(new Uint8Array([3, 4]), { headers: { 'Content-Type': 'image/webp' } })
      if (url.endsWith('/avatars/me')) {
        if (init.method === 'POST') opened += 1
        expect(init.body).toBeUndefined()
        return Response.json({ current: init.method === 'GET', revision: String(opened).repeat(32) })
      }
      revisions.push(init.headers['X-Linger-Media-Revision'])
      return new Response('', { status: revisions.length === 2 ? 409 : 429 })
    })
    vi.stubGlobal('fetch', fetchImpl)
    const options = { signedIn: true, enabled: true, user: { id: 'alice' } }
    const hook = renderHook((props) => useJdtTalkingVideo(props), { initialProps: options })
    const turn = (text) => hook.result.current.launchTurnTalkingVideo({ audioBlob: new Blob([text]), text })
    await act(async () => { await turn('a') })
    await act(async () => { await turn('b') })
    expect(revisions).toEqual(['1'.repeat(32), '1'.repeat(32)])
    expect(opened).toBe(1)
    await act(async () => { await turn('c') })
    expect(revisions).toHaveLength(2)
    expect(hook.result.current.talkingVideo).toBeNull()
    hook.rerender({ ...options, enabled: false })
    hook.rerender(options)
    await act(async () => { await turn('d') })
    expect(revisions).toEqual(['1'.repeat(32), '1'.repeat(32), '2'.repeat(32)])
    expect(opened).toBe(2)
  })

  it.each(['ready', 'skip', 'stop', 'unavailable', 'expired', 'frame skip', 'frame stop', 'decode error'])(
    'holds the short audio until video preparation ends with %s', async (outcome) => {
      const audios = setupAudioAndMediaMocks()
      let settle, signal
      let finishDownload
      vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
        if (url.endsWith('/agent/meta')) return Response.json({ jdtConfigured: true })
        if (url.endsWith('/agent/chat')) return Response.json({
          agent: 'jdt', reply: '你好。', state: 'DRAFT', contentReviewState: 'UNREVIEWED_AI_DRAFT', speechApproved: false,
        })
        if (url.endsWith('/tts')) return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'audio/mpeg' } })
        if (url.endsWith('.webp')) return new Response(new Uint8Array([3, 4]), { headers: { 'Content-Type': 'image/webp' } })
        if (url.endsWith('/avatars/me')) return Response.json({ current: true, revision: 'a'.repeat(32) })
        if (url.includes('/talking-video/clips?clip=')) return new Promise((resolve) => { finishDownload = resolve })
        if (url.endsWith('/talking-video')) {
          if (init.method !== 'POST') return Response.json({ schema: 'linger-video/v1', configured: true })
          signal = init.signal
          return new Promise((resolve) => { settle = resolve })
        }
        return new Response('', { status: 404 })
      }))
      render(<JdtChat user={{ id: 'reader' }} />)
      fireEvent.click(await screen.findByRole('checkbox'))
      const input = screen.getByLabelText('发给灵儿的消息')
      fireEvent.change(input, { target: { value: '你好' } })
      fireEvent.submit(input.closest('form'))
      await screen.findByText('你好。')
      const settings = screen.getByRole('button', { name: '设置语音、记忆与工具' })
      fireEvent.click(settings)
      fireEvent.click(await screen.findByRole('checkbox', { name: /灵儿头像和朗读音频/ }))
      fireEvent.click(settings)
      fireEvent.click(screen.getAllByRole('button', { name: /朗读/ }).at(-1))
      await waitFor(() => expect(settle).toBeTypeOf('function'))
      expect(audios).toHaveLength(1)
      expect(audios[0].playAttempts || 0).toBe(0)
      const skip = screen.getByRole('button', { name: '直接朗读' })
      if (outcome === 'skip') fireEvent.click(skip)
      if (outcome === 'stop') fireEvent.click(screen.getByRole('button', { name: /停止朗读/ }))
      if (outcome === 'skip' || outcome === 'stop') {
        await waitFor(() => expect(signal.aborted).toBe(true))
        expect(audios[0].playAttempts || 0).toBe(outcome === 'skip' ? 1 : 0)
      }
      await act(async () => {
        const failure = { unavailable: 503, expired: 409 }[outcome]
        settle(failure ? new Response('', { status: failure }) : Response.json({
          videoUrl: '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4',
          mimeType: 'video/mp4', durationSec: 1,
        }))
      })
      if (['ready', 'frame skip', 'frame stop', 'decode error'].includes(outcome)) {
        await waitFor(() => expect(finishDownload).toBeTypeOf('function'))
        expect(audios[0].playAttempts || 0).toBe(0)
        expect(screen.getByRole('button', { name: '直接朗读' })).toBeTruthy()
        await act(async () => finishDownload(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4' } })))
        const waiting = await screen.findByLabelText('灵儿说话视频')
        expect(waiting.closest('figure').dataset.talkingVideo).toBe('DECODING')
        expect(audios[0].playAttempts || 0).toBe(0)
        expect(screen.getByRole('button', { name: '直接朗读' })).toBeTruthy()
        if (outcome === 'frame skip') fireEvent.click(screen.getByRole('button', { name: '直接朗读' }))
        if (outcome === 'frame stop') fireEvent.click(screen.getByRole('button', { name: /停止朗读/ }))
        if (outcome === 'decode error') fireEvent.error(waiting)
        await decodeFrame(waiting)
        if (outcome === 'ready') {
          expect(waiting.closest('figure').dataset.talkingVideo).toBe('READY')
        } else {
          expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:https://holiness.uk/verified-clip')
        }
      } else {
        expect(finishDownload).toBeUndefined()
      }
      expect(screen.queryByRole('button', { name: '直接朗读' })).toBeNull()
      expect(audios[0].playAttempts || 0).toBe(outcome === 'stop' || outcome === 'frame stop' ? 0 : 1)
      if (outcome === 'ready') expect(await screen.findByLabelText('灵儿说话视频')).toBeTruthy()
      else expect(screen.queryByLabelText('灵儿说话视频')).toBeNull()
      if (outcome !== 'stop' && outcome !== 'frame stop') act(() => audios[0].finish())
      if (outcome === 'expired') {
        fireEvent.click(settings)
        const grant = await screen.findByRole('checkbox', { name: /灵儿头像和朗读音频/ })
        expect(grant.checked).toBe(false)
        expect(screen.getByText('口型视频授权已失效，已切回普通朗读。需要时请重新勾选。')).toBeTruthy()
        expect(screen.queryByText('已删除你的口型视频数据。')).toBeNull()
        fireEvent.click(grant)
        expect(grant.checked).toBe(true)
        expect(screen.queryByText(/口型视频授权已失效/)).toBeNull()
        expect(audios).toHaveLength(1)
      }
    },
  )

  it('unchecks a failed activation and distinguishes it from deletion without sending media', async () => {
    const writes = []
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      if (url.endsWith('/agent/meta')) return Response.json({ jdtConfigured: true })
      if (init.method === 'POST') {
        writes.push({ url, body: init.body })
        return new Response('', { status: 503 })
      }
      if (url.endsWith('/talking-video')) return Response.json({ schema: 'linger-video/v1', configured: true })
      return new Response('{}')
    }))
    render(<JdtChat user={{ id: 'alice' }} />)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    const grant = await screen.findByRole('checkbox', { name: /灵儿头像和朗读音频/ })
    fireEvent.click(grant)
    expect(await screen.findByText('暂时无法开启口型视频，仍可普通朗读。请稍后重新勾选。')).toBeTruthy()
    expect(grant.checked).toBe(false)
    expect(writes).toEqual([{ url: '/api/v1/digital-human/talking-video/avatars/me', body: undefined }])
  })

  it('fails closed on missing or malformed configuration, retries without uploads and revokes on clearing a chat', async () => {
    let checks = 0
    const requests = []
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      if (url.endsWith('/agent/meta')) return new Response(JSON.stringify({ jdtConfigured: true }))
      if (url.endsWith('/v1/digital-human/talking-video')) {
        requests.push(init)
        checks += 1
        if (checks === 1) return new Response(JSON.stringify({ configured: true }))
        return new Response(JSON.stringify({ schema: 'linger-video/v1', configured: checks > 2 }))
      }
      return new Response('{}')
    }))
    render(<JdtChat user={{ id: 'alice' }} />)
    const consent = screen.getByRole('checkbox')
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    const retry = await screen.findByRole('button', { name: '重新检查口型视频' })
    const optIn = () => screen.queryByRole('checkbox', { name: /灵儿头像和朗读音频/ })
    expect(optIn()).toBeNull()
    fireEvent.click(retry)
    await screen.findByText(/口型视频未配置/)
    expect(optIn()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新检查口型视频' }))
    await waitFor(() => expect(optIn()?.disabled).toBe(true))
    fireEvent.click(consent)
    fireEvent.click(optIn())
    expect(optIn().checked).toBe(true)
    fireEvent.click(consent)
    expect(optIn().checked).toBe(false)
    fireEvent.click(consent)
    expect(optIn().checked).toBe(false)
    expect(requests).toHaveLength(3)
    for (const req of requests) {
      expect(req.method || 'GET').toBe('GET')
      expect(req.body).toBeUndefined()
      expect(req.credentials).toBe('omit')
    }
  })

  it('requires an explicit, current video opt-in even for a signed-in account', () => {
    const fetchImpl = vi.fn()
    vi.stubGlobal('fetch', fetchImpl)
    const hook = renderHook(() => useJdtTalkingVideo({ signedIn: true, user: { id: 'u' } }))
    const result = hook.result.current.launchTurnTalkingVideo({ audioBlob: new Blob(['voice']) })
    expect(result).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(hook.result.current.talkingVideo).toBeNull()
  })

  it('uses the same deadline for a stalled decoder and ignores a frame delivered after timeout', async () => {
    setupAudioAndMediaMocks()
    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn(async (url) => {
        if (url.endsWith('/avatars/me')) return Response.json({ current: true, revision: 'a'.repeat(32) })
        if (url.endsWith('.webp')) return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/webp' } })
        if (url.includes('/clips?clip=')) return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'video/mp4' } })
        return Response.json({
          videoUrl: '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4',
          mimeType: 'video/mp4', durationSec: 1,
        })
      }))
      const hook = renderHook(() => useJdtTalkingVideo({ signedIn: true, enabled: true, user: { id: 'a' } }))
      let released = false
      act(() => {
        hook.result.current.launchTurnTalkingVideo({ audioBlob: new Blob(['hello']), text: '短句' })
          .then(() => { released = true })
      })
      await vi.waitFor(async () => {
        await act(async () => { await vi.advanceTimersByTimeAsync(1) })
        expect(hook.result.current.talkingVideo?.status).toBe('DECODING')
      })
      const { onFirstFrame } = hook.result.current.talkingVideo
      expect(released).toBe(false)
      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(released).toBe(true)
      expect(hook.result.current.talkingVideo).toBeNull()
      act(() => onFirstFrame())
      expect(hook.result.current.talkingVideo).toBeNull()
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows preparation for the first clip and never waits indefinitely for a stalled portrait', async () => {
    vi.useFakeTimers()
    try {
      let portraitSignal
      const fetchImpl = vi.fn((_url, { signal }) => {
        if (_url.endsWith('/avatars/me')) return Promise.resolve(Response.json({ revision: 'a'.repeat(32) }))
        portraitSignal = signal
        return new Promise(() => {})
      })
      vi.stubGlobal('fetch', fetchImpl)
      const hook = renderHook(() => useJdtTalkingVideo({ signedIn: true, enabled: true, user: { id: 'a' } }))
      let done = false
      act(() => {
        hook.result.current.launchTurnTalkingVideo({ audioBlob: new Blob(['voice']), text: '短句' })
          .then(() => { done = true })
      })
      expect(hook.result.current.preparingTalkingVideo).toBe(true)
      expect(hook.result.current.talkingVideo).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(done).toBe(true)
      expect(hook.result.current.preparingTalkingVideo).toBe(false)
      expect(hook.result.current.talkingVideo).toBeNull()
      expect(portraitSignal.aborted).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(fetchImpl.mock.calls[1][0]).toMatch(/\.webp$/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('useJdtTalkingVideo skips guests/lipEnabled and circuit-breaks after a 503 UNAVAILABLE response', async () => {
    let posts = 0
    const fetchMock = vi.fn(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      const method = (init.method || 'GET').toUpperCase()
      if (url.endsWith('/avatars/me')) return Response.json({ current: method === 'GET', revision: 'a'.repeat(32) })
      if (url.endsWith('.webp')) {
        return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'Content-Type': 'image/webp' } })
      }
      if (url.endsWith('/v1/digital-human/talking-video') && method === 'POST') {
        posts += 1
        return new Response(JSON.stringify({ code: 'UNAVAILABLE', detail: 'disabled' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Guest / lipEnabled skips network requests entirely
    const guestHook = renderHook(() => useJdtTalkingVideo({ signedIn: false, enabled: true, user: null, lang: 'zh', lipEnabled: false }))
    act(() => {
      guestHook.result.current.launchTurnTalkingVideo({
        audioBlob: new Blob(['voice']),
        text: '测试访客跳过',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    expect(posts).toBe(0)

    const lipHook = renderHook(() => useJdtTalkingVideo({ signedIn: true, enabled: true, user: { id: 'u1' }, lang: 'zh', lipEnabled: true }))
    act(() => {
      lipHook.result.current.launchTurnTalkingVideo({
        audioBlob: new Blob(['voice']),
        text: '测试第三方口型互斥',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    expect(posts).toBe(0)

    expect(fetchMock).not.toHaveBeenCalled()
    // Signed-in hook circuit-breaks on 503 UNAVAILABLE so subsequent turns stop spamming failed requests
    const activeHook = renderHook(() => useJdtTalkingVideo({ signedIn: true, enabled: true, user: { id: 'u1' }, lang: 'zh', lipEnabled: false }))
    act(() => {
      activeHook.result.current.launchTurnTalkingVideo({
        audioBlob: new Blob(['voice']),
        text: '第一句触发探测',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    await waitFor(() => expect(posts).toBe(1))
    expect(activeHook.result.current.talkingVideo).toBeNull()

    act(() => {
      activeHook.result.current.launchTurnTalkingVideo({
        audioBlob: new Blob(['voice']),
        text: '第二句不再重复请求',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(posts).toBe(1)
  })

  it.each(['delete', 'stop', 'switch tenant', 'unmount', 'disable', 'abort'])(
    'discards a pending render on %s even if the upstream still returns success', async (event) => {
      let settle
      let request
      const fetchImpl = vi.fn(async (_url, init) => {
        if (init.method === 'DELETE') return new Response(JSON.stringify({ ok: true, deleted: true }))
        if (_url.endsWith('/avatars/me')) return Response.json({ current: true, revision: 'a'.repeat(32) })
        if (init.method !== 'POST') return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/webp' } })
        request = init
        return new Promise((resolve) => { settle = resolve })
      })
      vi.stubGlobal('fetch', fetchImpl)
      vi.stubGlobal('confirm', () => true)
      const options = { signedIn: true, enabled: true, user: { id: 'alice', tenantId: 't1' } }
      const hook = renderHook((props) => useJdtTalkingVideo(props), { initialProps: options })
      const abort = new AbortController()
      const launch = hook.result.current.launchTurnTalkingVideo
      const args = { audioBlob: new Blob(['hello']), text: '你好', signal: abort.signal, mediaElement: { ended: false } }
      let pending
      act(() => { pending = launch(args) })
      await waitFor(() => expect(settle).toBeTypeOf('function'))
      let released = false
      pending.then(() => { released = true })
      expect(released).toBe(false)
      if (event === 'delete') await act(async () => { await hook.result.current.deleteTalkingVideoData() })
      if (event === 'stop') act(() => hook.result.current.clearTalkingVideo())
      if (event === 'switch tenant') hook.rerender({ ...options, user: { id: 'alice', tenantId: 't2' } })
      if (event === 'unmount') hook.unmount()
      if (event === 'disable') hook.rerender({ ...options, enabled: false })
      if (event === 'abort') act(() => abort.abort())
      await act(async () => { await Promise.resolve() })
      expect(released).toBe(true)
      await act(async () => {
        settle(new Response(JSON.stringify({ videoUrl: '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4' })))
        await pending
      })
      expect(hook.result.current.talkingVideo).toBeNull()
      expect(sessionStorage.getItem(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBeNull()
      expect(request.signal.aborted).toBe(true)
      if (['switch tenant', 'disable', 'unmount'].includes(event)) {
        await act(async () => { await launch(args) })
        expect(fetchImpl.mock.calls.filter(([url, init]) => init.method === 'POST' && url.endsWith('/talking-video'))).toHaveLength(1)
        expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith('/avatars/me')).map(([, init]) => init.method)).toEqual(['POST', 'GET'])
      }
    },
  )

  it('keeps deletion available while video is off and reports unavailable, empty, and cancelled outcomes', async () => {
    const confirm = vi.fn().mockReturnValue(false)
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('offline', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, deleted: false })))
    vi.stubGlobal('confirm', confirm)
    vi.stubGlobal('fetch', fetchImpl)
    const hook = renderHook(() => useJdtTalkingVideo({ signedIn: true, user: { id: 'u' }, enabled: false }))
    await act(async () => { await hook.result.current.deleteTalkingVideoData() })
    expect(fetchImpl).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await act(async () => { await hook.result.current.deleteTalkingVideoData() })
    expect(hook.result.current.talkingVideoDeleteState).toBe('UNAVAILABLE')
    await act(async () => { await hook.result.current.deleteTalkingVideoData() })
    expect(hook.result.current.talkingVideoDeleteState).toBe('EMPTY')
  })

  it('does not upload plain text, send unbound audio, or send more data while deleting', async () => {
    const fetchImpl = vi.fn(async () => new Response('offline', { status: 503 }))
    vi.stubGlobal('fetch', fetchImpl)
    vi.stubGlobal('confirm', () => true)
    const options = { signedIn: true, enabled: true, user: null }
    const hook = renderHook((props) => useJdtTalkingVideo(props), { initialProps: options })
    const args = { audioBlob: new Blob(['hello']), text: '你好', mediaElement: { ended: false } }
    await act(async () => { await hook.result.current.launchTurnTalkingVideo(args) })
    hook.rerender({ ...options, user: { id: 'u' } })
    await act(async () => { await hook.result.current.launchTurnTalkingVideo({ ...args, audioBlob: null }) })
    expect(fetchImpl).not.toHaveBeenCalled()
    await act(async () => {
      const deleting = hook.result.current.deleteTalkingVideoData()
      await hook.result.current.launchTurnTalkingVideo(args)
      await deleting
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][1].method).toBe('DELETE')
  })
})
