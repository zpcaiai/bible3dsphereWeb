import { afterEach, expect, it, vi } from 'vitest'
import { createHeadAudioDriver, visemeValuesToFrame } from '../digital-human/HeadAudioViseme'
import { JdtVoiceSession } from '../digital-human/JdtVoiceSession'
import { VISEME_SHAPES } from '../digital-human/LocalPortraitVisemeAdapter'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('maps the strongest HeadAudio viseme to a portrait mouth shape scaled by level', () => {
  expect(visemeValuesToFrame({})).toMatchObject({ viseme: VISEME_SHAPES.REST, speaking: false, jawOpen: 0 })
  expect(visemeValuesToFrame({ viseme_aa: 0.65 })).toMatchObject({ viseme: VISEME_SHAPES.OPEN, jawOpen: 0.82, speaking: true })
  expect(visemeValuesToFrame({ viseme_aa: 0.325 }).jawOpen).toBeCloseTo(0.41, 2)
  expect(visemeValuesToFrame({ viseme_PP: 0.7, viseme_aa: 0.2 })).toMatchObject({ viseme: VISEME_SHAPES.BILABIAL })
  expect(visemeValuesToFrame({ viseme_U: 0.5 }).viseme).toBe(VISEME_SHAPES.ROUNDED)
  expect(visemeValuesToFrame({ viseme_sil: 1, viseme_aa: 0.01 }).viseme).toBe(VISEME_SHAPES.REST)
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
