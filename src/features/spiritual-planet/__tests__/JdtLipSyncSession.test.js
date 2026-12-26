import { afterEach, describe, expect, it, vi } from 'vitest'
import { JdtLipSyncSession } from '../digital-human/JdtLipSyncSession'
import { PCM_RATE, VISEMES } from '../digital-human/JdtLipSyncMedia'

const origin = 'https://metaperson.avatarsdk.com'
function readyInput() {
  return { samples: new Float32Array(32000).fill(.1), assetProof: { sha256: 'a'.repeat(64), visemes: VISEMES },
    session: { accessToken: 'temporary-fixture-token', expiresIn: 3600, runtime: { configured: true, mode: 'raw_stream', origin,
      embedUrl: origin + '/livespeak/index.html?mode=raw_stream&custom_model=',
      asset: { reviewState: 'APPROVED', visemeBlendshapes: true, modelUrl: 'https://cdn.holiness.uk/formal.glb', modelSha256: 'a'.repeat(64) } } } }
}
const sessions = []
afterEach(() => { sessions.forEach((s) => s.stop()); sessions.length = 0; document.body.replaceChildren(); vi.useRealTimers() })
function begin(input = readyInput()) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const states = [], session = new JdtLipSyncSession({ host, onState: (state) => states.push(state) }); sessions.push(session)
  const controller = new AbortController(), playing = session.play(input, controller.signal)
  const frame = host.querySelector('iframe'), sent = []
  // Only the external provider window is a protocol fixture. State machine,
  // PCM bounds, origin checks, transfers and teardown are production code.
  const post = vi.spyOn(frame.contentWindow, 'postMessage').mockImplementation((payload, target, transfer) => sent.push({ payload, target, transfer }))
  function event(name, data = {}, source = frame.contentWindow, from = origin) {
    window.dispatchEvent(new MessageEvent('message', { origin: from, source, data: { source: 'livespeak', eventName: name, ...data } }))
  }
  function ready() {
    event('avatar_state_changed', { avatarState: 'WaitingForAuthentication' }); event('livespeak_loaded')
    event('avatar_state_changed', { avatarState: 'ModelAwaiting' }); event('avatar_state_changed', { avatarState: 'Ready' })
  }
  return { session, playing, controller, frame, sent, post, event, ready, states, host }
}

describe('Xiaodi exact-audio avatar protocol', () => {
  it('authenticates once, loads reviewed model, transfers PCM before audio_end and confirms real state order', async () => {
    const x = begin(); x.ready()
    expect(x.sent.map((m) => m.payload.eventName)).toEqual(['authenticate', 'load_model', 'pcm', 'pcm', 'audio_end'])
    expect(x.sent.every((m) => m.target === origin)).toBe(true)
    expect(x.sent.filter((m) => m.payload.eventName === 'pcm').every((m) => m.transfer[0] === m.payload.buffer)).toBe(true)
    expect(x.sent.some((m) => ['prompt', 'speak', 'set_azure_voice_name'].includes(m.payload.eventName))).toBe(false)
    x.event('avatar_state_changed', { avatarState: 'Speaking' }); expect(x.states.at(-1)).toBe('SPEAKING')
    x.event('avatar_state_changed', { avatarState: 'Ready' }); await x.playing
    expect(x.host.querySelector('iframe')).toBeNull(); expect(x.states.at(-1)).toBe('IDLE')
  })
  it('rejects wrong origin/window and aborts by unloading; late events cannot restart audio', async () => {
    const x = begin(); const caught = x.playing.catch((e) => e)
    x.event('livespeak_loaded', {}, x.frame.contentWindow, 'https://evil.test')
    x.event('avatar_state_changed', { avatarState: 'WaitingForAuthentication' }, window)
    expect(x.sent).toHaveLength(0)
    x.ready(); x.controller.abort(); expect((await caught).name).toBe('AbortError')
    expect(x.frame.getAttribute('src')).toBe('about:blank'); expect(x.frame.isConnected).toBe(false)
    x.event('avatar_state_changed', { avatarState: 'Speaking' }); expect(x.states.at(-1)).toBe('IDLE')
  })
  it('does not call premature Ready a successful playback and handles vendor errors', async () => {
    for (const failure of ['ready', 'error']) {
      const x = begin(); const caught = x.playing.catch((e) => e); x.ready()
      if (failure === 'ready') x.event('avatar_state_changed', { avatarState: 'Ready' })
      else x.event('message_processing_error', { failedEventName: 'pcm', reason: 'private-vendor-data' })
      expect((await caught).message).not.toContain('private-vendor-data'); expect(x.frame.isConnected).toBe(false)
    }
  })
  it('waits for an actual touch/start event and enforces a bounded initialization timeout', async () => {
    const x = begin(); x.ready(); x.event('avatar_state_changed', { avatarState: 'WaitingForTouch' })
    expect(x.states.at(-1)).toBe('WAITING_FOR_TOUCH')
    x.event('avatar_state_changed', { avatarState: 'Speaking' }); x.event('avatar_state_changed', { avatarState: 'Ready' }); await x.playing
    vi.useFakeTimers(); const y = begin(); const caught = y.playing.catch((e) => e)
    await vi.advanceTimersByTimeAsync(30001); expect((await caught).message).toContain('timed out')
  })
  it.each(['delayed startup', 'waiting for touch'])('allows the full audio duration after %s', async (start) => {
    vi.useFakeTimers()
    const input = readyInput()
    input.samples = new Float32Array(35 * PCM_RATE).fill(0.1)
    const x = begin(input)
    const result = x.playing.then(() => 'completed', (error) => error.message)
    x.ready()
    if (start === 'waiting for touch') {
      x.event('avatar_state_changed', { avatarState: 'WaitingForTouch' })
      expect(x.states.at(-1)).toBe('WAITING_FOR_TOUCH')
    }
    await vi.advanceTimersByTimeAsync(29_000)
    x.event('avatar_state_changed', { avatarState: 'Speaking' })
    await vi.advanceTimersByTimeAsync(37_000)
    expect(x.states.at(-1)).toBe('SPEAKING')
    expect(x.frame.isConnected).toBe(true)
    x.event('avatar_state_changed', { avatarState: 'Ready' })
    expect(await result).toBe('completed')
    expect(x.frame.isConnected).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
