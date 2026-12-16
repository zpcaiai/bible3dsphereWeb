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

/**
 * Write HeadAudio's raw viseme values into TalkingHead's morph table. Missing visemes are released to 0
 * so a stale mouth shape never sticks. Returns the strongest viseme weight written.
 */
export function applyVisemes(mtAvatar, visemes, { gain = 1 } = {}) {
  let peak = 0
  for (const key of REQUIRED_VISEMES) {
    const target = mtAvatar?.[key]
    if (!target) continue
    const value = Math.max(0, Math.min(1, (Number(visemes?.[key]) || 0) * gain))
    target.newvalue = value
    target.needsUpdate = true
    peak = Math.max(peak, value)
  }
  return peak
}
