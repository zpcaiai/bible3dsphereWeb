import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import JdtRealtimeInput from '../digital-human/JdtRealtimeInput'

const { sessions, pendingConnect, pendingMicrophone } = vi.hoisted(() => ({
  sessions: [], pendingConnect: { promise: null }, pendingMicrophone: { promise: null },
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
