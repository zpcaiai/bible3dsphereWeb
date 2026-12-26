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
    play() { return Promise.resolve() }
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
  if (!globalThis.URL.createObjectURL) {
    globalThis.URL.createObjectURL = () => 'blob:https://holiness.uk/fake-tts'
  } else {
    vi.spyOn(globalThis.URL, 'createObjectURL').mockReturnValue('blob:https://holiness.uk/fake-tts')
  }
  if (!globalThis.URL.revokeObjectURL) {
    globalThis.URL.revokeObjectURL = () => {}
  } else {
    vi.spyOn(globalThis.URL, 'revokeObjectURL').mockImplementation(() => {})
  }
  return createdAudios
}

describe('JdtChat talking-video end-to-end integration', () => {
  beforeAll(async () => {
    await import('../digital-human/JdtTalkingVideoPlayer')
  })

  beforeEach(() => {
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
    const clipUrl = '/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4'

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
      if (url.endsWith('/v1/digital-human/talking-video/avatars/me') && method === 'DELETE') {
        deleteCalls += 1
        return new Response(JSON.stringify({ ok: true, deleted: true }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/v1/digital-human/talking-video') && method === 'POST') {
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

    const video = await screen.findByLabelText('灵儿说话视频', {}, { timeout: 4000 })
    expect(video.getAttribute('src')).toBe(clipUrl)
    expect(video.currentTime).toBeCloseTo(0.6, 2)
    expect(talkingVideoPosts).toBe(1)

    // Persisted under opaque key without raw reply text
    const persisted = sessionStorage.getItem(DEFAULT_TALKING_VIDEO_STORAGE_KEY)
    expect(persisted).toBeTruthy()
    expect(persisted).toContain(clipUrl)
    expect(persisted).not.toContain('愿平安与喜乐')

    // When TTS audio finishes, the video player unmounts cleanly back to portrait/3D
    act(() => { createdAudios[0].finish() })
    await waitFor(() => {
      expect(screen.queryByLabelText('灵儿说话视频')).toBeNull()
    })

    // Second read-aloud of the same reply hits the cache (no second POST)
    fireEvent.click(screen.getAllByRole('button', { name: /朗读/ }).at(-1))
    await screen.findByLabelText('灵儿说话视频', {}, { timeout: 4000 })
    expect(talkingVideoPosts).toBe(1)
    act(() => { createdAudios[1].finish() })

    // Signed-in user deletes their talking-video data
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除我的口型视频数据' }))
    await screen.findByText('已删除你的口型视频数据。')
    expect(deleteCalls).toBe(1)
    expect(sessionStorage.getItem(DEFAULT_TALKING_VIDEO_STORAGE_KEY)).toBeNull()
  })

  it('useJdtTalkingVideo skips guests/lipEnabled and circuit-breaks after a 503 UNAVAILABLE response', async () => {
    let posts = 0
    const fetchMock = vi.fn(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      const method = (init.method || 'GET').toUpperCase()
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
    const guestHook = renderHook(() => useJdtTalkingVideo({ signedIn: false, user: null, lang: 'zh', lipEnabled: false }))
    act(() => {
      guestHook.result.current.launchTurnTalkingVideo({
        text: '测试访客跳过',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    expect(posts).toBe(0)

    const lipHook = renderHook(() => useJdtTalkingVideo({ signedIn: true, user: { id: 'u1' }, lang: 'zh', lipEnabled: true }))
    act(() => {
      lipHook.result.current.launchTurnTalkingVideo({
        text: '测试第三方口型互斥',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    expect(posts).toBe(0)

    // Signed-in hook circuit-breaks on 503 UNAVAILABLE so subsequent turns stop spamming failed requests
    const activeHook = renderHook(() => useJdtTalkingVideo({ signedIn: true, user: { id: 'u1' }, lang: 'zh', lipEnabled: false }))
    act(() => {
      activeHook.result.current.launchTurnTalkingVideo({
        text: '第一句触发探测',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    await waitFor(() => expect(posts).toBe(1))
    expect(activeHook.result.current.talkingVideo).toBeNull()

    act(() => {
      activeHook.result.current.launchTurnTalkingVideo({
        text: '第二句不再重复请求',
        langCode: 'zh-CN',
        mediaElement: { ended: false },
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(posts).toBe(1)
  })
})
