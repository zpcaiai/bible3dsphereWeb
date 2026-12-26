import { REPLY_EMOTIONS } from './ReplyEmotion'
import { REQUIRED_VISEMES } from './ExpressiveAvatarManifest'

// Reply-emotion cue -> motion-engine face (held mood) and body (head / hand) gestures.
// Names come from motion-engine's catalogs (facs.json, gestures.json).
export const EMOTION_CUES = Object.freeze({
  [REPLY_EMOTIONS.WARM]: { face: 'happy', head: 'nod' },
  [REPLY_EMOTIONS.CONCERNED]: { face: 'sad', head: 'nod_small' },
  [REPLY_EMOTIONS.SURPRISED]: { face: 'surprise', head: 'tilt' },
  [REPLY_EMOTIONS.THOUGHTFUL]: { face: 'pensive', hand: 'think' },
  [REPLY_EMOTIONS.NONE]: { face: 'neutral' },
})

/** Actions to run when the cue changes; nothing when unchanged. Reduced motion keeps the face only. */
export function planEmotionCue(previous, next, { reducedMotion = false } = {}) {
  const cue = EMOTION_CUES[next] || EMOTION_CUES[REPLY_EMOTIONS.NONE]
  if (previous === next || (!previous && next === REPLY_EMOTIONS.NONE)) return []
  const actions = [{ channel: 'face', name: cue.face }]
  if (!reducedMotion && cue.head) actions.push({ channel: 'body', name: cue.head })
  if (!reducedMotion && cue.hand) actions.push({ channel: 'body', name: cue.hand })
  return actions
}

const SHAPE_TO_VISEME = Object.freeze({
  OPEN: 'viseme_aa', ROUNDED: 'viseme_O', BILABIAL: 'viseme_PP', DENTAL: 'viseme_E',
})

/** True when a raw Oculus viseme map carries at least one positive weight. */
export function hasActiveViseme(visemes) {
  if (!visemes || typeof visemes !== 'object') return false
  return REQUIRED_VISEMES.some((key) => (Number(visemes[key]) || 0) > 0)
}

/**
 * Oculus viseme weights for a frame that has none (before HeadAudio is ready, or when it failed and the
 * text-timeline / RMS mouth drives the avatar). Maps the folded portrait shape to the nearest viseme so a
 * full rig still moves its mouth whenever the frame says speech is happening. Silence stays at rest.
 */
export function visemesFromFrame(frame) {
  const key = SHAPE_TO_VISEME[frame?.viseme]
  if (!key || !frame.speaking) return undefined
  const weight = frame.viseme === 'BILABIAL' ? Number(frame.lipPress) || 0.9 : Math.max(Number(frame.jawOpen) || 0, 0.25)
  return { [key]: Math.min(1, weight) }
}

/**
 * Write HeadAudio's raw viseme values into TalkingHead's morph table. Missing visemes are released to 0
 * so a stale mouth shape never sticks. Returns the strongest viseme weight written.
 */
export function applyVisemes(mtAvatar, visemes, { gain = 1, jaw = 0 } = {}) {
  let peak = 0
  for (const key of REQUIRED_VISEMES) {
    const target = mtAvatar?.[key]
    if (!target) continue
    const value = Math.max(0, Math.min(1, (Number(visemes?.[key]) || 0) * gain))
    target.newvalue = value
    target.needsUpdate = true
    peak = Math.max(peak, value)
  }
  // The jaw follows loudness so the mouth opens on any audible speech, whatever the classifier decided.
  const jawTarget = mtAvatar?.jawOpen
  if (jawTarget) {
    const value = Math.max(0, Math.min(0.7, (Number(jaw) || 0) * 0.6))
    jawTarget.newvalue = value
    jawTarget.needsUpdate = true
    peak = Math.max(peak, value)
  }
  return peak
}
