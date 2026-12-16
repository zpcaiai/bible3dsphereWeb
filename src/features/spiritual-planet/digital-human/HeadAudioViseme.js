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

/**
 * Pure mapping from HeadAudio blend-shape values ({ viseme_aa: 0..PEAK, ... }) to a portrait frame.
 * The strongest viseme wins; its value scales the jaw so soft speech opens less.
 */
export function visemeValuesToFrame(values) {
  let best = null
  let bestValue = 0
  for (const key of Object.keys(VISEME_FOLD)) {
    const value = Number(values?.[key]) || 0
    if (value > bestValue) { best = key; bestValue = value }
  }
  if (!best || bestValue < MIN_ACTIVE) return { ...NEUTRAL_ANIMATION_FRAME }
  const [viseme, jaw, round, press] = VISEME_FOLD[best]
  const level = Math.min(1, bestValue / PEAK)
  return {
    ...NEUTRAL_ANIMATION_FRAME,
    viseme,
    jawOpen: Number((jaw * level).toFixed(3)),
    lipRound: Number((round * level).toFixed(3)),
    lipPress: Number((press * level).toFixed(3)),
    speaking: true,
  }
}

const BASE = '/vendor/headaudio/'

/**
 * Loads the HeadAudio worklet into an existing AudioContext. Resolves to
 * { node, tick(dtMs) -> frame, reset(), dispose() }. Rejects when the worklet cannot load,
 * so callers can fall back to RMS mouth movement.
 */
export async function createHeadAudioDriver(context, { base = BASE, importModule = (url) => import(/* @vite-ignore */ url) } = {}) {
  const { HeadAudio } = await importModule(`${base}headaudio.min.mjs`)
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
    tick(dtMs) {
      node.update(dtMs)
      return visemeValuesToFrame(values)
    },
    reset() { for (const key of Object.keys(values)) values[key] = 0; node.resetAll() },
    dispose() { try { node.disconnect() } catch { /* already disconnected */ } },
  }
}
