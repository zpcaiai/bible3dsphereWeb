// Presentation-only cue for the portrait. It reads the text of the reply that is already
// being spoken and picks a small body-language emphasis. It never stores, scores or sends
// the text, and it makes no claim about the speaker's or listener's inner state.
export const REPLY_EMOTIONS = Object.freeze({
  NONE: 'NONE',
  WARM: 'WARM',
  CONCERNED: 'CONCERNED',
  SURPRISED: 'SURPRISED',
  THOUGHTFUL: 'THOUGHTFUL',
})

// Order matters: comfort and concern outrank a greeting that happens to share a sentence.
const RULES = [
  [REPLY_EMOTIONS.CONCERNED, /(sorry to hear|so sad|painful|hurt|grief|anxious|afraid|struggl|lonely|weary|tired|难过|伤心|痛苦|焦虑|害怕|孤单|疲惫|辛苦|心疼|抱歉)/i],
  [REPLY_EMOTIONS.SURPRISED, /(wow|amazing|incredible|unexpected|surpris|真的吗|没想到|太棒了|惊讶|意外|竟然)/i],
  [REPLY_EMOTIONS.THOUGHTFUL, /(let me think|perhaps|maybe|it depends|consider|reflect|也许|或许|让我想想|取决于|思考|反思)/i],
  [REPLY_EMOTIONS.WARM, /(glad|happy|welcome|hello|hi there|thank|together|blessed|grace|喜乐|欢迎|你好|很高兴|谢谢|感谢|一起|平安|恩典|祝福)/i],
]

/** @returns {keyof typeof REPLY_EMOTIONS} */
export function classifyReplyEmotion(text) {
  const sample = String(text ?? '').slice(0, 400)
  if (!sample.trim()) return REPLY_EMOTIONS.NONE
  for (const [emotion, pattern] of RULES) if (pattern.test(sample)) return emotion
  return REPLY_EMOTIONS.NONE
}

/**
 * Cue for a reply that is about to be spoken. A reply that needs independent review (non-draft state,
 * sensitive/safety content) is never animated expressively: it stays neutral.
 */
export function replyEmotionFor(text, { requiresReview = false } = {}) {
  return requiresReview ? REPLY_EMOTIONS.NONE : classifyReplyEmotion(text)
}

/** Extra pose weights layered on the rig; amounts stay small so the mouth stays dominant. */
export function emotionPose(emotion) {
  switch (emotion) {
    case REPLY_EMOTIONS.WARM: return { browLift: 0.06, headTilt: 0.18, nodGain: 1.15 }
    case REPLY_EMOTIONS.CONCERNED: return { browLift: 0.16, headTilt: 0.34, nodGain: 0.8 }
    case REPLY_EMOTIONS.SURPRISED: return { browLift: 0.3, headTilt: 0, nodGain: 1 }
    case REPLY_EMOTIONS.THOUGHTFUL: return { browLift: 0.1, headTilt: 0.42, nodGain: 0.7 }
    default: return { browLift: 0, headTilt: 0, nodGain: 1 }
  }
}
