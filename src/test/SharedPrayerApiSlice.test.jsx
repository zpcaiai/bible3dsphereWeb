import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import SharedPrayerPage from '../SharedPrayerPage.jsx'
import PersonalSearchPage from '../PersonalSearchPage.jsx'
import {
  attentionApi,
  deletePersonalNote,
  fetchJournals,
  fetchPersonalNotes,
  fetchPrayers,
  fetchSharedPrayer,
  formationApi,
  savePersonalNote,
  searchPersonal,
  transcribeAudioBlob,
} from '../api.js'

describe('Slice w1: SharedPrayerPage (/prayer-share), real GET /api/personal/search & COOKIE_SESSION_SENTINEL hygiene', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
  })

  it('loads a public shared prayer via /api/prayer-share/{token} and posts /amen without hitting /prayers/shared', async () => {
    let amenCalls = 0
    const seenUrls = []
    global.fetch = vi.fn(async (url, init) => {
      const str = String(url)
      seenUrls.push(str)
      if (str.includes('/prayer-share/tok-pray-88/amen') && init?.method === 'POST') {
        amenCalls += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, amen_count: 5 }),
        }
      }
      if (str.includes('/prayer-share/tok-pray-88')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 88,
            nickname: '恩典姊妹',
            content: '求主看顾家庭与健康',
            amen_count: 4,
            created_at: '2026-11-08T00:00:00Z',
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({ detail: 'Not found' }) }
    })

    render(<SharedPrayerPage shareToken="tok-pray-88" />)

    expect(await screen.findByText('求主看顾家庭与健康')).toBeTruthy()
    expect(screen.getByText('恩典姊妹')).toBeTruthy()

    const amenBtn = screen.getByRole('button', { name: /同心代祷/ })
    fireEvent.click(amenBtn)

    expect(await screen.findByText(/已与他同心代祷/)).toBeTruthy()
    expect(amenCalls).toBe(1)
    expect(seenUrls.some((u) => u.includes('/prayers/shared/'))).toBe(false)
  })

  it('surfaces backend 404 error cleanly when shared prayer token is missing', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ detail: 'Shared prayer not found' }),
    }))

    await expect(fetchSharedPrayer('missing-tok')).rejects.toThrow('Shared prayer not found')
  })

  it('calls GET /api/personal/search with AbortSignal, omits Bearer cookie-session, and ignores un-namespaced localStorage notes', async () => {
    const calls = []
    global.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), init })
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          success: true,
          query: '安静',
          total: 2,
          counts: { devotion: 1, personal_note: 1, sermon: 0, prayer: 0, minutes: 0, memory: 0 },
          groups: {
            devotion: [{ id: 'j-1', source: 'devotion', title: '旷野盼望', date: '2026-11-19', snippet: '在安静中等候神', scripture: '诗篇 46:10' }],
            personal_note: [{ id: 'n-1', source: 'personal_note', title: '守望随笔', date: '2026-11-19', snippet: '安静默想', scripture: '' }],
            sermon: [],
            prayer: [],
            minutes: [],
            memory: [],
          },
          results: [
            { id: 'j-1', source: 'devotion', title: '旷野盼望', date: '2026-11-19', snippet: '在安静中等候神', scripture: '诗篇 46:10' },
            { id: 'n-1', source: 'personal_note', title: '守望随笔', date: '2026-11-19', snippet: '安静默想', scripture: '' },
          ],
        }),
      }
    })

    // Seed un-namespaced cross-account localStorage keys that MUST NOT leak into searchPersonal
    localStorage.setItem('personal_notes', JSON.stringify([{ id: 'leaked-note', content: '他人的安静隐私笔记' }]))
    localStorage.setItem('journal_entries', JSON.stringify([{ id: 'leaked-journal', reflection: '他人的安静日记' }]))

    const controller = new AbortController()
    const res = await searchPersonal('安静', 'cookie-session', { signal: controller.signal, limit: 30 })

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('/api/personal/search?q=%E5%AE%89%E9%9D%99&limit=30&offset=0')
    expect(calls[0].init.headers.Authorization).toBeUndefined()
    expect(calls[0].init.credentials).toBe('same-origin')
    expect(calls[0].init.signal).toBe(controller.signal)
    expect(res.total).toBe(2)
    expect(res.results.map((r) => r.id)).toEqual(['j-1', 'n-1'])
  })

  it('propagates HTTP 401/403/500 errors from searchPersonal without swallowing failures', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 401,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ detail: 'Authentication required' }),
    }))

    await expect(searchPersonal('恩典', 'cookie-session')).rejects.toThrow('Authentication required')
  })

  it('never leaks Authorization: Bearer cookie-session across personal, prayer, formation, or speech APIs and passes X-Timezone on listFocusSessions', async () => {
    const captured = []
    global.fetch = vi.fn(async (url, init = {}) => {
      captured.push({ url: String(url), init })
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ items: [], sessions: [], transcript: '平安', ok: true }),
      }
    })

    await fetchPrayers(20, 0, 'cookie-session')
    await fetchJournals('cookie-session', 20, 0)
    await fetchPersonalNotes('cookie-session')
    await savePersonalNote({ id: 'n1', date: '2026-11-20', content: 'test' }, 'cookie-session')
    await deletePersonalNote('n1', 'cookie-session')
    await formationApi.prayerToday('cookie-session')
    await attentionApi.listFocusSessions({ limit: 10 }, 'cookie-session', 'Asia/Shanghai')

    const ac = new AbortController()
    const blob = new Blob(['audio-bytes'], { type: 'audio/ogg;codecs=opus' })
    const speechRes = await transcribeAudioBlob(blob, 'zh-CN', {
      token: 'cookie-session',
      signal: ac.signal,
      timeoutMs: 15000,
    })
    expect(speechRes.transcript).toBe('平安')

    for (const call of captured) {
      expect(call.init?.headers?.Authorization).toBeUndefined()
      expect(call.init?.credentials).toBe('same-origin')
    }
    const focusCall = captured.find((c) => c.url.includes('/attention/focus-sessions'))
    expect(focusCall.init.headers['X-Timezone']).toBe('Asia/Shanghai')
  })

  it.each(['timeout', 'caller abort', 'complete'])('keeps the transcription response body cancellable (%s)', async (scenario) => {
    vi.useFakeTimers()
    const caller = new AbortController()
    const cancellation = new DOMException('Recording cancelled', 'AbortError')
    const result = { transcript: '先核对识别结果', detected_language: 'zh-CN', provider: 'test' }
    const completed = vi.fn()
    const failed = vi.fn()
    let requestSignal, finishBody
    const json = vi.fn(() => new Promise((resolve, reject) => {
      finishBody = () => resolve(result)
      requestSignal.addEventListener('abort', () => reject(requestSignal.reason), { once: true })
    }))
    global.fetch = vi.fn(async (_url, { signal }) => {
      requestSignal = signal
      return { ok: true, headers: new Headers({ 'content-type': 'application/json' }), json }
    })

    const pending = transcribeAudioBlob(new Blob(['audio'], { type: 'audio/webm' }), {
      signal: caller.signal, timeoutMs: 30000,
    }).then(completed, failed)
    await vi.advanceTimersByTimeAsync(0)
    expect(json).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(29999)
    expect(requestSignal.aborted).toBe(false)
    expect(completed).not.toHaveBeenCalled()
    try {
      if (scenario === 'complete') {
        finishBody()
        await pending
        caller.abort(cancellation)
        await vi.advanceTimersByTimeAsync(1)
        expect(completed).toHaveBeenCalledOnce()
        expect(completed).toHaveBeenCalledWith({
          transcript: result.transcript, detectedLanguage: 'zh-CN', provider: 'test',
        })
        expect(requestSignal.aborted).toBe(false)
        expect(failed).not.toHaveBeenCalled()
        return
      }
      if (scenario === 'caller abort') caller.abort(cancellation)
      await vi.advanceTimersByTimeAsync(scenario === 'timeout' ? 1 : 0)
      expect.soft(requestSignal.aborted).toBe(true)
      expect(failed).toHaveBeenCalledOnce()
      if (scenario === 'timeout') expect(failed.mock.calls[0][0]).toMatchObject({ message: '语音转写超时，请稍后重试。', retryable: true })
      else expect(failed.mock.calls[0][0]).toBe(cancellation)
      expect(completed).not.toHaveBeenCalled()
    } finally {
      finishBody()
      await pending
    }
  })

  it('renders all returned groups in PersonalSearchPage, isolates memoryDeck by owner, and offers retry on failure', async () => {
    localStorage.setItem('bible-sphere-user', JSON.stringify({ id: 'user-alice' }))
    localStorage.setItem(
      'memory-deck-v1',
      JSON.stringify([
        { id: 'mem-alice', userId: 'user-alice', ref: '腓立比书 4:7', textCuv: '神所赐出人意外的平安' },
        { id: 'mem-bob', userId: 'user-bob', ref: '约翰福音 14:27', textCuv: '我留下平安给你们（Bob 私密卡片）' },
      ]),
    )

    let attempt = 0
    global.fetch = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) {
        return {
          ok: false,
          status: 500,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ detail: '数据库连接超时' }),
        }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          success: true,
          query: '平安',
          total: 5,
          counts: { devotion: 1, personal_note: 1, sermon: 1, prayer: 1, minutes: 1, memory: 0 },
          groups: {
            devotion: [{ id: 'd1', source: 'devotion', title: '晨更平安', date: '2026-11-20', snippet: '基督里的平安', scripture: '约 14:27' }],
            personal_note: [{ id: 'pn1', source: 'personal_note', title: '随笔记录', date: '2026-11-20', snippet: '心中的平安', scripture: '' }],
            sermon: [{ id: 's1', source: 'sermon', title: '主日讲道', date: '2026-11-17', snippet: '福音赐平安', scripture: '弗 2:14' }],
            prayer: [{ id: 'p1', source: 'prayer', title: '晚祷', date: '2026-11-19', snippet: '求赐家庭平安', scripture: '' }],
            minutes: [{ id: 'm1', source: 'minutes', title: '小组纪要', date: '2026-11-18', snippet: '彼此问安享平安', scripture: '' }],
            memory: [],
          },
          results: [],
        }),
      }
    })

    render(<PersonalSearchPage token="cookie-session" user={{ id: 'user-alice' }} onBack={() => {}} onOpenPanel={() => {}} />)

    const input = screen.getByPlaceholderText(/搜灵修日记/)
    fireEvent.change(input, { target: { value: '平安' } })

    const errAlert = await screen.findByTestId('personal-search-error', {}, { timeout: 2500 })
    expect(errAlert.textContent).toContain('数据库连接超时')

    fireEvent.click(screen.getByTestId('personal-search-retry'))

    await waitFor(() => {
      expect(screen.getByTestId('personal-search-group-devotion')).toBeTruthy()
      expect(screen.getByTestId('personal-search-group-personal_note')).toBeTruthy()
      expect(screen.getByTestId('personal-search-group-sermon')).toBeTruthy()
      expect(screen.getByTestId('personal-search-group-prayer')).toBeTruthy()
      expect(screen.getByTestId('personal-search-group-minutes')).toBeTruthy()
      expect(screen.getByTestId('personal-search-group-memory')).toBeTruthy()
    })

    expect(screen.getByText(/腓立比书/)).toBeTruthy()
    expect(screen.queryByText(/Bob 私密卡片/)).toBeNull()
  })

  it.each([
    ['truncated-json-200', 'zh', { ok: true, status: 200, type: 'application/json; charset=utf-8', jsonError: new SyntaxError('Unterminated string in JSON') }, '语音转写服务响应无效，请稍后重试。'],
    ['html-200', 'zh', { ok: true, status: 200, type: 'text/html; charset=utf-8', body: '<!doctype html>' }, '语音转写服务响应无效，请稍后重试。'],
    ['json-null-200', 'en', { ok: true, status: 200, type: 'application/json', body: null }, 'Invalid transcription response. Please try again or continue in text.'],
    ['json-array-200', 'zh', { ok: true, status: 200, type: 'application/json', body: [] }, '语音转写服务响应无效，请稍后重试。'],
    ['missing-transcript-200', 'zh', { ok: true, status: 200, type: 'application/json', body: { ok: true } }, '语音转写服务响应无效，请稍后重试。'],
    ['non-string-transcript-200', 'en', { ok: true, status: 200, type: 'application/json', body: { transcript: { bad: 1 } } }, 'Invalid transcription response. Please try again or continue in text.'],
    ['truncated-json-502', 'zh', { ok: false, status: 502, type: 'application/json', jsonError: new SyntaxError('Unexpected token <') }, '语音识别失败，请检查网络连接'],
    ['html-502-en', 'en', { ok: false, status: 502, type: 'text/html', body: '502 Bad Gateway' }, 'Speech transcription failed. Please try again or continue in text.'],
    ['json-null-500', 'zh', { ok: false, status: 500, type: 'application/json', body: null }, '语音识别失败，请检查网络连接'],
    ['blank-detail-500', 'zh', { ok: false, status: 500, type: 'application/json', body: { detail: '   ', error: '' } }, '语音识别失败，请检查网络连接'],
    ['gateway-timeout-504', 'zh', { ok: false, status: 504, type: 'text/html' }, '语音识别失败，请检查网络连接'],
    ['error-field-400', 'zh', { ok: false, status: 400, type: 'application/json', body: { error: '音频采样无效' } }, '音频采样无效'],
    ['fastapi-422-array', 'zh', { ok: false, status: 422, type: 'application/json', body: { detail: [{ loc: ['body', 'file'], msg: 'Field required' }, { msg: '   ' }] } }, 'Field required'],
    ['fastapi-422-empty-array', 'en', { ok: false, status: 422, type: 'application/json', body: { detail: [{}] } }, 'Speech transcription failed. Please try again or continue in text.'],
    ['status-503-zh', 'zh', { ok: false, status: 503, type: 'text/html', body: '503' }, '云转写未配置：请在后端设置 DEEPGRAM_API_KEY。'],
    ['status-503-en', 'en', { ok: false, status: 503, type: 'text/html', body: '503' }, 'Speech transcription is currently unavailable. Please try again or continue in text.'],
    ['status-413-zh', 'zh', { ok: false, status: 413, type: 'application/json', body: {} }, '录音太长，请缩短后重试。'],
    ['status-413-en', 'en', { ok: false, status: 413, type: 'application/json', body: {} }, 'Recording is too long. Shorten it and try again.'],
    ['status-415-zh', 'zh', { ok: false, status: 415, type: 'application/json', body: {} }, '当前音频格式不支持，请换浏览器或重试。'],
    ['status-415-en', 'en', { ok: false, status: 415, type: 'application/json', body: {} }, 'Audio format is not supported in this browser. Try another browser or continue in text.'],
  ])('guards transcribeAudioBlob gateway responses (%s)', async (_name, lang, fixture, expectedMessage) => {
    global.fetch = vi.fn(async () => ({
      ok: fixture.ok,
      status: fixture.status,
      headers: new Headers({ 'content-type': fixture.type }),
      json: async () => {
        if (fixture.jsonError) throw fixture.jsonError
        return fixture.body
      },
    }))
    const failure = await transcribeAudioBlob(new Blob(['audio'], { type: 'audio/mp4' }), { uiLang: lang })
      .catch((error) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe(expectedMessage)
    expect(failure.retryable === true).toBe([500, 502, 504].includes(fixture.status))
  })

  it('marks a transcription network failure as retryable', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await expect(transcribeAudioBlob(new Blob(['audio']))).rejects.toMatchObject({
      name: 'TypeError', message: 'Failed to fetch', retryable: true,
    })
  })

  it('preserves valid empty-speech transcripts, sanitizes non-string metadata, and localizes English timeouts', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ transcript: '   ', detected_language: 123, detectedLanguage: 'en-US', provider: '   ' }),
    }))
    const silent = await transcribeAudioBlob(new Blob(['audio'], { type: 'audio/mpeg' }), { uiLang: 'en' })
    expect(silent).toEqual({ transcript: '', detectedLanguage: 'en-US', provider: 'server' })

    vi.useFakeTimers()
    global.fetch = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const timed = transcribeAudioBlob(new Blob(['audio'], { type: 'audio/wav' }), { timeoutMs: 5000, uiLang: 'en' })
    const expectation = expect(timed).rejects.toThrow('Speech transcription timed out. Please try again.')
    await vi.advanceTimersByTimeAsync(5000)
    await expectation
  })
})
