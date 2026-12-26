import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { RoomEvent } from 'livekit-client'
import JdtRealtimeInput from '../digital-human/JdtRealtimeInput'

const { sessions, pendingConnect, pendingMicrophone, pendingAgent } = vi.hoisted(() => ({
  sessions: [], pendingConnect: { promise: null }, pendingMicrophone: { promise: null }, pendingAgent: { promise: null },
}))
vi.mock('../digital-human/LiveKitRealtimeSession', () => ({
  LiveKitRealtimeSession: class {
    constructor(options) {
      this.state = 'DISCONNECTED'
      this.options = { ...options, onStateChange: (state) => {
        this.state = state
        options.onStateChange(state)
      } }
      this.connect = vi.fn(async () => {
        if (pendingConnect.promise) await pendingConnect.promise
        this.options.onStateChange('IDLE')
      })
      this.waitForTranscriptionAgent = vi.fn(async () => {
        if (pendingAgent.promise) await pendingAgent.promise
      })
      this.setMicrophoneEnabled = vi.fn(async () => {
        if (pendingMicrophone.promise) await pendingMicrophone.promise
        this.options.onStateChange('LISTENING')
      })
      this.disconnect = vi.fn(async () => {})
      sessions.push(this)
    }
    getState() { return this.state }
  },
}))

function DraftHarness({ initialText = '', ...props }) {
  const [draft, setDraft] = useState(initialText)
  return <><textarea aria-label="reviewed draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
    <JdtRealtimeInput consent revision={0} {...props} draft={draft} onTranscript={setDraft} /></>
}

function configuredFetch() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ token: 'fixture-token', url: 'wss://unused.example.test' }) })))
}

afterEach(() => {
  sessions.length = 0
  pendingConnect.promise = null
  pendingMicrophone.promise = null
  pendingAgent.promise = null
  vi.useRealTimers()
})

afterEach(() => vi.unstubAllGlobals())
it('does not request a room without audio consent and shows actual unconfigured failure', async () => {
  const fetch = vi.fn(async () => ({ok:false,json:async () => ({detail:'转写 worker 尚未配置'})}))
  vi.stubGlobal('fetch', fetch)
  const {rerender} = render(<JdtRealtimeInput consent={false} revision={0} />)
  expect(screen.getByText('开始实时转写').disabled).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
  rerender(<JdtRealtimeInput consent revision={0} />)
  fireEvent.click(screen.getByText('开始实时转写'))
  expect((await screen.findByRole('alert')).textContent).toBe('转写 worker 尚未配置')
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({audioConsent:true})
})

it('aborts and discards an unconfirmed token when cleared or consent is withdrawn', async () => {
  let finish
  const fetch = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('fetch', fetch)
  const {rerender} = render(<JdtRealtimeInput consent revision={0} />)
  fireEvent.click(screen.getByText('开始实时转写'))
  const signal = fetch.mock.calls[0][1].signal
  rerender(<JdtRealtimeInput consent={false} revision={1} />)
  expect(signal.aborted).toBe(true)
  await act(async () => { finish({ok:true,json:async () => ({token:'fixture-token',url:'wss://unused.example.test'})}) })
  expect(screen.getByText('DISCONNECTED')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('leaves connecting at the deadline even if the token response is still pending', async () => {
  vi.useFakeTimers()
  let finish
  const fetch = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('fetch', fetch)
  render(<JdtRealtimeInput consent revision={0} />)
  fireEvent.click(screen.getByText('开始实时转写'))

  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toContain('可使用录音转写')
  expect(screen.getByText('开始实时转写').disabled).toBe(false)

  await act(async () => { finish({ ok: true, json: async () => ({ token: 'fixture-token', url: 'wss://unused.example.test' }) }) })
  expect(sessions).toHaveLength(0)
})

it('disconnects a stalled room at the deadline and ignores the old connection after retrying', async () => {
  vi.useFakeTimers()
  configuredFetch()
  let finish
  pendingConnect.promise = new Promise((resolve) => { finish = resolve })
  render(<JdtRealtimeInput consent revision={0} />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const stalled = sessions.at(-1)
  expect(stalled.connect).toHaveBeenCalledOnce()
  expect(stalled.setMicrophoneEnabled).not.toHaveBeenCalled()

  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(stalled.disconnect).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toContain('可使用录音转写')

  pendingConnect.promise = null
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const active = sessions.at(-1)
  expect(active).not.toBe(stalled)
  expect(active.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  await act(async () => { finish() })
  expect(stalled.setMicrophoneEnabled).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('uses one token request for two start clicks before React repaints', async () => {
  configuredFetch()
  render(<DraftHarness />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  await act(async () => {
    fireEvent.click(start)
    fireEvent.click(start)
  })
  expect(fetch).toHaveBeenCalledOnce()
  expect(sessions).toHaveLength(1)
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
})

it('keeps Start disabled while the connected room is still waiting for microphone permission', async () => {
  configuredFetch()
  let finishMicrophone
  pendingMicrophone.promise = new Promise(resolve => { finishMicrophone = resolve })
  render(<DraftHarness />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  await act(async () => fireEvent.click(start))
  const room = sessions.at(-1)
  expect(room.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  expect.soft(screen.getByRole('status').textContent).toBe('CONNECTING')
  expect.soft(start.disabled).toBe(true)
  expect(screen.getByRole('button', { name: '断开实时语音' }).disabled).toBe(false)
  await act(async () => fireEvent.click(start))
  await act(async () => finishMicrophone())
  expect(fetch).toHaveBeenCalledOnce()
  expect(room.disconnect).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
})

it('waits beyond the room deadline for a cold transcription agent without opening the microphone', async () => {
  vi.useFakeTimers()
  configuredFetch()
  let listening
  pendingAgent.promise = new Promise(resolve => { listening = resolve })
  render(<DraftHarness initialText="保留草稿" />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const room = sessions.at(-1)
  expect.soft(room.waitForTranscriptionAgent).toHaveBeenCalledWith(expect.any(AbortSignal))
  expect.soft(room.setMicrophoneEnabled).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTimeAsync(20_000))
  expect.soft(screen.getByRole('status').textContent).toBe('CONNECTING')
  expect.soft(room.disconnect).not.toHaveBeenCalled()
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
  await act(async () => listening())
  expect(room.setMicrophoneEnabled).toHaveBeenCalledOnce()
  expect(room.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
})

it('cancels an old worker wait on consent withdrawal before it can publish audio', async () => {
  configuredFetch()
  let listening
  pendingAgent.promise = new Promise(resolve => { listening = resolve })
  const { rerender } = render(<JdtRealtimeInput consent revision={0} />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const room = sessions.at(-1)
  const signal = room.waitForTranscriptionAgent.mock.calls[0]?.[0]
  rerender(<JdtRealtimeInput consent={false} revision={1} />)
  expect.soft(signal?.aborted).toBe(true)
  await act(async () => listening())
  expect(room.setMicrophoneEnabled).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('offers recorded input when the transcription worker readiness times out', async () => {
  configuredFetch()
  let fail
  pendingAgent.promise = new Promise((_resolve, reject) => { fail = reject })
  void pendingAgent.promise.catch(() => {})
  render(<DraftHarness lang="en" />)
  await act(async () => fireEvent.click(screen.getByText('Start realtime input')))
  const room = sessions.at(-1)
  expect.soft(room.waitForTranscriptionAgent).toHaveBeenCalledOnce()
  await act(async () => fail(new DOMException('Agent readiness expired', 'TimeoutError')))
  expect(room.setMicrophoneEnabled).not.toHaveBeenCalled()
  expect(room.disconnect).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toBe('Realtime timed out; use recorded input.')
})

async function actualAgentWait({ connected = false } = {}) {
  const { LiveKitRealtimeSession } = await vi.importActual('../digital-human/LiveKitRealtimeSession')
  const handlers = new Map()
  const room = { remoteParticipants: new Map(),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    localParticipant: {
      getTrackPublication: () => ({ trackSid: 'TR_mic' }),
      setMicrophoneEnabled: vi.fn(async () => ({ trackSid: 'TR_mic' })),
    },
    registerTextStreamHandler: vi.fn(),
    unregisterTextStreamHandler: vi.fn(),
    on: (event, callback) => {
      const set = handlers.get(event) || new Set()
      set.add(callback)
      handlers.set(event, set)
    },
    off: (event, callback) => handlers.get(event)?.delete(callback),
  }
  const session = new LiveKitRealtimeSession({ roomFactory: () => room })
  if (connected) await session.connect('room-token', 'wss://room.example.test')
  else session.room = room
  const publish = (event, ...args) => handlers.get(event)?.forEach(callback => callback(...args))
  return { session, room, handlers, publish }
}

it('uses LiveKit agent attributes and releases the readiness listeners on success', async () => {
  const { session, room, handlers, publish } = await actualAgentWait()
  const signal = new AbortController().signal
  const ready = vi.fn()
  const witness = session.waitForTranscriptionAgent(signal).then(ready)
  room.remoteParticipants.set('observer', { isAgent: false, attributes: { 'lk.agent.state': 'listening' } })
  publish(RoomEvent.ParticipantConnected)
  await Promise.resolve()
  expect(ready).not.toHaveBeenCalled()
  const agent = { sid: 'PA_agent', isAgent: true, attributes: { 'lk.agent.state': 'initializing' } }
  room.remoteParticipants.set('agent', agent)
  publish(RoomEvent.ParticipantConnected)
  await Promise.resolve()
  expect(ready).not.toHaveBeenCalled()
  agent.attributes['lk.agent.state'] = 'listening'
  publish(RoomEvent.ParticipantAttributesChanged)
  await witness
  expect(ready).toHaveBeenCalledOnce()
  expect([...handlers.values()].every(set => set.size === 0)).toBe(true)
})

it.each(['abort', 'room close', 'deadline'])('releases LiveKit readiness listeners after %s', async (action) => {
  vi.useFakeTimers()
  const { session, handlers, publish } = await actualAgentWait()
  const controller = new AbortController()
  const assertClosed = expect(session.waitForTranscriptionAgent(controller.signal)).rejects.toMatchObject({
    name: action === 'deadline' ? 'TimeoutError' : 'AbortError',
  })
  if (action === 'abort') controller.abort()
  else if (action === 'room close') publish(RoomEvent.Disconnected)
  else await vi.advanceTimersByTimeAsync(35_000)
  await assertClosed
  expect([...handlers.values()].every(set => set.size === 0)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('mutes and retires the LiveKit room when the selected transcription agent leaves', async () => {
  const { session, room, publish } = await actualAgentWait({ connected: true })
  const agent = { sid: 'PA_agent', isAgent: true, attributes: { 'lk.agent.state': 'listening' } }
  room.remoteParticipants.set('agent', agent)
  await session.waitForTranscriptionAgent(new AbortController().signal)
  await session.setMicrophoneEnabled(true)

  publish(RoomEvent.ParticipantDisconnected, { sid: 'PA_other' })
  expect(session.getState()).toBe('LISTENING')
  expect(room.localParticipant.setMicrophoneEnabled.mock.calls).toEqual([[true]])

  room.remoteParticipants.delete('agent')
  publish(RoomEvent.ParticipantDisconnected, { sid: agent.sid })
  await vi.waitFor(() => expect(session.getState()).toBe('ERROR'), { timeout: 250 })
  expect(room.localParticipant.setMicrophoneEnabled.mock.calls).toEqual([[true], [false]])
  expect(room.disconnect).toHaveBeenCalledOnce()
  expect(session.room).toBeNull()
})

it.each(['ERROR', 'DISCONNECTED'])('keeps the draft after unexpected %s and waits for manual restart', async (terminalState) => {
  configuredFetch()
  render(<DraftHarness initialText="保留草稿" />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  await act(async () => fireEvent.click(start))
  const interrupted = sessions.at(-1)
  await act(async () => interrupted.options.onStateChange(terminalState))

  expect(screen.getByRole('alert').textContent).toBe('实时转写已断开。草稿已保留，可重新开始或使用录音转写。')
  expect(fetch).toHaveBeenCalledOnce()
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
  await act(async () => fireEvent.click(start))
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(sessions.at(-1)).not.toBe(interrupted)
  await act(async () => interrupted.options.onStateChange('ERROR'))
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['explicit stop', 'timeout'])('retires pending microphone permission after %s and lets a fresh start listen', async (action) => {
  vi.useFakeTimers()
  configuredFetch()
  let finishMicrophone
  pendingMicrophone.promise = new Promise(resolve => { finishMicrophone = resolve })
  render(<DraftHarness initialText="保留草稿" />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  await act(async () => fireEvent.click(start))
  const retired = sessions.at(-1)
  expect.soft(screen.getByRole('status').textContent).toBe('CONNECTING')
  if (action === 'explicit stop') fireEvent.click(screen.getByRole('button', { name: '断开实时语音' }))
  else await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(retired.disconnect).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')

  pendingMicrophone.promise = null
  await act(async () => fireEvent.click(start))
  const current = sessions.at(-1)
  expect(current).not.toBe(retired)
  expect(current.setMicrophoneEnabled).toHaveBeenCalledOnce()
  await act(async () => {
    finishMicrophone()
    retired.options.onFinalTranscript('旧房间文字')
  })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(current.disconnect).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('blocks duplicate room requests while reconnecting and allows an explicit disconnect', async () => {
  configuredFetch()
  render(<DraftHarness />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  const stop = screen.getByRole('button', { name: '断开实时语音' })
  await act(async () => fireEvent.click(start))
  const room = sessions.at(-1)

  await act(async () => room.options.onStateChange('RECOVERING'))
  expect.soft(start.disabled).toBe(true)
  expect(stop.disabled).toBe(false)
  await act(async () => room.options.onStateChange('IDLE'))
  expect(start.disabled).toBe(false)
  await act(async () => {
    room.options.onStateChange('RECOVERING')
    fireEvent.click(start)
  })
  expect(fetch).toHaveBeenCalledOnce()
  expect(room.disconnect).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('RECOVERING')

  fireEvent.click(stop)
  expect(room.disconnect).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  await act(async () => fireEvent.click(start))
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(sessions.at(-1)).not.toBe(room)
  expect(sessions.at(-1).setMicrophoneEnabled).toHaveBeenCalledWith(true)
})

it('continues finalized clauses into the latest draft and preserves manual corrections', async () => {
  configuredFetch()
  render(<DraftHarness initialText="请解释：" />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const session = sessions.at(-1)
  expect(session.options.continuousTranscription).toBe(true)
  await act(async () => session.options.onFinalTranscript('你好，'))
  expect(screen.getByLabelText('reviewed draft').value).toBe('请解释：你好，')
  fireEvent.change(screen.getByLabelText('reviewed draft'), { target: { value: '请解释：您好，' } })
  await act(async () => {
    session.options.onFinalTranscript('今天我们')
    session.options.onStateChange('LISTENING')
    session.options.onFinalTranscript('一起学习新的知识。')
  })
  expect(screen.getByLabelText('reviewed draft').value).toBe('请解释：您好，今天我们一起学习新的知识。')
})

it('separates English clauses without inserting spaces inside Chinese words', async () => {
  configuredFetch()
  render(<DraftHarness initialText="Hello." lang="en" />)
  await act(async () => fireEvent.click(screen.getByText('Start realtime input')))
  await act(async () => sessions.at(-1).options.onFinalTranscript('Today we learn.'))
  expect(screen.getByLabelText('reviewed draft').value).toBe('Hello. Today we learn.')
})

it('preserves an edit batched in the same React turn as a final clause', async () => {
  configuredFetch()
  render(<DraftHarness initialText="旧草稿" />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  await act(async () => {
    fireEvent.change(screen.getByLabelText('reviewed draft'), { target: { value: '手工修订：' } })
    sessions.at(-1).options.onFinalTranscript('新语音')
  })
  expect(screen.getByLabelText('reviewed draft').value).toBe('手工修订：新语音')
})

it.each(['live capture', 'pending microphone permission'])('stops %s when a manual edit fills the draft', async (phase) => {
  configuredFetch()
  let finishPermission
  if (phase === 'pending microphone permission') {
    pendingMicrophone.promise = new Promise(resolve => { finishPermission = resolve })
  }
  render(<DraftHarness initialText="保留草稿" />)
  const start = screen.getByRole('button', { name: '开始实时转写' })
  const draft = screen.getByLabelText('reviewed draft')
  await act(async () => fireEvent.click(start))
  const retired = sessions.at(-1)
  expect(retired.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  const fullDraft = '字'.repeat(4000)
  fireEvent.change(draft, { target: { value: fullDraft } })
  expect.soft(retired.disconnect).toHaveBeenCalledOnce()
  expect.soft(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(start.disabled).toBe(true)
  expect.soft(screen.queryByRole('alert')?.textContent ?? '').toContain('长度限制')

  await act(async () => {
    finishPermission?.()
    retired.options.onFinalTranscript('上一轮的文字')
  })
  expect(draft.value).toBe(fullDraft)
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  pendingMicrophone.promise = null
  fireEvent.change(draft, { target: { value: '手动缩短后的草稿' } })
  expect(fetch).toHaveBeenCalledOnce()
  expect(start.disabled).toBe(false)
  await act(async () => fireEvent.click(start))
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(sessions.at(-1)).not.toBe(retired)
  expect(screen.getByRole('status').textContent).toBe('LISTENING')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(draft.value).toBe('手动缩短后的草稿')
})

it('aborts a pending room token when a manual edit fills the draft', async () => {
  let finishToken
  const fetch = vi.fn(() => new Promise(resolve => { finishToken = resolve }))
  vi.stubGlobal('fetch', fetch)
  render(<DraftHarness lang="en" />)
  const start = screen.getByRole('button', { name: 'Start realtime input' })
  fireEvent.click(start)
  const signal = fetch.mock.calls[0][1].signal
  const fullDraft = 'a'.repeat(4000)
  const draft = screen.getByLabelText('reviewed draft')
  fireEvent.change(draft, { target: { value: fullDraft } })
  expect.soft(signal.aborted).toBe(true)
  await act(async () => finishToken({
    ok: true, json: async () => ({ token: 'late-token', url: 'wss://unused.example.test' }),
  }))
  expect(sessions).toHaveLength(0)
  expect(fetch).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toContain('input length limit')
  expect(start.disabled).toBe(true)
  expect(draft.value).toBe(fullDraft)
})

it('stops capture at the input bound without splitting a surrogate pair', async () => {
  configuredFetch()
  render(<DraftHarness initialText={'字'.repeat(3999)} />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const session = sessions.at(-1)
  await act(async () => session.options.onFinalTranscript('🙂'))
  expect(screen.getByLabelText('reviewed draft').value).toBe('字'.repeat(3999))
  expect(session.disconnect).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert').textContent).toContain('长度')
})

it.each(['consent', 'blocked', 'revision'])('rejects late clauses after %s changes', async (field) => {
  configuredFetch()
  const { rerender } = render(<DraftHarness initialText="保留草稿" />)
  await act(async () => fireEvent.click(screen.getByText('开始实时转写')))
  const old = sessions.at(-1)
  const props = field === 'consent' ? { consent: false } : field === 'blocked' ? { blocked: true } : { revision: 1 }
  rerender(<DraftHarness initialText="保留草稿" {...props} />)
  await act(async () => old.options.onFinalTranscript('旧房间的话'))
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
})

it.each([
  ['zh', 502, async () => { throw new SyntaxError("Unexpected token '<', \"<html>502</html>\" is not valid JSON") }, '实时语音暂不可用，可使用录音转写。'],
  ['en', 503, async () => ({ detail: '   ' }), 'Realtime input is unavailable; use recorded input.'],
  ['zh', 200, async () => { throw new SyntaxError("Unexpected token '<', \"<!doctype html>\" is not valid JSON") }, '实时语音响应无效，可使用录音转写。'],
  ['en', 200, async () => null, 'Invalid realtime token response; use recorded input.'],
  ['zh', 200, async () => ({ token: '   ', url: 'wss://unused.example.test' }), '实时语音响应无效，可使用录音转写。'],
])('guards realtime token startup against non-JSON gateway errors and malformed payloads (%s, %i)', async (lang, status, readJson, expectedAlert) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: status < 400, status, json: readJson })))
  render(<DraftHarness initialText="保留草稿" lang={lang} />)
  const startLabel = lang === 'en' ? 'Start realtime input' : '开始实时转写'
  await act(async () => fireEvent.click(screen.getByRole('button', { name: startLabel })))
  expect(sessions).toHaveLength(0)
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toBe(expectedAlert)
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
})

it('preserves startup timeout semantics when the realtime token response body stalls after headers arrive', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn((_url, init) => Promise.resolve({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true })
    }),
  })))
  render(<DraftHarness initialText="保留草稿" />)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '开始实时转写' })))
  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(sessions).toHaveLength(0)
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toBe('实时语音超时，可使用录音转写。')
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
})

it('reports realtime lifecycle state transitions to parent and resets on unmount', async () => {
  configuredFetch()
  const onStateChange = vi.fn()
  const { unmount } = render(<DraftHarness onStateChange={onStateChange} />)
  expect(onStateChange).toHaveBeenLastCalledWith('DISCONNECTED')

  await act(async () => fireEvent.click(screen.getByRole('button', { name: '开始实时转写' })))
  expect(onStateChange.mock.calls.map(([s]) => s)).toEqual(['DISCONNECTED', 'CONNECTING', 'LISTENING'])

  unmount()
  expect(onStateChange).toHaveBeenLastCalledWith('DISCONNECTED')
})

it('disconnects immediately if input becomes blocked while microphone activation resolves', async () => {
  configuredFetch()
  let finishMic
  pendingMicrophone.promise = new Promise((resolve) => { finishMic = resolve })
  const onStateChange = vi.fn()
  let blockParent
  function ParentHarness() {
    const [blocked, setBlocked] = useState(false)
    blockParent = () => setBlocked(true)
    return <DraftHarness blocked={blocked} onStateChange={onStateChange} />
  }
  render(<ParentHarness />)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '开始实时转写' })))
  const room = sessions.at(-1)
  expect(room.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  room.setMicrophoneEnabled.mockClear()

  // Commit blocked=true during microphone resolution before passive useEffect runs
  await act(async () => {
    pendingMicrophone.promise = null
    const originalCallback = room.options.onStateChange
    room.options.onStateChange = (next) => {
      if (next === 'LISTENING') flushSync(() => blockParent())
      originalCallback(next)
    }
    finishMic()
  })
  expect(onStateChange.mock.calls.map(([s]) => s)).not.toContain('LISTENING')
  expect(room.disconnect).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
})

it.each([
  ['zh', () => Promise.reject(null), '实时语音暂不可用，可使用录音转写。'],
  ['en', () => Promise.reject(new Error('   ')), 'Realtime input is unavailable; use recorded input.'],
])('surfaces localized fallback alerts for null or blank startup rejections (%s)', async (lang, rejectToken, expectedAlert) => {
  vi.stubGlobal('fetch', vi.fn(rejectToken))
  render(<DraftHarness initialText="保留草稿" lang={lang} />)
  const startLabel = lang === 'en' ? 'Start realtime input' : '开始实时转写'
  await act(async () => fireEvent.click(screen.getByRole('button', { name: startLabel })))
  expect(screen.getByRole('status').textContent).toBe('DISCONNECTED')
  expect(screen.getByRole('alert').textContent).toBe(expectedAlert)
  expect(screen.getByLabelText('reviewed draft').value).toBe('保留草稿')
})
