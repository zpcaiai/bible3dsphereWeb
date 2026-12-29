import { afterEach, expect, it, vi } from 'vitest'
import { SPEECH_ENERGY_FLOOR, createHeadAudioDriver, createMediaElementDriver, resetMediaElementDriverForTests, warmHeadAudio, visemeValuesToFrame } from '../digital-human/HeadAudioViseme'
import { JdtVoiceSession } from '../digital-human/JdtVoiceSession'
import {
  CHINESE_ASSIST_CONFIDENCE_CEIL,
  NEUTRAL_ANIMATION_FRAME,
  VISEME_SHAPES,
  assistVisemeWithTextCue,
  classifyCharacterViseme,
  createPreviewAnimationLoop,
} from '../digital-human/LocalPortraitVisemeAdapter'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('maps the strongest HeadAudio viseme to a portrait mouth shape scaled by level', () => {
  expect(visemeValuesToFrame({})).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
  expect(visemeValuesToFrame({ viseme_aa: 0.65 })).toMatchObject({ viseme: VISEME_SHAPES.OPEN, jawOpen: 0.82, speaking: true })
  expect(visemeValuesToFrame({ viseme_aa: 0.325 }).jawOpen).toBeCloseTo(0.41, 2)
  expect(visemeValuesToFrame({ viseme_PP: 0.7, viseme_aa: 0.2 })).toMatchObject({ viseme: VISEME_SHAPES.BILABIAL })
  expect(visemeValuesToFrame({ viseme_U: 0.5 }).viseme).toBe(VISEME_SHAPES.ROUNDED)
  expect(visemeValuesToFrame({ viseme_sil: 1, viseme_aa: 0.01 }).viseme).toBe(VISEME_SHAPES.REST)
})

it('uses real audio energy to drive the jaw when visemes are absent or low, while keeping silence closed', () => {
  expect(visemeValuesToFrame({}, 0)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
  expect(visemeValuesToFrame({}, SPEECH_ENERGY_FLOOR * 0.5)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
  expect(visemeValuesToFrame({ viseme_aa: 0.01 }, 0.005)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })

  const active = visemeValuesToFrame({}, 0.1)
  expect(active).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })
  expect(active.jawOpen).toBeCloseTo(0.375, 3)
  expect(active.visemes).toBeUndefined()

  const clipped = visemeValuesToFrame({ viseme_aa: 0.02 }, 1)
  expect(clipped).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true, jawOpen: 0.75 })
})

it('creates a driver that forwards HeadAudio values into frames', async () => {
  const node = { onvalue: null, update: vi.fn(), loadModel: vi.fn(async () => {}), resetAll: vi.fn(), disconnect: vi.fn() }
  const HeadAudio = vi.fn(function Ctor() { return node })
  const context = { audioWorklet: { addModule: vi.fn(async () => {}) } }
  const driver = await createHeadAudioDriver(context, { importModule: async () => ({ HeadAudio }) })
  expect(context.audioWorklet.addModule).toHaveBeenCalledWith('/vendor/headaudio/headworklet.min.mjs')
  expect(node.loadModel).toHaveBeenCalledWith('/vendor/headaudio/model-en-mixed.bin')
  node.onvalue('viseme_O', 0.65)
  expect(driver.tick(16)).toMatchObject({ viseme: VISEME_SHAPES.ROUNDED, speaking: true })
  expect(node.update).toHaveBeenCalledWith(16)
  driver.reset()
  expect(driver.tick(16).speaking).toBe(false)
  driver.dispose()
  expect(node.disconnect).toHaveBeenCalled()
})

function setupPlayback() {
  const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }
  class Context {
    currentTime = 0
    resume() { return Promise.resolve() }
    decodeAudioData() { return Promise.resolve({ duration: 1 }) }
    createBufferSource() { return source }
    createAnalyser() { return { fftSize: 0, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
    close = vi.fn()
    destination = {}
  }
  vi.stubGlobal('AudioContext', Context)
  let tickFrame
  vi.stubGlobal('requestAnimationFrame', vi.fn((fn) => { tickFrame = fn; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  return { source, run: () => tickFrame() }
}

it('drives the avatar from the HeadAudio driver while playing and skips the RMS mouth', async () => {
  const { source, run } = setupPlayback()
  const driver = { node: { id: 'node' }, tick: vi.fn(() => ({ viseme: 'OPEN', jawOpen: 0.5, speaking: true })), reset: vi.fn(), dispose: vi.fn() }
  const onVisemeFrame = vi.fn(), onMouth = vi.fn()
  const session = new JdtVoiceSession({ onVisemeFrame, onMouth, createVisemeDriver: async () => driver })
  await session.play(async () => new ArrayBuffer(8))
  expect(source.connect).toHaveBeenCalledWith(driver.node)
  run()
  expect(onVisemeFrame).toHaveBeenCalledWith({ viseme: 'OPEN', jawOpen: 0.5, speaking: true })
  expect(onMouth.mock.calls.every(([energy]) => energy === 0)).toBe(true) // reset only, never an RMS level
  session.interrupt()
})

it('notifies onAudioLoaded with a cloned buffer and an AudioContext-synced playback clock', async () => {
  let ctxInstance = null
  const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }
  class DetachingContext {
    currentTime = 10
    constructor() { ctxInstance = this }
    resume() { return Promise.resolve() }
    decodeAudioData(buf) {
      // Simulate browser decodeAudioData detaching the input buffer by zeroing/inspecting it.
      new Uint8Array(buf).fill(0)
      return Promise.resolve({ duration: 4 })
    }
    createBufferSource() { return source }
    createAnalyser() { return { fftSize: 0, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
    close = vi.fn()
    destination = {}
  }
  vi.stubGlobal('AudioContext', DetachingContext)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  let loadedHook = null
  const events = []
  const session = new JdtVoiceSession({ createVisemeDriver: async () => null })
  const original = new Uint8Array([7, 8, 9, 10]).buffer
  await session.play(async () => ({ bytes: original, contentType: 'audio/wav' }), {
    onAudioLoaded: (payload) => {
      loadedHook = payload
      payload.clock.addEventListener('play', () => events.push('play'))
      payload.clock.addEventListener('ended', () => events.push('ended'))
    },
  })

  expect(loadedHook).toBeTruthy()
  expect(loadedHook.contentType).toBe('audio/wav')
  // Cloned before decodeAudioData mutated `original`:
  expect(Array.from(new Uint8Array(loadedHook.bytes))).toEqual([7, 8, 9, 10])
  expect(loadedHook.clock.paused).toBe(false)
  expect(loadedHook.clock.ended).toBe(false)
  ctxInstance.currentTime = 12.4
  expect(loadedHook.clock.currentTime).toBeCloseTo(2.4, 3)

  session.interrupt()
  expect(loadedHook.clock.ended).toBe(true)
  expect(events).toEqual(['play', 'ended'])
})

it('falls back to RMS mouth movement when the driver cannot load', async () => {
  const { run } = setupPlayback()
  const onVisemeFrame = vi.fn(), onMouth = vi.fn()
  const session = new JdtVoiceSession({ onVisemeFrame, onMouth, createVisemeDriver: async () => { throw new Error('worklet blocked') } })
  await session.play(async () => new ArrayBuffer(8))
  run()
  expect(onVisemeFrame).not.toHaveBeenCalled()
  expect(onMouth).toHaveBeenCalledWith(0)
  session.interrupt()
})

function fakeContext(state = 'running') {
  const source = { connect: vi.fn(), disconnect: vi.fn() }
  return { state, destination: { id: 'dest' }, resume: vi.fn(async () => {}), createMediaElementSource: vi.fn(() => source), source }
}

it('never routes cross-origin media through Web Audio', async () => {
  resetMediaElementDriverForTests()
  const ctx = fakeContext()
  const createDriver = vi.fn()
  expect(await createMediaElementDriver({ currentSrc: 'https://cdn.example.com/a.mp3' }, { createContext: () => ctx, createDriver })).toBeNull()
  expect(ctx.createMediaElementSource).not.toHaveBeenCalled()
  resetMediaElementDriverForTests()
})

it('routes media through the context only when running and the driver loaded', async () => {
  resetMediaElementDriverForTests()
  const suspended = fakeContext('suspended')
  const audio = {}
  expect(await createMediaElementDriver(audio, { createContext: () => suspended, createDriver: vi.fn() })).toBeNull()
  expect(suspended.createMediaElementSource).not.toHaveBeenCalled()

  resetMediaElementDriverForTests()
  const ok = fakeContext()
  expect(await createMediaElementDriver(audio, { createContext: () => ok, createDriver: async () => { throw new Error('x') } })).toBeNull()
  expect(ok.createMediaElementSource).not.toHaveBeenCalled() // audio stays on its normal output

  resetMediaElementDriverForTests()
  const ctx = fakeContext()
  const inner = { node: { id: 'n' }, tick: vi.fn(() => ({ viseme: 'OPEN' })), reset: vi.fn() }
  const driver = await createMediaElementDriver(audio, { createContext: () => ctx, createDriver: async () => inner })
  expect(ctx.source.connect).toHaveBeenCalledWith(ctx.destination)
  expect(ctx.source.connect).toHaveBeenCalledWith(inner.node)
  expect(driver.tick(20)).toEqual({ viseme: 'OPEN' })
  driver.dispose()
  expect(ctx.source.disconnect).toHaveBeenCalledWith(inner.node)
  resetMediaElementDriverForTests()
})

function analyserContext() {
  const ctx = fakeContext()
  ctx.level = 0
  ctx.analyser = { fftSize: 0, getFloatTimeDomainData: vi.fn((buf) => buf.fill(ctx.level)) }
  ctx.createAnalyser = vi.fn(() => ctx.analyser)
  return ctx
}

it('drives the jaw from real loudness while HeadAudio is still loading, then upgrades to it', async () => {
  resetMediaElementDriverForTests()
  const ctx = analyserContext()
  let finishLoading
  const inner = { node: { id: 'headaudio' }, tick: vi.fn(() => ({ viseme: 'ROUNDED', speaking: true })), reset: vi.fn() }
  const driver = await createMediaElementDriver({}, {
    createContext: () => ctx,
    createDriver: () => new Promise((resolve) => { finishLoading = () => resolve(inner) }),
  })
  // Routed immediately: audible output plus the analyser, but not yet HeadAudio.
  expect(driver).not.toBeNull()
  expect(ctx.source.connect).toHaveBeenCalledWith(ctx.destination)
  expect(ctx.source.connect).toHaveBeenCalledWith(ctx.analyser)
  expect(ctx.source.connect).not.toHaveBeenCalledWith(inner.node)

  ctx.level = 0.1 // loud speech
  const speaking = driver.tick(20)
  expect(speaking).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })
  expect(speaking.jawOpen).toBeCloseTo(0.375, 3)
  ctx.level = 0 // true silence stays closed
  expect(driver.tick(20)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
  expect(inner.tick).not.toHaveBeenCalled()

  finishLoading()
  await Promise.resolve(); await Promise.resolve()
  expect(ctx.source.connect).toHaveBeenCalledWith(inner.node)
  ctx.level = 0.1
  expect(driver.tick(20)).toEqual({ viseme: 'ROUNDED', speaking: true })
  expect(inner.tick).toHaveBeenCalledWith(20, expect.closeTo(0.1, 5))
  driver.dispose()
  expect(ctx.source.disconnect).toHaveBeenCalledWith(inner.node)
  expect(ctx.source.disconnect).toHaveBeenCalledWith(ctx.analyser)
  resetMediaElementDriverForTests()
})

it('keeps energy-driven mouth movement (and audible output) when HeadAudio fails to load', async () => {
  resetMediaElementDriverForTests()
  const ctx = analyserContext()
  const createDriver = vi.fn(async () => { throw new Error('worklet blocked') })
  const driver = await createMediaElementDriver({}, { createContext: () => ctx, createDriver })
  await Promise.resolve(); await Promise.resolve()
  expect(driver).not.toBeNull()
  expect(ctx.source.connect).toHaveBeenCalledWith(ctx.destination) // never silenced
  ctx.level = 0.08
  expect(driver.tick(20)).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })
  // The failed load is forgotten so the next reply retries HeadAudio instead of reusing the rejection.
  await createMediaElementDriver({}, { createContext: () => ctx, createDriver })
  expect(createDriver).toHaveBeenCalledTimes(2)
  resetMediaElementDriverForTests()
})

it('does not connect a HeadAudio node that finishes loading after the reply was disposed', async () => {
  resetMediaElementDriverForTests()
  const ctx = analyserContext()
  let finishLoading
  const inner = { node: { id: 'late' }, tick: vi.fn(), reset: vi.fn() }
  const driver = await createMediaElementDriver({}, {
    createContext: () => ctx,
    createDriver: () => new Promise((resolve) => { finishLoading = () => resolve(inner) }),
  })
  driver.dispose()
  finishLoading()
  await Promise.resolve(); await Promise.resolve()
  expect(ctx.source.connect).not.toHaveBeenCalledWith(inner.node)
  resetMediaElementDriverForTests()
})

it('does not carry the shared classifier tail into a silent reply or a resumed clip', async () => {
  resetMediaElementDriverForTests()
  const ctx = analyserContext()
  // The classifier can still be fading out a vowel from the interrupted reply.
  const retained = { viseme_aa: 0.55 }
  const inner = { node: {}, tick: vi.fn((ms, level) => visemeValuesToFrame(retained, level)), reset: vi.fn() }
  const options = { createContext: () => ctx, createDriver: vi.fn(async () => inner) }
  const first = await createMediaElementDriver({}, options)
  try {
    await vi.waitFor(() => expect(ctx.source.connect).toHaveBeenCalledWith(inner.node))
    ctx.level = 0.1
    expect(first.tick(50).speaking).toBe(true)
    expect(inner.tick).toHaveBeenCalledTimes(1)
    first.dispose()
    ctx.source.connect.mockClear()
    const next = await createMediaElementDriver({}, options)
    try {
      await vi.waitFor(() => expect(ctx.source.connect).toHaveBeenCalledWith(inner.node))
      expect(options.createDriver).toHaveBeenCalledTimes(1)
      ctx.level = 0
      expect(next.tick(50)).toEqual(NEUTRAL_ANIMATION_FRAME)
      ctx.level = SPEECH_ENERGY_FLOOR / 2
      expect(next.tick(50)).toEqual(NEUTRAL_ANIMATION_FRAME)
      expect(inner.tick).toHaveBeenCalledTimes(3)
      ctx.level = 0.08
      expect(next.tick(50)).toMatchObject({ speaking: true, viseme: VISEME_SHAPES.OPEN })
      ctx.level = 0
      expect(next.tick(50).speaking).toBe(true) // preserve classifier smoothing within a phrase
      next.reset()
      expect(inner.reset).toHaveBeenCalledTimes(1)
      expect(next.tick(50)).toEqual(NEUTRAL_ANIMATION_FRAME)
    } finally {
      next.dispose()
    }
  } finally {
    resetMediaElementDriverForTests()
  }
})

function playbackClock() {
  return { currentTime: 0.01, duration: 2, paused: false, ended: false, seeking: false, readyState: 4 }
}

it('keeps the first frame closed until audio reports speech, even with a non-empty Chinese cue', async () => {
  vi.useFakeTimers()
  const frames = []
  const media = playbackClock()
  let energy = 0
  const loop = createPreviewAnimationLoop('你好', {
    onAnimationFrame: (frame) => frames.push(frame),
    createAudioDriver: async () => ({ tick: () => visemeValuesToFrame({}, energy) }),
  })
  try {
    loop.start({ mediaElement: media })
    expect(frames).toEqual([NEUTRAL_ANIMATION_FRAME])
    media.currentTime = 0.06
    await vi.advanceTimersByTimeAsync(50)
    expect(frames).toEqual([NEUTRAL_ANIMATION_FRAME, NEUTRAL_ANIMATION_FRAME])
    energy = 0.12
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toMatchObject({ speaking: true, viseme: VISEME_SHAPES.ROUNDED })
    media.paused = true
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toEqual(NEUTRAL_ANIMATION_FRAME)
  } finally {
    loop.stop()
    vi.useRealTimers()
  }
})

it.each(['unavailable', 'rejected', 'throws'])('restores the current text cue on setup failure (%s)', async (result) => {
  vi.useFakeTimers()
  const frames = []
  const media = playbackClock()
  const loop = createPreviewAnimationLoop('大', {
    onAnimationFrame: (frame) => frames.push(frame),
    createAudioDriver: () => {
      if (result === 'throws') throw new Error('no audio context')
      if (result === 'rejected') return Promise.reject(new Error('audio unavailable'))
      return null
    },
  })
  try {
    loop.start({ mediaElement: media })
    expect(frames).toEqual([NEUTRAL_ANIMATION_FRAME])
    await vi.advanceTimersByTimeAsync(0)
    expect(frames.at(-1)).toMatchObject({ speaking: true, viseme: VISEME_SHAPES.OPEN })
    media.currentTime = 0.06
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toMatchObject({ speaking: true, viseme: VISEME_SHAPES.OPEN })
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toEqual(NEUTRAL_ANIMATION_FRAME)
  } finally {
    loop.stop()
    vi.useRealTimers()
  }
})

it('bounds the initial wait and accepts real silence from a late driver after text fallback', async () => {
  vi.useFakeTimers()
  const frames = []
  const media = playbackClock()
  let attach
  const pending = new Promise(resolve => { attach = resolve })
  const loop = createPreviewAnimationLoop('大', {
    onAnimationFrame: (frame) => frames.push(frame),
    createAudioDriver: () => pending,
  })
  try {
    loop.start({ mediaElement: media })
    for (const time of [0.06, 0.11]) {
      media.currentTime = time
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(frames).toEqual(Array(3).fill(NEUTRAL_ANIMATION_FRAME))
    media.currentTime = 0.16
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toMatchObject({ speaking: true, viseme: VISEME_SHAPES.OPEN })
    attach({ tick: () => visemeValuesToFrame({}, 0) })
    media.currentTime = 0.21
    await vi.advanceTimersByTimeAsync(50)
    expect(frames.at(-1)).toEqual(NEUTRAL_ANIMATION_FRAME)
  } finally {
    loop.stop()
    vi.useRealTimers()
  }
})

it.each(['resolved', 'rejected'])('isolates a %s audio request after stopping and replaying the same element', async (outcome) => {
  vi.useFakeTimers()
  const frames = []
  const media = playbackClock()
  const requests = []
  const stale = { tick: vi.fn(() => visemeValuesToFrame({}, 0.13)), dispose: vi.fn() }
  const current = { tick: vi.fn(() => visemeValuesToFrame({}, 0)), dispose: vi.fn() }
  const loop = createPreviewAnimationLoop('大', {
    onAnimationFrame: (frame) => frames.push(frame),
    createAudioDriver: () => new Promise((resolve, reject) => { requests.push({ resolve, reject }) }),
  })
  try {
    loop.start({ mediaElement: media })
    await vi.advanceTimersByTimeAsync(1)
    loop.stop()
    loop.start({ mediaElement: media })
    await vi.advanceTimersByTimeAsync(1)
    expect(requests).toHaveLength(2)
    if (outcome === 'resolved') requests[0].resolve(stale)
    else requests[0].reject(new Error('old request'))
    media.currentTime = 0.06
    await vi.advanceTimersByTimeAsync(50)
    expect(stale.dispose).toHaveBeenCalledTimes(outcome === 'resolved' ? 1 : 0)
    expect(stale.tick).not.toHaveBeenCalled()
    expect(frames.at(-1)).toEqual(NEUTRAL_ANIMATION_FRAME)
    requests[1].resolve(current)
    media.currentTime = 0.11
    await vi.advanceTimersByTimeAsync(50)
    expect(current.tick).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toEqual(NEUTRAL_ANIMATION_FRAME)
    loop.stop()
    expect(current.dispose).toHaveBeenCalledTimes(1)
    const count = frames.length
    await vi.advanceTimersByTimeAsync(200)
    expect(frames).toHaveLength(count)
  } finally {
    loop.stop()
    vi.useRealTimers()
  }
})

it('cancels queued setup if stopped before the first microtask', async () => {
  const create = vi.fn(async () => null)
  const frame = vi.fn()
  const loop = createPreviewAnimationLoop('大', { createAudioDriver: create, onAnimationFrame: frame })
  loop.start({ mediaElement: playbackClock() })
  loop.stop()
  await Promise.resolve()
  expect(create).not.toHaveBeenCalled()
  expect(frame).toHaveBeenLastCalledWith(NEUTRAL_ANIMATION_FRAME)
})

it('does not delay text timing when a media element has no analyser factory', () => {
  const frame = vi.fn()
  const loop = createPreviewAnimationLoop('大', { onAnimationFrame: frame })
  try {
    loop.start({ mediaElement: playbackClock() })
    expect(frame).toHaveBeenLastCalledWith(expect.objectContaining({ speaking: true, viseme: VISEME_SHAPES.OPEN }))
  } finally {
    loop.stop()
  }
})

it('preview loop uses the audio driver while media plays and falls back to the text timeline', async () => {
  vi.useFakeTimers()
  try {
    const frames = []
    const media = { currentTime: 0.1, duration: 2, paused: false, ended: false, seeking: false, readyState: 4 }
    const driver = { tick: vi.fn(() => ({ ...NEUTRAL_ANIMATION_FRAME, viseme: VISEME_SHAPES.OPEN, speaking: true })), dispose: vi.fn(), reset: vi.fn() }
    const loop = createPreviewAnimationLoop('', { onAnimationFrame: (f) => frames.push(f), createAudioDriver: async () => driver })
    loop.start({ mediaElement: media })
    await vi.advanceTimersByTimeAsync(10)
    media.currentTime = 0.2
    await vi.advanceTimersByTimeAsync(60)
    expect(driver.tick).toHaveBeenCalled()
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })
    loop.stop()
    expect(driver.dispose).toHaveBeenCalled()

    const plain = []
    const failing = createPreviewAnimationLoop('你好', { onAnimationFrame: (f) => plain.push(f), createAudioDriver: async () => { throw new Error('no worklet') } })
    failing.start({ mediaElement: { ...media, currentTime: 0.3 } })
    await vi.advanceTimersByTimeAsync(120)
    expect(plain.length).toBeGreaterThan(0)
    failing.stop()
  } finally { vi.useRealTimers() }
})

it('lifts the jaw with loudness for under-classified speech but never opens closed lips', () => {
  const quiet = visemeValuesToFrame({ viseme_I: 0.3 }, 0)
  const loud = visemeValuesToFrame({ viseme_I: 0.3 }, 0.2)
  expect(quiet.jawOpen).toBeLessThan(0.2)
  expect(loud.jawOpen).toBeCloseTo(0.75, 2)
  expect(loud.viseme).toBe(quiet.viseme) // shape still comes from HeadAudio
  expect(visemeValuesToFrame({ viseme_aa: 0.65 }, 0.2).jawOpen).toBeCloseTo(0.82, 2) // never reduces
  expect(visemeValuesToFrame({ viseme_PP: 0.65 }, 0.3).jawOpen).toBeLessThan(0.1)
  expect(visemeValuesToFrame({}, 0).speaking).toBe(false) // true silence stays at rest
  expect(visemeValuesToFrame({ viseme_I: 0.3 }, Number.NaN).jawOpen).toBeLessThan(0.2)
})

it('warms the driver once, retries after a failure and never throws', async () => {
  resetMediaElementDriverForTests()
  const ctx = fakeContext('suspended')
  const inner = { node: {}, tick: vi.fn(), reset: vi.fn() }
  const createDriver = vi.fn(async () => inner)
  warmHeadAudio({ createContext: () => ctx, createDriver })
  warmHeadAudio({ createContext: () => ctx, createDriver })
  expect(createDriver).toHaveBeenCalledTimes(1)

  resetMediaElementDriverForTests()
  const failing = vi.fn(async () => { throw new Error('blocked') })
  warmHeadAudio({ createContext: () => fakeContext(), createDriver: failing })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const ok = vi.fn(async () => inner)
  warmHeadAudio({ createContext: () => fakeContext(), createDriver: ok })
  expect(ok).toHaveBeenCalledTimes(1)
  expect(() => warmHeadAudio({ createContext: () => { throw new Error('no audio') } })).not.toThrow()

  resetMediaElementDriverForTests()
  const running = fakeContext('running')
  warmHeadAudio({ createContext: () => running, createDriver: async () => inner })
  const driver = await createMediaElementDriver({}, { createContext: () => { throw new Error('reuse expected') }, createDriver: vi.fn() })
  expect(driver).not.toBeNull() // reuses the warmed context and driver
  resetMediaElementDriverForTests()
})

it('keeps audio-driven visemes flowing when the media clock stalls, but rests when paused or ended', async () => {
  vi.useFakeTimers()
  try {
    const frames = []
    const media = { currentTime: 0.5, duration: 5, paused: false, ended: false, seeking: false, readyState: 2 }
    const driver = { tick: vi.fn(() => ({ ...NEUTRAL_ANIMATION_FRAME, viseme: VISEME_SHAPES.OPEN, jawOpen: 0.6, speaking: true })), dispose: vi.fn(), reset: vi.fn() }
    const loop = createPreviewAnimationLoop('', { onAnimationFrame: (f) => frames.push(f), createAudioDriver: async () => driver })
    loop.start({ mediaElement: media })
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(300) // currentTime never changes, readyState < 3
    expect(driver.tick.mock.calls.length).toBeGreaterThan(3)
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })
    expect(driver.reset).not.toHaveBeenCalled()

    media.paused = true
    await vi.advanceTimersByTimeAsync(100)
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false })
    expect(driver.reset).toHaveBeenCalled()
    loop.stop()
  } finally { vi.useRealTimers() }
})

it('exposes the raw viseme values for full rigs without changing the folded fields', () => {
  const frame = visemeValuesToFrame({ viseme_aa: 0.5, viseme_PP: 0.1, viseme_sil: 1 })
  expect(frame.visemes).toMatchObject({ viseme_aa: 0.5, viseme_PP: 0.1, viseme_O: 0 })
  expect(Object.keys(frame.visemes)).toHaveLength(14)
  expect(frame.visemes.viseme_sil).toBeUndefined()
  expect(visemeValuesToFrame({}).visemes).toBeUndefined() // rest frames carry none
  expect(frame.viseme).toBe('OPEN')
})

it('refines Chinese mouth shape during audible speech while keeping silence closed and strong HeadAudio authoritative', () => {
  // 1. Silence invariant: never open or move the mouth when audioFrame.speaking is false.
  const silent = visemeValuesToFrame({}, 0)
  expect(assistVisemeWithTextCue(silent, { character: '啊', speaking: true })).toEqual(silent)
  expect(assistVisemeWithTextCue(silent, { viseme: VISEME_SHAPES.ROUNDED, hasCjk: true, jawOpen: 0.42 })).toEqual(silent)

  // 2. Energy-only frame (HeadAudio loading or below threshold) adopts Chinese rounded & bilabial shapes.
  const energyOnly = visemeValuesToFrame({}, 0.1)
  expect(energyOnly).toMatchObject({ viseme: VISEME_SHAPES.OPEN, speaking: true })

  const rounded = assistVisemeWithTextCue(energyOnly, { character: '主', speaking: true })
  expect(rounded).toMatchObject({ viseme: VISEME_SHAPES.ROUNDED, speaking: true })
  expect(rounded.lipRound).toBeGreaterThan(0.5)
  expect(rounded.visemes.viseme_O).toBeGreaterThan(0.5)

  const bilabial = assistVisemeWithTextCue(energyOnly, { character: '平', speaking: true })
  expect(bilabial).toMatchObject({ viseme: VISEME_SHAPES.BILABIAL, speaking: true })
  expect(bilabial.jawOpen).toBeLessThanOrEqual(0.08)
  expect(bilabial.lipPress).toBeGreaterThan(0.5)
  expect(bilabial.visemes.viseme_PP).toBeGreaterThan(0.5)

  // 3. Low-confidence HeadAudio (< CHINESE_ASSIST_CONFIDENCE_CEIL) is refined; strong HeadAudio is preserved.
  const weakHeadAudio = visemeValuesToFrame({ viseme_E: CHINESE_ASSIST_CONFIDENCE_CEIL * 0.5 }, 0.12)
  expect(assistVisemeWithTextCue(weakHeadAudio, '说').viseme).toBe(VISEME_SHAPES.ROUNDED)

  const strongHeadAudio = visemeValuesToFrame({ viseme_PP: 0.45 }, 0.12)
  expect(assistVisemeWithTextCue(strongHeadAudio, '啊')).toBe(strongHeadAudio)

  // 4. Non-CJK text cues and malformed/partial object cues never emit NaN or bogus viseme names.
  expect(assistVisemeWithTextCue(energyOnly, { character: 'hello', speaking: true })).toBe(energyOnly)
  expect(assistVisemeWithTextCue(energyOnly, { hasCjk: true, viseme: 'BOGUS' })).toBe(energyOnly)
  const partialOpen = assistVisemeWithTextCue(energyOnly, { hasCjk: true, viseme: VISEME_SHAPES.OPEN })
  expect(Number.isFinite(partialOpen.jawOpen)).toBe(true)
  expect(partialOpen.jawOpen).toBeGreaterThan(0.2)
  expect(Number.isFinite(partialOpen.visemes.viseme_aa)).toBe(true)
  const nanAudio = assistVisemeWithTextCue({ ...energyOnly, jawOpen: Number.NaN }, { hasCjk: true, viseme: VISEME_SHAPES.DENTAL })
  expect(Number.isFinite(nanAudio.jawOpen)).toBe(true)
  expect(Number.isFinite(nanAudio.visemes.viseme_E)).toBe(true)
  expect(classifyCharacterViseme('赎').viseme).toBe(VISEME_SHAPES.ROUNDED)
  expect(classifyCharacterViseme('必').viseme).toBe(VISEME_SHAPES.BILABIAL)
})

it('applies Chinese timeline viseme refinement inside createPreviewAnimationLoop without breaking silence', async () => {
  vi.useFakeTimers()
  try {
    const frames = []
    let speakingNow = true
    const media = { currentTime: 0.05, duration: 1, paused: false, ended: false, seeking: false, readyState: 4 }
    const driver = {
      tick: vi.fn(() => (speakingNow
        ? visemeValuesToFrame({}, 0.12)
        : visemeValuesToFrame({}, 0))),
      dispose: vi.fn(),
      reset: vi.fn(),
    }
    const loop = createPreviewAnimationLoop('主平', {
      onAnimationFrame: (f) => frames.push(f),
      createAudioDriver: async () => driver,
    })
    loop.start({ mediaElement: media })
    await vi.advanceTimersByTimeAsync(60) // '主' -> ROUNDED
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.ROUNDED, speaking: true })

    media.currentTime = 0.75
    await vi.advanceTimersByTimeAsync(60) // '平' -> BILABIAL
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.BILABIAL, speaking: true })
    expect(frames.at(-1).jawOpen).toBeLessThanOrEqual(0.08)

    speakingNow = false
    await vi.advanceTimersByTimeAsync(60) // audio silent during '平' -> stays REST
    expect(frames.at(-1)).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
    loop.stop()
  } finally {
    vi.useRealTimers()
  }
})
