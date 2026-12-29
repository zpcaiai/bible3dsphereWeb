import { NEUTRAL_ANIMATION_FRAME, VISEME_SHAPES } from './LocalPortraitVisemeAdapter'

// HeadAudio (MIT, met4citizen) classifies the real audio into 15 Oculus visemes.
// Ling'er's portrait rig has five mouth shapes, so each viseme is folded into one.
const VISEME_FOLD = Object.freeze({
  viseme_aa: [VISEME_SHAPES.OPEN, 0.82, 0.15, 0],
  viseme_E: [VISEME_SHAPES.DENTAL, 0.36, 0.1, 0],
  viseme_I: [VISEME_SHAPES.DENTAL, 0.28, 0.08, 0],
  viseme_O: [VISEME_SHAPES.ROUNDED, 0.5, 0.85, 0],
  viseme_U: [VISEME_SHAPES.ROUNDED, 0.36, 0.9, 0],
  viseme_RR: [VISEME_SHAPES.ROUNDED, 0.3, 0.5, 0],
  viseme_CH: [VISEME_SHAPES.ROUNDED, 0.3, 0.55, 0],
  viseme_PP: [VISEME_SHAPES.BILABIAL, 0.04, 0.05, 0.92],
  viseme_SS: [VISEME_SHAPES.DENTAL, 0.18, 0.05, 0],
  viseme_TH: [VISEME_SHAPES.DENTAL, 0.24, 0.1, 0],
  viseme_DD: [VISEME_SHAPES.DENTAL, 0.26, 0.1, 0],
  viseme_FF: [VISEME_SHAPES.DENTAL, 0.2, 0.08, 0.2],
  viseme_kk: [VISEME_SHAPES.DENTAL, 0.3, 0.1, 0],
  viseme_nn: [VISEME_SHAPES.DENTAL, 0.22, 0.1, 0],
})
const PEAK = 0.65 // HeadAudio's default per-viseme maximum
const MIN_ACTIVE = 0.04
const ENERGY_GAIN = 5 // RMS of speech is ~0.05-0.2
const ENERGY_JAW_CAP = 0.75
// RMS speech floor (~-36 dBFS). Below this is silence/noise floor and must stay closed.
export const SPEECH_ENERGY_FLOOR = 0.015

/**
 * Pure mapping from HeadAudio blend-shape values ({ viseme_aa: 0..PEAK, ... }) to a portrait frame.
 * The strongest viseme wins; its value scales the jaw so soft speech opens less.
 * When HeadAudio has not yet emitted a viseme (startup latency) or dips below threshold on
 * non-English speech while real audio energy is present, fall back to a loudness-scaled jaw.
 * Silence (energy below SPEECH_ENERGY_FLOOR) always returns the closed neutral frame.
 */
export function visemeValuesToFrame(values, energy = 0) {
  let best = null
  let bestValue = 0
  for (const key of Object.keys(VISEME_FOLD)) {
    const value = Number(values?.[key]) || 0
    if (value > bestValue) { best = key; bestValue = value }
  }
  const rms = Math.max(0, Number(energy) || 0)
  const energyJaw = Math.min(1, rms * ENERGY_GAIN) * ENERGY_JAW_CAP
  if (!best || bestValue < MIN_ACTIVE) {
    if (rms < SPEECH_ENERGY_FLOOR) return { ...NEUTRAL_ANIMATION_FRAME }
    return {
      ...NEUTRAL_ANIMATION_FRAME,
      viseme: VISEME_SHAPES.OPEN,
      jawOpen: Number(energyJaw.toFixed(3)),
      speaking: true,
    }
  }
  const [viseme, jaw, round, press] = VISEME_FOLD[best]
  const level = Math.min(1, bestValue / PEAK)
  // The classifier is trained on English, so other languages under-open the jaw. Loudness is
  // language-independent: let it lift the jaw (never for closed lips) while the shape stays HeadAudio's.
  const loudJaw = viseme === VISEME_SHAPES.BILABIAL ? 0 : energyJaw
  return {
    ...NEUTRAL_ANIMATION_FRAME,
    viseme,
    jawOpen: Number(Math.max(jaw * level, loudJaw).toFixed(3)),
    lipRound: Number((round * level).toFixed(3)),
    lipPress: Number((press * level).toFixed(3)),
    speaking: true,
    // Raw HeadAudio values for rigs that have all 15 Oculus visemes (the portrait uses the folded shape).
    visemes: Object.fromEntries(Object.keys(VISEME_FOLD).map((key) => [key, Number(values?.[key]) || 0])),
  }
}

const BASE = '/vendor/headaudio/'

/**
 * Loads the HeadAudio worklet into an existing AudioContext. Resolves to
 * { node, tick(dtMs) -> frame, reset(), dispose() }. Rejects when the worklet cannot load,
 * so callers can fall back to RMS mouth movement.
 */
export async function createHeadAudioDriver(context, { base = BASE, importModule = () => import('../../../vendor/headaudio/headaudio.min.mjs') } = {}) {
  const { HeadAudio } = await importModule()
  await context.audioWorklet.addModule(`${base}headworklet.min.mjs`)
  const node = new HeadAudio(context, {
    visemeMinMs: 90,
    parameterData: { vadMode: 1, vadGateActiveDb: -45, vadGateInactiveDb: -60 },
  })
  await node.loadModel(`${base}model-en-mixed.bin`)
  const values = {}
  node.onvalue = (key, value) => { values[key] = value }
  return {
    node,
    tick(dtMs, energy = 0) {
      node.update(dtMs)
      return visemeValuesToFrame(values, energy)
    },
    reset() { for (const key of Object.keys(values)) values[key] = 0; node.resetAll() },
    dispose() { try { node.disconnect() } catch { /* already disconnected */ } },
  }
}

let sharedContext = null
let sharedDriver = null

/**
 * Audio-driven visemes for an <audio> element (ordinary TTS playback). The element is routed
 * through a shared AudioContext only after the driver loaded and the context is running, so a
 * failure can never silence the reply. Resolves to null when unavailable.
 */
/**
 * Start loading the worklet and model while the reply audio is still being fetched, so the first
 * reply is not left on the text timeline. Safe to call repeatedly; never throws.
 */
export function warmHeadAudio({ createContext = null, createDriver = createHeadAudioDriver } = {}) {
  try {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!createContext && !Ctor) return
    if (!sharedContext || sharedContext.state === 'closed') { sharedContext = createContext ? createContext() : new Ctor(); sharedDriver = null }
    if (!sharedDriver) {
      sharedDriver = createDriver(sharedContext)
      sharedDriver.catch(() => { sharedDriver = null }) // a failed warm-up must not poison the next attempt
    }
  } catch { /* warm-up is optional */ }
}

/**
 * Audio-driven visemes for an <audio> element (ordinary TTS playback).
 *
 * Energy first: as soon as the shared AudioContext is running, the element is routed through an
 * AnalyserNode and the jaw follows its real loudness (silence below SPEECH_ENERGY_FLOOR stays
 * closed). HeadAudio's model can take seconds to load on a slow connection; until it does, the old
 * fallback was a text-character timeline that drifted from the audio and left whole seconds of loud
 * speech with a closed mouth. When HeadAudio finishes loading, the same source is connected to it and
 * its visemes take over. If no AnalyserNode is available, routing waits for HeadAudio as before.
 * Routing only ever happens while the context is running, so the reply can never be silenced.
 * Resolves to null when unavailable (callers then use the text timeline).
 */
export async function createMediaElementDriver(mediaElement, { createContext = null, createDriver = createHeadAudioDriver } = {}) {
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext
  if (!mediaElement || (!createContext && !Ctor)) return null
  // A cross-origin element without CORS would be silenced once routed through Web Audio.
  const src = String(mediaElement.currentSrc || mediaElement.src || '')
  if (src && !/^(blob:|data:)/.test(src) && !src.startsWith(globalThis.location?.origin || '\u0000')) return null
  if (!sharedContext || sharedContext.state === 'closed') { sharedContext = createContext ? createContext() : new Ctor(); sharedDriver = null }
  const context = sharedContext
  await context.resume()
  if (context.state !== 'running') return null
  if (!sharedDriver) sharedDriver = createDriver(context)
  const pending = sharedDriver
  // Handle a failed load right away: anything below may throw before we get to await or chain on
  // `pending`, and an unobserved rejection would surface as an unhandled error. A failed load is
  // forgotten so the next reply retries HeadAudio instead of reusing the rejection.
  pending.catch(() => { if (sharedDriver === pending) sharedDriver = null })

  let analyser = null
  let samples = null
  if (typeof context.createAnalyser === 'function') {
    analyser = context.createAnalyser()
    analyser.fftSize = 1024
    samples = new Float32Array(1024)
  }

  let driver = null
  if (!analyser) {
    // No loudness source: keep the element on its normal output unless HeadAudio actually loads.
    try { driver = await pending } catch { return null }
  }

  const source = context.createMediaElementSource(mediaElement)
  source.connect(context.destination)
  if (analyser) source.connect(analyser)
  let disposed = false
  if (driver) {
    source.connect(driver.node)
  } else {
    pending.then((loaded) => {
      if (disposed) return
      source.connect(loaded.node)
      driver = loaded
    }, () => { /* energy-only for this reply; the reset happens in the catch above */ })
  }

  const energyNow = () => {
    if (!analyser) return 0
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
    return Math.sqrt(sum / samples.length)
  }
  let heardSpeech = false
  return {
    tick: (dtMs) => {
      const energy = energyNow()
      const frame = driver ? driver.tick(dtMs, energy) : visemeValuesToFrame({}, energy)
      // The shared classifier may still be easing out the previous reply. Keep it
      // ticking, but wait for this element's own signal before showing its shapes.
      if (analyser && !heardSpeech) {
        if (energy < SPEECH_ENERGY_FLOOR) return { ...NEUTRAL_ANIMATION_FRAME }
        heardSpeech = true
      }
      return frame
    },
    reset: () => {
      heardSpeech = false
      driver?.reset()
    },
    dispose: () => {
      disposed = true
      try { if (driver) source.disconnect(driver.node) } catch { /* gone */ }
      try { if (analyser) source.disconnect(analyser) } catch { /* gone */ }
    },
  }
}

/** Test hook: forget the shared AudioContext and driver. */
export function resetMediaElementDriverForTests() { sharedContext = null; sharedDriver = null }
