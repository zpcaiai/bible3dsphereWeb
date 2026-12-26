import { expect, it } from 'vitest'
import { EMOTION_CUES, applyVisemes, hasActiveViseme, planEmotionCue, visemesFromFrame } from '../digital-human/expressiveAvatarDriver'
import { REPLY_EMOTIONS } from '../digital-human/ReplyEmotion'
import { REQUIRED_VISEMES } from '../digital-human/ExpressiveAvatarManifest'
import faceCatalog from '../../../vendor/motion-engine/facs.json'
import gestures from '../../../vendor/motion-engine/gestures.json'

it('only references faces and gestures that motion-engine actually ships', () => {
  const faces = Object.keys(faceCatalog.expressions)
  const body = [...Object.keys(gestures.head), ...Object.keys(gestures.hands)]
  for (const cue of Object.values(EMOTION_CUES)) {
    expect(faces).toContain(cue.face)
    if (cue.head) expect(body).toContain(cue.head)
    if (cue.hand) expect(body).toContain(cue.hand)
  }
  for (const emotion of Object.values(REPLY_EMOTIONS)) expect(EMOTION_CUES[emotion]).toBeTruthy()
})

it('plans cue changes once and keeps reduced motion to the face', () => {
  expect(planEmotionCue('NONE', 'NONE')).toEqual([])
  expect(planEmotionCue(undefined, 'NONE')).toEqual([])
  expect(planEmotionCue('WARM', 'WARM')).toEqual([])
  expect(planEmotionCue('NONE', 'WARM')).toEqual([{ channel: 'face', name: 'happy' }, { channel: 'body', name: 'nod' }])
  expect(planEmotionCue('WARM', 'NONE')).toEqual([{ channel: 'face', name: 'neutral' }])
  expect(planEmotionCue('NONE', 'THOUGHTFUL')).toEqual([{ channel: 'face', name: 'pensive' }, { channel: 'body', name: 'think' }])
  expect(planEmotionCue('NONE', 'SURPRISED', { reducedMotion: true })).toEqual([{ channel: 'face', name: 'surprise' }])
  expect(planEmotionCue('NONE', 'bogus')).toEqual([{ channel: 'face', name: 'neutral' }])
})

it('writes raw visemes into the morph table, releases the rest and clamps', () => {
  const mt = Object.fromEntries(REQUIRED_VISEMES.map((key) => [key, { newvalue: 0.9, needsUpdate: false }]))
  const peak = applyVisemes(mt, { viseme_aa: 0.5, viseme_O: 3, viseme_PP: -1, viseme_sil: 1 })
  expect(peak).toBe(1)
  expect(mt.viseme_aa).toMatchObject({ newvalue: 0.5, needsUpdate: true })
  expect(mt.viseme_O.newvalue).toBe(1)
  expect(mt.viseme_PP.newvalue).toBe(0)
  expect(mt.viseme_E.newvalue).toBe(0) // released, not stuck at 0.9
  expect(applyVisemes(mt, undefined)).toBe(0)
  expect(applyVisemes(mt, { viseme_aa: 0.4 }, { gain: 0.5 })).toBeCloseTo(0.2)
  expect(applyVisemes(null, { viseme_aa: 1 })).toBe(0) // no model loaded yet
  expect(applyVisemes({ viseme_aa: undefined }, { viseme_aa: 1 })).toBe(0) // unknown morph is skipped
})

it('derives viseme weights from a folded frame so the mouth moves before HeadAudio is ready', () => {
  expect(visemesFromFrame({ viseme: 'OPEN', speaking: true, jawOpen: 0.8 })).toEqual({ viseme_aa: 0.8 })
  expect(visemesFromFrame({ viseme: 'ROUNDED', speaking: true, jawOpen: 0.4 })).toEqual({ viseme_O: 0.4 })
  expect(visemesFromFrame({ viseme: 'DENTAL', speaking: true, jawOpen: 0.05 })).toEqual({ viseme_E: 0.25 }) // floor
  expect(visemesFromFrame({ viseme: 'BILABIAL', speaking: true, lipPress: 0.92 })).toEqual({ viseme_PP: 0.92 })
  expect(visemesFromFrame({ viseme: 'OPEN', speaking: false, jawOpen: 0.8 })).toBeUndefined() // silence stays at rest
  expect(visemesFromFrame({ viseme: 'REST', speaking: true })).toBeUndefined()
  expect(visemesFromFrame(null)).toBeUndefined()
})

it('detects whether a raw viseme map carries any positive weight', () => {
  expect(hasActiveViseme(null)).toBe(false)
  expect(hasActiveViseme({})).toBe(false)
  expect(hasActiveViseme({ viseme_aa: 0, viseme_O: 0 })).toBe(false)
  expect(hasActiveViseme({ viseme_aa: 0.05 })).toBe(true)
  expect(hasActiveViseme({ viseme_sil: 1 })).toBe(false)
})

it('opens the jaw with loudness independently of the classifier, capped and released at rest', () => {
  const mt = { jawOpen: { newvalue: 0, needsUpdate: false }, viseme_aa: { newvalue: 0, needsUpdate: false } }
  expect(applyVisemes(mt, undefined, { jaw: 1 })).toBeCloseTo(0.6)
  expect(mt.jawOpen).toMatchObject({ newvalue: 0.6, needsUpdate: true })
  applyVisemes(mt, undefined, { jaw: 5 })
  expect(mt.jawOpen.newvalue).toBe(0.7) // cap
  applyVisemes(mt, undefined, { jaw: 0 })
  expect(mt.jawOpen.newvalue).toBe(0) // released
  applyVisemes(mt, undefined, {})
  expect(mt.jawOpen.newvalue).toBe(0)
  expect(applyVisemes({ viseme_aa: { newvalue: 0 } }, { viseme_aa: 0.3 }, { jaw: 1 })).toBe(0.3) // no jawOpen morph: viseme only
})
