import { expect, it } from 'vitest'
import { REPLY_EMOTIONS, classifyReplyEmotion, emotionPose, replyEmotionFor } from '../digital-human/ReplyEmotion'

it('classifies English and Chinese replies into presentation cues only', () => {
  expect(classifyReplyEmotion('Hello! I am so glad you came.')).toBe(REPLY_EMOTIONS.WARM)
  expect(classifyReplyEmotion('I am sorry to hear that. It sounds painful.')).toBe(REPLY_EMOTIONS.CONCERNED)
  expect(classifyReplyEmotion('Wow, that is unexpected!')).toBe(REPLY_EMOTIONS.SURPRISED)
  expect(classifyReplyEmotion('Maybe it depends on the context.')).toBe(REPLY_EMOTIONS.THOUGHTFUL)
  expect(classifyReplyEmotion('你好，很高兴见到你。')).toBe(REPLY_EMOTIONS.WARM)
  expect(classifyReplyEmotion('我很抱歉，听起来你很辛苦。')).toBe(REPLY_EMOTIONS.CONCERNED)
  expect(classifyReplyEmotion('真的吗？没想到！')).toBe(REPLY_EMOTIONS.SURPRISED)
  expect(classifyReplyEmotion('也许我们可以再想想。')).toBe(REPLY_EMOTIONS.THOUGHTFUL)
})

it('lets concern outrank a greeting in the same reply and defaults to none', () => {
  expect(classifyReplyEmotion('Hello, I am sorry to hear you are lonely.')).toBe(REPLY_EMOTIONS.CONCERNED)
  expect(classifyReplyEmotion('Photosynthesis converts light into sugar.')).toBe(REPLY_EMOTIONS.NONE)
  for (const empty of ['', '   ', null, undefined]) expect(classifyReplyEmotion(empty)).toBe(REPLY_EMOTIONS.NONE)
})

it('keeps every pose within small bounds and neutral for unknown cues', () => {
  for (const emotion of Object.values(REPLY_EMOTIONS)) {
    const pose = emotionPose(emotion)
    expect(pose.browLift).toBeGreaterThanOrEqual(0)
    expect(pose.browLift).toBeLessThanOrEqual(0.3)
    expect(pose.headTilt).toBeLessThanOrEqual(0.5)
    expect(pose.nodGain).toBeGreaterThan(0.5)
  }
  expect(emotionPose('bogus')).toEqual({ browLift: 0, headTilt: 0, nodGain: 1 })
})

it('keeps replies that need independent review neutral, whatever the words say', () => {
  expect(replyEmotionFor('I am so glad you came.')).toBe(REPLY_EMOTIONS.WARM)
  expect(replyEmotionFor('I am so glad you came.', { requiresReview: false })).toBe(REPLY_EMOTIONS.WARM)
  expect(replyEmotionFor('I am so glad you came.', { requiresReview: true })).toBe(REPLY_EMOTIONS.NONE)
  expect(replyEmotionFor('我很抱歉，你很辛苦。', { requiresReview: true })).toBe(REPLY_EMOTIONS.NONE)
})
