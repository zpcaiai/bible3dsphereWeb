import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DigitalHumanWorkspace from '../digital-human/DigitalHumanWorkspace'
import MirrorPage from '../../../MirrorPage'
import { setRuntimeLang } from '../../../i18n/runtime'
import { getArtisticPortrait } from '../digital-human/portraitCatalog'
import { LiveKitRealtimeSession } from '../digital-human/LiveKitRealtimeSession'
import {
  getDigitalHumanCatalog,
  getDigitalHumanRuntime,
  createDigitalHumanTurn,
  createDigitalHumanLiveKitToken,
  resolveDigitalHumanIdentity,
} from '../digital-human/api'

vi.mock('../digital-human/api', () => ({
  createDigitalHumanLiveKitToken: vi.fn(),
  createDigitalHumanLiveSpeakToken: vi.fn(),
  createDigitalHumanTurn: vi.fn(),
  getDigitalHumanCatalog: vi.fn(),
  getDigitalHumanRuntime: vi.fn(),
  recordDigitalHumanProviderTelemetry: vi.fn(() => Promise.resolve()),
  resolveDigitalHumanIdentity: vi.fn(),
  getDigitalHumanStudy: vi.fn(),
}))

const DAVID = {
  id: 'david',
  canonicalName: '大卫',
  englishName: 'David',
  catalogTier: 'deep-alpha',
  avatar: {
    modelUrl: null,
    portraitUrl: 'https://cdn.holiness.uk/characters/david/v1/portrait.webp',
    version: '1',
    framing: 'bust',
    reviewState: 'APPROVED',
  },
  voice: { provider: 'azure', voiceId: null, language: 'zh-CN', reviewState: 'THEOLOGY_REVIEW' },
  recommendedQuestions: ['你为什么没有杀扫罗？'],
  disclosure: '教育性艺术重建，不代表真实历史肖像或原声。',
  runtimeReady: false,
}

describe('DigitalHumanWorkspace embedded character mode', () => {
  beforeEach(() => {
    createDigitalHumanTurn.mockReset()
    createDigitalHumanLiveKitToken.mockReset()
    resolveDigitalHumanIdentity.mockReset()
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(text) { this.text = text }
    })
    vi.stubGlobal('speechSynthesis', {
      cancel: vi.fn(),
      getVoices: vi.fn(() => [{ lang: 'zh-CN', name: 'Default Chinese' }]),
      speak: vi.fn((utterance) => utterance.onstart?.()),
    })
    getDigitalHumanCatalog.mockResolvedValue({
      characters: [DAVID], characterCount: 100, truthCaseCount: 532, contentVersion: '1.3.0',
    })
    getDigitalHumanRuntime.mockResolvedValue({
      liveKitEnabled: false,
      liveSpeakEnabled: false,
      contentReviewState: 'THEOLOGY_REVIEW',
      retrievalMode: 'LEXICAL_GRAPH_DEGRADED',
      operationsDashboardEnabled: true,
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('binds the mirror experience to David and shows an approved portrait fallback', async () => {
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} variant="embedded" />)

    await waitFor(() => expect(screen.getByRole('region', { name: '大卫数字人' })).toBeTruthy())
    expect(screen.getByRole('img', { name: '大卫数字人艺术重建肖像' }).getAttribute('src')).toContain('/david/')
    expect(screen.getByText(/GLB、Voice 或内容尚未完成人工审批/)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '搜索圣经人物' })).toBeNull()
    expect(document.body.textContent).not.toContain('运行监控')
  })

  it('keeps a failed initialization out of the conversation UI and reloads both real request paths on retry', async () => {
    getDigitalHumanCatalog.mockRejectedValueOnce(new Error('Failed to fetch'))
    render(<DigitalHumanWorkspace showOperations={false} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '向当前圣经人物提问' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载人物资料' }))
    await screen.findByRole('region', { name: '大卫数字人' })
    expect(getDigitalHumanCatalog).toHaveBeenCalledTimes(2)
    expect(getDigitalHumanRuntime).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('cancels both initialization requests when the workspace unmounts', async () => {
    getDigitalHumanCatalog.mockImplementationOnce(() => new Promise(() => {}))
    getDigitalHumanRuntime.mockImplementationOnce(() => new Promise(() => {}))
    const { unmount } = render(<DigitalHumanWorkspace showOperations={false} />)
    const catalogSignal = getDigitalHumanCatalog.mock.calls[0][0]?.signal
    const runtimeSignal = getDigitalHumanRuntime.mock.calls[0][0]?.signal
    expect(catalogSignal).toBeInstanceOf(AbortSignal)
    expect(runtimeSignal).toBe(catalogSignal)
    unmount()
    expect(catalogSignal.aborted).toBe(true)
  })

  it('uses this character artistic portrait and speaks only the fixed voice disclosure', async () => {
    getDigitalHumanCatalog.mockResolvedValue({
      characters: [{ ...DAVID, avatar: { ...DAVID.avatar, portraitUrl: null, reviewState: 'THEOLOGY_REVIEW' } }],
      characterCount: 100,
      truthCaseCount: 532,
      contentVersion: '1.3.0',
    })

    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} variant="embedded" />)

    const portrait = await screen.findByRole('img', { name: '大卫艺术重建肖像' })
    expect(portrait.getAttribute('src')).toBe(getArtisticPortrait('david').url)
    expect(portrait.dataset.portraitCharacterId).toBe('david')
    expect(screen.getByText('艺术重建 · 非历史真实肖像 · 待人工审核')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '试听默认预览音色' }))
    expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    const utterance = globalThis.speechSynthesis.speak.mock.calls[0][0]
    expect(utterance.text).toBe('这是默认预览音色，只用于确认声音播放功能，不代表任何圣经人物的真实声音。')
    expect(utterance.text).not.toContain('大卫')
  })

  it.each([
    [11, 'joseph', '约瑟', 'Joseph'],
    [99, 'joseph_of_nazareth', '约瑟（拿撒勒）', 'Joseph of Nazareth'],
    [466, 'joseph_arimathea', '亚利马太的约瑟', 'Joseph of Arimathea'],
  ])('binds actual Mirror and workspace portraits to numeric identity %s without same-name substitution', async (mirrorId, characterId, canonicalName, englishName) => {
    setRuntimeLang('zh')
    getDigitalHumanCatalog.mockResolvedValueOnce({
      characters: [{ ...DAVID, id: characterId, canonicalName, englishName, recommendedQuestions: [], avatar: { ...DAVID.avatar, portraitUrl: null, reviewState: 'THEOLOGY_REVIEW' } }],
      characterCount: 100, truthCaseCount: 532, contentVersion: '1.3.0',
    })
    render(<MirrorPage initialView="character" initialCharId={mirrorId} onBack={() => {}} />)
    await screen.findByRole('region', { name: `${canonicalName}数字人`, exact: true }, { timeout: 5000 })
    const portraits = ['mirror', 'workspace'].map((context) => document.querySelector(`img[data-portrait-context="${context}"]`))
    for (const portrait of portraits) {
      expect(portrait).not.toBeNull()
      expect(portrait.dataset.portraitCharacterId).toBe(characterId)
      expect(portrait.dataset.reviewState).toBe('PREVIEW_ONLY')
      expect(portrait.getAttribute('src')).toBe(getArtisticPortrait(characterId).url)
    }
    expect(portraits[0].getAttribute('src')).toBe(portraits[1].getAttribute('src'))
    expect(document.querySelectorAll('img[src*="shared-preview"]').length).toBe(0)
  })

  const envelope = (text, characterId = 'david') => ({
    turnId: `turn_${text}`, traceId: 'trace_actual', state: 'TEXT_ONLY',
    response: {
      characterId, answerType: 'FACT', spokenText: text, displayText: text,
      references: [{ sourceType: 'SCRIPTURE', locator: '1 Samuel 17', claimSupport: 'CONTEXT_ONLY' }],
      warnings: [], groundingLevel: 'G1_INTERPRETIVE_POSSIBILITY', relatedCharacters: [], relatedEvents: ['david-goliath'],
      contentVersion: '1.3.0', contentSha256: 'a'.repeat(64), contentReviewState: 'THEOLOGY_REVIEW', speechApproved: false,
    },
  })

  it('allows validated text turns while runtime metadata remains pending, with provider controls closed', async () => {
    let finishRuntime
    getDigitalHumanRuntime.mockImplementationOnce(() => new Promise(resolve => { finishRuntime = resolve }))
    createDigitalHumanTurn.mockResolvedValueOnce(envelope('目录就绪后的文字证据'))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    expect(screen.getByLabelText('数字人运行状态核对')).toBeTruthy()
    expect(screen.getByRole('button', { name: '语音提问' }).disabled).toBe(true)
    expect(document.querySelector('iframe')).toBeNull()
    fireEvent.change(input, { target: { value: '你如何面对歌利亚？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await screen.findByText('目录就绪后的文字证据')
    expect(createDigitalHumanLiveKitToken).not.toHaveBeenCalled()
    await act(async () => finishRuntime({ liveKitEnabled: false, liveSpeakEnabled: false, contentReviewState: 'THEOLOGY_REVIEW' }))
    await waitFor(() => expect(screen.queryByLabelText('数字人运行状态核对')).toBeNull())
  })

  it('keeps text available after runtime failure and permits an explicit metadata retry', async () => {
    let finishRetry
    getDigitalHumanRuntime.mockRejectedValueOnce(new Error('runtime network unavailable'))
      .mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve }))
    getDigitalHumanCatalog.mockImplementation(() => getDigitalHumanCatalog.mock.calls.length === 1
      ? Promise.resolve({ characters: [DAVID] })
      : Promise.reject(new Error('catalog must not be requested again')))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    expect(screen.getByRole('button', { name: '语音提问' }).disabled).toBe(true)
    expect(screen.getByText(/runtime network unavailable/)).toBeTruthy()
    fireEvent.change(input, { target: { value: '保留尚未发送的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '重新核对运行状态' }))
    expect(screen.getByRole('textbox', { name: '向当前圣经人物提问' })).toBe(input)
    expect(input.value).toBe('保留尚未发送的问题')
    expect(getDigitalHumanCatalog).toHaveBeenCalledTimes(1)
    expect(getDigitalHumanRuntime).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: '语音提问' }).disabled).toBe(true)
    await act(async () => finishRetry({ liveKitEnabled: false, liveSpeakEnabled: false }))
    await waitFor(() => expect(screen.queryByLabelText('数字人运行状态核对')).toBeNull())
    expect(screen.getByRole('textbox', { name: '向当前圣经人物提问' })).toBe(input)
  })

  it('explains missing voice prerequisites and enables the microphone only after a successful recheck', async () => {
    getDigitalHumanRuntime.mockResolvedValueOnce({
      liveKitEnabled: false,
      readiness: { requirements: [
        { code: 'LIVEKIT_PROJECT', label: '实时语音项目配置', state: 'MISSING' },
        { code: 'STT_WORKER', label: '转写服务就绪声明', state: 'MISSING' },
      ] },
    }).mockResolvedValueOnce({ liveKitEnabled: true })
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const note = await screen.findByText('实时语音项目尚未配置；语音转写服务尚未声明就绪。可先用文字提问。')
    const mic = screen.getByRole('button', { name: '语音提问' })
    expect(mic.disabled).toBe(true)
    expect(mic.getAttribute('aria-describedby')).toBe(note.id)
    const input = screen.getByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '保留我的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '重新核对运行状态' }))
    await waitFor(() => expect(mic.disabled).toBe(false))
    expect(mic.hasAttribute('aria-describedby')).toBe(false)
    expect(input.value).toBe('保留我的问题')
    expect(createDigitalHumanLiveKitToken).not.toHaveBeenCalled()
  })

  it('retains a failed question and explicitly retries without duplicating the user message', async () => {
    createDigitalHumanTurn.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce(envelope('重试后的证据'))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '你为什么没有杀扫罗？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await screen.findByRole('alert')
    expect(input.value).toBe('你为什么没有杀扫罗？')
    fireEvent.click(screen.getByRole('button', { name: '重试上次提问' }))
    await screen.findByText('重试后的证据')
    expect(createDigitalHumanTurn).toHaveBeenCalledTimes(2)
    const [first, retry] = createDigitalHumanTurn.mock.calls.map(([payload]) => payload)
    expect(retry.question).toBe(first.question)
    expect(retry.sessionId).toBe(first.sessionId)
    expect(retry.turnId).not.toBe(first.turnId)
    expect(document.querySelectorAll('.dh-message.user')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: '重试上次提问' })).toBeNull()
  })

  it('preserves a newer draft during failure and retry and prevents double retry submissions', async () => {
    let fail, finish
    createDigitalHumanTurn.mockImplementationOnce(() => new Promise((resolve, reject) => { fail = reject }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '第一个问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await waitFor(() => expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1))
    fireEvent.change(input, { target: { value: '正在编写的下一题' } })
    await act(async () => fail(new Error('network failure')))
    const retry = await screen.findByRole('button', { name: '重试上次提问' })
    expect(input.value).toBe('正在编写的下一题')
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => expect(createDigitalHumanTurn).toHaveBeenCalledTimes(2))
    expect(createDigitalHumanTurn.mock.calls[1][0].question).toBe('第一个问题')
    expect(input.value).toBe('正在编写的下一题')
    await act(async () => finish(envelope('第一个问题的真实结构回答')))
    expect(input.value).toBe('正在编写的下一题')
    expect(document.querySelectorAll('.dh-message.user')).toHaveLength(1)
  })

  it('drops failed retry state and draft on explicit clear or character switch', async () => {
    createDigitalHumanTurn.mockRejectedValue(new Error('Failed to fetch'))
    const paul = { ...DAVID, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }
    getDigitalHumanCatalog.mockResolvedValue({ characters: [DAVID, paul], contentVersion: '1.3.0' })
    const { rerender } = render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    for (const question of ['清空前的问题', '切换前的问题']) {
      fireEvent.change(input, { target: { value: question } })
      fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
      await screen.findByRole('button', { name: '重试上次提问' })
      if (question === '清空前的问题') fireEvent.click(screen.getByRole('button', { name: '清空本次会话' }))
    }
    rerender(<DigitalHumanWorkspace initialCharacterId="paul" lockCharacter showOperations={false} />)
    await screen.findByRole('region', { name: '保罗数字人' })
    expect(input.value).toBe('')
    expect(screen.queryByRole('button', { name: '重试上次提问' })).toBeNull()
    expect(document.querySelectorAll('.dh-message')).toHaveLength(0)
  })

  it('carries only bounded topic ids into a followup and clears them on reset', async () => {
    let sequence = 0
    createDigitalHumanTurn.mockImplementation(async () => ({ ...envelope('已有证据'), turnId: `turn_${++sequence}` }))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '歌利亚' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await screen.findByText('已有证据')
    fireEvent.change(input, { target: { value: '相关经文呢？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await waitFor(() => expect(createDigitalHumanTurn).toHaveBeenCalledTimes(2))
    expect(createDigitalHumanTurn.mock.calls[1][0].context).toEqual({ characterId: 'david', topicIds: ['david-goliath'] })
    expect(createDigitalHumanTurn.mock.calls[1][0]).not.toHaveProperty('history')
    fireEvent.click(screen.getByRole('button', { name: '清空本次会话' }))
    expect(screen.queryByText('已有证据')).toBeNull()
    fireEvent.change(input, { target: { value: '新的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await waitFor(() => expect(createDigitalHumanTurn).toHaveBeenCalledTimes(3))
    expect(createDigitalHumanTurn.mock.calls[2][0]).not.toHaveProperty('context')
    expect(createDigitalHumanTurn.mock.calls[2][0].sessionId).not.toBe(createDigitalHumanTurn.mock.calls[0][0].sessionId)
  })

  it('aborts and discards old responses after a character switch', async () => {
    let finish
    createDigitalHumanTurn.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const paul = { ...DAVID, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }
    getDigitalHumanCatalog.mockResolvedValue({ characters: [DAVID, paul], contentVersion: '1.3.0' })
    const { rerender } = render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '歌利亚' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await waitFor(() => expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1))
    const signal = createDigitalHumanTurn.mock.calls[0][1].signal
    rerender(<DigitalHumanWorkspace initialCharacterId="paul" lockCharacter showOperations={false} />)
    await screen.findByRole('region', { name: '保罗数字人' })
    expect(signal.aborted).toBe(true)
    await act(async () => finish(envelope('这是迟到的大卫回答')))
    await waitFor(() => expect(screen.queryByText('这是迟到的大卫回答')).toBeNull())
    expect(screen.queryByText('歌利亚')).toBeNull()
  })

  it('falls back to text on avatar error and retries only after an explicit action', async () => {
    const approved = { ...DAVID, runtimeReady: true, avatar: { ...DAVID.avatar, modelUrl: 'https://cdn.holiness.uk/david/model.glb', reviewState: 'APPROVED' }, voice: { ...DAVID.voice, voiceId: 'approved-voice', reviewState: 'APPROVED' } }
    getDigitalHumanCatalog.mockResolvedValue({ characters: [approved], contentVersion: '1.3.0' })
    getDigitalHumanRuntime.mockResolvedValue({ liveSpeakEnabled: true, liveSpeakOrigin: 'https://metaperson.avatarsdk.com', liveSpeakEmbedUrl: 'https://metaperson.avatarsdk.com/livespeak', liveKitEnabled: false })
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const iframe = await screen.findByTitle('大卫 LiveSpeak Avatar')
    fireEvent(window, new MessageEvent('message', { origin: 'https://metaperson.avatarsdk.com', source: iframe.contentWindow, data: { source: 'livespeak', eventName: 'avatar_state_changed', avatarState: 'Error' } }))
    const retry = await screen.findByRole('button', { name: '重新连接数字人' })
    expect(screen.queryByTitle('大卫 LiveSpeak Avatar')).toBeNull()
    expect(screen.getByRole('textbox', { name: '向当前圣经人物提问' })).toBeTruthy()
    fireEvent.click(retry)
    expect(await screen.findByTitle('大卫 LiveSpeak Avatar')).toBeTruthy()
  })

  it('shows the real functional denominator without equating configuration with certification', async () => {
    getDigitalHumanRuntime.mockResolvedValue({ readiness: {
      characterCount: 100, truthCaseCount: 532, preparedAnswerCount: 5, preparedAnswerCharacterCount: 4,
      validatedAssetCharacterCount: 0, runtimeReadyCharacterCount: 0,
      requirements: [{ code: 'REAL_VOICE_JOURNEY', label: '真实设备语音与口型播放验收', state: 'NOT_VERIFIED' }],
    } })
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    await screen.findByText('数字人可用范围与待办')
    expect(screen.getByText('目录 100 人 · 研读主题 532 · 完整预设回答 5 条（覆盖 4 人）')).toBeTruthy()
    expect(screen.getByText('真实设备语音与口型播放验收：尚未验证')).toBeTruthy()
    expect(screen.getByText(/尚不支持开放式生成对话/)).toBeTruthy()
  })

  it('stops capture before posting text and cancels a late microphone token intent', async () => {
    const begin = vi.spyOn(LiveKitRealtimeSession.prototype, 'beginTurn')
    const connect = vi.spyOn(LiveKitRealtimeSession.prototype, 'connect')
    let finishToken
    createDigitalHumanLiveKitToken.mockImplementation(() => new Promise((resolve) => { finishToken = resolve }))
    createDigitalHumanTurn.mockResolvedValue(envelope('安全文字'))
    getDigitalHumanRuntime.mockResolvedValue({ liveKitEnabled: true, liveSpeakEnabled: false })
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    fireEvent.click(await screen.findByRole('button', { name: '语音提问' }))
    await waitFor(() => expect(createDigitalHumanLiveKitToken).toHaveBeenCalledTimes(1))
    const signal = createDigitalHumanLiveKitToken.mock.calls[0][1]?.signal
    const input = screen.getByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '歌利亚' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await screen.findByText('安全文字')
    expect(begin.mock.invocationCallOrder[0]).toBeLessThan(createDigitalHumanTurn.mock.invocationCallOrder[0])
    expect.soft(signal?.aborted).toBe(true)
    await act(async () => finishToken({ token: 'test', url: 'wss://unused.example.test' }))
    expect(connect).not.toHaveBeenCalled()
  })

  it.each(['clear', 'character switch', 'unmount'])('aborts a pending LiveKit token on workspace %s', async (action) => {
    const connect = vi.spyOn(LiveKitRealtimeSession.prototype, 'connect')
    const attempts = []
    createDigitalHumanLiveKitToken.mockImplementation((payload, options) => new Promise((resolve, reject) => {
      attempts.push({ payload, signal: options?.signal, resolve, reject })
    }))
    getDigitalHumanCatalog.mockResolvedValue({
      characters: [DAVID, { ...DAVID, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }],
      contentVersion: '1.3.0',
    })
    getDigitalHumanRuntime.mockResolvedValue({ liveKitEnabled: true, liveSpeakEnabled: false })
    const { unmount } = render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    fireEvent.click(await screen.findByRole('button', { name: '语音提问' }))
    expect(attempts).toHaveLength(1)

    if (action === 'clear') fireEvent.click(screen.getByRole('button', { name: '清空本次会话' }))
    else if (action === 'character switch') fireEvent.click(screen.getByRole('button', { name: /保罗.*Paul/ }))
    else unmount()
    expect.soft(attempts[0].signal?.aborted).toBe(true)

    if (action !== 'unmount') {
      fireEvent.click(await screen.findByRole('button', { name: '语音提问' }))
      expect(attempts).toHaveLength(2)
      expect(attempts[1].payload.sessionId).not.toBe(attempts[0].payload.sessionId)
      expect(attempts[1].payload.characterId).toBe(action === 'character switch' ? 'paul' : 'david')
      expect.soft(attempts[1].signal?.aborted).toBe(false)
    }
    await act(async () => attempts[0].resolve({ token: 'retired', url: 'wss://unused.example.test' }))
    expect(connect).not.toHaveBeenCalled()
    if (action !== 'unmount') {
      expect(screen.getByRole('button', { name: '正在连接语音' }).disabled).toBe(true)
      expect(screen.queryByRole('alert')).toBeNull()
      await act(async () => attempts[1].reject(new Error('当前令牌请求失败')))
      expect(screen.getByRole('alert').textContent).toContain('当前令牌请求失败')
      expect(screen.getByRole('button', { name: '语音提问' }).disabled).toBe(false)
    }
  })

  it('forwards LiveKit token cancellation to the active fetch signal', async () => {
    const { createDigitalHumanLiveKitToken: requestToken } = await vi.importActual('../digital-human/api')
    let complete
    const fetchToken = vi.fn((_url, { signal }) => new Promise((resolve, reject) => {
      complete = resolve
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })
    }))
    vi.stubGlobal('fetch', fetchToken)
    const controller = new AbortController()
    const pending = requestToken({ characterId: 'david', sessionId: 'fixture-session' }, { signal: controller.signal })
      .catch(error => error)
    expect(fetchToken).toHaveBeenCalledWith(expect.stringMatching(/\/livekit\/token$/), expect.objectContaining({ method: 'POST' }))
    controller.abort()
    expect.soft(fetchToken.mock.calls[0][1].signal.aborted).toBe(true)
    complete({ ok: true, json: async () => ({ token: 'retired', url: 'wss://unused.example.test' }) })
    expect(await pending).toMatchObject({ name: 'AbortError' })
  })

  it('ignores an identity lookup that returns after the user selects another character', async () => {
    let finish
    let signal
    resolveDigitalHumanIdentity.mockImplementation((_payload, options) => new Promise((resolve) => {
      signal = options?.signal
      finish = resolve
    }))
    getDigitalHumanCatalog.mockResolvedValue({ characters: [DAVID, { ...DAVID, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }], contentVersion: '1.3.0' })
    render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    const search = await screen.findByRole('textbox', { name: '搜索圣经人物' })
    fireEvent.change(search, { target: { value: '保罗' } })
    fireEvent.click(screen.getByRole('button', { name: '识别' }))
    fireEvent.click(screen.getByRole('button', { name: /保罗.*Paul/ }))
    await screen.findByRole('region', { name: '保罗数字人' })
    expect.soft(signal?.aborted).toBe(true)
    await act(async () => finish({ status: 'RESOLVED', characterId: 'david' }))
    expect(screen.getByRole('region', { name: '保罗数字人' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '大卫数字人' })).toBeNull()
  })

  it('keeps the current conversation and draft when an edited identity search returns late', async () => {
    let finish
    resolveDigitalHumanIdentity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    createDigitalHumanTurn.mockResolvedValueOnce(envelope('继续当前会话'))
    render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    const search = await screen.findByRole('textbox', { name: '搜索圣经人物' })
    const composer = screen.getByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(composer, { target: { value: '上一个问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))
    await screen.findByText('继续当前会话')
    fireEvent.change(composer, { target: { value: '未发送的草稿' } })
    fireEvent.change(search, { target: { value: '保罗' } })
    fireEvent.click(screen.getByRole('button', { name: '识别' }))
    fireEvent.change(search, { target: { value: '摩西' } })
    expect.soft(resolveDigitalHumanIdentity.mock.calls[0][1]?.signal.aborted).toBe(true)
    await act(async () => finish({ status: 'RESOLVED', characterId: 'david' }))
    expect(screen.getByText('继续当前会话')).toBeTruthy()
    expect(composer.value).toBe('未发送的草稿')
  })

  it('allows a new identity lookup to finish after a superseded lookup rejects', async () => {
    const attempts = []
    resolveDigitalHumanIdentity.mockImplementation((_payload, options) => new Promise((resolve, reject) => {
      attempts.push({ signal: options?.signal, resolve, reject })
    }))
    getDigitalHumanCatalog.mockResolvedValue({
      characters: [DAVID, { ...DAVID, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }],
      contentVersion: '1.3.0',
    })
    render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    fireEvent.change(await screen.findByRole('textbox', { name: '搜索圣经人物' }), { target: { value: '保罗' } })
    const identify = screen.getByRole('button', { name: '识别' })
    fireEvent.click(identify)
    fireEvent.click(identify)
    expect(attempts).toHaveLength(2)
    expect.soft(attempts[0].signal?.aborted).toBe(true)
    expect.soft(attempts[1].signal?.aborted).toBe(false)
    await act(async () => attempts[0].reject(new Error('旧查询失败')))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => attempts[1].resolve({ status: 'RESOLVED', characterId: 'paul' }))
    expect(screen.getByRole('region', { name: '保罗数字人' })).toBeTruthy()
  })

  it.each(['clear', 'unmount'])('aborts a pending identity lookup on workspace %s', async (action) => {
    let signal
    resolveDigitalHumanIdentity.mockImplementation((_payload, options) => new Promise(() => {
      signal = options?.signal
    }))
    const { unmount } = render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    fireEvent.change(await screen.findByRole('textbox', { name: '搜索圣经人物' }), { target: { value: '大卫' } })
    fireEvent.click(screen.getByRole('button', { name: '识别' }))
    if (action === 'clear') fireEvent.click(screen.getByRole('button', { name: '清空本次会话' }))
    else unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('removes ambiguity choices when the identity search changes', async () => {
    resolveDigitalHumanIdentity.mockResolvedValueOnce({
      status: 'AMBIGUOUS', candidates: [{ characterId: 'david', stableLabel: '大卫（犹大支派）' }],
    })
    render(<DigitalHumanWorkspace initialCharacterId="david" showOperations={false} />)
    const search = await screen.findByRole('textbox', { name: '搜索圣经人物' })
    fireEvent.change(search, { target: { value: '大卫' } })
    fireEvent.click(screen.getByRole('button', { name: '识别' }))
    expect(await screen.findByRole('group', { name: '请选择具体人物' })).toBeTruthy()
    fireEvent.change(search, { target: { value: '摩西' } })
    expect(screen.queryByRole('group', { name: '请选择具体人物' })).toBeNull()
  })

  it('forwards identity lookup cancellation to the active fetch signal', async () => {
    const { resolveDigitalHumanIdentity: requestIdentity } = await vi.importActual('../digital-human/api')
    let complete
    const fetchIdentity = vi.fn((_url, { signal }) => new Promise((resolve, reject) => {
      complete = resolve
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })
    }))
    vi.stubGlobal('fetch', fetchIdentity)
    const controller = new AbortController()
    const pending = requestIdentity({ surface: '大卫' }, { signal: controller.signal }).catch(error => error)
    expect(fetchIdentity).toHaveBeenCalledWith(expect.stringMatching(/\/identity\/resolve$/), expect.objectContaining({
      method: 'POST', body: JSON.stringify({ surface: '大卫' }),
    }))
    controller.abort()
    expect.soft(fetchIdentity.mock.calls[0][1].signal.aborted).toBe(true)
    complete({ ok: true, json: async () => ({ status: 'RESOLVED', characterId: 'david' }) })
    expect(await pending).toMatchObject({ name: 'AbortError' })
  })

  it('closing an error cannot unlock a still-speaking avatar', async () => {
    const approved = { ...DAVID, runtimeReady: true, avatar: { ...DAVID.avatar, modelUrl: 'https://cdn.holiness.uk/david/model.glb', reviewState: 'APPROVED' }, voice: { ...DAVID.voice, voiceId: 'approved-voice', reviewState: 'APPROVED' } }
    getDigitalHumanCatalog.mockResolvedValue({ characters: [approved], contentVersion: '1.3.0' })
    getDigitalHumanRuntime.mockResolvedValue({ liveSpeakEnabled: true, liveSpeakOrigin: 'https://metaperson.avatarsdk.com', liveSpeakEmbedUrl: 'https://metaperson.avatarsdk.com/livespeak', liveKitEnabled: false })
    const answer = envelope('批准的测试文本')
    answer.state = 'READY_TO_SPEAK'
    answer.response.speechApproved = true
    answer.response.contentReviewState = 'APPROVED'
    createDigitalHumanTurn.mockResolvedValue(answer)
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const iframe = await screen.findByTitle('大卫 LiveSpeak Avatar')
    const emit = (avatarState) => fireEvent(window, new MessageEvent('message', { origin: 'https://metaperson.avatarsdk.com', source: iframe.contentWindow, data: { source: 'livespeak', eventName: 'avatar_state_changed', avatarState } }))
    emit('ModelAwaiting')
    emit('Ready')
    const input = screen.getByRole('textbox', { name: '向当前圣经人物提问' })
    fireEvent.change(input, { target: { value: '歌利亚' } })
    fireEvent.submit(input.closest('form'))
    await screen.findByText('正在准备语音回复')
    expect(screen.queryByText('人物正在讲述')).toBeNull()
    expect(iframe.getAttribute('allow')).toBe('autoplay')
    emit('WaitingForTouch')
    expect(screen.getByText(/请轻触上方数字人/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '播放语音回复' }).disabled).toBe(true)
    emit('Speaking')
    await screen.findByText('人物正在讲述')
    fireEvent.change(input, { target: { value: '另一个问题' } })
    fireEvent.submit(input.closest('form'))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByText('人物正在讲述')).toBeTruthy()
    fireEvent.submit(input.closest('form'))
    expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1)
    emit('Ready')
    fireEvent.click(screen.getByRole('button', { name: '播放语音回复' }))
    await screen.findByText('正在准备语音回复')
    expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1)
  })

  it('captures a spoken question via browser MediaRecorder + transcribeAudioBlob when LiveKit is disabled and releases mic tracks', async () => {
    const track = { stop: vi.fn() }
    const stream = { getTracks: () => [track] }
    const getUserMedia = vi.fn(() => Promise.resolve(stream))
    class FakeMediaRecorder {
      static isTypeSupported = vi.fn((type) => type === 'audio/webm')
      constructor(mediaStream, options = {}) {
        this.stream = mediaStream
        this.mimeType = options.mimeType || 'audio/webm'
        this.state = 'inactive'
      }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['spoken-david-query'], { type: this.mimeType }) })
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
    vi.stubGlobal('navigator', { ...globalThis.navigator, mediaDevices: { getUserMedia } })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ transcript: '你为什么没有杀扫罗？', provider: 'deepgram' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    createDigitalHumanTurn.mockResolvedValueOnce(envelope('因他是耶和华的受膏者。'))

    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const recordBtn = await screen.findByRole('button', { name: '录音转写提问' })
    expect(screen.getByRole('button', { name: '语音提问' }).disabled).toBe(true)

    await act(async () => {
      fireEvent.click(recordBtn)
    })
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(screen.getByRole('button', { name: '结束录音并发送' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '取消录音' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '结束录音并发送' }))
    })
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/speech/transcribe')

    await screen.findByText('因他是耶和华的受膏者。')
    expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1)
    expect(createDigitalHumanTurn.mock.calls[0][0].question).toBe('你为什么没有杀扫罗？')
    expect(screen.getByRole('button', { name: '录音转写提问' })).toBeTruthy()
  })

  it('automatically speaks approved replies via LocalPortraitVisemeAdapter, animates visemes and eyes, enforces half-duplex, and replays on demand', async () => {
    const track = { stop: vi.fn() }
    vi.stubGlobal('MediaRecorder', class {
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive'; this.onstop?.() }
    })
    vi.stubGlobal('navigator', { ...globalThis.navigator, mediaDevices: { getUserMedia: vi.fn(() => Promise.resolve({ getTracks: () => [track] })) } })

    const utterances = []
    globalThis.speechSynthesis.speak = vi.fn((utterance) => {
      utterances.push(utterance)
      utterance.onstart?.()
    })

    const approvedTurn = envelope('牧者主说大爱。')
    approvedTurn.state = 'READY_TO_SPEAK'
    approvedTurn.response.speechApproved = true
    approvedTurn.response.contentReviewState = 'APPROVED'
    createDigitalHumanTurn.mockResolvedValueOnce(approvedTurn)

    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    const stage = screen.getByTestId('dh-animated-stage')
    await waitFor(() => expect(screen.getByText(/Avatar ready/)).toBeTruthy())
    expect(stage.dataset.speaking).toBe('false')
    expect(stage.dataset.viseme).toBe('REST')

    // Drive the adapter's interval explicitly while UI waits still use real timers.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    fireEvent.change(input, { target: { value: '诗篇二十三篇说什么？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))

    await screen.findByText('人物正在讲述')
    expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    expect(utterances[0].text).toBe('牧者主说大爱。')
    expect(stage.dataset.speaking).toBe('true')
    expect(stage.dataset.viseme).toBe('BILABIAL')
    expect(stage.dataset.eyeBlinking).toBe('false')
    expect(Number(stage.dataset.gazeX)).not.toBe(0)

    // Half-duplex: browser voice button, replay button, and text form submission are blocked during speech.
    expect(screen.getByRole('button', { name: '录音转写提问' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: '播放语音回复' }).disabled).toBe(true)
    fireEvent.change(input, { target: { value: '播放中抢话' } })
    fireEvent.submit(input.closest('form'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(createDigitalHumanTurn).toHaveBeenCalledTimes(1)

    // Utterance boundary updates mouth viseme through ROUNDED ('主') and OPEN ('大'), and timer drives eye blink.
    await act(async () => {
      utterances[0].onboundary?.({ charIndex: 2 })
    })
    expect(stage.dataset.viseme).toBe('ROUNDED')
    await act(async () => {
      vi.advanceTimersByTime(120)
      utterances[0].onboundary?.({ charIndex: 4 })
    })
    expect(stage.dataset.viseme).toBe('OPEN')
    expect(stage.dataset.eyeBlinking).toBe('true')

    // Utterance end resets viseme and eye rig to neutral REST and unlocks replay.
    await act(async () => {
      utterances[0].onend?.()
    })
    expect(stage.dataset.speaking).toBe('false')
    expect(stage.dataset.viseme).toBe('REST')
    expect(stage.dataset.eyeBlinking).toBe('false')
    expect(stage.dataset.gazeX).toBe('0.00')
    expect(stage.dataset.gazeY).toBe('0.00')

    const replayBtn = screen.getByRole('button', { name: '播放语音回复' })
    expect(replayBtn.disabled).toBe(false)
    await act(async () => {
      fireEvent.click(replayBtn)
    })
    expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(2)
    expect(stage.dataset.speaking).toBe('true')
    await act(async () => {
      utterances[1].onend?.()
    })
    expect(stage.dataset.speaking).toBe('false')
    expect(stage.dataset.viseme).toBe('REST')
  })

  it('animates dh-animated-stage during preview voice disclosure and resets to REST when stopped', async () => {
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} variant="embedded" />)
    const previewBtn = await screen.findByRole('button', { name: '试听默认预览音色' })
    const stage = screen.getByTestId('dh-animated-stage')
    expect(stage.dataset.speaking).toBe('false')
    expect(stage.dataset.viseme).toBe('REST')

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    fireEvent.click(previewBtn)
    expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    expect(globalThis.speechSynthesis.speak.mock.calls[0][0].text).toBe(
      '这是默认预览音色，只用于确认声音播放功能，不代表任何圣经人物的真实声音。',
    )
    expect(stage.dataset.speaking).toBe('true')
    expect(stage.dataset.eyeBlinking).toBe('false')
    expect(Number(stage.dataset.gazeX)).not.toBe(0)

    await act(async () => {
      vi.advanceTimersByTime(120)
    })
    expect(stage.dataset.eyeBlinking).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '停止默认预览音色' }))
    expect(stage.dataset.speaking).toBe('false')
    expect(stage.dataset.viseme).toBe('REST')
    expect(stage.dataset.eyeBlinking).toBe('false')
    expect(stage.dataset.gazeX).toBe('0.00')
  })

  it('never invokes speechSynthesis.speak or renders replay button for unapproved THEOLOGY_REVIEW turns', async () => {
    createDigitalHumanTurn.mockResolvedValueOnce(envelope('待神学审核的经文摘要'))
    render(<DigitalHumanWorkspace initialCharacterId="david" lockCharacter showOperations={false} />)
    const input = await screen.findByRole('textbox', { name: '向当前圣经人物提问' })
    await waitFor(() => expect(screen.getByText(/Avatar ready/)).toBeTruthy())

    fireEvent.change(input, { target: { value: '你为什么没有杀扫罗？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送并核验' }))

    await screen.findByText('待神学审核的经文摘要')
    expect(globalThis.speechSynthesis.speak).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '播放语音回复' })).toBeNull()
    expect(screen.getByTestId('dh-animated-stage').dataset.speaking).toBe('false')
    expect(screen.getByTestId('dh-animated-stage').dataset.viseme).toBe('REST')
  })
})
