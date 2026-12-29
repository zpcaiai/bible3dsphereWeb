import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import JdtChat from '../digital-human/JdtChat'
import { setToken } from '../../../auth'
import { setRuntimeLang, t } from '../../../i18n/runtime'
import { readFileSync } from 'node:fs'
import { createHash, webcrypto } from 'node:crypto'

const USER = { email: 'reader@example.test', tenant_id: 'church-a' }
const json = (data, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => data })
const answer = (reply = '一周可以分三次，每次学习一小时。') => ({
  agent: 'jdt', reply, state: 'DRAFT', contentReviewState: 'UNREVIEWED_AI_DRAFT', speechApproved: false,
})
let turns
let fetchMock

beforeAll(async () => {
  // Compile the lazy module before interaction assertions on cold Vitest workers.
  await import('../digital-human/JdtRealtimeInput')
})

beforeEach(() => {
  setRuntimeLang('zh'); setToken(null)
  turns = []
  fetchMock = vi.fn((url, options) => {
    if (String(url).endsWith('/meta')) return json({ jdtConfigured: true })
    turns.push(JSON.parse(options.body))
    return json(answer())
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setRuntimeLang('zh'); setToken(null) })

async function start(props = {}) {
  const result = render(<JdtChat user={USER} {...props} />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await screen.findByText('文字对话')
  fireEvent.click(screen.getByRole('checkbox'))
  return result
}
async function send(text) {
  fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
  await screen.findByText('一周可以分三次，每次学习一小时。')
}

describe('灵儿 digital-human conversation', () => {
  it.each(['guest male playing', 'guest female preparing', 'signed-in female', 'text mode', 'review required'])(
    'reads confirmed voice turns and respects interruption or text mode (%s)', async (scenario) => {
      const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
      const capture = vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
        this.reportCaptureState('LISTENING')
      })
      vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
        this.reportCaptureState('IDLE')
        this.onTranscript('我想听听你的看法')
      })
      const play = vi.fn(async () => {})
      const pause = vi.fn()
      vi.stubGlobal('Audio', class { play = play; pause = pause })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:confirmed-voice-reply' }
        static revokeObjectURL() {}
      })
      const guest = scenario !== 'signed-in female'
      const gender = scenario === 'guest male playing' ? 'male' : 'female'
      const preparing = scenario === 'guest female preparing'
      const read = scenario !== 'text mode' && scenario !== 'review required'
      const content = scenario === 'review required' ? '这段回答谈到医疗和用药。' : '春天有浅绿的叶子和淡粉的花。'
      let finishAudio
      const asset = { ok: true, blob: async () => new Blob(['reply audio']) }
      fetchMock.mockImplementation((url, init) => {
        if (url.endsWith('/meta')) return json({ jdtConfigured: true, jdt: { voiceSelection: true } })
        if (url.endsWith('/tts')) return preparing ? new Promise(resolve => { finishAudio = resolve }) : Promise.resolve(asset)
        turns.push({ url, init, body: JSON.parse(init.body) })
        return json(answer(content))
      })
      await start(guest ? { user: null, allowGuest: true } : {})
      fireEvent.change(screen.getByRole('combobox', { name: '回答声线' }), { target: { value: gender } })
      fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
      const pointer = (name) => fireEvent(screen.getByRole('button', { name: '按住说话' }),
        Object.assign(new Event(name, { bubbles: true, cancelable: true }), { pointerId: 7, button: 0, isPrimary: true }))
      pointer('pointerdown')
      pointer('pointerup')
      const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
      expect(draft.value).toBe('我想听听你的看法')
      expect(turns).toHaveLength(0)
      if (scenario === 'text mode') fireEvent.click(screen.getByRole('button', { name: '切换文字' }))
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
      await screen.findByText(content)
      expect(turns).toHaveLength(1)
      expect(turns[0].url).toBe(guest ? '/api/agent/jdt/guest/chat' : '/api/agent/chat')
      expect(turns[0].body.messages.at(-1).content).toBe('我想听听你的看法')
      expect(turns[0].body.prepareSpeech).toBeUndefined()
      if (guest) expect(turns[0].init.credentials).toBe('omit')
      const tts = fetchMock.mock.calls.filter(([url]) => url.endsWith('/tts'))
      expect(tts).toHaveLength(read ? 1 : 0)
      if (!read) {
        expect(play).not.toHaveBeenCalled()
        return
      }
      expect(JSON.parse(tts[0][1].body)).toMatchObject({ text: content, voice_gender: gender })
      if (!preparing) await waitFor(() => expect(play).toHaveBeenCalledOnce())
      if (scenario === 'guest male playing') {
        fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
        fireEvent.click(screen.getByRole('button', { name: '收起语音设置' }))
        expect(screen.getByRole('button', { name: '开启语音设置' }).getAttribute('aria-expanded')).toBe('false')
        expect(tts[0][1].signal.aborted).toBe(false)
        expect(play).toHaveBeenCalledOnce()
        expect(pause).not.toHaveBeenCalled()
      }
      pointer('pointerdown')
      expect(tts[0][1].signal.aborted).toBe(true)
      expect(capture).toHaveBeenCalledTimes(2)
      if (preparing) {
        await act(async () => { finishAudio(asset) })
        expect(play).not.toHaveBeenCalled()
      } else {
        expect(pause).toHaveBeenCalledOnce()
        expect(pause.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[1])
      }
      pointer('pointerup')
      expect(draft.value).toBe('我想听听你的看法')
      expect(turns).toHaveLength(1)
    },
  )

  it.each(['one reply only', 'switch voice mode'])('can skip pending automatic speech (%s)', async (action) => {
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      this.reportCaptureState('LISTENING')
    })
    vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
      this.reportCaptureState('IDLE')
      this.onTranscript('讲讲春天的风')
    })
    const play = vi.fn(async () => {})
    vi.stubGlobal('Audio', class { play = play; pause() {} })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:skip-one-reply' }
      static revokeObjectURL() {}
    })
    const tts = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['audio']) }))
    let completeReply, firstSignal
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/meta')) return json({ jdtConfigured: true })
      if (url.endsWith('/tts')) return tts(JSON.parse(init.body))
      turns.push(JSON.parse(init.body))
      if (turns.length === 2) return json(answer('第二条语音回复。'))
      firstSignal = init.signal
      return new Promise(resolve => { completeReply = resolve })
    })
    await start({ user: null, allowGuest: true })
    fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const recordAndSend = () => {
      const hold = screen.getByRole('button', { name: '按住说话' })
      fireEvent.click(hold)
      fireEvent.click(hold)
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    }
    recordAndSend()
    expect(turns).toHaveLength(1)
    fireEvent.change(draft, { target: { value: '下一个草稿' } })
    const skip = screen.getByRole('button', { name: '本次仅显示文字' })
    if (action === 'one reply only') {
      fireEvent.click(skip)
      expect(document.activeElement).toBe(draft)
    } else {
      fireEvent.click(screen.getByRole('button', { name: '切换文字' }))
      fireEvent.click(screen.getByRole('button', { name: '切换语音' }))
    }
    expect(screen.queryByRole('button', { name: '本次仅显示文字' })).toBeNull()
    expect(firstSignal.aborted).toBe(false)
    await act(async () => completeReply(await json(answer('第一条只显示文字。'))))
    expect(draft.value).toBe('下一个草稿')
    expect(tts).not.toHaveBeenCalled()

    const firstReply = screen.getByText('第一条只显示文字。').closest('article')
    fireEvent.click(firstReply.querySelector('.jdt-bubble-tts'))
    await waitFor(() => expect(play).toHaveBeenCalledOnce())
    expect(tts.mock.calls[0][0].text).toBe('第一条只显示文字。')
    fireEvent.change(draft, { target: { value: '' } })
    recordAndSend()
    await screen.findByText('第二条语音回复。')
    await waitFor(() => expect(play).toHaveBeenCalledTimes(2))
    expect(tts.mock.calls[1][0].text).toBe('第二条语音回复。')
    expect(turns).toHaveLength(2)
  })

  it('shows voice by default with a pinned photo and separate send row, and preserves text when switching', async () => {
    await start()
    const photo = screen.getByRole('img', { name: '灵儿头像' })
    const avatarRow = photo.closest('.jdt-compose-avatar')
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const send = screen.getByRole('button', { name: '发送 ↑' })
    expect(avatarRow?.nextElementSibling).toBe(draft)
    expect(photo.getAttribute('width')).toBe('96')
    expect(photo.getAttribute('height')).toBe('96')
    expect(avatarRow.querySelector('[data-visual-source="linger"] svg')).toBeTruthy()
    expect(document.querySelector('.jdt-persona .jdt-avatar')).toBeNull()
    expect(screen.getByRole('button', { name: '启用 3D 预览' }).closest('.jdt-compose-avatar')).toBe(avatarRow)
    expect(send.parentElement.classList.contains('jdt-send-row')).toBe(true)
    expect(screen.getByRole('button', { name: '按住说话' }).disabled).toBe(true)
    fireEvent.change(draft, { target: { value: '保留这段草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '切换文字' }))
    expect(screen.queryByRole('button', { name: '按住说话' })).toBeNull()
    expect(draft.value).toBe('保留这段草稿')
    fireEvent.click(screen.getByRole('button', { name: '切换语音' }))
    expect(screen.getByRole('button', { name: '按住说话' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '灵儿头像' })).toBe(photo)
  })

  it('selects the portrait model on entry and cancels a pending generic model on return', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    const existingFetch = fetchMock.getMockImplementation()
    const pending = []
    fetchMock.mockImplementation((url, options) => {
      if (!url.includes('/assets/digital-human/')) return existingFetch(url, options)
      pending.push({ url, signal: options.signal })
      return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
    })
    const props = { user: null, allowGuest: true }
    const { unmount } = await start(props)
    const choice = () => screen.queryByRole('combobox', { name: '3D 形象' })
    expect(choice()?.value).toBe('portrait')
    expect(Array.from(choice().options, option => option.text)).toEqual(['灵儿原貌', '通用模型'])
    await waitFor(() => expect(pending.some(request => request.url.endsWith('/linger-preview.json'))).toBe(true))
    expect(pending.every(request => request.url.endsWith('/linger-preview.json'))).toBe(true)

    fireEvent.change(choice(), { target: { value: 'expressive' } })
    expect(choice().value).toBe('expressive')
    const generic = () => pending.find(request => request.url.endsWith('/expressive/manifest.json'))
    await waitFor(() => expect(generic()?.signal.aborted).toBe(false))
    fireEvent.change(choice(), { target: { value: 'portrait' } })
    expect(generic().signal.aborted).toBe(true)
    expect(choice().value).toBe('portrait')
    fireEvent.click(screen.getByRole('button', { name: '关闭 3D 预览' }))
    expect(choice()).toBeNull()
    expect(pending.every(request => request.signal.aborted)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '启用 3D 预览' }))
    fireEvent.change(choice(), { target: { value: 'expressive' } })
    expect(choice().value).toBe('expressive')
    const loadingGeneric = () => pending.some(request => request.url.endsWith('/expressive/manifest.json') && !request.signal.aborted)
    await waitFor(() => expect(loadingGeneric()).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '关闭 3D 预览' }))
    expect(loadingGeneric()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '启用 3D 预览' }))
    expect(choice().value).toBe('expressive')
    await waitFor(() => expect(loadingGeneric()).toBe(true))
    unmount()
    expect(pending.every(request => request.signal.aborted)).toBe(true)
    await start(props)
    expect(choice().value).toBe('portrait')
    expect(screen.getByRole('button', { name: '按住说话' }).disabled).toBe(true)
  })

  it('keeps the portrait model selector hidden when 3D is unavailable', async () => {
    vi.stubGlobal('WebGL2RenderingContext', undefined)
    await start({ user: null, allowGuest: true })
    expect(screen.queryByRole('combobox', { name: '3D 形象' })).toBeNull()
    expect(screen.getByRole('img', { name: '灵儿头像' }).getAttribute('src')).toMatch(/\/linger\.webp$/)
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/assets/digital-human/'))).toBe(false)
  })

  it.each(['allow motion', 'reduce motion'])('selects a safe image while the 3D portrait loads (%s)', async (motion) => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: motion === 'reduce motion' })))
    const existingFetch = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((url, options) => {
      if (url.endsWith('/linger-preview.json')) return new Promise(() => {})
      return existingFetch(url, options)
    })
    await start({ user: null, allowGuest: true })
    const photo = screen.getByRole('img', { name: '灵儿头像' })
    const imageSource = () => screen.getByRole('img', { name: '灵儿头像' }).closest('picture')?.querySelector('source')
    expect(photo.getAttribute('src')).toMatch(/\/linger\.webp$/)
    expect(screen.getByRole('button', { name: '关闭 3D 预览' })).toBeTruthy()
    if (motion === 'allow motion') {
      expect(imageSource().getAttribute('srcset')).toMatch(/\/linger-preview-loop\.webp$/)
      expect(imageSource().getAttribute('media')).toBe('(prefers-reduced-motion: no-preference)')
      fireEvent.error(photo)
      expect(screen.getByRole('img', { name: '灵儿头像' }).getAttribute('src')).toMatch(/\/linger\.webp$/)
    }
    expect(imageSource()).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: '关闭 3D 预览' }))
    expect(imageSource()).toBeUndefined()
  })

  it.each(['release', 'cancel', 'permission pending'])(
    'holds recording only for the active gesture (%s)', async (scenario) => {
      const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
      const capture = vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
        this.reportCaptureState(scenario === 'permission pending' ? 'MIC_REQUESTED' : 'LISTENING')
      })
      const finish = vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
        this.reportCaptureState('IDLE')
        this.onTranscript('核对后的语音草稿')
      })
      const cancel = vi.spyOn(JdtVoiceSession.prototype, 'cancelCapture')
      await start()
      fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
      const hold = screen.getByRole('button', { name: '按住说话' })
      const pointer = (name) => fireEvent(hold, Object.assign(new Event(name, { bubbles: true, cancelable: true }),
        { pointerId: 7, button: 0, isPrimary: true }))
      pointer('pointerdown')
      expect(capture).toHaveBeenCalledWith(expect.objectContaining({ consent: true, autoStop: false }))
      expect(finish).not.toHaveBeenCalled()
      pointer(scenario === 'cancel' ? 'pointercancel' : 'pointerup')
      expect(finish).toHaveBeenCalledTimes(scenario === 'release' ? 1 : 0)
      expect(cancel).toHaveBeenCalledTimes(scenario === 'release' ? 0 : 1)
      expect(screen.getByRole('textbox', { name: '发给灵儿的消息' }).value)
        .toBe(scenario === 'release' ? '核对后的语音草稿' : '')
      expect(turns).toHaveLength(0)
    },
  )

  it.each([
    ['switching the local avatar', 'LISTENING'],
    ['switching the local avatar', 'TRANSCRIBING'],
    ['closing guest settings', 'LISTENING'],
    ['closing guest settings', 'TRANSCRIBING'],
  ])('keeps the voice draft when %s during %s', async (action, phase) => {
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    let session
    vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      session = this
      this.reportCaptureState('LISTENING')
    })
    const finish = vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
      this.reportCaptureState('TRANSCRIBING')
    })
    const reset = vi.spyOn(JdtVoiceSession.prototype, 'reset')
    await start({ user: null, allowGuest: true })
    fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
    const closingSettings = action === 'closing guest settings'
    if (closingSettings) fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
    const hold = screen.getByRole('button', { name: '按住说话' })
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '已有草稿' } })
    fireEvent.click(hold)
    if (phase === 'TRANSCRIBING') fireEvent.click(hold)

    if (closingSettings) {
      fireEvent.click(screen.getByRole('button', { name: '收起语音设置' }))
      expect(screen.getByRole('button', { name: '开启语音设置' }).getAttribute('aria-expanded')).toBe('false')
    } else {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '启用 3D 预览' }))
      })
      expect(screen.getByRole('button', { name: '关闭 3D 预览' }).getAttribute('aria-pressed')).toBe('true')
    }
    expect(reset).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
    expect(draft.value).toBe('已有草稿')
    if (phase === 'LISTENING') fireEvent.click(hold)
    expect(finish).toHaveBeenCalledOnce()
    act(() => {
      session.onTranscript('新转写')
      session.reportCaptureState('IDLE')
    })
    expect(draft.value).toBe('已有草稿\n新转写')
    expect(turns).toHaveLength(0)
  })

  it.each(['slide during capture', 'release above the button', 'slide before permission completes'])(
    'discards an upward recording gesture and keeps the draft (%s)', async (scenario) => {
      const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
      const awaitingPermission = scenario === 'slide before permission completes'
      vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
        this.reportCaptureState(awaitingPermission ? 'MIC_REQUESTED' : 'LISTENING')
      })
      const transcribe = vi.spyOn(JdtVoiceSession.prototype, 'stopCapture')
      const cancel = vi.spyOn(JdtVoiceSession.prototype, 'cancelCapture')
      await start({ user: null, allowGuest: true })
      fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
      const hold = screen.getByRole('button', { name: '按住说话' })
      const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
      fireEvent.change(draft, { target: { value: '保留原有草稿' } })
      const pointer = (type, clientY, pointerId = 7) => fireEvent(hold, Object.assign(
        new Event(type, { bubbles: true, cancelable: true }), { pointerId, button: 0, isPrimary: true, clientY },
      ))
      pointer('pointerdown', 160)
      pointer('pointermove', 70, 11)
      pointer('pointermove', 130)
      expect(cancel).not.toHaveBeenCalled()
      const earlyRelease = scenario === 'release above the button'
      pointer(earlyRelease ? 'pointerup' : 'pointermove', 90)
      expect(cancel).toHaveBeenCalledOnce()
      if (!earlyRelease) pointer('pointerup', 90)
      expect(transcribe).not.toHaveBeenCalled()
      expect(screen.getByText('已取消录音').getAttribute('role')).toBe('status')
      expect(draft.value).toBe('保留原有草稿')
      expect(turns).toHaveLength(0)
    },
  )

  it.each([
    ['Escape while recording', 'LISTENING', 'escape'],
    ['Escape at the limit', 'AWAITING_RELEASE', 'escape'],
    ['button before microphone permission', 'MIC_REQUESTED', 'button'],
    ['button at the limit', 'AWAITING_RELEASE', 'button'],
  ])('cancels recording from the composer without uploading (%s)', async (_, state, action) => {
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    const startCapture = vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      this.reportCaptureState(state)
    })
    const discard = vi.spyOn(JdtVoiceSession.prototype, 'cancelCapture')
    const upload = vi.spyOn(JdtVoiceSession.prototype, 'stopCapture')
    await start({ user: null, allowGuest: true })
    fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
    const hold = screen.getByRole('button', { name: '按住说话' })
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '键盘取消时保留的草稿' } })
    expect(fireEvent.keyDown(draft, { key: 'Escape' })).toBe(true)
    expect(discard).not.toHaveBeenCalled()
    fireEvent.click(hold, { detail: 0 })
    if (action === 'escape') {
      draft.focus()
      fireEvent.keyDown(draft, { key: 'Escape', isComposing: true })
      expect(discard).not.toHaveBeenCalled()
      expect(fireEvent.keyDown(draft, { key: 'Escape' })).toBe(false)
      expect(document.activeElement).toBe(draft)
    } else {
      const cancel = screen.getByRole('button', { name: '取消录音' })
      cancel.focus()
      fireEvent.click(cancel)
      expect(document.activeElement).toBe(hold)
    }
    expect(discard).toHaveBeenCalledOnce()
    expect(upload).not.toHaveBeenCalled()
    expect(screen.getByText('已取消录音').getAttribute('role')).toBe('status')
    expect(screen.queryByRole('button', { name: '取消录音' })).toBeNull()
    expect(draft.value).toBe('键盘取消时保留的草稿')
    expect(turns).toHaveLength(0)
    fireEvent.click(hold, { detail: 0 })
    expect(startCapture).toHaveBeenCalledTimes(2)
  })

  it.each(['button', 'Escape'])('cancels pending transcription from the composer via %s', async (action) => {
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      this.reportCaptureState('LISTENING')
    })
    vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
      return this.transcribeRecording(new Blob(['spoken audio'], { type: 'audio/webm' }), this.captureRevision)
    })
    await start({ user: null, allowGuest: true })
    const pending = []
    const response = (transcript) => ({
      ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ transcript }),
    })
    fetchMock.mockImplementation((url, init) => {
      if (!url.endsWith('/speech/transcribe')) return json(answer())
      return new Promise(resolve => pending.push({ signal: init.signal, resolve }))
    })
    fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
    const hold = screen.getByRole('button', { name: '按住说话' })
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const send = screen.getByRole('button', { name: '发送 ↑' })
    fireEvent.change(draft, { target: { value: '保留已编辑的草稿' } })
    const record = () => {
      fireEvent.click(hold)
      fireEvent.click(hold)
    }
    record()
    expect(pending).toHaveLength(1)
    expect(send.disabled).toBe(true)
    expect(pending[0].signal.aborted).toBe(false)
    if (action === 'button') {
      const cancel = screen.getByRole('button', { name: '取消转写' })
      cancel.focus()
      fireEvent.click(cancel)
      expect(document.activeElement).toBe(hold)
    } else {
      draft.focus()
      fireEvent.keyDown(draft, { key: 'Escape', isComposing: true })
      expect(pending[0].signal.aborted).toBe(false)
      fireEvent.keyDown(draft, { key: 'Escape' })
      expect(document.activeElement).toBe(draft)
    }
    expect(pending[0].signal.aborted).toBe(true)
    expect(screen.getByText('已取消转写').getAttribute('role')).toBe('status')
    expect(send.disabled).toBe(false)
    expect(draft.value).toBe('保留已编辑的草稿')

    record()
    expect(pending).toHaveLength(2)
    await act(async () => pending[0].resolve(response('过期的文字')))
    expect(draft.value).toBe('保留已编辑的草稿')
    expect(send.disabled).toBe(true)
    await act(async () => pending[1].resolve(response('新录音的文字')))
    expect(draft.value).toBe('保留已编辑的草稿\n新录音的文字')
    expect(send.disabled).toBe(false)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/agent/meta', '/api/speech/transcribe', '/api/speech/transcribe'])
  })

  it.each(['retry succeeds', 'retry fails', 'expires', 'discard', 'switch to text', 'revoke permission'])(
    'retains one failed recording briefly for an explicit transcription retry (%s)', async (outcome) => {
      const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
      const startCapture = vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
        this.reportCaptureState('LISTENING')
      })
      const stopCapture = vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
        return this.transcribeRecording(new Blob(['recorded clip'], { type: 'audio/webm' }), this.captureRevision)
      })
      await start({ user: null, allowGuest: true })
      vi.useFakeTimers()
      try {
        const drafts = []
        const result = (data, status) => ({
          ok: status === 200, status, headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => data,
        })
        const requests = vi.fn()
          .mockResolvedValueOnce(result({ detail: '转写服务暂时异常' }, 502))
          .mockResolvedValueOnce(outcome === 'retry succeeds'
            ? result({ transcript: '重试后识别到的内容' }, 200)
            : result({ detail: '再次转写失败' }, 502))
        fetchMock.mockImplementation((url, init) => {
          if (!url.endsWith('/speech/transcribe')) return json(answer())
          drafts.push(init.body.get('file').size)
          return requests()
        })
        fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
        const hold = screen.getByRole('button', { name: '按住说话' })
        const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
        fireEvent.change(draft, { target: { value: '保留原草稿' } })
        fireEvent.click(hold)
        await act(async () => { fireEvent.click(hold) })
        expect(requests).toHaveBeenCalledOnce()
        const retry = screen.getByRole('button', { name: '重试转写' })
        if (outcome.startsWith('retry')) {
          await act(async () => { fireEvent.click(retry) })
          expect(requests).toHaveBeenCalledTimes(2)
          expect(drafts).toEqual([13, 13])
          expect(document.activeElement).toBe(draft)
        } else {
          if (outcome === 'expires') {
            await act(async () => vi.advanceTimersByTimeAsync(29999))
            expect(screen.queryByRole('button', { name: '重试转写' })).toBe(retry)
            await act(async () => vi.advanceTimersByTimeAsync(1))
          } else if (outcome === 'discard') {
            fireEvent.click(screen.getByRole('button', { name: '丢弃录音' }))
          } else if (outcome === 'switch to text') {
            fireEvent.click(screen.getByRole('button', { name: '切换文字' }))
            fireEvent.click(screen.getByRole('button', { name: '切换语音' }))
          } else {
            fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
            const permission = screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。')
            fireEvent.click(permission)
            fireEvent.click(permission)
          }
          expect(requests).toHaveBeenCalledOnce()
        }
        expect(screen.queryByRole('button', { name: '重试转写' })).toBeNull()
        expect(startCapture).toHaveBeenCalledOnce()
        expect(stopCapture).toHaveBeenCalledOnce()
        expect(draft.value).toBe(outcome === 'retry succeeds' ? '保留原草稿\n重试后识别到的内容' : '保留原草稿')
        expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/chat'))).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('protects the first draft before filling an empty composer with a suggested question', async () => {
    await start({ user: null, allowGuest: true })
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const first = screen.getByRole('button', { name: /帮我安排一周学习计划/ })
    const next = screen.getByRole('button', { name: /和我聊聊最近的压力/ })
    fireEvent.change(draft, { target: { value: '已经写好的问题' } })
    expect(first.disabled).toBe(true)
    fireEvent.click(first)
    expect(draft.value).toBe('已经写好的问题')
    fireEvent.change(draft, { target: { value: '' } })
    expect(first.disabled).toBe(false)
    fireEvent.click(first)
    expect(draft.value).toBe('帮我安排一周学习计划')
    expect(document.activeElement).toBe(draft)
    expect(next.disabled).toBe(true)
    expect(turns).toHaveLength(0)
  })

  it('protects an empty composer from suggestions while recording or transcribing', async () => {
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      this.reportCaptureState('LISTENING')
    })
    vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
      this.reportCaptureState('TRANSCRIBING')
    })
    await start({ user: null, allowGuest: true })
    fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
    const hold = screen.getByRole('button', { name: '按住说话' })
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const first = screen.getByRole('button', { name: /帮我安排一周学习计划/ })
    fireEvent.click(hold)
    expect(first.disabled).toBe(true)
    fireEvent.click(first)
    expect(draft.value).toBe('')
    fireEvent.click(hold)
    expect(first.disabled).toBe(true)
    fireEvent.click(first)
    expect(draft.value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: '取消转写' }))
    expect(first.disabled).toBe(false)
    expect(turns).toHaveLength(0)
  })

  it('allows only the direct-entry guest mode to send without account credentials', async () => {
    setToken('existing-in-memory-session')
    const defaultRequest = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((url, config) => url.endsWith('/meta')
      ? json({ jdtConfigured: true, jdt: { voiceSelection: true, defaultVoiceGender: 'female' } })
      : defaultRequest(url, config))
    const view = render(<JdtChat user={null} />)
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
    view.rerender(<JdtChat user={null} allowGuest />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/agent/meta', expect.objectContaining({ credentials: 'omit' })))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '给我一个学习计划' } })
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    await send('每周只有两小时，怎么安排学习？')
    expect(fetchMock).toHaveBeenCalledWith('/api/agent/jdt/guest/chat', expect.objectContaining({
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
    }))
    expect(turns).toEqual([{ consent: true, messages: [{ role: 'user', content: '每周只有两小时，怎么安排学习？' }] }])
    fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
    expect(screen.getByRole('button', { name: '开始录音／监听打断' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))
    expect(screen.getByRole('button', { name: '开始录音／监听打断' }).disabled).toBe(false)
    expect(screen.getByRole('combobox', { name: '回答声线' })).toBeTruthy()
    expect(screen.queryByLabelText('语音输入方式')).toBeNull()
    expect(screen.queryByRole('button', { name: '设置语音、记忆与工具' })).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/agent/meta', '/api/agent/jdt/guest/chat'])
  })

  it.each(['sustained speech', 'incomplete echo cancellation', 'track changes'])(
    'keeps a qualified microphone during ordinary LiveKit duplex playback (%s)', async (scenario) => {
      const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
      let connection, audio, volume = 0, frame = 0
      let qualified = scenario !== 'incomplete echo cancellation'
      const track = { readyState: 'live', enabled: true, muted: false, getSettings: () => ({ echoCancellation: 'all' }) }
      const frames = new Map()
      const play = vi.fn(async () => {})
      const pause = vi.fn()
      vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
      vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
      vi.spyOn(LiveKitRealtimeSession.prototype, 'getDuplexMicrophone').mockImplementation(() => qualified ? track : null)
      vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
        connection = this
        this.setState('LISTENING')
      })
      const closeRoom = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockResolvedValue(undefined)
      vi.stubGlobal('MediaStream', class {})
      vi.stubGlobal('AudioContext', class {
        state = 'running'
        resume() { return Promise.resolve() }
        close() { return Promise.resolve() }
        createMediaStreamSource() { return { connect() {}, disconnect() {} } }
        createAnalyser() { return { disconnect() {}, getFloatTimeDomainData: (samples) => samples.fill(volume) } }
      })
      vi.stubGlobal('requestAnimationFrame', (callback) => { frames.set(++frame, callback); return frame })
      vi.stubGlobal('cancelAnimationFrame', (id) => frames.delete(id))
      vi.stubGlobal('Audio', class {
        constructor() { audio = this }
        play = play
        pause = pause
      })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:duplex' }
        static revokeObjectURL() {}
      })
      await start()
      fetchMock.mockImplementation((url) => {
        if (url.endsWith('/livekit/token')) return json({ token: 'test-room', url: 'wss://example.test' })
        if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
        if (url.endsWith('/tts')) return Promise.resolve({ ok: true, blob: async () => new Blob(['duplex reply']) })
        return json({ ...answer(), speechCandidate: { available: true, reviewState: 'OWNER_REVIEW_ALLOWED' } })
      })
      fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
      fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
      fireEvent.change(screen.getByLabelText('语音输入方式'), { target: { value: 'livekit-duplex' } })
      fireEvent.click(await screen.findByRole('button', { name: '开始实时转写' }))
      await screen.findByText('LISTENING')
      const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
      fireEvent.change(draft, { target: { value: '帮我安排学习计划' } })
      fireEvent.click(screen.getByRole('button', { name: '发出并听回复', exact: true }))
      await screen.findByText('正在朗读')
      expect(play).toHaveBeenCalledOnce()
      expect(closeRoom).toHaveBeenCalledTimes(qualified ? 0 : 1)
      if (!qualified) {
        act(() => audio.onended())
        expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/livekit/token'))).toHaveLength(1)
        return
      }
      const advance = (time, level) => act(() => {
        volume = level
        const pending = [...frames.values()]
        frames.clear()
        pending.forEach((callback) => callback(time))
      })
      advance(100, 0)
      expect(pause).not.toHaveBeenCalled()
      if (scenario === 'track changes') {
        qualified = false
        advance(120, 0)
      } else {
        advance(120, 0.15)
        advance(299, 0.15)
        expect(pause).not.toHaveBeenCalled()
        advance(300, 0.15)
      }
      expect(pause).toHaveBeenCalledOnce()
      expect(closeRoom).not.toHaveBeenCalled()
      act(() => connection.onFinalTranscript('这是我的追问'))
      expect(draft.value).toBe('这是我的追问')
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/agent/chat'))).toHaveLength(1)
    },
  )

  it.each(['media ends', 'system speech ends', 'system speech never starts', 'normal read', 'stop reading',
    'disconnect', 'switch input mode', 'revoke permission', 'hidden page', 'protected reply', 'earlier room close failed'])(
    'only continues a requested LiveKit turn after natural playback (%s)', async (scenario) => {
      const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
      vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
      vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
      const mic = vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
        this.setState('LISTENING')
      })
      let release, failClose, sendReply, audio, utterance
      const oldRoomClosed = new Promise((resolve, reject) => { release = resolve; failClose = reject })
      const disconnect = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect')
        .mockReturnValueOnce(oldRoomClosed).mockResolvedValue(undefined)
      const play = vi.fn(async () => {})
      vi.stubGlobal('Audio', class {
        constructor() { audio = this }
        play = play
        pause() {}
      })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:follow-up' }
        static revokeObjectURL() {}
      })
      vi.stubGlobal('speechSynthesis', { speak: (current) => { utterance = current }, cancel() {}, getVoices: () => [] })
      vi.stubGlobal('SpeechSynthesisUtterance', class {})
      const useSystemSpeech = scenario === 'system speech ends' || scenario === 'system speech never starts'
      const protectedReply = scenario === 'protected reply'
      const closeFailed = scenario === 'earlier room close failed'
      const reply = { ...answer(), speechCandidate: protectedReply
        ? { available: false, reviewState: 'INDEPENDENT_REVIEW_REQUIRED' }
        : { available: true, reviewState: 'OWNER_REVIEW_ALLOWED' } }
      const tts = vi.fn(() => useSystemSpeech ? json({}, 503)
        : Promise.resolve({ ok: true, blob: async () => new Blob(['reply audio']) }))
      const token = vi.fn(() => json({ token: 'test-room', url: 'wss://example.test' }))
      await start()
      fetchMock.mockImplementation((url) => {
        if (url.endsWith('/livekit/token')) return token()
        if (url.endsWith('/tts')) return tts()
        if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
        return closeFailed
          ? new Promise((resolve) => { sendReply = async () => resolve(await json(reply)) })
          : json(reply)
      })
      fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
      const permission = screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。')
      fireEvent.click(permission)
      const mode = screen.getByLabelText('语音输入方式')
      fireEvent.change(mode, { target: { value: 'livekit' } })
      fireEvent.click(await screen.findByRole('button', { name: '开始实时转写' }))
      await screen.findByText('LISTENING')
      const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
      fireEvent.change(draft, { target: { value: '帮我安排学习计划' } })
      fireEvent.click(screen.getByRole('button', {
        name: scenario === 'normal read' ? '发出并听回复' : '发出并听回复，听完继续转写', exact: true,
      }))
      if (closeFailed) {
        await act(async () => failClose(new Error('LiveKit close failed')))
        await act(sendReply)
      }
      await screen.findByText('一周可以分三次，每次学习一小时。')
      expect(disconnect).toHaveBeenCalledOnce()
      expect(tts).not.toHaveBeenCalled()
      expect(token).toHaveBeenCalledOnce()
      fireEvent.change(draft, { target: { value: '保留下一轮草稿' } })
      if (!closeFailed) await act(async () => release())
      if (closeFailed) {
        expect(await screen.findByText('实时语音未断开，已暂停朗读。')).toBeTruthy()
        expect(tts).not.toHaveBeenCalled()
      } else if (protectedReply) {
        expect(screen.getByText('朗读需独立人工内容审核。')).toBeTruthy()
        expect(tts).not.toHaveBeenCalled()
      } else if (useSystemSpeech) {
        await waitFor(() => expect(utterance).toBeTruthy())
        if (scenario === 'system speech ends') act(() => utterance.onstart())
        expect(mic).toHaveBeenCalledOnce()
        act(() => utterance.onend())
      } else {
        await waitFor(() => expect(play).toHaveBeenCalledOnce())
        const ended = audio.onended
        expect(mic).toHaveBeenCalledOnce()
        if (scenario === 'stop reading') fireEvent.click(screen.getByRole('button', { name: /停止朗读/ }))
        if (scenario === 'disconnect') fireEvent.click(screen.getByRole('button', { name: '断开实时语音' }))
        if (scenario === 'switch input mode') {
          fireEvent.change(mode, { target: { value: 'recording' } })
          fireEvent.change(mode, { target: { value: 'livekit' } })
        }
        if (scenario === 'revoke permission') {
          fireEvent.click(permission)
          fireEvent.click(permission)
        }
        if (scenario === 'hidden page') fireEvent(window, new Event('pagehide'))
        act(() => { ended(); ended() })
      }
      const restarts = scenario === 'media ends' || scenario === 'system speech ends'
      if (restarts) await screen.findByText('LISTENING')
      else await act(async () => {})
      expect(mic).toHaveBeenCalledTimes(restarts ? 2 : 1)
      expect(token).toHaveBeenCalledTimes(restarts ? 2 : 1)
      expect(draft.value).toBe('保留下一轮草稿')
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/agent/chat'))).toHaveLength(1)
    },
  )

  it.each(['ordinary', 'plain send', 'independent review', 'no review state', 'voice closed', 'input mode changed', 'answer stopped'])(
    'plays only the requested ordinary reply (%s)', async (scenario) => {
      const content = '一周可以分三次，每次学习一小时。'
      const play = vi.fn(async () => {})
      vi.stubGlobal('Audio', class {
        play = play
        pause() {}
      })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:voice-reply' }
        static revokeObjectURL() {}
      })
      await start()
      let resolveReply
      fetchMock.mockImplementation((url) => {
        if (url.endsWith('/agent/chat')) return new Promise((resolve) => { resolveReply = resolve })
        if (url.endsWith('/tts')) return Promise.resolve({ ok: true, blob: async () => new Blob(['voice reply']) })
        if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
        return json({})
      })
      fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
      const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
      fireEvent.change(draft, { target: { value: '帮我安排学习计划' } })
      const plain = scenario === 'plain send'
      expect(screen.getAllByRole('button', { name: /^发送/ })).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: plain ? '发送 ↑' : '发出并听回复' }))
      const chatCall = fetchMock.mock.calls.find(([url]) => url.endsWith('/agent/chat'))
      const request = JSON.parse(chatCall[1].body)
      if (plain) expect(request.prepareSpeech).not.toBe(true)
      else expect(request.prepareSpeech).toBe(true)
      fireEvent.change(draft, { target: { value: '保留新草稿' } })
      if (scenario === 'voice closed') fireEvent.click(screen.getByRole('button', { name: /收起语音/ }))
      if (scenario === 'input mode changed') fireEvent.change(screen.getByRole('combobox', { name: '语音输入方式' }), { target: { value: 'livekit' } })
      if (scenario === 'answer stopped') fireEvent.click(screen.getByRole('button', { name: '停止回答' }))
      const speechCandidate = scenario === 'no review state' ? { available: false }
        : scenario === 'independent review' ? { available: false, reviewState: 'INDEPENDENT_REVIEW_REQUIRED' }
          : { available: true, reviewState: 'OWNER_REVIEW_ALLOWED' }
      await act(async () => {
        resolveReply(await json({ ...answer(content), speechCandidate }))
      })
      if (scenario === 'answer stopped') expect(screen.queryByText(content)).toBeNull()
      else expect(await screen.findByText(content)).toBeTruthy()
      const ttsCalls = fetchMock.mock.calls.filter(([url]) => url.endsWith('/tts'))
      expect(ttsCalls).toHaveLength(scenario === 'ordinary' ? 1 : 0)
      expect(play).toHaveBeenCalledTimes(scenario === 'ordinary' ? 1 : 0)
      if (scenario === 'ordinary') expect(JSON.parse(ttsCalls[0][1].body).text).toBe(content)
      if (scenario === 'independent review') expect(screen.getByText('朗读需独立人工内容审核。')).toBeTruthy()
      if (scenario === 'no review state') expect(screen.getByRole('alert').textContent).toContain('未能自动朗读')
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/agent/jdt/speech'))).toHaveLength(0)
      expect(draft.value).toBe('保留新草稿')
    },
  )

  it.each(['deadline', 'start', 'cancel'])('waits for browser speech to start before announcing playback (%s)', async (scenario) => {
    let utterance
    const cancel = vi.fn()
    const speak = vi.fn((next) => { utterance = next })
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(text) { this.text = text }
    })
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] })
    await start()
    fetchMock.mockImplementation((url) => url.endsWith('/tts') ? json({}, 503) : json(answer('不把读书计划说得太复杂。')))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '先问学习计划' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    const article = (await screen.findByText('不把读书计划说得太复杂。')).closest('article')
    const read = article.querySelector('.jdt-bubble-tts')
    const avatar = document.querySelector('.jdt-avatar')
    fireEvent.change(draft, { target: { value: '保留草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))

    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(read) })
      expect(speak).toHaveBeenCalledOnce()
      expect.soft(avatar.dataset.speaking).toBe('false')
      expect.soft(avatar.dataset.viseme).toBe('REST')
      expect(screen.getByText('正在生成语音')).toBeTruthy()
      expect(read.getAttribute('aria-pressed')).toBe('true')
      cancel.mockClear()

      await act(() => vi.advanceTimersByTimeAsync(14999))
      expect(read.getAttribute('aria-pressed')).toBe('true')
      const lateStart = utterance.onstart
      if (scenario === 'start') {
        act(() => utterance.onstart?.())
        await act(() => vi.advanceTimersByTimeAsync(1))
        expect(avatar.dataset.speaking).toBe('true')
        expect(cancel).not.toHaveBeenCalled()
        expect(read.getAttribute('aria-pressed')).toBe('true')
        act(() => utterance.onend())
      } else if (scenario === 'cancel') {
        fireEvent.click(read)
        await act(() => vi.advanceTimersByTimeAsync(15000))
        expect(screen.queryByText('语音朗读未能完成，已保留文字内容。', { exact: true })).toBeNull()
        expect(cancel).toHaveBeenCalledOnce()
      } else {
        await act(() => vi.advanceTimersByTimeAsync(1))
        expect(screen.getByText('语音朗读未能完成，已保留文字内容。', { exact: true })).toBeTruthy()
        expect(cancel).toHaveBeenCalledOnce()
      }
      act(() => lateStart?.())
      expect(read.getAttribute('aria-pressed')).toBe('false')
      expect(avatar.dataset.speaking).toBe('false')
      expect(draft.value).toBe('保留草稿')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    'speech', 'manual stop', 'silent finish', 'pending playback', 'media error', 'recorder error',
    'echo disabled', 'echo unknown', 'remote-only echo', 'full echo cancellation',
    'browser full echo', 'browser generic echo', 'browser disabled echo', 'browser queued',
  ])('handles ordinary playback interruption with %s', async (action) => {
    let audio, level = 0
    let frameId = 0
    const frames = new Map()
    const startRecorder = vi.fn()
    const stopTrack = vi.fn()
    const browserFallback = action.startsWith('browser ')
    const browserQueued = action === 'browser queued'
    const systemSpeech = browserFallback && !browserQueued
    const echoCancellation = action === 'echo disabled' || action === 'browser disabled echo' ? false
      : action === 'echo unknown' ? undefined
        : action === 'remote-only echo' ? 'remote-only'
          : action === 'full echo cancellation' || action === 'browser full echo' ? 'all' : true
    const track = { readyState: 'live', stop: stopTrack, getSettings: () => ({ echoCancellation }) }
    const mic = vi.fn(async () => ({ getTracks: () => [track] }))
    const upload = vi.fn(async () => Response.json({ transcript: '新问题' }))
    const synthSpeak = vi.fn((utterance) => { if (systemSpeech) utterance.onstart?.() })
    const synthCancel = vi.fn()
    vi.stubGlobal('speechSynthesis', { speak: synthSpeak, cancel: synthCancel, paused: false, getVoices: () => [] })
    vi.stubGlobal('SpeechSynthesisUtterance', class {})
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('requestAnimationFrame', (callback) => { frames.set(++frameId, callback); return frameId })
    vi.stubGlobal('cancelAnimationFrame', (id) => frames.delete(id))
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: mic } })
    vi.stubGlobal('AudioContext', class {
      resume() { return Promise.resolve() }
      close() { return Promise.resolve() }
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {}, getFloatTimeDomainData: (samples) => samples.fill(level) } }
    })
    vi.stubGlobal('MediaRecorder', class {
      state = 'inactive'
      static isTypeSupported() { return true }
      start() {
        if (action === 'recorder error') throw new Error('录音设备忙')
        this.state = 'recording'; startRecorder()
      }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['speech'], { type: 'audio/webm' }) })
        this.onstop?.()
      }
    })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:interruption' }
      static revokeObjectURL() {}
    })
    const play = action === 'pending playback' ? new Promise(() => {}) : Promise.resolve()
    vi.stubGlobal('Audio', class {
      constructor() { audio = this }
      pause = vi.fn()
      play = vi.fn(() => play)
      removeAttribute() {}
      load() {}
    })
    await start()
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/tts') && browserFallback) return Promise.resolve(new Response(null, { status: 503 }))
      if (url.endsWith('/tts')) return Promise.resolve({ ok: true, blob: async () => new Blob(['audio']) })
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/speech/transcribe')) return upload()
      return json(answer())
    })
    await send('先听一条普通回答')
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留草稿' } })
    const reply = screen.getByText('一周可以分三次，每次学习一小时。').closest('article')
    fireEvent.click(reply.querySelector('.jdt-bubble-tts'))
    await waitFor(() => expect(browserFallback ? synthSpeak : audio?.play).toHaveBeenCalledOnce())
    const stopPlayback = browserFallback ? synthCancel : audio.pause
    stopPlayback.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    await waitFor(() => expect(mic).toHaveBeenCalledOnce())
    await act(async () => {})

    expect.soft(mic).toHaveBeenCalledWith({
      audio: { echoCancellation: systemSpeech ? { ideal: 'all' } : true, noiseSuppression: true, autoGainControl: true },
    })
    if (action === 'pending playback' || browserQueued) {
      expect(stopPlayback).toHaveBeenCalledOnce()
      expect(startRecorder).toHaveBeenCalledOnce()
      return
    }

    if (echoCancellation !== 'all' && (systemSpeech || echoCancellation !== true)) {
      expect(stopPlayback).toHaveBeenCalledOnce()
      expect(startRecorder).not.toHaveBeenCalled()
      expect(screen.getByText('正在监听，请继续提问。', { exact: true })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '结束监听' }))
      expect(stopTrack).toHaveBeenCalledOnce()
      expect(upload).not.toHaveBeenCalled()
      expect(draft.value).toBe('保留草稿')
      return
    }

    const advance = (time, amplitude) => act(() => {
      level = amplitude
      const scheduled = [...frames.values()]
      frames.clear()
      scheduled.forEach((callback) => callback(time))
    })
    await advance(100, 0)
    expect.soft(stopPlayback).not.toHaveBeenCalled()
    expect.soft(startRecorder).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()

    if (action === 'media error') {
      act(() => audio.onerror())
      expect(audio.pause).toHaveBeenCalledOnce()
      expect(synthSpeak).not.toHaveBeenCalled()
      expect(screen.getByRole('alert').textContent).toContain('语音朗读未能完成')
      expect(startRecorder).not.toHaveBeenCalled()
      return
    }
    if (action === 'manual stop') {
      const stop = reply.querySelector('.jdt-bubble-tts')
      expect(stop.disabled).toBe(false)
      fireEvent.click(stop)
      expect(audio.pause).toHaveBeenCalledOnce()
      expect(startRecorder).not.toHaveBeenCalled()
      expect(stopTrack).not.toHaveBeenCalled()
      return
    }
    if (action === 'silent finish') {
      fireEvent.click(screen.getByRole('button', { name: '结束监听' }))
      expect(stopTrack).toHaveBeenCalledOnce()
      expect(audio.pause).not.toHaveBeenCalled()
      expect(upload).not.toHaveBeenCalled()
      expect(draft.value).toBe('保留草稿')
      return
    }

    await advance(200, 0.15)
    await advance(379, 0.15)
    expect(stopPlayback).not.toHaveBeenCalled()
    expect(startRecorder).not.toHaveBeenCalled()
    await advance(380, 0.15)
    expect(stopPlayback).toHaveBeenCalledOnce()
    if (action === 'recorder error') {
      expect(screen.getByRole('alert').textContent).toContain('录音设备忙')
      expect(stopTrack).toHaveBeenCalledOnce()
      expect(upload).not.toHaveBeenCalled()
      return
    }
    expect(startRecorder).toHaveBeenCalledOnce()
    expect(stopPlayback.mock.invocationCallOrder[0]).toBeLessThan(startRecorder.mock.invocationCallOrder[0])
    fireEvent.click(screen.getByRole('button', { name: '结束录音' }))
    await waitFor(() => expect(draft.value).toBe('保留草稿\n新问题'))
    expect(upload).toHaveBeenCalledOnce()
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/agent/chat'))).toHaveLength(1)
  })

  it.each([
    [403, '偏好记忆未启用或已撤回同意', false],
    [409, '偏好或记忆同意已改变，本轮回答已丢弃，请重新提问', true],
    [403, '缺少本轮检索同意', null],
  ])('reconciles rejected memory before allowing it back into a retry (%i, %s)', async (status, detail, refreshedConsent) => {
    await start()
    const memoryRead = vi.fn()
    const requests = []
    let finishRead
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) {
        memoryRead()
        if (memoryRead.mock.calls.length === 1) return json({ enabled: true, items: [] })
        return new Promise((resolve) => { finishRead = () => resolve(json({ enabled: refreshedConsent, items: [] })) })
      }
      if (url.endsWith('/agent/chat')) {
        requests.push(JSON.parse(init.body))
        return requests.length === 1
          ? json({ detail }, status)
          : json(answer(`读取确认回答-${requests.length}`))
      }
      return json({})
    })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByText('语音、记忆与工具', { exact: true }))
    const consent = screen.getByLabelText('我同意保存并使用偏好记忆')
    await waitFor(() => expect(consent.checked).toBe(true))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const sendQuestion = (text) => {
      fireEvent.change(draft, { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    }
    sendQuestion('第一条记忆测试问题')
    await screen.findByText(detail)
    expect(requests).toHaveLength(1)
    expect(requests[0].useMemory).toBe(true)
    if (refreshedConsent === null) {
      expect(memoryRead).toHaveBeenCalledOnce()
      expect(consent.disabled).toBe(false)
    } else {
      expect.soft(memoryRead).toHaveBeenCalledTimes(2)
      expect.soft(consent.disabled).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: '重试这条消息' }))
    await screen.findByText('读取确认回答-2')
    expect.soft(requests[1].useMemory).toBe(refreshedConsent === null)
    expect(requests[1].messages).toEqual(requests[0].messages)
    if (refreshedConsent !== null && finishRead) {
      await act(async () => { finishRead() })
      await waitFor(() => expect(consent.disabled).toBe(false))
      expect(consent.checked).toBe(refreshedConsent)
      sendQuestion('重新读取后的问题')
      await screen.findByText('读取确认回答-3')
      expect(requests[2].useMemory).toBe(refreshedConsent)
      expect(memoryRead).toHaveBeenCalledTimes(2)
    }
  })

  it('sends a new turn without memory while a consent revocation is unconfirmed', async () => {
    await start()
    const sent = vi.fn()
    let confirm
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) return json({ enabled: true, items: [] })
      if (url.endsWith('/memory/consent')) return new Promise((resolve) => {
        expect(JSON.parse(init.body)).toEqual({ enabled: false })
        confirm = () => resolve(json({ enabled: false, items: [] }))
      })
      if (url.endsWith('/agent/chat')) sent(JSON.parse(init.body))
      return json(answer())
    })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByText('语音、记忆与工具', { exact: true }))
    const consent = screen.getByLabelText('我同意保存并使用偏好记忆')
    await waitFor(() => expect(consent.checked).toBe(true))
    fireEvent.click(consent)
    await send('帮我安排接下来一周的学习。')
    expect.soft(sent).toHaveBeenCalledOnce()
    expect.soft(sent.mock.calls[0][0].useMemory).toBe(false)
    await act(async () => { confirm() })
    expect(consent.checked).toBe(false)
    expect(screen.getByText('一周可以分三次，每次学习一小时。')).toBeTruthy()
  })

  it.each([true, false])('reconciles pending memory when settings are reopened (server commit: %s)', async (committed) => {
    await start()
    const readMemory = vi.fn()
    const sent = vi.fn()
    let enabled = true
    let originalSignal, settleRevocation
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) {
        readMemory(enabled)
        return json({ enabled, items: [] })
      }
      if (url.endsWith('/memory/consent')) return new Promise((resolve) => {
        originalSignal = init.signal
        settleRevocation = () => {
          enabled = !committed
          resolve(committed ? json({ enabled, items: [] }) : json({ detail: '变更失败' }, 503))
        }
      })
      if (url.endsWith('/agent/chat')) {
        sent(JSON.parse(init.body))
        return json(answer(`设置生命周期回复-${sent.mock.calls.length}`))
      }
      return json(answer())
    })
    const settings = screen.getByRole('button', { name: '设置语音、记忆与工具' })
    const consent = () => screen.getByLabelText('我同意保存并使用偏好记忆')
    const open = () => {
      fireEvent.click(settings)
      fireEvent.click(screen.getByText('语音、记忆与工具', { exact: true }))
    }
    const ask = async (index) => {
      fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: `设置生命周期问题-${index}` } })
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
      await screen.findByText(`设置生命周期回复-${index}`)
    }

    open()
    await waitFor(() => expect(consent().checked).toBe(true))
    fireEvent.click(consent())
    expect(originalSignal).toBeTruthy()
    fireEvent.click(settings)
    await act(async () => {})
    open()
    await act(async () => {})

    expect.soft(originalSignal.aborted).toBe(false)
    expect.soft(readMemory).toHaveBeenCalledOnce()
    expect.soft(consent().disabled).toBe(true)
    await ask(1)
    expect.soft(sent.mock.calls[0][0].useMemory).toBe(false)

    await act(async () => { settleRevocation() })
    expect(readMemory.mock.calls).toEqual([[true], [!committed]])
    expect(consent().disabled).toBe(false)
    expect(consent().checked).toBe(!committed)
    await ask(2)
    expect(sent.mock.calls[1][0].useMemory).toBe(!committed)
  })

  it.each([
    ['in-flight edits', '手写草稿', '手写草稿加上补充', '新的语音内容', '手写草稿加上补充\n新的语音内容'],
    ['existing newline', '手写草稿\n', '手写草稿\n', '新的语音内容', '手写草稿\n新的语音内容'],
    ['character limit', '原'.repeat(3996), '原'.repeat(3996), '补充😊', '原'.repeat(3996) + '\n补充😊'],
    ['no room for a transcript', '原'.repeat(3998), '原'.repeat(3998), '😊', '原'.repeat(3998) + '\n😊'],
  ])('preserves the draft on recording retry with %s', async (_case, original, latest, transcript, expected) => {
    const microphoneStop = vi.fn()
    class AudioContext {
      resume() { return Promise.resolve() }
      close() { return Promise.resolve() }
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
      createAnalyser() { return { disconnect: vi.fn() } }
    }
    class Recorder {
      static isTypeSupported() { return true }
      mimeType = 'audio/webm;codecs=opus'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['recording'], { type: this.mimeType }) })
        void this.onstop?.()
      }
    }
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('AudioContext', AudioContext)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: microphoneStop }] }) } })
    await start()
    const speechResponse = (data, status = 200) => ({
      ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => data,
    })
    const upload = vi.fn()
      .mockResolvedValueOnce(speechResponse({ detail: '语音转写暂时失败' }, 502))
    let resolveRetry
    upload.mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve }))
    fetchMock.mockImplementation(async (url, init = {}) => {
      if (url.endsWith('/speech/transcribe')) return upload()
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/agent/chat')) {
        turns.push(JSON.parse(init.body))
        return json(answer())
      }
      return json({})
    })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const field = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(field, { target: { value: original } })

    const startRecording = () => fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    const stopRecording = async () => fireEvent.click(await screen.findByRole('button', { name: '结束录音' }))
    startRecording()
    await stopRecording()
    const failure = await screen.findByText('语音转写暂时失败')
    expect(field.value).toBe(original)

    startRecording()
    await screen.findByRole('button', { name: '结束录音' })
    expect.soft(document.body.contains(failure)).toBe(false)
    await stopRecording()
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2))
    fireEvent.change(field, { target: { value: latest } })
    await act(async () => resolveRetry(speechResponse({ transcript })))
    expect(field.value).toBe(expected)
    expect(microphoneStop).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/agent/chat'))).toBe(false)
    const sendButton = screen.getByRole('button', { name: '发送 ↑' })
    if (expected.length <= 4000) {
      expect(sendButton.disabled).toBe(false)
      expect(field.getAttribute('aria-invalid')).toBeNull()
      return
    }
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('草稿超过 4000 字符，删减后即可发送。').getAttribute('role')).toBe('status')
    expect(sendButton.disabled).toBe(true)
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.submit(field.closest('form'))
    expect(turns).toHaveLength(0)
    const shortened = expected.slice(expected.length - 4000)
    fireEvent.change(field, { target: { value: shortened } })
    expect(sendButton.disabled).toBe(false)
    expect(field.getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText('草稿超过 4000 字符，删减后即可发送。')).toBeNull()
    fireEvent.click(sendButton)
    await screen.findByText('一周可以分三次，每次学习一小时。')
    expect(turns).toHaveLength(1)
    expect(turns[0].messages.at(-1).content).toBe(shortened)
  })

  it.each(['original', 'normalized', 'invalid-original'])('uses the exact %s provider timestamp contract for visible playback cues', async (mode) => {
    await start()
    const bytes = new Uint8Array(128).fill(7)
    const timing = {kind:'PROVIDER_CHARACTER_ALIGNMENT',phonemeVisemes:false,
      characters:['Ni','Hao'],starts:[0,0.3],ends:[0.3,0.6],normalization:'PROVIDER_NORMALIZED'}
    const originalTiming = mode === 'normalized' ? null : mode === 'invalid-original' ? {kind:'invalid'} :
      {...timing,characters:['你','好'],normalization:'PROVIDER_ORIGINAL'}
    const bundle = {contentType:'audio/mpeg',audioBase64:Buffer.from(bytes).toString('base64'),
      audioSha256:createHash('sha256').update(bytes).digest('hex'),timing,originalTiming}
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/memory')) return json({enabled:false,items:[]})
      if (url.endsWith('/runtime')) return json({voice:{configured:true},livekit:{configured:false}})
      if (url.endsWith('/speech')) return Promise.resolve({ok:true,headers:new Headers({'content-type':'application/json'}),json:async()=>bundle})
      return json({...answer('你好'),speechCandidate:{available:true,token:'a'.repeat(43)}})
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置',{exact:false})
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    fireEvent.change(screen.getByRole('textbox',{name:'发给灵儿的消息'}),{target:{value:'问候一下'}})
    fireEvent.click(screen.getByText('发送 ↑'))
    await screen.findByText('你好')
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    let frame
    const decode = vi.fn(async () => ({duration:1}))
    class Context {
      currentTime=0;destination={}
      resume(){return Promise.resolve()}
      close(){return Promise.resolve()}
      decodeAudioData=decode
      createBufferSource(){return {connect(){},start(){},stop(){},disconnect(){}}}
      createAnalyser(){return {connect(){},disconnect(){},getFloatTimeDomainData(values){values.fill(0.1)}}}
    }
    vi.stubGlobal('AudioContext',Context);vi.stubGlobal('crypto',webcrypto)
    vi.stubGlobal('requestAnimationFrame',(callback)=>{frame=callback;return 1})
    fireEvent.click(screen.getByText('朗读本条回答'))
    if (mode === 'invalid-original') {
      await screen.findByText('无效的逐字时间戳。')
      expect(decode).not.toHaveBeenCalled()
      expect(screen.queryByLabelText('音频逐字对齐文本')).toBeNull()
      return
    }
    await waitFor(()=>expect(frame).toBeTypeOf('function'))
    act(()=>frame())
    const caption=screen.getByLabelText('音频逐字对齐文本')
    expect(caption.querySelector('mark').textContent).toBe(mode==='original'?'你':'Ni')
    expect(caption.textContent).toContain(mode==='original'?'原文逐字时间轴':'服务商归一化文本时间轴')
  })

  it('uses the supplied portrait while retaining the jdt conversation identity', async () => {
    await start()
    const portrait = screen.getByRole('img', {name:'灵儿头像'})
    expect(portrait.getAttribute('src')).toBe('/assets/digital-human/xiaodi/linger.webp')
    expect(portrait.closest('[data-persona="jdt"]').dataset.visualSource).toBe('linger')
    const metadata=JSON.parse(readFileSync('public/assets/digital-human/xiaodi/linger-preview.json','utf8'))
    const bytes=readFileSync(`public${portrait.getAttribute('src')}`)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(metadata.sourcePortraitSha256)
    expect(metadata.reviewState).toBe('PREVIEW_ONLY')
    expect(metadata.productionApproved).toBe(false)
    await send('安排学习')
    expect(turns[0].agent).toBe('jdt')
    expect(fetchMock.mock.calls.some(([url])=>String(url).includes('/avatar/token'))).toBe(false)
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('can retry the supplied image without changing consent or blocking the text conversation', async () => {
    await start()
    fireEvent.error(screen.getByRole('img',{name:'灵儿头像'}))
    expect(screen.getByRole('img',{name:'灵儿头像暂不可用'})).toBeTruthy()
    expect(screen.getByRole('checkbox').checked).toBe(true)
    await send('学习计划')
    fireEvent.click(screen.getByRole('button',{name:'重试头像'}))
    expect(screen.getByRole('img',{name:'灵儿头像'}).getAttribute('src')).toBe('/assets/digital-human/xiaodi/linger.webp')
    expect(screen.getByRole('checkbox').checked).toBe(true)
    expect(turns).toHaveLength(1)
  })

  it('requires separate avatar consent and reviewed runtime, creates no vendor frame before reviewed playback, and clears opt-in', async () => {
    await start()
    let configured = false
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true }, avatar: { lipSync: { configured, voiceProfileSha256: 'a'.repeat(64) } } })
      return json({ jdtConfigured: true })
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    const label = '允许将核对后朗读的语音发送给第三方数字人口型服务'
    await screen.findByText('口型服务或审核资产尚未配置，仍可使用普通语音。')
    expect(screen.getByLabelText(label).disabled).toBe(true)
    expect(document.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByText('设置语音、记忆与工具')); configured = true
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    await waitFor(() => expect(screen.getByLabelText(label).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText(label))
    const host = screen.getByLabelText('同音频口型播放区域')
    const photo = screen.getByRole('img', { name: '灵儿头像' })
    expect(host.closest('.jdt-compose-avatar')).toBe(photo.closest('.jdt-compose-avatar'))
    expect(host.closest('.jdt-compose-avatar')).not.toBeNull()
    expect(document.querySelector('iframe')).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/avatar/token'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '启用 3D 预览' }))
    expect(screen.queryByLabelText('同音频口型播放区域')).toBeNull()
    expect(screen.getByLabelText(label).checked).toBe(false)
    fireEvent.click(screen.getByLabelText(label))
    fireEvent.click(screen.getByText('清空会话'))
    expect(screen.getByLabelText(label).checked).toBe(false)
    expect(screen.queryByLabelText('同音频口型播放区域')).toBeNull()
  })
  it('shows an AI identity, private-page policy and consent before sending', async () => {
    render(<JdtChat user={USER} />)
    expect(screen.getByText('AI 数字人', { exact: false })).toBeTruthy()
    expect(screen.getByText(/对话仅保留在当前页面/)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '你好' } })
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
    expect(document.querySelector('.jdt-avatar svg')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('灵儿')
    expect(document.body.textContent).not.toContain('JDT')
    await screen.findByText('文字对话')
    expect(turns).toEqual([])
  })

  it('uses the existing cookie session and sends real multi-turn payloads without storage writes', async () => {
    const persist = vi.spyOn(Storage.prototype, 'setItem')
    await start()
    await send('帮我安排学习时间')
    await send('那第二周呢？')
    await waitFor(() => expect(turns).toHaveLength(2))
    expect(turns[1]).toEqual({ agent: 'jdt', consent: true, messages: [
      { role: 'user', content: '帮我安排学习时间' },
      { role: 'assistant', content: '一周可以分三次，每次学习一小时。' },
      { role: 'user', content: '那第二周呢？' },
    ] })
    const options = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/chat'))[1]
    expect(options.credentials).toBe('same-origin')
    expect(options.headers.Authorization).toBeUndefined()
    expect(persist).not.toHaveBeenCalled()
    expect(screen.getAllByText('灵儿 · AI 草稿 · 待核实')).toHaveLength(2)
  })

  it('keeps explicit failure and retries the same turn without duplicating it', async () => {
    await start()
    fetchMock.mockImplementationOnce(() => json({ detail: '灵儿暂时无法回应，请稍后重试' }, 502))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '重试问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('重试问题')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试这条消息' }))
    await screen.findByText('一周可以分三次，每次学习一小时。')
    expect(screen.getAllByText('重试问题')).toHaveLength(1)
    expect(turns[0].messages).toEqual([{ role: 'user', content: '重试问题' }])
  })

  it.each(['text', 'recorded'])('recovers a failed %s message for editing without replacing a new draft', async (source) => {
    const tts = vi.fn(() => Promise.resolve({ ok: true, blob: async () => new Blob(['reply audio']) }))
    const { JdtVoiceSession } = await import('../digital-human/JdtVoiceSession')
    vi.spyOn(JdtVoiceSession.prototype, 'startCapture').mockImplementation(async function () {
      this.reportCaptureState('LISTENING')
    })
    vi.spyOn(JdtVoiceSession.prototype, 'stopCapture').mockImplementation(function () {
      this.reportCaptureState('IDLE')
      this.onTranscript('原录音问题')
    })
    const play = vi.fn(async () => {})
    vi.stubGlobal('Audio', class { play = play; pause() {} })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:edited-voice-reply' }
      static revokeObjectURL() {}
    })
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/meta')) return json({ jdtConfigured: true, jdt: { voiceSelection: true } })
      if (url.endsWith('/tts')) return tts(JSON.parse(init.body))
      turns.push(JSON.parse(init.body).messages)
      if (turns.length === 2) return json({ detail: '发送暂时失败' }, 502)
      return json(turns.length === 1 ? answer() : answer('修订后的问题已收到。'))
    })
    await start({ user: null, allowGuest: true })
    await send('上一条成功的问题')
    const field = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const sendButton = screen.getByRole('button', { name: '发送 ↑' })
    const original = source === 'recorded' ? '原录音问题' : '原文字问题'
    if (source === 'recorded') {
      fireEvent.change(screen.getByRole('combobox', { name: '回答声线' }), { target: { value: 'female' } })
      fireEvent.click(screen.getByRole('button', { name: '同意录音转写' }))
      const hold = screen.getByRole('button', { name: '按住说话' })
      fireEvent.click(hold)
      fireEvent.click(hold)
    } else {
      fireEvent.change(field, { target: { value: original } })
    }
    fireEvent.click(sendButton)
    await screen.findByText('发送暂时失败')
    const edit = screen.getByRole('button', { name: '取回修改' })
    fireEvent.change(field, { target: { value: '保留正在编辑的新问题' } })
    expect(edit.disabled).toBe(true)
    fireEvent.click(edit)
    expect(field.value).toBe('保留正在编辑的新问题')

    fireEvent.change(field, { target: { value: '' } })
    fireEvent.click(edit)
    expect(field.value).toBe(original)
    expect(document.activeElement).toBe(field)
    expect(screen.queryByText(original, { selector: 'article p' })).toBeNull()
    expect(screen.getByText('上一条成功的问题')).toBeTruthy()
    expect(turns).toHaveLength(2)
    expect(tts).not.toHaveBeenCalled()

    const revised = `${original}，补充一个细节`
    fireEvent.change(field, { target: { value: revised } })
    fireEvent.click(sendButton)
    await screen.findByText('修订后的问题已收到。')
    expect(turns[2]).toEqual([
      { role: 'user', content: '上一条成功的问题' },
      { role: 'assistant', content: '一周可以分三次，每次学习一小时。' },
      { role: 'user', content: revised },
    ])
    if (source === 'recorded') {
      await waitFor(() => expect(play).toHaveBeenCalledOnce())
      expect(tts).toHaveBeenCalledOnce()
      expect(tts).toHaveBeenCalledWith(expect.objectContaining({ voice_gender: 'female' }))
    } else {
      expect(tts).not.toHaveBeenCalled()
    }
  })

  it('keeps a new draft through failed and successful retries of the previous text message', async () => {
    await start()
    let finishRetry
    fetchMock.mockImplementation(async (_url, options) => {
      turns.push(JSON.parse(options.body))
      if (turns.length === 1) return json({ detail: '首次发送失败' }, 502)
      if (turns.length === 2) return new Promise(resolve => { finishRetry = resolve })
      return json(answer(turns.length === 3 ? '原问题的回覆' : '新问题的回覆'))
    })
    const field = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const draft = '  另一个问题'
    const edited = draft + '\n补充内容😊  '
    const submit = () => fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    const retry = async () => fireEvent.click(await screen.findByRole('button', { name: '重试这条消息' }))
    fireEvent.change(field, { target: { value: '原问题' } })
    submit()
    await screen.findByText('首次发送失败')
    fireEvent.change(field, { target: { value: draft } })

    await retry()
    expect.soft(field.value).toBe(draft)
    fireEvent.change(field, { target: { value: edited } })
    await act(async () => finishRetry(await json({ detail: '重试暂时失败' }, 502)))
    await screen.findByText('重试暂时失败')
    expect(field.value).toBe(edited)

    await retry()
    await screen.findByText('原问题的回覆')
    expect(field.value).toBe(edited)
    expect(screen.getAllByText('原问题')).toHaveLength(1)
    expect(turns).toHaveLength(3)
    expect(turns.slice(1)).toEqual([turns[0], turns[0]])

    submit()
    await screen.findByText('新问题的回覆')
    expect(field.value).toBe('')
    expect(turns[3].messages).toEqual([
      { role: 'user', content: '原问题' },
      { role: 'assistant', content: '原问题的回覆' },
      { role: 'user', content: edited.trim() },
    ])
  })

  it('aborts and discards late replies when cleared', async () => {
    await start()
    let resolve
    fetchMock.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '清空前的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    const signal = fetchMock.mock.calls.at(-1)[1].signal
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '清空会话' }))
    expect(signal.aborted).toBe(true)
    await act(async () => { resolve(await json(answer('过期回答'))) })
    expect(screen.queryByText('过期回答')).toBeNull()
    expect(screen.queryByText('清空前的问题')).toBeNull()
    expect(screen.getByRole('checkbox').checked).toBe(true)
  })

  it.each([
    ['zh', '文字对话', '发送 ↑', '停止回答', '已停止本次回答。', '重试这条消息', true],
    ['en', 'Text conversation', 'Send ↑', 'Stop response', 'Response stopped.', 'Retry this message', false],
  ])('stops a text response without losing the current draft (%s)', async (lang, idle, sendLabel, stop, notice, retry, retryStopped) => {
    setRuntimeLang(lang)
    render(<JdtChat user={USER} />)
    await screen.findByText(idle)
    fireEvent.click(screen.getByRole('checkbox'))
    const field = screen.getByRole('textbox')
    const submit = (text) => {
      fireEvent.change(field, { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: sendLabel }))
    }
    submit('Earlier question')
    const earlierReply = '一周可以分三次，每次学习一小时。'
    await screen.findByText(earlierReply)

    let finishOld, finishNext
    fetchMock.mockImplementationOnce((_url, options) => {
      turns.push(JSON.parse(options.body))
      return Promise.resolve({ ok: true, json: () => new Promise(resolve => { finishOld = resolve }) })
    }).mockImplementationOnce((_url, options) => {
      turns.push(JSON.parse(options.body))
      return new Promise(resolve => { finishNext = resolve })
    })
    submit('Question to stop')
    await waitFor(() => expect(finishOld).toBeTypeOf('function'))
    const oldSignal = fetchMock.mock.calls.at(-1)[1].signal
    const draft = '   New draft while waiting 🚀'
    fireEvent.change(field, { target: { value: draft } })
    fireEvent.click(screen.getByRole('button', { name: stop }))
    expect(oldSignal.aborted).toBe(true)
    expect(screen.getByText(notice)).toBeTruthy()
    expect(screen.getByText(earlierReply)).toBeTruthy()
    expect(screen.getByText('Question to stop')).toBeTruthy()
    expect(screen.queryByRole('button', { name: stop })).toBeNull()
    expect(field.value).toBe(draft)

    fireEvent.click(screen.getByRole('button', { name: retryStopped ? retry : sendLabel }))
    const newSignal = fetchMock.mock.calls.at(-1)[1].signal
    expect(turns[2].messages).toEqual([
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: earlierReply },
      { role: 'user', content: retryStopped ? 'Question to stop' : draft.trim() },
    ])
    await act(async () => { finishOld(answer('Late reply to ignore')) })
    expect(screen.queryByText('Late reply to ignore')).toBeNull()
    expect(newSignal.aborted).toBe(false)
    expect(screen.getByRole('button', { name: stop })).toBeTruthy()
    await act(async () => { finishNext(await json(answer('New useful answer'))) })
    expect(screen.getByText('New useful answer')).toBeTruthy()
    expect(screen.getAllByText('Question to stop')).toHaveLength(1)
    expect(field.value).toBe(retryStopped ? draft : '')
  })

  it('clears chat and consent across account or tenant changes', async () => {
    const { rerender } = await start()
    await send('旧租户内容')
    rerender(<JdtChat user={{ ...USER, tenant_id: 'church-b' }} />)
    expect(screen.queryByText('旧租户内容')).toBeNull()
    expect(screen.getByRole('checkbox').checked).toBe(false)
    await screen.findByText('文字对话')
  })

  it('revoking consent cancels work and clears the private conversation', async () => {
    await start()
    await send('需要清空的内容')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.queryByText('需要清空的内容')).toBeNull()
    expect(screen.getByRole('button', { name: '发送 ↑' }).disabled).toBe(true)
  })

  it('blocks anonymous sending and keeps human safety support available', () => {
    const onOpenSafety = vi.fn()
    render(<JdtChat onOpenSafety={onOpenSafety} />)
    expect(screen.getByText('请先登录，再与灵儿对话。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /打开安全帮助/ }))
    expect(onOpenSafety).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not send partial IME input or Shift+Enter', async () => {
    await start()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '正在输入' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', keyCode: 229, isComposing: true })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', shiftKey: true })
    expect(turns).toHaveLength(0)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    await waitFor(() => expect(turns).toHaveLength(1))
  })

  it('shows unconfigured service honestly and can reconnect', async () => {
    fetchMock.mockImplementationOnce(() => json({ jdtConfigured: false }))
    render(<JdtChat user={USER} />)
    expect(await screen.findByText('灵儿的 AI 服务尚未配置，请稍后再试。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新连接' }))
    await screen.findByText('文字对话')
    expect(screen.queryByText('灵儿的 AI 服务尚未配置，请稍后再试。')).toBeNull()
  })

  it('renders model text as text, rejects cross-character or speech-approved payloads', async () => {
    await start()
    fetchMock.mockImplementationOnce(() => json({ ...answer('不应展示'), agent: 'david', speechApproved: true }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByRole('alert')
    expect(screen.queryByText('不应展示')).toBeNull()
    fetchMock.mockImplementationOnce(() => json(answer('<img src=x onerror=alert(1)>')))
    fireEvent.click(screen.getByRole('button', { name: '重试这条消息' }))
    await screen.findByText('<img src=x onerror=alert(1)>')
    expect(document.querySelector('.jdt-message img')).toBeNull()
  })

  it('uses the existing bearer credential and English UI', async () => {
    setRuntimeLang('en'); setToken('fixture-bearer')
    render(<JdtChat user={USER} />)
    expect(screen.getByRole('region', { name: 'Talk with Ling’er' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Ling’er')
    expect(t('灵儿')).toBe('Ling’er')
    expect(document.body.textContent).not.toContain('JDT')
    await screen.findByText('Text conversation')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer fixture-bearer')
  })

  it('prepares private playback only after capability opt-in and requires exact-answer review', async () => {
    await start()
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) return json({enabled:false,items:[]})
      if (url.endsWith('/runtime')) return json({voice:{configured:true},livekit:{configured:false}})
      if (url.endsWith('/speech')) return json({detail:'语音服务当前失败'}, 502)
      if (url.endsWith('/chat')) { turns.push(JSON.parse(init.body)); return json({...answer(), speechCandidate:{available:true,token:'a'.repeat(43)}}) }
      return json({jdtConfigured:true})
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置', {exact:false})
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    await send('安排学习')
    expect(turns[0].prepareSpeech).toBe(true)
    const button = screen.getByText('朗读本条回答')
    expect(button.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    expect(button.disabled).toBe(false)
    class Context { resume() { return Promise.resolve() } close() { return Promise.resolve() } }
    vi.stubGlobal('AudioContext', Context)
    fireEvent.click(button)
    await screen.findByText('语音服务当前失败')
    const body = JSON.parse(fetchMock.mock.calls.find(([url]) => url.endsWith('/speech'))[1].body)
    expect(body).toEqual({ token:'a'.repeat(43), text:'一周可以分三次，每次学习一小时。', privatePlaybackConfirmed:true, withTiming:true })
  })

  it('changes reply voice slots, sends the selected gender and discards old private grants', async () => {
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/meta')) return json({ jdtConfigured: true, jdt: { voiceSelection: true } })
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.includes('/runtime')) return json({ voice: { configured: true } })
      if (url.endsWith('/speech')) return json({ detail: '语音服务当前失败' }, 502)
      if (url.endsWith('/tts')) return json({}, 502)
      if (url.endsWith('/chat')) {
        const body = JSON.parse(init.body)
        turns.push(body)
        return json({ ...answer(`回答${turns.length}`), speechCandidate: { available: true, token: 'a'.repeat(43) } })
      }
      throw new Error('unexpected request')
    })
    class Context { resume() { return Promise.resolve() } close() { return Promise.resolve() } }
    vi.stubGlobal('AudioContext', Context)
    const availableVoices = [{ name: '婷婷', lang: 'zh-CN' }, { name: 'Microsoft Yunxi', lang: 'zh-CN' }]
    const speak = vi.fn()
    vi.stubGlobal('speechSynthesis', { getVoices: () => availableVoices, speak, cancel: vi.fn() })
    vi.stubGlobal('SpeechSynthesisUtterance', class {})

    await start()
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    const selector = screen.getByRole('combobox', { name: '回答声线' })
    fireEvent.change(selector, { target: { value: 'male' } })
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '学习计划' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('回答1')
    expect(turns[0]).toMatchObject({ voiceGender: 'male', prepareSpeech: true })
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/runtime?voiceGender=male'))).toBe(true)

    fireEvent.click(screen.getAllByRole('button', { name: '🔊 转语音朗读' }).at(-1))
    await waitFor(() => expect(speak).toHaveBeenCalledOnce())
    expect(speak.mock.calls[0][0].voice).toBe(availableVoices[1])
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    fireEvent.click(screen.getByRole('button', { name: '朗读本条回答' }))
    await screen.findByText('语音服务当前失败')
    expect(JSON.parse(fetchMock.mock.calls.find(([url]) => url.endsWith('/speech'))[1].body)).toMatchObject({ voiceGender: 'male', privatePlaybackConfirmed: true })

    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '再介绍一下' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('回答2')
    expect(screen.getByRole('button', { name: '朗读本条回答' })).toBeTruthy()
    fireEvent.change(selector, { target: { value: 'female' } })
    expect(screen.queryByRole('button', { name: '朗读本条回答' })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: '🔊 转语音朗读' }).at(-1))
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(2))
    expect(speak.mock.calls[1][0].voice).toBe(availableVoices[0])
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/tts')).map(([, init]) => JSON.parse(init.body).voice_gender)).toEqual(['male', 'female'])
  })

  it.each(['recording first', 'playback first'])('keeps recording controls usable with %s', async (order) => {
    class Context {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    }
    class Recorder {
      static isTypeSupported() { return true }
      mimeType = 'audio/webm'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['recording'], { type: this.mimeType }) })
        void this.onstop?.()
      }
    }
    const stopTrack = vi.fn()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } })
    await start()
    let finishPlayback, finishTranscription
    const speech = vi.fn(() => new Promise(resolve => { finishPlayback = resolve }))
    const transcribe = vi.fn(() => new Promise(resolve => { finishTranscription = resolve }))
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true } })
      if (url.endsWith('/speech')) return speech()
      if (url.endsWith('/speech/transcribe')) return transcribe()
      return json({ ...answer(), speechCandidate: { available: true, token: 'a'.repeat(43) } })
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置', { exact: false })
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    await send('准备一段回答')
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    const read = () => screen.getByRole('button', { name: '朗读本条回答' })
    const playbackFirst = order === 'playback first'
    if (playbackFirst) {
      fireEvent.click(read())
      await waitFor(() => expect(speech).toHaveBeenCalledOnce())
    }

    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    await screen.findByRole('button', { name: '结束录音' })
    if (playbackFirst) {
      await act(async () => finishPlayback(await json({ detail: '旧的朗读请求失败' }, 502)))
      await screen.findByText('旧的朗读请求失败')
    } else {
      expect.soft(read().disabled).toBe(true)
    }

    fireEvent.click(screen.getByRole('button', { name: '结束录音' }))
    await waitFor(() => expect(transcribe).toHaveBeenCalledOnce())
    expect(stopTrack).toHaveBeenCalledOnce()
    if (!playbackFirst) {
      expect.soft(read().disabled).toBe(true)
      expect(speech).not.toHaveBeenCalled()
    }
    await act(async () => finishTranscription(new Response(JSON.stringify({ transcript: '完整的录音草稿' }), {
      headers: { 'Content-Type': 'application/json' },
    })))
    const field = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    await waitFor(() => expect(field.value).toBe('完整的录音草稿'))
    if (!playbackFirst) {
      expect(read().disabled).toBe(false)
      fireEvent.click(read())
      await waitFor(() => expect(speech).toHaveBeenCalledOnce())
      await act(async () => finishPlayback(await json({ detail: '新的朗读请求失败' }, 502)))
      await screen.findByText('新的朗读请求失败')
      expect(field.value).toBe('完整的录音草稿')
    }
  })

  it('keeps the text failure and its retry when reviewed playback fails', async () => {
    class Context {
      async resume() {}
      async close() {}
    }
    vi.stubGlobal('AudioContext', Context)
    await start()
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true } })
      if (url.endsWith('/speech')) return json({ detail: '朗读请求失败' }, 502)
      turns.push(JSON.parse(init.body))
      if (turns.length === 1) return json({ ...answer(), speechCandidate: { available: true, token: 'a'.repeat(43) } })
      if (turns.length === 2) return json({ detail: '文字请求失败' }, 502)
      return json(answer('文字重试成功'))
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置', { exact: false })
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    await send('先准备一段回答')
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '后一条消息' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    const chatNotice = (await screen.findByText('文字请求失败')).closest('[role="alert"]')
    const retry = screen.getByRole('button', { name: '重试这条消息' })

    fireEvent.click(screen.getByRole('button', { name: '朗读本条回答' }))
    const playbackNotice = (await screen.findByText('朗读请求失败')).closest('[role="alert"]')
    expect.soft(playbackNotice).not.toBe(chatNotice)
    expect.soft(chatNotice.textContent).toContain('文字请求失败')
    expect(retry.closest('[role="alert"]')).toBe(chatNotice)
    expect(turns).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
    expect.soft(screen.queryByText('朗读请求失败')).toBeNull()
    expect.soft(screen.queryByText('文字请求失败')).not.toBeNull()
    fireEvent.click(retry)
    await screen.findByText('文字重试成功')
    expect(turns[2]).toEqual(turns[1])
    expect(screen.getAllByText('后一条消息')).toHaveLength(1)
  })

  it.each(['failed', 'pending'])('preserves a %s text turn after sustained speech', async (turn) => {
    let nextFrame
    class Context {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {}, getFloatTimeDomainData: (samples) => samples.fill(0.1) } }
    }
    class Recorder {
      static isTypeSupported() { return true }
      mimeType = 'audio/webm'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['recording'], { type: this.mimeType }) })
        void this.onstop?.()
      }
    }
    const stopTrack = vi.fn()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('requestAnimationFrame', (callback) => { nextFrame = callback; return 1 })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } })
    await start()
    let finishText
    let textSignal
    fetchMock.mockImplementation(async (url, options) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({})
      if (url.endsWith('/speech/transcribe')) return new Response(JSON.stringify({ transcript: '语音新稿' }), {
        headers: { 'Content-Type': 'application/json' },
      })
      turns.push(JSON.parse(options.body))
      if (turn === 'pending') {
        textSignal = options.signal
        return new Promise(resolve => { finishText = resolve })
      }
      return turns.length === 1 ? json({ detail: '上一条发送失败' }, 502) : json(answer('旧问题已经恢复'))
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const field = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(field, { target: { value: '旧问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    if (turn === 'failed') await screen.findByText('上一条发送失败')
    else await waitFor(() => expect(textSignal).toBeDefined())

    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    const finish = await screen.findByRole('button', { name: '结束录音' })
    act(() => { nextFrame(0); nextFrame(200) })
    if (turn === 'failed') {
      expect.soft(screen.queryByRole('button', { name: '重试这条消息' })).not.toBeNull()
    } else {
      expect(textSignal.aborted).toBe(false)
      await act(async () => finishText(await json(answer('原有文字请求完成'))))
      await screen.findByText('原有文字请求完成')
    }
    fireEvent.click(finish)
    await waitFor(() => expect(field.value).toBe('语音新稿'))
    expect(stopTrack).toHaveBeenCalledOnce()
    if (turn === 'failed') fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
    expect(turns).toHaveLength(1)
    if (turn === 'failed') {
      fireEvent.click(screen.getByRole('button', { name: '重试这条消息' }))
      await screen.findByText('旧问题已经恢复')
      expect(turns).toEqual([turns[0], turns[0]])
    }
    expect(field.value).toBe('语音新稿')
  })

  it('still invalidates the failed turn when playback consent changes', async () => {
    await start()
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true } })
      return json({ detail: '上一条发送失败' }, 502)
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置', { exact: false })
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '旧问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByRole('button', { name: '重试这条消息' })
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    expect(screen.queryByRole('button', { name: '重试这条消息' })).toBeNull()
  })

  it('manual interruption aborts an active turn and discards its late reply', async () => {
    await start()
    fetchMock.mockImplementation((url) => url.endsWith('/memory') ? json({enabled:false,items:[]}) : json({voice:{configured:false}}))
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    await act(async () => {})
    let finish
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.change(screen.getByRole('textbox', {name:'发给灵儿的消息'}), {target:{value:'打断前问题'}})
    fireEvent.click(screen.getByText('发送 ↑'))
    const signal = fetchMock.mock.calls.at(-1)[1].signal
    fireEvent.click(screen.getByRole('button', {name:'打断', exact:true}))
    expect(signal.aborted).toBe(true)
    await act(async () => { finish(await json(answer('不应显示的旧回答'))) })
    expect(screen.queryByText('不应显示的旧回答')).toBeNull()
  })

  it('rejects malformed timed audio without decoding or silently claiming successful speech', async () => {
    await start()
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/memory')) return json({enabled:false,items:[]})
      if (url.endsWith('/runtime')) return json({voice:{configured:true},livekit:{configured:false}})
      if (url.endsWith('/speech')) return Promise.resolve({ok:true,headers:new Headers({'content-type':'application/json'}),json:async()=>({contentType:'audio/mpeg',audioBase64:'AAA',audioSha256:'invalid'})})
      return json({...answer(),speechCandidate:{available:true,token:'a'.repeat(43)}})
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置',{exact:false})
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    await send('学习计划')
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    const decode=vi.fn()
    class Context {resume(){return Promise.resolve()}close(){return Promise.resolve()}decodeAudioData=decode}
    vi.stubGlobal('AudioContext',Context)
    fireEvent.click(screen.getByText('朗读本条回答'))
    await screen.findByText('未收到有效的灵儿回答，请稍后重试。')
    expect(decode).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('音频逐字对齐文本')).toBeNull()
  })

  it('closing capabilities panel clears stale chat options for subsequent turns', async () => {
    await start()
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) return json({ enabled: true, items: [{ id: 'm1', kind: 'language', value: '中文' }] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true }, livekit: { configured: false } })
      if (url.endsWith('/chat')) {
        const body = JSON.parse(init.body)
        turns.push(body)
        return json(answer(`回复-${turns.length}`))
      }
      return json({ jdtConfigured: true })
    })
    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.click(screen.getByText('语音、记忆与工具'))
    await screen.findByText('标准音色已配置', { exact: false })
    fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
    fireEvent.change(screen.getByLabelText('公开检索关键词'), { target: { value: 'Python 教程' } })
    fireEvent.click(screen.getByLabelText('同意将以上公开关键词发送给检索服务；不包含私密叙述'))
    fireEvent.click(screen.getByLabelText('提问时检索以上关键词并显示来源'))

    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '第一次提问' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('回复-1')
    expect(turns[0]).toMatchObject({ useMemory: true, webSearch: true, searchQuery: 'Python 教程', searchConsent: true, prepareSpeech: true })

    fireEvent.click(screen.getByText('设置语音、记忆与工具'))
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '关闭设置后第二次提问' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('回复-2')
    expect(turns[1].prepareSpeech).toBeUndefined()
    expect(turns[1].webSearch).toBeUndefined()
    expect(turns[1].useMemory).toBeUndefined()
    expect(turns[1].searchQuery).toBeUndefined()
  })

  it('opens voice capabilities auto-expanded with prepareSpeech via compose quick entry and supports 1-tap voice consent', async () => {
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (url.endsWith('/runtime')) return json({ voice: { configured: true }, livekit: { configured: false } })
      if (url.endsWith('/chat')) {
        const body = JSON.parse(init.body)
        turns.push(body)
        return json(answer('快捷开启语音回复'))
      }
      return json({ jdtConfigured: true })
    })
    render(<JdtChat user={USER} />)
    await screen.findByText('文字对话')
    fireEvent.click(screen.getByRole('button', { name: /开启语音/ }))
    const details = document.querySelector('details.jdt-capabilities')
    expect(details?.open).toBe(true)
    const prepareToggle = await screen.findByLabelText('为新回答准备朗读（逐条核对确认）')
    await waitFor(() => expect(prepareToggle.checked).toBe(true))

    const talkBtn = screen.getByRole('button', { name: '开始录音／监听打断' })
    expect(talkBtn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))
    expect(talkBtn.disabled).toBe(false)

    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '测试快捷语音' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('快捷开启语音回复')
    expect(turns[0].prepareSpeech).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /收起语音/ }))
    expect(document.querySelector('details.jdt-capabilities')).toBeNull()
  })

  it.each([
    ['bubble', 'play'], ['bubble', 'cancel'], ['bubble', 'disconnect-error'],
    ['reviewed', 'play'], ['reviewed', 'cancel'], ['reviewed', 'disconnect-error'],
    ['reviewed', 'replace-with-bubble'],
  ])('stops LiveKit before %s audio (%s)', async (mode, outcome) => {
    await start()
    const reviewed = mode === 'reviewed'
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    let live, release, fail
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockImplementation(function () {
      live = this
      return Promise.resolve()
    })
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(function () {
      this.setState('LISTENING')
      return Promise.resolve()
    })
    const disconnect = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockImplementation(() => (
      new Promise((resolve, reject) => { release = resolve; fail = reject })
    ))
    const play = vi.fn(async () => {})
    let audio
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      async decodeAudioData() { return { duration: 1 } }
      createBufferSource() {
        audio = { start: play, stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }
        return audio
      }
      createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
    })
    vi.stubGlobal('Audio', class {
      constructor() { audio = this }
      play = play
      pause = vi.fn()
    })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:voice-test'
      static revokeObjectURL = vi.fn()
    })
    const tts = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['audio'], { type: 'audio/mpeg' }) }))
    const speech = vi.fn(async () => new Response(new Uint8Array([1]), {
      headers: { 'Content-Type': 'audio/mpeg' },
    }))
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/livekit/token')) return json({ token: 'test-room', url: 'wss://example.test' })
      if (url.endsWith('/tts')) return tts()
      if (url.endsWith('/speech')) return speech()
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (reviewed) return json({ ...answer(), speechCandidate: { available: true, token: 'a'.repeat(43) } })
      return json(answer())
    })
    await send('读一段话')
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    fireEvent.change(screen.getByLabelText('语音输入方式'), { target: { value: 'livekit' } })
    const startRealtime = await screen.findByRole('button', { name: '开始实时转写' })
    fireEvent.click(startRealtime)
    await screen.findByText('LISTENING')
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留草稿' } })
    const reply = screen.getByText('一周可以分三次，每次学习一小时。').closest('article')
    const readReviewed = () => screen.getByRole('button', { name: '朗读本条回答' })
    if (reviewed) fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))

    fireEvent.click(reviewed ? readReviewed() : reply.querySelector('.jdt-bubble-tts'))
    await act(async () => {})
    expect(disconnect).toHaveBeenCalledOnce()
    expect(tts).not.toHaveBeenCalled()
    expect(speech).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
    expect(startRealtime.disabled).toBe(true)
    act(() => live.onFinalTranscript('迟到的转写'))
    expect(draft.value).toBe('保留草稿')

    if (outcome === 'cancel') {
      fireEvent.click(reviewed ? screen.getByRole('button', { name: '取消语音' }) : reply.querySelector('.jdt-bubble-tts'))
      await act(async () => release())
      expect(tts).not.toHaveBeenCalled()
      expect(speech).not.toHaveBeenCalled()
      expect(play).not.toHaveBeenCalled()
      if (reviewed) expect(readReviewed().disabled).toBe(false)
    } else if (outcome === 'disconnect-error') {
      await act(async () => fail(new Error('transport close failed')))
      await screen.findByText('实时语音未断开，已暂停朗读。')
      expect(tts).not.toHaveBeenCalled()
      expect(speech).not.toHaveBeenCalled()
      if (reviewed) expect(readReviewed().disabled).toBe(false)
    } else if (outcome === 'replace-with-bubble') {
      fireEvent.click(reply.querySelector('.jdt-bubble-tts'))
      await act(async () => {})
      expect(tts).not.toHaveBeenCalled()
      await act(async () => release())
      await waitFor(() => expect(play).toHaveBeenCalledOnce())
      expect(tts).toHaveBeenCalledOnce()
      expect(speech).not.toHaveBeenCalled()
      expect(readReviewed().disabled).toBe(false)
      act(() => audio.onended())
    } else {
      await act(async () => release())
      await waitFor(() => expect(play).toHaveBeenCalledOnce())
      if (reviewed) {
        expect(speech).toHaveBeenCalledOnce()
        expect(tts).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: '朗读本条回答' })).toBeNull()
      }
      expect(startRealtime.disabled).toBe(true)
      act(() => audio.onended())
    }
    expect(startRealtime.disabled).toBe(false)
    expect(draft.value).toBe('保留草稿')
  })

  it.each(['release', 'cancel', 'disconnect-error'])('hands off LiveKit to recorded input (%s)', async (outcome) => {
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    let release, fail
    const retired = new Promise((resolve, reject) => { release = resolve; fail = reject })
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      this.setState('LISTENING')
    })
    const disconnect = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockReturnValue(retired)
    const stop = vi.fn()
    const capture = vi.fn(async () => ({ getTracks: () => [{ stop }] }))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    })
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive' }
    })
    await start()
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/livekit/token')) return json({ token: 'test-room', url: 'wss://example.test' })
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      return json(answer())
    })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const mode = screen.getByLabelText('语音输入方式')
    fireEvent.change(mode, { target: { value: 'livekit' } })
    fireEvent.click(await screen.findByRole('button', { name: '开始实时转写' }))
    await screen.findByText('LISTENING')
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留原来的草稿' } })
    fireEvent.change(mode, { target: { value: 'recording' } })
    expect(disconnect).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    await act(async () => {})
    expect.soft(capture).not.toHaveBeenCalled()

    if (outcome === 'cancel') {
      fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
    }
    await act(async () => {
      if (outcome === 'disconnect-error') fail(new Error('transport close failed'))
      else release()
    })
    if (outcome === 'release') {
      await screen.findByRole('button', { name: '结束录音' })
      expect(capture).toHaveBeenCalledOnce()
      expect(stop).not.toHaveBeenCalled()
    } else {
      expect(capture).not.toHaveBeenCalled()
      if (outcome === 'disconnect-error') await screen.findByText('实时语音未断开，未开始录音。')
    }
    expect(draft.value).toBe('保留原来的草稿')
  })

  it.each(['granted', 'denied', 'return-to-recording'])('hands off a pending recording microphone to LiveKit (%s)', async (outcome) => {
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      this.setState('LISTENING')
    })
    const recorder = vi.fn()
    const retiredTrack = { stop: vi.fn() }
    const newTrack = { stop: vi.fn() }
    let grant, deny
    const originalRequest = new Promise((resolve, reject) => { grant = resolve; deny = reject })
    const capture = vi.fn()
      .mockReturnValueOnce(originalRequest)
      .mockResolvedValueOnce({ getTracks: () => [newTrack] })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    })
    vi.stubGlobal('MediaRecorder', class {
      constructor(stream) { recorder(stream) }
      static isTypeSupported() { return true }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive' }
    })
    await start()
    const token = vi.fn(() => json({ token: 'test-room', url: 'wss://example.test' }))
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/livekit/token')) return token()
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      return json(answer())
    })
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留原来的草稿' } })
    const mode = screen.getByLabelText('语音输入方式')
    const startRecording = () => fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    startRecording()
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())

    fireEvent.change(mode, { target: { value: 'livekit' } })
    const realtime = await screen.findByRole('button', { name: '开始实时转写' })
    const explanation = '请先处理浏览器的麦克风权限提示，再开始实时转写。'
    expect.soft(realtime.disabled).toBe(true)
    expect.soft(screen.queryByText(explanation)).not.toBeNull()
    fireEvent.click(realtime)
    await act(async () => {})
    expect.soft(token).not.toHaveBeenCalled()

    if (outcome === 'return-to-recording') {
      fireEvent.change(mode, { target: { value: 'recording' } })
      startRecording()
      await act(async () => {})
      expect.soft(capture).toHaveBeenCalledOnce()
    }
    await act(async () => {
      if (outcome === 'denied') deny(new DOMException('Permission denied', 'NotAllowedError'))
      else grant({ getTracks: () => [retiredTrack] })
    })
    expect(retiredTrack.stop).toHaveBeenCalledTimes(outcome === 'denied' ? 0 : 1)
    expect(screen.queryByText(explanation)).toBeNull()
    expect(screen.queryByText('Permission denied')).toBeNull()
    expect(draft.value).toBe('保留原来的草稿')
    if (outcome === 'return-to-recording') {
      await screen.findByRole('button', { name: '结束录音' })
      expect(retiredTrack.stop.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[1])
      expect(recorder).toHaveBeenCalledOnce()
      expect(token).not.toHaveBeenCalled()
    } else {
      expect(recorder).not.toHaveBeenCalled()
      expect(realtime.disabled).toBe(false)
      fireEvent.click(realtime)
      await screen.findByText('LISTENING')
      expect(token).toHaveBeenCalledOnce()
    }
  })

  it.each([
    ['active recording', 'visibilitychange'],
    ['pending permission', 'pagehide'],
  ])('releases the recording microphone when the page leaves the foreground (%s)', async (phase, event) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const stop = vi.fn()
    const stream = { getTracks: () => [{ stop }] }
    let grant
    const microphone = vi.fn(() => phase === 'active recording' ? Promise.resolve(stream)
      : new Promise(resolve => { grant = () => resolve(stream) }))
    const makeRecorder = vi.fn()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: microphone } })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    })
    vi.stubGlobal('MediaRecorder', class {
      constructor() { makeRecorder() }
      static isTypeSupported() { return true }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive'; this.onstop?.() }
    })
    await start()
    fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留文字草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    await waitFor(() => expect(microphone).toHaveBeenCalledOnce())
    if (phase === 'active recording') {
      await screen.findByRole('button', { name: '结束录音' })
      visibility.mockReturnValue('hidden')
      fireEvent(document, new Event(event))
    } else {
      fireEvent(window, new Event(event))
      await act(async () => { grant() })
    }
    expect(stop).toHaveBeenCalledOnce()
    expect(makeRecorder).toHaveBeenCalledTimes(phase === 'active recording' ? 1 : 0)
    expect(draft.value).toBe('保留文字草稿')
    expect(screen.getByRole('button', { name: '开始录音／监听打断' }).disabled).toBe(true)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/speech/transcribe'))).toHaveLength(0)
    visibility.mockReturnValue('visible')
    fireEvent(event === 'pagehide' ? window : document, new Event(event === 'pagehide' ? 'pageshow' : event))
    expect(screen.getByRole('button', { name: '开始录音／监听打断' }).disabled).toBe(false)
    expect(microphone).toHaveBeenCalledOnce()
  })

  it.each(['requesting token', 'listening'])('retires realtime input when the page becomes hidden (%s)', async (phase) => {
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const connect = vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    let deliver
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      deliver = this.onFinalTranscript
      this.setState('LISTENING')
    })
    const disconnect = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockResolvedValue(undefined)
    const tokenPayload = { token: 'test-room', url: 'wss://example.test' }
    let grant
    const token = vi.fn(() => phase === 'listening' ? json(tokenPayload)
      : new Promise(resolve => { grant = async () => resolve(await json(tokenPayload)) }))
    await start()
    fetchMock.mockImplementation((url, options) => {
      if (url.endsWith('/livekit/token')) return token(options.signal)
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      return json(answer())
    })
    fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '原来的文字草稿' } })
    fireEvent.change(screen.getByLabelText('语音输入方式'), { target: { value: 'livekit' } })
    const startRealtime = await screen.findByRole('button', { name: '开始实时转写' })
    fireEvent.click(startRealtime)
    await waitFor(() => expect(token).toHaveBeenCalledOnce())
    if (phase === 'listening') await screen.findByText('LISTENING')

    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    if (phase === 'listening') {
      expect(disconnect).toHaveBeenCalledOnce()
      act(() => deliver('过期的实时转写'))
    } else {
      expect(token.mock.calls[0][0].aborted).toBe(true)
      await act(async () => { await grant() })
      expect(connect).not.toHaveBeenCalled()
    }
    expect(startRealtime.disabled).toBe(true)
    expect(draft.value).toBe('原来的文字草稿')
    visibility.mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))
    expect(startRealtime.disabled).toBe(false)
    expect(token).toHaveBeenCalledOnce()
  })

  it('uses the actual bubble audio position and rests while playback is paused or stalled', async () => {
    await start()
    const spoken = '不我啊，理'
    fetchMock.mockImplementation((url) => {
      if (String(url).endsWith('/tts')) {
        return Promise.resolve({ ok: true, blob: async () => new Blob(['audio'], { type: 'audio/mpeg' }) })
      }
      if (String(url).endsWith('/chat')) return json(answer(spoken))
      return json({ jdtConfigured: true })
    })
    let audio
    class MediaElement {
      constructor() {
        this.currentTime = 0.2
        this.duration = 8
        this.readyState = 4
        this.paused = false
        audio = this
      }
      play = vi.fn(async () => {})
      pause = vi.fn(() => { this.paused = true })
    }
    vi.stubGlobal('Audio', MediaElement)
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:voice-test'
      static revokeObjectURL = vi.fn()
    })
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '试播一下' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    const message = (await screen.findByText(spoken)).closest('article')
    const rig = document.querySelector('.jdt-avatar')
    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(message.querySelector('.jdt-bubble-tts')) })
      expect(audio.play).toHaveBeenCalledOnce()
      expect(rig.dataset.viseme).toBe('BILABIAL')

      act(() => { audio.currentTime = 4.4; vi.advanceTimersByTime(50) })
      expect(rig.dataset.viseme).toBe('OPEN')

      act(() => { audio.currentTime = 5.3; vi.advanceTimersByTime(50) })
      expect(rig.dataset.speaking).toBe('false')
      expect(rig.dataset.viseme).toBe('REST')
      expect(message.querySelector('.jdt-bubble-tts').textContent).toContain('停止朗读')

      act(() => { audio.paused = true; vi.advanceTimersByTime(50) })
      expect(rig.dataset.speaking).toBe('false')
      expect(rig.dataset.viseme).toBe('REST')

      act(() => { audio.paused = false; audio.currentTime = 6.8; vi.advanceTimersByTime(50) })
      expect(rig.dataset.viseme).toBe('DENTAL')
      act(() => { vi.advanceTimersByTime(50) })
      expect(rig.dataset.viseme).toBe('REST')

      act(() => { audio.onended() })
      expect(rig.dataset.speaking).toBe('false')
      expect(message.querySelector('.jdt-bubble-tts').textContent).toContain('转语音朗读')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['error-and-rejection', 'late-media-error'])(
    'releases the failed bubble audio and starts one browser utterance (%s)',
    async (timing) => {
      await start()
      const reply = '我们可以先写下两个想法。'
      fetchMock.mockImplementation((url) => {
        if (String(url).endsWith('/tts')) {
          return Promise.resolve({ ok: true, blob: async () => new Blob(['voice'], { type: 'audio/mpeg' }) })
        }
        return json(answer(reply))
      })
      const speak = vi.fn((utterance) => utterance.onstart?.())
      const cancel = vi.fn()
      const revoke = vi.fn()
      let audio
      vi.stubGlobal('Audio', class {
        constructor(src) { this.src = src; audio = this }
        pause = vi.fn()
        async play() {
          if (timing === 'error-and-rejection') {
            this.onerror()
            throw new DOMException('Could not decode audio', 'NotSupportedError')
          }
        }
      })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL = () => 'blob:failed-bubble'
        static revokeObjectURL = revoke
      })
      vi.stubGlobal('SpeechSynthesisUtterance', class {
        constructor(text) { this.text = text }
      })
      vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] })

      fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '帮我想想' } })
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
      const article = (await screen.findByText(reply)).closest('article')
      const button = article.querySelector('.jdt-bubble-tts')
      await act(async () => { fireEvent.click(button) })
      if (timing === 'late-media-error') {
        expect(speak).not.toHaveBeenCalled()
        act(() => audio.onerror())
      }

      expect.soft(speak).toHaveBeenCalledOnce()
      expect(speak.mock.calls[0][0].text).toBe(reply)
      expect.soft(audio.pause).toHaveBeenCalledOnce()
      expect.soft(audio.src).toBe('')
      expect(revoke).toHaveBeenCalledOnce()
      expect(revoke).toHaveBeenCalledWith('blob:failed-bubble')
      expect(button.getAttribute('aria-pressed')).toBe('true')
      expect(document.querySelector('.jdt-avatar').dataset.speaking).toBe('true')
      cancel.mockClear()
      fireEvent.click(button)
      expect(cancel).toHaveBeenCalledOnce()
      expect(button.getAttribute('aria-pressed')).toBe('false')
      expect(document.querySelector('.jdt-avatar').dataset.viseme).toBe('REST')
    },
  )

  it.each(['headers', 'body', 'media', 'stop', 'unmount', 'no-browser-voice', 'server-started'])(
    'bounds bubble playback startup (%s)',
    async (scenario) => {
      const { unmount } = await start()
      const reply = '我们先列出两个可选方案。'
      let finish, signal
      const stalled = new Promise((resolve) => { finish = resolve })
      const blob = new Blob(['voice'], { type: 'audio/mpeg' })
      const audioResponse = { ok: true, blob: async () => scenario === 'body' ? stalled : blob }
      const play = vi.fn(() => scenario === 'media' ? stalled : Promise.resolve())
      const pause = vi.fn()
      const media = vi.fn(function (src) {
        this.src = src
        this.play = play
        this.pause = pause
      })
      const revoke = vi.fn()
      const speak = vi.fn((utterance) => utterance.onstart?.())
      vi.stubGlobal('Audio', media)
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL = () => 'blob:bubble-startup'
        static revokeObjectURL = revoke
      })
      vi.stubGlobal('SpeechSynthesisUtterance', class {
        constructor(text) { this.text = text }
      })
      vi.stubGlobal('speechSynthesis', scenario === 'no-browser-voice' ? undefined : {
        speak, cancel: vi.fn(), getVoices: () => [],
      })
      fetchMock.mockImplementation((url, init) => {
        if (!String(url).endsWith('/tts')) return json(answer(reply))
        signal = init.signal
        return ['body', 'media', 'server-started'].includes(scenario) ? Promise.resolve(audioResponse) : stalled
      })
      fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '帮我想想' } })
      fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
      const button = (await screen.findByText(reply)).closest('article').querySelector('.jdt-bubble-tts')

      vi.useFakeTimers()
      try {
        await act(async () => { fireEvent.click(button) })
        expect(signal.aborted).toBe(false)
        await act(() => vi.advanceTimersByTimeAsync(14999))
        expect(speak).not.toHaveBeenCalled()
        expect(signal.aborted).toBe(false)
        if (scenario === 'stop') fireEvent.click(button)
        if (scenario === 'unmount') unmount()
        await act(() => vi.advanceTimersByTimeAsync(1))
        if (scenario === 'server-started') {
          expect(play).toHaveBeenCalledOnce()
          expect(signal.aborted).toBe(false)
          expect(pause).not.toHaveBeenCalled()
          expect(speak).not.toHaveBeenCalled()
          return
        }

        expect.soft(signal.aborted).toBe(true)
        if (['stop', 'unmount', 'no-browser-voice'].includes(scenario)) {
          expect(speak).not.toHaveBeenCalled()
          if (scenario === 'no-browser-voice') {
            expect(button.getAttribute('aria-pressed')).toBe('false')
            expect(screen.getByText('当前浏览器暂不支持语音朗读，已保留文字内容。')).toBeTruthy()
          }
        } else {
          expect.soft(speak).toHaveBeenCalledOnce()
          expect(speak.mock.calls[0]?.[0].text).toBe(reply)
        }
        await act(async () => { finish(scenario === 'body' ? blob : audioResponse) })
        if (scenario === 'media') {
          expect(pause).toHaveBeenCalledOnce()
          expect(revoke).toHaveBeenCalledWith('blob:bubble-startup')
          expect(speak).toHaveBeenCalledOnce()
          expect(document.querySelector('.jdt-avatar').dataset.speaking).toBe('true')
        } else {
          expect(media).not.toHaveBeenCalled()
        }
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('reads safe message bubbles aloud with 5-viseme lip-sync & facial expressions and blocks unreviewed safety-sensitive speech', async () => {
    const persist = vi.spyOn(Storage.prototype, 'setItem')
    let activeUtterance = null
    class FakeUtterance {
      constructor(text) {
        this.text = text
        this.lang = 'zh-CN'
      }
    }
    const speakSpy = vi.fn((u) => { activeUtterance = u; u.onstart?.() })
    const cancelSpy = vi.fn()
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
    vi.stubGlobal('speechSynthesis', {
      speak: speakSpy,
      cancel: cancelSpy,
      getVoices: () => [{ name: 'Xiaoxiao', lang: 'zh-CN' }],
    })

    await start()
    fetchMock.mockImplementation((url, init) => {
      if (String(url).endsWith('/tts')) return json({ detail: 'TTS_NOT_CONFIGURED' }, 503)
      if (String(url).endsWith('/chat')) {
        const body = JSON.parse(init.body)
        turns.push(body)
        const replyText = turns.length === 1
          ? '不把我们啊理念'
          : '如果有自杀的念头，请立刻联系身边可信的人。'
        return json(answer(replyText))
      }
      return json({ jdtConfigured: true })
    })

    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '测试朗读' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('不把我们啊理念')

    const avatar = document.querySelector('.jdt-avatar')
    expect(avatar.dataset.speaking).toBe('false')
    expect(avatar.dataset.viseme).toBe('REST')

    const readButtons = screen.getAllByRole('button', { name: '🔊 转语音朗读' })
    expect(readButtons).toHaveLength(2)
    fireEvent.click(readButtons[1])

    await waitFor(() => expect(speakSpy).toHaveBeenCalledOnce())
    expect(activeUtterance.text).toBe('不把我们啊理念')
    expect(screen.getByRole('button', { name: '⏹ 停止朗读' })).toBeTruthy()
    expect(avatar.dataset.speaking).toBe('true')
    expect(document.querySelector('[data-testid="jdt-rig-mouth"]').dataset.viseme).toBe('BILABIAL')

    act(() => { activeUtterance.onboundary?.({ charIndex: 2 }) })
    expect(document.querySelector('[data-testid="jdt-rig-mouth"]').dataset.viseme).toBe('ROUNDED')

    const cancelsBeforeAvatarSwitch = cancelSpy.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '启用 3D 预览' }))
    expect(screen.getByRole('button', { name: '⏹ 停止朗读' })).toBeTruthy()
    expect(speakSpy).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '关闭 3D 预览' }))
    expect(cancelSpy).toHaveBeenCalledTimes(cancelsBeforeAvatarSwitch)
    expect(document.querySelector('.jdt-avatar').dataset.viseme).toBe('ROUNDED')

    act(() => { activeUtterance.onboundary?.({ charIndex: 4 }) })
    expect(document.querySelector('[data-testid="jdt-rig-mouth"]').dataset.viseme).toBe('OPEN')

    act(() => { activeUtterance.onboundary?.({ charIndex: 5 }) })
    expect(document.querySelector('[data-testid="jdt-rig-mouth"]').dataset.viseme).toBe('DENTAL')

    fireEvent.click(screen.getByRole('button', { name: '⏹ 停止朗读' }))
    expect(cancelSpy).toHaveBeenCalled()
    expect(document.querySelector('.jdt-avatar').dataset.speaking).toBe('false')
    expect(document.querySelector('.jdt-avatar').dataset.viseme).toBe('REST')

    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '我很难受' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText('如果有自杀的念头，请立刻联系身边可信的人。')
    expect(screen.getByText('朗读需独立人工内容审核。')).toBeTruthy()
    const safetyArticle = screen.getByText('如果有自杀的念头，请立刻联系身边可信的人。').closest('article')
    expect(safetyArticle.querySelector('.jdt-bubble-tts')).toBeNull()
    expect(persist).not.toHaveBeenCalled()
  })

  // Owner decision (2026-12-17): faith vocabulary alone no longer requires independent review before reading
  // aloud; the reply stays a labelled, unreviewed AI draft. Safety categories (above) still do.
  it('offers to read faith-vocabulary replies aloud without the independent-review notice', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text } })
    vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [{ name: 'Xiaoxiao', lang: 'zh-CN' }] })
    await start()
    const faith = '基督信仰提醒我们在教会与祷告中彼此守望。'
    fetchMock.mockImplementation((url, init) => {
      if (String(url).endsWith('/tts')) return json({ detail: 'TTS_NOT_CONFIGURED' }, 503)
      if (String(url).endsWith('/chat')) { turns.push(JSON.parse(init.body)); return json(answer(faith)) }
      return json({ jdtConfigured: true })
    })
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '信仰话题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText(faith)
    expect(screen.queryByText('朗读需独立人工内容审核。')).toBeNull()
    const article = screen.getByText(faith).closest('article')
    expect(article.querySelector('.jdt-bubble-tts')).not.toBeNull()
  })

  it.each([
    ['bubble', 'granted'], ['bubble', 'denied'], ['bubble', 'cancel'],
    ['reviewed', 'granted'], ['reviewed', 'denied'], ['reviewed', 'cancel'],
    ['reviewed', 'replace-with-bubble'],
  ])('waits for a pending recording microphone before %s audio (%s)', async (mode, outcome) => {
    await start()
    const reviewed = mode === 'reviewed'
    const retiredTrack = { stop: vi.fn() }
    let grantMic, denyMic
    const pendingMic = new Promise((resolve, reject) => {
      grantMic = () => resolve({ getTracks: () => [retiredTrack] })
      denyMic = () => reject(new DOMException('Permission denied', 'NotAllowedError'))
    })
    const capture = vi.fn(() => pendingMic)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } })
    vi.stubGlobal('isSecureContext', true)
    const play = vi.fn(async () => {})
    let audio
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      async decodeAudioData() { return { duration: 1 } }
      createBufferSource() {
        audio = { start: play, stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }
        return audio
      }
      createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
    })
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive' }
    })
    vi.stubGlobal('Audio', class {
      constructor() { audio = this }
      play = play
      pause = vi.fn()
    })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:pending-mic-voice'
      static revokeObjectURL = vi.fn()
    })
    const tts = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['audio'], { type: 'audio/mpeg' }) }))
    const speech = vi.fn(async () => new Response(new Uint8Array([1]), {
      headers: { 'Content-Type': 'audio/mpeg' },
    }))
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/tts')) return tts()
      if (url.endsWith('/speech')) return speech()
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (reviewed) return json({ ...answer(), speechCandidate: { available: true, token: 'a'.repeat(43) } })
      return json(answer())
    })

    await send('读一段话')
    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留草稿' } })

    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByRole('button', { name: '取消语音' }))

    const reply = screen.getByText('一周可以分三次，每次学习一小时。').closest('article')
    const readReviewed = () => screen.getByRole('button', { name: '朗读本条回答' })
    if (reviewed) fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))

    fireEvent.click(reviewed ? readReviewed() : reply.querySelector('.jdt-bubble-tts'))
    await act(async () => {})
    expect(tts).not.toHaveBeenCalled()
    expect(speech).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()

    if (outcome === 'cancel') {
      fireEvent.click(reviewed ? screen.getByRole('button', { name: '取消语音' }) : reply.querySelector('.jdt-bubble-tts'))
      await act(async () => grantMic())
      expect(retiredTrack.stop).toHaveBeenCalledOnce()
      expect(tts).not.toHaveBeenCalled()
      expect(speech).not.toHaveBeenCalled()
      expect(play).not.toHaveBeenCalled()
      if (reviewed) expect(readReviewed().disabled).toBe(false)
    } else if (outcome === 'replace-with-bubble') {
      fireEvent.click(reply.querySelector('.jdt-bubble-tts'))
      await act(async () => {})
      expect(tts).not.toHaveBeenCalled()
      expect(speech).not.toHaveBeenCalled()
      await act(async () => grantMic())
      await waitFor(() => expect(play).toHaveBeenCalledOnce())
      expect(retiredTrack.stop).toHaveBeenCalledOnce()
      expect(retiredTrack.stop.mock.invocationCallOrder[0]).toBeLessThan(tts.mock.invocationCallOrder[0])
      expect(tts).toHaveBeenCalledOnce()
      expect(speech).not.toHaveBeenCalled()
      expect(readReviewed().disabled).toBe(false)
      act(() => audio.onended())
    } else {
      await act(async () => {
        if (outcome === 'denied') denyMic()
        else grantMic()
      })
      await waitFor(() => expect(play).toHaveBeenCalledOnce())
      if (outcome === 'granted') {
        expect(retiredTrack.stop).toHaveBeenCalledOnce()
        const requestOrder = reviewed ? speech.mock.invocationCallOrder[0] : tts.mock.invocationCallOrder[0]
        expect(retiredTrack.stop.mock.invocationCallOrder[0]).toBeLessThan(requestOrder)
      } else {
        expect(retiredTrack.stop).not.toHaveBeenCalled()
      }
      if (reviewed) {
        expect(speech).toHaveBeenCalledOnce()
        expect(tts).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: '朗读本条回答' })).toBeNull()
      } else {
        expect(tts).toHaveBeenCalledOnce()
      }
      expect(screen.queryByText('Permission denied')).toBeNull()
      act(() => audio.onended())
    }
    expect(draft.value).toBe('保留草稿')
  })

  it.each([
    ['bubble-audio', 'visibilitychange'],
    ['bubble-startup', 'pagehide'],
    ['bubble-synth', 'visibilitychange'],
    ['reviewed-preparing', 'visibilitychange'],
    ['reviewed-speaking', 'visibilitychange'],
    ['reviewed-pending-mic', 'pagehide'],
  ])('stops Ling’er playback when the page leaves the foreground (%s, %s)', async (mode, hideEvent) => {
    const { webcrypto } = await import('node:crypto')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await start()
    const replyText = '好呀'
    const audioBytes = new Uint8Array(96).fill(7)
    const audioDigest = Array.from(
      new Uint8Array(await webcrypto.subtle.digest('SHA-256', audioBytes)),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('')
    const audioBase64 = Buffer.from(audioBytes).toString('base64')
    const retiredTrack = { stop: vi.fn() }
    let grantMic
    const pendingMic = new Promise((resolve) => {
      grantMic = () => resolve({ getTracks: () => [retiredTrack] })
    })
    const capture = vi.fn(() => pendingMic)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('crypto', webcrypto)
    let frame = null
    vi.stubGlobal('requestAnimationFrame', (cb) => { frame = cb; return 1 })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    let bufferSource = null
    vi.stubGlobal('AudioContext', class {
      currentTime = 0.05
      async resume() {}
      async close() {}
      async decodeAudioData() { return { duration: 1 } }
      createBufferSource() {
        bufferSource = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }
        return bufferSource
      }
      createAnalyser() {
        return {
          connect: vi.fn(),
          disconnect: vi.fn(),
          getFloatTimeDomainData(values) { values.fill(0.12) },
        }
      }
    })
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive' }
    })

    let mediaEl = null
    const mediaPlay = vi.fn(async () => {})
    const mediaPause = vi.fn()
    const revokeUrl = vi.fn()
    vi.stubGlobal('Audio', class {
      constructor(src) {
        this.src = src
        this.currentTime = 0.1
        this.duration = 2
        this.readyState = 4
        this.paused = false
        mediaEl = this
      }
      play = mediaPlay
      pause = mediaPause
    })
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:background-playback'
      static revokeObjectURL = revokeUrl
    })

    let activeUtterance = null
    const synthSpeak = vi.fn((u) => { activeUtterance = u; u.onstart?.() })
    const synthCancel = vi.fn()
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(text) { this.text = text }
    })
    vi.stubGlobal('speechSynthesis', {
      speak: synthSpeak,
      cancel: synthCancel,
      getVoices: () => [],
    })

    let finishTts, ttsSignal
    const tts = vi.fn((init) => {
      ttsSignal = init?.signal
      if (mode === 'bubble-startup') {
        return new Promise((resolve) => {
          finishTts = () => resolve({ ok: true, blob: async () => new Blob(['voice'], { type: 'audio/mpeg' }) })
        })
      }
      if (mode === 'bubble-synth') return json({ detail: 'TTS_UNAVAILABLE' }, 503)
      return Promise.resolve({ ok: true, blob: async () => new Blob(['voice'], { type: 'audio/mpeg' }) })
    })
    let finishSpeech, speechSignal
    const speechPayload = () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        contentType: 'audio/mpeg',
        audioBase64,
        audioSha256: audioDigest,
        originalTiming: {
          kind: 'PROVIDER_CHARACTER_ALIGNMENT',
          phonemeVisemes: false,
          normalization: 'PROVIDER_ORIGINAL',
          characters: ['好', '呀'],
          starts: [0, 0.2],
          ends: [0.2, 0.5],
        },
      }),
    })
    const speech = vi.fn((init) => {
      speechSignal = init?.signal
      if (mode === 'reviewed-preparing') {
        return new Promise((resolve) => {
          finishSpeech = () => resolve(speechPayload())
        })
      }
      return Promise.resolve(speechPayload())
    })

    const reviewed = mode.startsWith('reviewed-')
    fetchMock.mockImplementation((url, init) => {
      if (String(url).endsWith('/tts')) return tts(init)
      if (String(url).endsWith('/speech')) return speech(init)
      if (String(url).endsWith('/memory')) return json({ enabled: false, items: [] })
      if (String(url).endsWith('/runtime')) return json({ voice: { configured: true } })
      if (reviewed) {
        return json({ ...answer(replyText), speechCandidate: { available: true, token: 'b'.repeat(43) } })
      }
      return json(answer(replyText))
    })

    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    if (mode === 'reviewed-pending-mic') {
      fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    }
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '朗读测试' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    await screen.findByText(replyText)
    fireEvent.change(draft, { target: { value: '切后台保留草稿' } })

    const article = screen.getByText(replyText).closest('article')
    const bubbleButton = () => article.querySelector('.jdt-bubble-tts')
    const reviewedButton = () => screen.queryByRole('button', { name: '朗读本条回答' })
    const avatar = document.querySelector('.jdt-avatar')

    if (mode === 'reviewed-pending-mic') {
      fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
      await waitFor(() => expect(capture).toHaveBeenCalledOnce())
      fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
    }

    if (reviewed) {
      fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
      fireEvent.click(reviewedButton())
      if (mode === 'reviewed-speaking') {
        await waitFor(() => expect(bufferSource?.start).toHaveBeenCalledOnce())
        act(() => frame?.(16))
        expect(screen.getByLabelText('音频逐字对齐文本')).toBeTruthy()
        expect(screen.getByText('正在朗读')).toBeTruthy()
      } else if (mode === 'reviewed-preparing') {
        await waitFor(() => expect(speech).toHaveBeenCalledOnce())
        expect(speechSignal.aborted).toBe(false)
        expect(screen.getByText('正在生成语音')).toBeTruthy()
      } else {
        await act(async () => {})
        expect(speech).not.toHaveBeenCalled()
      }
    } else {
      fireEvent.click(bubbleButton())
      if (mode === 'bubble-audio') {
        await waitFor(() => expect(mediaPlay).toHaveBeenCalledOnce())
        expect(bubbleButton().getAttribute('aria-pressed')).toBe('true')
      } else if (mode === 'bubble-startup') {
        await waitFor(() => expect(tts).toHaveBeenCalledOnce())
        expect(ttsSignal.aborted).toBe(false)
      } else {
        await waitFor(() => expect(synthSpeak).toHaveBeenCalledOnce())
        expect(avatar.dataset.speaking).toBe('true')
      }
    }

    const triggerHide = () => {
      if (hideEvent === 'pagehide') {
        fireEvent(window, new Event('pagehide'))
      } else {
        visibility.mockReturnValue('hidden')
        fireEvent(document, new Event('visibilitychange'))
      }
    }
    const triggerShow = () => {
      visibility.mockReturnValue('visible')
      if (hideEvent === 'pagehide') {
        fireEvent(window, new Event('pageshow'))
      } else {
        fireEvent(document, new Event('visibilitychange'))
      }
    }

    synthCancel.mockClear()
    triggerHide()

    expect(bubbleButton().disabled).toBe(true)
    expect(bubbleButton().getAttribute('aria-pressed')).toBe('false')
    expect(avatar.dataset.speaking).toBe('false')
    expect(avatar.dataset.viseme).toBe('REST')
    expect(screen.getByText('语音空闲')).toBeTruthy()

    if (mode === 'bubble-audio') {
      expect(mediaPause).toHaveBeenCalledOnce()
      expect(mediaEl.src).toBe('')
      expect(revokeUrl).toHaveBeenCalledWith('blob:background-playback')
      expect(synthSpeak).not.toHaveBeenCalled()
    } else if (mode === 'bubble-startup') {
      expect(ttsSignal.aborted).toBe(true)
      await act(async () => { finishTts() })
      expect(mediaPlay).not.toHaveBeenCalled()
      expect(synthSpeak).not.toHaveBeenCalled()
    } else if (mode === 'bubble-synth') {
      expect(synthCancel).toHaveBeenCalledOnce()
      act(() => {
        activeUtterance.onerror?.({ error: 'interrupted' })
        activeUtterance.onend?.()
      })
    } else if (mode === 'reviewed-preparing') {
      expect(speechSignal.aborted).toBe(true)
      await act(async () => { finishSpeech() })
      expect(bufferSource).toBeNull()
    } else if (mode === 'reviewed-speaking') {
      expect(bufferSource.stop).toHaveBeenCalledOnce()
      expect(bufferSource.disconnect).toHaveBeenCalledOnce()
      expect(screen.queryByLabelText('音频逐字对齐文本')).toBeNull()
    } else if (mode === 'reviewed-pending-mic') {
      expect(reviewedButton().disabled).toBe(true)
      await act(async () => { grantMic() })
      expect(retiredTrack.stop).toHaveBeenCalledOnce()
      expect(speech).not.toHaveBeenCalled()
      expect(bufferSource).toBeNull()
    }

    const ttsCallsWhileHidden = tts.mock.calls.length
    const speechCallsWhileHidden = speech.mock.calls.length
    bubbleButton().disabled = false
    fireEvent.click(bubbleButton())
    bubbleButton().disabled = true
    if (reviewedButton()) {
      reviewedButton().disabled = false
      fireEvent.click(reviewedButton())
      reviewedButton().disabled = true
    }
    await act(async () => {})
    expect(tts).toHaveBeenCalledTimes(ttsCallsWhileHidden)
    expect(speech).toHaveBeenCalledTimes(speechCallsWhileHidden)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(draft.value).toBe('切后台保留草稿')

    triggerShow()
    expect(bubbleButton().disabled).toBe(false)
    if (mode === 'reviewed-pending-mic') {
      expect(reviewedButton().disabled).toBe(false)
      fireEvent.click(reviewedButton())
      await waitFor(() => expect(bufferSource?.start).toHaveBeenCalledOnce())
      expect(speech).toHaveBeenCalledOnce()
      act(() => { bufferSource.onended?.() })
    }
  })

  it.each([
    ['speech-truncated-json', '未收到有效的灵儿回答，请稍后重试。'],
    ['speech-null-json', '未收到有效的灵儿回答，请稍后重试。'],
    ['speech-error-html-502', '灵儿暂时无法回应，请稍后重试。'],
    ['speech-error-null', '灵儿暂时无法回应，请稍后重试。'],
    ['speech-error-blank-detail', '灵儿暂时无法回应，请稍后重试。'],
    ['speech-error-body-abort', null],
    ['speech-body-abort', null],
    ['avatar-html-502', '灵儿暂时无法回应，请稍后重试。'],
    ['avatar-html-200', '未收到有效的灵儿回答，请稍后重试。'],
    ['avatar-empty-array-200', '未收到有效的灵儿回答，请稍后重试。'],
    ['avatar-body-abort', null],
  ])('guards reviewed speech and avatar token endpoints against malformed gateway responses (%s)', async (scenario, expectedAlert) => {
    await start()
    const avatarCase = scenario.startsWith('avatar-')
    const samples = new Float32Array(1600).fill(0.1)
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      async decodeAudioData() {
        return {
          duration: 0.1,
          numberOfChannels: 1,
          sampleRate: 16000,
          length: 1600,
          getChannelData: () => samples,
        }
      }
    })
    vi.stubGlobal('OfflineAudioContext', class {
      destination = {}
      createBufferSource() { return { connect: vi.fn(), start: vi.fn(), disconnect: vi.fn() } }
      async startRendering() { return { getChannelData: () => samples } }
    })

    let pendingBodyEntered
    const bodyStarted = new Promise((resolve) => { pendingBodyEntered = resolve })
    fetchMock.mockImplementation((url, init) => {
      if (String(url).endsWith('/memory')) return json({ enabled: false, items: [] })
      if (String(url).endsWith('/runtime')) {
        return json({
          voice: { configured: true },
          avatar: { lipSync: { configured: avatarCase, voiceProfileSha256: 'a'.repeat(64) } },
        })
      }
      if (String(url).endsWith('/speech')) {
        if (avatarCase) {
          return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), {
            headers: { 'Content-Type': 'audio/mpeg' },
          }))
        }
        const speechErrorCase = scenario.startsWith('speech-error-')
        return Promise.resolve({
          ok: !speechErrorCase,
          status: speechErrorCase ? 502 : 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: () => {
            if (scenario === 'speech-body-abort' || scenario === 'speech-error-body-abort') {
              pendingBodyEntered()
              return new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
              })
            }
            if (scenario === 'speech-null-json' || scenario === 'speech-error-null') return Promise.resolve(null)
            if (scenario === 'speech-error-blank-detail') return Promise.resolve({ detail: '   ' })
            return Promise.reject(new SyntaxError('Unexpected end of JSON input'))
          },
        })
      }
      if (String(url).endsWith('/avatar/token')) {
        return Promise.resolve({
          ok: scenario !== 'avatar-html-502',
          status: scenario === 'avatar-html-502' ? 502 : 200,
          json: () => {
            if (scenario === 'avatar-body-abort') {
              pendingBodyEntered()
              return new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
              })
            }
            if (scenario === 'avatar-empty-array-200') return Promise.resolve([])
            return Promise.reject(new SyntaxError("Unexpected token '<', \"<html>gateway</html>\" is not valid JSON"))
          },
        })
      }
      return json({ ...answer(), speechCandidate: { available: true, token: 'c'.repeat(43) } })
    })

    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    if (avatarCase) {
      const lipToggle = screen.getByLabelText('允许将核对后朗读的语音发送给第三方数字人口型服务')
      await waitFor(() => expect(lipToggle.disabled).toBe(false))
      fireEvent.click(lipToggle)
    }
    await send('测试语音网关异常')
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: '保留输入框草稿' } })
    fireEvent.click(screen.getByLabelText('我已核对本条回答，同意发送给语音服务私下朗读。'))
    fireEvent.click(screen.getByRole('button', { name: '朗读本条回答' }))

    if (expectedAlert === null) {
      await bodyStarted
      fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
      await act(async () => {})
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByText('语音空闲')).toBeTruthy()
    } else {
      const alert = await screen.findByRole('alert', {}, { timeout: 5000 })
      expect(alert.textContent).toBe(expectedAlert)
      expect(alert.textContent).not.toMatch(/Unexpected|JSON|Cannot read|Avatar requires/i)
    }
    expect(document.querySelector('iframe')).toBeNull()
    expect(draft.value).toBe('保留输入框草稿')
  })

  it.each([
    ['html-502', 502, () => Promise.reject(new SyntaxError("Unexpected token '<'")), '灵儿暂时无法回应，请稍后重试。'],
    ['null-502', 502, async () => null, '灵儿暂时无法回应，请稍后重试。'],
    ['blank-detail-503', 503, async () => ({ detail: '   ' }), '灵儿暂时无法回应，请稍后重试。'],
    ['null-200', 200, async () => null, '未收到有效的灵儿回答，请稍后重试。'],
    ['array-200', 200, async () => [], '未收到有效的灵儿回答，请稍后重试。'],
    ['body-abort-200', 200, null, '已停止本次回答。'],
  ])('guards chat turns against malformed gateway responses and keeps retry visible (%s, %i)', async (label, status, readJson, expectedAlert) => {
    await start()
    let calls = 0
    let bodyEntered
    const waitingBody = new Promise((resolve) => { bodyEntered = resolve })
    fetchMock.mockImplementation((url, init) => {
      if (String(url).endsWith('/agent/chat')) {
        calls += 1
        if (calls === 1) {
          return Promise.resolve({
            ok: status < 400,
            status,
            json: readJson || (() => {
              bodyEntered()
              return new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true })
              })
            }),
          })
        }
        return json(answer('重试后恢复正常回答。'))
      }
      return json({ jdtConfigured: true })
    })
    fireEvent.change(screen.getByRole('textbox', { name: '发给灵儿的消息' }), { target: { value: '测试聊天网关异常' } })
    fireEvent.click(screen.getByRole('button', { name: '发送 ↑' }))
    if (label === 'body-abort-200') {
      await waitingBody
      fireEvent.click(screen.getByRole('button', { name: '停止回答' }))
    }
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(expectedAlert)
    expect(alert.textContent).not.toMatch(/Unexpected|JSON|Cannot read/i)
    const retryBtn = screen.getByRole('button', { name: '重试这条消息' })
    expect(retryBtn.disabled).toBe(false)
    fireEvent.click(retryBtn)
    await screen.findByText('重试后恢复正常回答。')
  })

  it.each([
    ['truncated-json-200', 'zh', null, { status: 200, type: 'application/json', jsonError: new SyntaxError('Unterminated string in JSON') }, '语音转写服务响应无效，请稍后重试。'],
    ['html-200', 'zh', null, { status: 200, type: 'text/html', body: '<!doctype html>' }, '语音转写服务响应无效，请稍后重试。'],
    ['fastapi-422', 'zh', null, { status: 422, type: 'application/json', body: { detail: [{ msg: '音频文件缺失' }] } }, '音频文件缺失'],
    ['bearer-html-502-en', 'en', 'fixture-voice-bearer', { status: 502, type: 'text/html', jsonError: new SyntaxError('Unexpected token <') }, 'Speech transcription failed. Please try again or continue in text.'],
  ])('guards Ling’er recorded transcription responses and forwards bearer auth (%s)', async (_label, uiLang, bearer, failureFixture, expectedAlert) => {
    const english = uiLang === 'en'
    if (english) setRuntimeLang('en')
    if (bearer) setToken(bearer)

    const stopTrack = vi.fn()
    class Context {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    }
    class Recorder {
      static isTypeSupported() { return true }
      mimeType = 'audio/webm;codecs=opus'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['voice-sample'], { type: this.mimeType }) })
        void this.onstop?.()
      }
    }
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } })

    let transcribeCalls = 0
    const transcribeHeaders = []
    fetchMock.mockImplementation((url, init = {}) => {
      const str = String(url)
      if (str.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (str.endsWith('/runtime')) return json({})
      if (str.endsWith('/speech/transcribe')) {
        transcribeCalls += 1
        transcribeHeaders.push(init.headers || {})
        if (transcribeCalls === 1) {
          return Promise.resolve({
            ok: failureFixture.status < 400,
            status: failureFixture.status,
            headers: new Headers({ 'content-type': failureFixture.type }),
            json: async () => {
              if (failureFixture.jsonError) throw failureFixture.jsonError
              return failureFixture.body
            },
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ transcript: english ? 'recovered clause' : '恢复后的转写文本' }),
        })
      }
      return json({ jdtConfigured: true })
    })

    render(<JdtChat user={USER} />)
    await screen.findByText(english ? 'Text conversation' : '文字对话')
    fireEvent.click(screen.getByRole('button', { name: english ? /Enable voice/ : /开启语音/ }))
    fireEvent.click(screen.getByRole('button', { name: english ? 'Agree & enable voice' : '一键同意并启用语音' }))

    const draft = screen.getByRole('textbox', { name: english ? 'Message to Ling’er' : '发给灵儿的消息' })
    const initialDraft = english ? 'Keep existing draft' : '保留已有草稿'
    fireEvent.change(draft, { target: { value: initialDraft } })

    const startBtnName = english ? 'Start recording / listen to interrupt' : '开始录音／监听打断'
    const finishBtnName = english ? 'Finish recording' : '结束录音'

    fireEvent.click(screen.getByRole('button', { name: startBtnName }))
    fireEvent.click(await screen.findByRole('button', { name: finishBtnName }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(expectedAlert)
    expect(alert.textContent).not.toMatch(/Unexpected|JSON|\[object Object\]/i)
    expect(draft.value).toBe(initialDraft)
    if (bearer) {
      expect(transcribeHeaders[0].Authorization).toBe(`Bearer ${bearer}`)
    } else {
      expect(transcribeHeaders[0].Authorization).toBeUndefined()
    }

    fireEvent.click(screen.getByRole('button', { name: startBtnName }))
    fireEvent.click(await screen.findByRole('button', { name: finishBtnName }))
    await waitFor(() => {
      expect(draft.value).toBe(`${initialDraft}\n${english ? 'recovered clause' : '恢复后的转写文本'}`)
    })
    expect(stopTrack).toHaveBeenCalledTimes(2)
  })

  it('blocks premature send or failed-turn retry while capture or transcription is active and retires LiveKit synchronously on send', async () => {
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    let liveSession
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockImplementation(async function () {
      liveSession = this
    })
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      this.setState('LISTENING')
    })
    const liveDisconnect = vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockResolvedValue(undefined)

    const stopTrack = vi.fn()
    class Context {
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} } }
      createAnalyser() { return { disconnect() {} } }
    }
    class Recorder {
      static isTypeSupported() { return true }
      mimeType = 'audio/webm;codecs=opus'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['voice-part-2'], { type: this.mimeType }) })
        void this.onstop?.()
      }
    }
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } })

    await start()
    let chatCalls = 0
    let resolveTranscribe
    let transcribeSignal
    const sentPayloads = []
    fetchMock.mockImplementation((url, init = {}) => {
      const str = String(url)
      if (str.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (str.endsWith('/runtime')) return json({ livekit: { configured: true } })
      if (str.endsWith('/livekit/token')) return json({ token: 'lk-tok', url: 'wss://example.test' })
      if (str.endsWith('/speech/transcribe')) {
        transcribeSignal = init.signal
        return new Promise((resolve) => { resolveTranscribe = resolve })
      }
      if (str.endsWith('/agent/chat')) {
        chatCalls += 1
        sentPayloads.push(JSON.parse(init.body))
        if (chatCalls === 1) return json({ detail: '首轮发送失败' }, 502)
        if (chatCalls === 3 && liveSession) {
          liveSession.onFinalTranscript('迟到的实时分句')
        }
        return json(answer(`成功回复-${chatCalls}`))
      }
      return json({ jdtConfigured: true })
    })

    fireEvent.click(screen.getByRole('button', { name: '开启语音设置' }))
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))
    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const sendBtn = screen.getByRole('button', { name: '发送 ↑' })

    fireEvent.change(draft, { target: { value: '首轮失败问题' } })
    fireEvent.click(sendBtn)
    await screen.findByText('首轮发送失败')
    const retryBtn = screen.getByRole('button', { name: '重试这条消息' })
    expect(retryBtn.disabled).toBe(false)

    fireEvent.change(draft, { target: { value: '前半句草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '开始录音／监听打断' }))
    const finishBtn = await screen.findByRole('button', { name: '结束录音' })

    expect(sendBtn.disabled).toBe(true)
    expect(retryBtn.disabled).toBe(true)
    fireEvent.keyDown(draft, { key: 'Enter' })
    fireEvent.submit(draft.closest('form'))
    fireEvent.click(retryBtn)
    expect(chatCalls).toBe(1)
    expect(stopTrack).not.toHaveBeenCalled()

    fireEvent.click(finishBtn)
    await waitFor(() => expect(transcribeSignal).toBeDefined())
    expect(sendBtn.disabled).toBe(true)
    expect(retryBtn.disabled).toBe(true)
    fireEvent.keyDown(draft, { key: 'Enter' })
    fireEvent.click(retryBtn)
    expect(transcribeSignal.aborted).toBe(false)
    expect(chatCalls).toBe(1)

    await act(async () => {
      resolveTranscribe({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ transcript: '后半句语音' }),
      })
    })
    await waitFor(() => expect(draft.value).toBe('前半句草稿\n后半句语音'))
    expect(sendBtn.disabled).toBe(false)
    expect(retryBtn.disabled).toBe(false)

    fireEvent.click(sendBtn)
    await screen.findByText('成功回复-2')
    expect(sentPayloads[1].messages.at(-1).content).toBe('前半句草稿\n后半句语音')

    fireEvent.change(screen.getByLabelText('语音输入方式'), { target: { value: 'livekit' } })
    fireEvent.click(await screen.findByRole('button', { name: '开始实时转写' }))
    await screen.findByText('LISTENING')
    liveDisconnect.mockClear()
    fireEvent.change(draft, { target: { value: '实时语音确认发送文本' } })
    fireEvent.click(sendBtn)
    await screen.findByText('成功回复-3')
    expect(liveDisconnect).toHaveBeenCalled()
    expect(draft.value).toBe('')
  })

  it.each([
    ['sync-synth-throw', 'zh'],
    ['sync-synth-throw', 'en'],
    ['stalled-audio-completion', 'zh'],
    ['stalled-synth-keepalive-and-timeout', 'en'],
    ['clean-stop-before-timeout', 'zh'],
  ])('recovers stalled or failed bubble speech playback and keeps Chrome synthesis alive (%s, %s)', async (scenario, uiLang) => {
    const english = uiLang === 'en'
    if (english) setRuntimeLang('en')
    const reply = english ? 'Short reply' : '简短回复'

    const audioPause = vi.fn()
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:bounded-bubble'
      static revokeObjectURL = revoke
    })
    vi.stubGlobal('Audio', class {
      constructor(src) {
        this.src = src
        this.duration = 1.2
        this.currentTime = 0.2
        this.paused = false
        this.ended = false
        this.seeking = false
        this.readyState = 4
      }
      pause = audioPause
      async play() {}
    })

    let pauseCalls = 0
    const synthPause = vi.fn(() => {
      pauseCalls += 1
      if (pauseCalls === 2) throw new Error('pause unsupported mid-utterance')
    })
    const synthResume = vi.fn()
    const synthCancel = vi.fn()
    const synthSpeak = vi.fn((utterance) => {
      if (scenario === 'sync-synth-throw') {
        if (english) {
          utterance.onerror?.({ error: 'synthesis-failed' })
          return
        }
        throw new DOMException('Speech engine unavailable', 'NotAllowedError')
      }
      utterance.onstart?.()
    })
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(text) { this.text = text }
    })
    vi.stubGlobal('speechSynthesis', {
      speaking: true,
      paused: false,
      speak: synthSpeak,
      pause: synthPause,
      resume: synthResume,
      cancel: synthCancel,
      getVoices: () => [],
    })

    const useServerAudio = ['stalled-audio-completion', 'clean-stop-before-timeout'].includes(scenario)
    fetchMock.mockImplementation((url) => {
      const str = String(url)
      if (str.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (str.endsWith('/runtime')) return json({ livekit: { configured: true } })
      if (str.endsWith('/tts')) {
        if (useServerAudio) {
          return Promise.resolve({ ok: true, blob: async () => new Blob(['audio-bytes'], { type: 'audio/mpeg' }) })
        }
        return json({ detail: 'tts unavailable' }, 502)
      }
      if (str.endsWith('/agent/chat')) return json(answer(reply))
      return json({ jdtConfigured: true })
    })

    render(<JdtChat user={USER} />)
    await screen.findByText(english ? 'Text conversation' : '文字对话')
    fireEvent.click(screen.getByRole('button', { name: english ? /Enable voice/ : /开启语音/ }))
    fireEvent.click(screen.getByRole('button', { name: english ? 'Agree & enable voice' : '一键同意并启用语音' }))
    fireEvent.change(screen.getByLabelText(english ? 'Voice input mode' : '语音输入方式'), { target: { value: 'livekit' } })
    const startRealtime = await screen.findByRole('button', { name: english ? 'Start realtime input' : '开始实时转写' })
    expect(startRealtime.disabled).toBe(false)

    const draft = screen.getByRole('textbox', { name: english ? 'Message to Ling’er' : '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: english ? 'Ask something' : '提个问题' } })
    fireEvent.click(screen.getByRole('button', { name: english ? 'Send ↑' : '发送 ↑' }))
    const article = (await screen.findByText(reply)).closest('article')
    const bubbleBtn = article.querySelector('.jdt-bubble-tts')
    const avatar = document.querySelector('.jdt-avatar')

    const preservedDraft = english ? 'Keep my draft' : '保留草稿'
    fireEvent.change(draft, { target: { value: preservedDraft } })

    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(bubbleBtn) })
      const expectedError = english
        ? 'Voice playback could not finish; text remains available.'
        : '语音朗读未能完成，已保留文字内容。'

      if (scenario === 'sync-synth-throw') {
        expect(synthSpeak).toHaveBeenCalledOnce()
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('false')
        expect(avatar.dataset.speaking).toBe('false')
        expect(avatar.dataset.viseme).toBe('REST')
        expect(startRealtime.disabled).toBe(false)
        expect(screen.getByRole('alert').textContent).toBe(expectedError)
        expect(draft.value).toBe(preservedDraft)
        return
      }

      expect(bubbleBtn.getAttribute('aria-pressed')).toBe('true')
      expect(startRealtime.disabled).toBe(true)

      if (scenario === 'clean-stop-before-timeout') {
        await act(() => vi.advanceTimersByTimeAsync(5000))
        fireEvent.click(bubbleBtn)
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('false')
        expect(startRealtime.disabled).toBe(false)
        await act(() => vi.advanceTimersByTimeAsync(40000))
        expect(screen.queryByRole('alert')).toBeNull()
        return
      }

      if (scenario === 'stalled-audio-completion') {
        await act(() => vi.advanceTimersByTimeAsync(31199))
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('true')
        expect(startRealtime.disabled).toBe(true)
        await act(() => vi.advanceTimersByTimeAsync(1))
        expect(audioPause).toHaveBeenCalledOnce()
        expect(revoke).toHaveBeenCalledWith('blob:bounded-bubble')
      } else {
        synthCancel.mockClear()
        await act(() => vi.advanceTimersByTimeAsync(10000))
        expect(synthPause).toHaveBeenCalledTimes(1)
        expect(synthResume).toHaveBeenCalledTimes(1)
        await act(() => vi.advanceTimersByTimeAsync(10000))
        expect(synthPause).toHaveBeenCalledTimes(2)
        expect(synthResume).toHaveBeenCalledTimes(1)
        await act(() => vi.advanceTimersByTimeAsync(9999))
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('true')
        await act(() => vi.advanceTimersByTimeAsync(1))
        expect(synthCancel).toHaveBeenCalledOnce()
      }

      expect(bubbleBtn.getAttribute('aria-pressed')).toBe('false')
      expect(avatar.dataset.speaking).toBe('false')
      expect(avatar.dataset.viseme).toBe('REST')
      expect(startRealtime.disabled).toBe(false)
      expect(screen.getByRole('alert').textContent).toBe(expectedError)
      expect(draft.value).toBe(preservedDraft)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['bubble', 'zh', '麦克风或实时语音尚未释放，已暂停朗读。请先处理浏览器权限提示或重试。'],
    ['reviewed', 'en', 'Microphone or realtime input is still releasing. Reading was paused; respond to any browser prompt or try again.'],
    ['sync-abort', 'zh', ''],
  ])('bounds stalled input release before speech playback and preserves reviewed speech grants (%s, %s)', async (mode, uiLang, expectedAlert) => {
    const english = uiLang === 'en'
    if (english) setRuntimeLang('en')
    const reviewed = mode === 'reviewed'
    const syncAbort = mode === 'sync-abort'
    const replyText = '一周可以分三次，每次学习一小时。'
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      this.setState('LISTENING')
    })
    let finishDisconnect
    let onDisconnectCalled = null
    vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockImplementation(
      () => {
        onDisconnectCalled?.()
        return new Promise((resolve) => { finishDisconnect = resolve })
      },
    )
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
      async decodeAudioData() { return { duration: 1 } }
    })
    const tts = vi.fn()
    const speech = vi.fn()
    fetchMock.mockImplementation((url) => {
      const str = String(url)
      if (str.endsWith('/livekit/token')) return json({ token: 'test-room', url: 'wss://example.test' })
      if (str.endsWith('/tts')) { tts(); return json({ detail: 'should not call tts' }, 500) }
      if (str.endsWith('/speech')) { speech(); return json({ detail: 'should not call speech' }, 500) }
      if (str.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (str.endsWith('/runtime')) return json({ livekit: { configured: true } })
      if (str.endsWith('/agent/chat')) {
        return reviewed
          ? json({ ...answer(replyText), speechCandidate: { available: true, token: 'r'.repeat(43) } })
          : json(answer(replyText))
      }
      return json({ jdtConfigured: true })
    })

    render(<JdtChat user={USER} />)
    await screen.findByText(english ? 'Text conversation' : '文字对话')
    fireEvent.click(screen.getByRole('button', { name: english ? /Enable voice/ : /开启语音/ }))
    fireEvent.click(screen.getByRole('button', { name: english ? 'Agree & enable voice' : '一键同意并启用语音' }))

    const draft = screen.getByRole('textbox', { name: english ? 'Message to Ling’er' : '发给灵儿的消息' })
    fireEvent.change(draft, { target: { value: english ? 'Read with bounded input release' : '测试播报前输入释放上界' } })
    fireEvent.click(screen.getByRole('button', { name: english ? 'Send ↑' : '发送 ↑' }))
    const reply = (await screen.findByText(replyText)).closest('article')

    fireEvent.change(screen.getByLabelText(english ? 'Voice input mode' : '语音输入方式'), { target: { value: 'livekit' } })
    fireEvent.click(await screen.findByRole('button', { name: english ? 'Start realtime input' : '开始实时转写' }))
    await screen.findByText('LISTENING')

    const preserved = english ? 'Keep this draft safe' : '保留当前输入草稿'
    fireEvent.change(draft, { target: { value: preserved } })
    const bubbleBtn = reply.querySelector('.jdt-bubble-tts')
    if (reviewed) {
      fireEvent.click(screen.getByLabelText('I reviewed this answer; send it to the voice provider for private playback.'))
    }

    vi.useFakeTimers()
    try {
      if (syncAbort) {
        onDisconnectCalled = () => {
          onDisconnectCalled = null
          fireEvent.click(screen.getByRole('button', { name: '取消语音' }))
        }
      }
      fireEvent.click(reviewed ? screen.getByRole('button', { name: 'Read this answer' }) : bubbleBtn)
      await act(async () => {})
      if (syncAbort) {
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('false')
        expect(vi.getTimerCount()).toBe(0)
        expect(tts).not.toHaveBeenCalled()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(draft.value).toBe(preserved)
        return
      }
      if (!reviewed) expect(bubbleBtn.getAttribute('aria-pressed')).toBe('true')

      await act(() => vi.advanceTimersByTimeAsync(7999))
      expect(screen.queryByRole('alert')).toBeNull()
      if (!reviewed) expect(bubbleBtn.getAttribute('aria-pressed')).toBe('true')

      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(tts).not.toHaveBeenCalled()
      expect(speech).not.toHaveBeenCalled()
      expect(screen.getByRole('alert').textContent).toBe(expectedAlert)
      if (!reviewed) {
        expect(bubbleBtn.getAttribute('aria-pressed')).toBe('false')
      } else {
        expect(screen.getByRole('button', { name: 'Read this answer' }).disabled).toBe(false)
      }
      expect(draft.value).toBe(preserved)
    } finally {
      finishDisconnect?.()
      vi.useRealTimers()
    }
  })

  it('unlocks text send and playback controls when MIC_REQUESTED startup times out', async () => {
    let finishMic
    const stopTrack = vi.fn()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true }
      start() {}
      stop() {}
    })
    vi.stubGlobal('AudioContext', class {
      async resume() {}
      async close() {}
    })
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(() => new Promise((resolve) => { finishMic = resolve })),
      },
    })
    fetchMock.mockImplementation((url) => {
      const str = String(url)
      if (str.endsWith('/memory')) return json({ enabled: false, items: [] })
      if (str.endsWith('/runtime')) return json({ livekit: { configured: true } })
      if (str.endsWith('/agent/chat')) return json(answer())
      return json({ jdtConfigured: true })
    })
    render(<JdtChat user={USER} />)
    await screen.findByText('文字对话')
    fireEvent.click(screen.getByRole('button', { name: /开启语音/ }))
    fireEvent.click(screen.getByRole('button', { name: '一键同意并启用语音' }))

    const draft = screen.getByRole('textbox', { name: '发给灵儿的消息' })
    const sendBtn = screen.getByRole('button', { name: '发送 ↑' })
    fireEvent.change(draft, { target: { value: '先拿一条回答' } })
    fireEvent.click(sendBtn)
    const bubbleBtn = (await screen.findByText('一周可以分三次，每次学习一小时。')).closest('article').querySelector('.jdt-bubble-tts')

    fireEvent.change(draft, { target: { value: '权限挂起后仍可发送文字' } })
    const recordBtn = screen.getByRole('button', { name: '开始录音／监听打断' })

    vi.useFakeTimers()
    try {
      fireEvent.click(recordBtn)
      await act(async () => {})
      expect(sendBtn.disabled).toBe(true)
      expect(recordBtn.disabled).toBe(true)
      expect(bubbleBtn.disabled).toBe(true)

      await act(() => vi.advanceTimersByTimeAsync(14999))
      expect(sendBtn.disabled).toBe(true)

      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(sendBtn.disabled).toBe(false)
      expect(recordBtn.disabled).toBe(false)
      expect(bubbleBtn.disabled).toBe(false)
      expect(screen.getByRole('alert').textContent).toBe('麦克风启动超时，请处理浏览器权限提示后重试，或继续文字对话。')

      await act(async () => {
        finishMic({ getTracks: () => [{ readyState: 'live', stop: stopTrack }] })
      })
      expect(stopTrack).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reflects LiveKit LISTENING in avatar mood and resets on disconnect', async () => {
    const { LiveKitRealtimeSession } = await import('../digital-human/LiveKitRealtimeSession')
    vi.spyOn(LiveKitRealtimeSession.prototype, 'connect').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'waitForTranscriptionAgent').mockResolvedValue(undefined)
    vi.spyOn(LiveKitRealtimeSession.prototype, 'setMicrophoneEnabled').mockImplementation(async function () {
      this.setState('LISTENING')
    })
    vi.spyOn(LiveKitRealtimeSession.prototype, 'disconnect').mockImplementation(async function () {
      this.setState('DISCONNECTED')
    })
    await start()
    fetchMock.mockImplementation((url) => {
      if (url.endsWith('/livekit/token')) return json({ token: 'test-room', url: 'wss://example.test' })
      if (url.endsWith('/memory')) return json({ enabled: false, items: [] })
      return json(answer())
    })
    const avatar = document.querySelector('.jdt-avatar')
    expect(avatar.dataset.mood).toBe('IDLE')

    fireEvent.click(screen.getByRole('button', { name: '设置语音、记忆与工具' }))
    fireEvent.click(screen.getByLabelText('同意麦克风录音并上传转写，识别后核对文字再发送。'))
    fireEvent.change(screen.getByLabelText('语音输入方式'), { target: { value: 'livekit' } })
    fireEvent.click(await screen.findByRole('button', { name: '开始实时转写' }))
    await screen.findByText('LISTENING')

    expect(avatar.dataset.mood).toBe('LISTENING')
    expect(avatar.classList.contains('is-listening')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '断开实时语音' }))
    await waitFor(() => expect(avatar.dataset.mood).toBe('IDLE'))
    expect(avatar.classList.contains('is-listening')).toBe(false)
  })
})
