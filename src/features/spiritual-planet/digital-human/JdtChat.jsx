import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { API_BASE, authFetchInit, bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { useLang } from '../../../i18n/LanguageContext'
import { stopAllAudio } from '../../../useGlobalAudio'
import { pickVoiceFor } from '../../../voice'
import { createMediaElementDriver, warmHeadAudio } from './HeadAudioViseme'
import { replyEmotionFor } from './ReplyEmotion'
import { EXPRESSIVE_AVATAR_MANIFEST_PATH } from './ExpressiveAvatarManifest'
import { JdtVoiceSession, rms, SpeechActivity } from './JdtVoiceSession'
import { classifyCueViseme } from './JdtAvatarGeometry'
import JdtCapabilitiesPanel from './JdtCapabilitiesPanel'
import { JDT_PORTRAIT_URL } from './jdtPortrait'
import { DEFAULT_TALKING_VIDEO_ENDPOINT } from './JdtTalkingVideo'
import { useJdtTalkingVideo } from './useJdtTalkingVideo'
import { NEUTRAL_ANIMATION_FRAME, VISEME_SHAPES, createPreviewAnimationLoop } from './LocalPortraitVisemeAdapter'
import './jdt.css'

const JdtAvatarStage = lazy(() => import('./JdtAvatarStage'))
const ExpressiveAvatarStage = lazy(() => import('./ExpressiveAvatarStage'))
// React caches a failed import for this page. Stop uploads for all current and
// future conversations until reload, even if the initiating turn was skipped.
const playerLoadFailure = new AbortController()
const JdtTalkingVideoPlayer = lazy(() => import('./JdtTalkingVideoPlayer').catch(() => {
  playerLoadFailure.abort()
  return { default: function UnavailablePlayer({ fallback }) { return fallback } }
}))
const JdtRealtimeInput = lazy(() => import('./JdtRealtimeInput'))
const PORTRAIT_LOOP_URL = '/assets/digital-human/xiaodi/linger-preview-loop.webp'
const DRAFT_LIMIT = 4000
const HOLD_CANCEL_UPWARD_PX = 56
const BUBBLE_STARTUP_TIMEOUT_MS = 15000
const INPUT_RELEASE_TIMEOUT_MS = 8000
const BUBBLE_COMPLETION_SLACK_MS = 30000
const BUBBLE_MAX_COMPLETION_MS = 210000
const BUBBLE_SYNTH_KEEPALIVE_MS = 10000
const SAFE_EXTERNAL_URL = new RegExp('^ht' + 'tps://[^\\s]+$', 'i')
// Replies matching this are not read aloud until independently reviewed. Faith/theology vocabulary is
// deliberately NOT here (owner decision, 2026-12-17: it is the product's ordinary subject; such replies stay
// visibly labelled as unreviewed AI drafts). Safety categories remain: self-harm, sexual content, dangerous
// items, minors, and medical/legal/financial advice. Backend flags (non-draft state, review required) still block too.
const SENSITIVE_SPEECH_RE = new RegExp(
  '儿童|未成年|青春期|孩子|性教育|医疗|用药|疾病|法律|投资|理财|'
  + '色情|露骨|性角色扮演|裸照|做爱|炸弹|毒药|自杀|轻生|自残|'
  + '\\b(child\\w*|minor\\w*|teen\\w*|medical|legal|invest\\w*|sex\\w*|porn\\w*|nudes?|erotic|suicid\\w*)\\b',
  'i',
)
const PORTRAIT_WAVE_WEIGHTS = [0.34, 0.56, 0.8, 0.96, 1, 0.92, 0.75, 0.52, 0.32]

const COPY = {
  zh: {
    name: '灵儿', title: '和灵儿聊聊', tagline: '一个话题，开启新的想法。', badge: 'AI 数字人',
    intro: '生活、学习、工作、科技、创作或信仰，都可以从这里聊起。',
    disclosure: '灵儿是 AI，回答可能出错；不能替代真人关系、牧养或专业帮助。信仰与敏感内容均为未经人工审核的草稿。',
    privacy: '对话仅保留在当前页面；最近最多 16 条消息会发送给 AI 服务处理。请勿输入密码、身份信息或私密叙述。清空或离开后不保留聊天记录。',
    guestPrivacy: '访客对话仅保留在当前页面。最近最多 7 条消息会发送给 AI 服务处理。请勿输入密码、身份信息或私密内容。',
    consent: '我同意将本次对话发送给 AI 服务，并知晓上述边界。',
    login: '请先登录，再与灵儿对话。', loading: '正在连接', idle: '文字对话', thinking: '灵儿正在思考…',
    unavailable: '灵儿的 AI 服务尚未配置，请稍后再试。', metaError: '暂时无法读取 AI 服务状态。',
    reload: '重新连接', placeholder: '有什么想和灵儿聊的？', input: '发给灵儿的消息',
    send: '发送', clear: '清空会话', retry: '重试这条消息', editFailed: '取回修改', failed: '未完成',
    stop: '停止回答', stopped: '已停止本次回答。',
    timeout: '请求超时，上次是否完成未确认。你可以主动重试。', error: '灵儿暂时无法回应，请稍后重试。',
    invalid: '未收到有效的灵儿回答，请稍后重试。', draft: 'AI 草稿 · 待核实',
    safety: '打开安全帮助', history: '与灵儿的对话', you: '你', help: 'Enter 发送 · Shift + Enter 换行',
    greeting: '你好，我是灵儿。今天想聊些什么？',
    suggestions: ['帮我安排一周学习计划', '和我聊聊最近的压力', '解释一个有趣的科技概念', '一起讨论一个信仰问题'],
  },
  en: {
    name: 'Ling’er', title: 'Talk with Ling’er', tagline: 'One conversation. A new perspective.', badge: 'AI digital human',
    intro: 'Talk about life, learning, work, technology, creativity or faith.',
    disclosure: 'Ling’er is AI and can be wrong. It cannot replace real relationships, pastoral care or professional help. Faith and sensitive content remain drafts without human approval.',
    privacy: 'Chat stays on this page only. Up to 16 recent messages are sent to the AI service. Avoid passwords, identifying details and private narratives. Clearing or leaving removes this page’s chat.',
    guestPrivacy: 'Guest chat stays on this page. Up to seven recent messages are sent to the AI service. Avoid passwords, identifying details and private information.',
    consent: 'I agree to send this conversation to the AI service and understand these boundaries.',
    login: 'Please sign in to talk with Ling’er.', loading: 'Connecting', idle: 'Text conversation', thinking: 'Ling’er is thinking…',
    unavailable: 'Ling’er’s AI service is not configured yet. Please try again later.', metaError: 'Unable to check the AI service.',
    reload: 'Reconnect', placeholder: 'What would you like to talk about?', input: 'Message to Ling’er',
    send: 'Send', clear: 'Clear conversation', retry: 'Retry this message', editFailed: 'Edit in composer', failed: 'Unfinished',
    stop: 'Stop response', stopped: 'Response stopped.',
    timeout: 'Request timed out; completion is unconfirmed. You can retry explicitly.', error: 'Ling’er could not respond. Please try again.',
    invalid: 'No valid Ling’er reply was received. Please try again.', draft: 'AI draft · verify before use',
    safety: 'Open safety support', history: 'Conversation with Ling’er', you: 'You', help: 'Enter to send · Shift + Enter for a new line',
    greeting: 'Hi, I’m Ling’er. What’s on your mind today?',
    suggestions: ['Help me plan a week of learning', 'Let’s talk about everyday stress', 'Explain an interesting technology concept', 'Let’s discuss a question about faith'],
  },
}

function isReducedMotionPreferred() {
  return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
}

function requiresIndependentSpeechReview(message) {
  if (!message || message.role !== 'assistant') return false
  if (message.state && message.state !== 'DRAFT') return true
  if (message.speechCandidate?.reviewState === 'INDEPENDENT_REVIEW_REQUIRED') return true
  if (message.speechCandidate?.available) return false
  return SENSITIVE_SPEECH_RE.test(String(message.content || ''))
}

function detectSpeechLocale(text, uiLang) {
  const raw = String(text || '')
  const cjk = (raw.match(/[\u4e00-\u9fff]/g) || []).length
  const total = raw.replace(/\s+/g, '').length || 1
  if (cjk > 0 && cjk / total >= 0.15) {
    return { langCode: 'zh-CN', voiceName: 'zh-CN-XiaoxiaoNeural' }
  }
  if (uiLang === 'en' || cjk === 0) {
    return { langCode: 'en-US', voiceName: 'en-US-AriaNeural' }
  }
  return { langCode: 'zh-CN', voiceName: 'zh-CN-XiaoxiaoNeural' }
}

async function toPlayableAudioSource(blob) {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    let created = ''
    try {
      created = URL.createObjectURL(blob)
    } catch (caught) {
      created = caught ? '' : ''
    }
    if (created) return { url: created, revoke: true }
  }
  const buffer = typeof blob.arrayBuffer === 'function'
    ? await blob.arrayBuffer()
    : await new Response(blob).arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  const encoded = typeof globalThis.btoa === 'function' ? globalThis.btoa(binary) : ''
  return { url: `data:${blob.type || 'audio/mpeg'};base64,${encoded}`, revoke: false }
}

function releaseBubbleAudio(session) {
  const { audio, objectUrl, revoke } = session
  session.audio = null
  session.objectUrl = ''
  session.revoke = false
  if (audio) {
    audio.onended = null
    audio.onerror = null
    audio.pause?.()
    if (typeof audio.removeAttribute === 'function') {
      audio.removeAttribute('src')
      audio.load?.()
    } else {
      audio.src = ''
    }
  }
  if (revoke && objectUrl) URL.revokeObjectURL?.(objectUrl)
}

function cleanupBubbleSession(active, { cancelSynth = true } = {}) {
  if (!active) return
  active.stopDuplexWatch?.()
  clearTimeout(active.startupTimer)
  clearTimeout(active.synthStartupTimer)
  clearTimeout(active.completionTimer)
  clearInterval(active.keepaliveTimer)
  active.controller?.abort()
  releaseBubbleAudio(active)
  active.loop?.stop()
  if (cancelSynth && active.utteranceActive) {
    globalThis.speechSynthesis?.cancel?.()
  }
}

function bubbleCompletionTimeoutMs(spokenText, mediaDurationSeconds) {
  if (Number.isFinite(mediaDurationSeconds) && mediaDurationSeconds > 0) {
    return Math.min(BUBBLE_MAX_COMPLETION_MS, Math.ceil(mediaDurationSeconds * 1000) + BUBBLE_COMPLETION_SLACK_MS)
  }
  return Math.min(180000, Math.max(BUBBLE_COMPLETION_SLACK_MS, spokenText.length * 450 + 25000))
}

function renderPortraitMouth(viseme, jawOpen, lipRound, lipPress, speaking, mood) {
  const activeOpacity = speaking ? Math.min(0.76, 0.28 + jawOpen * 0.45 + lipPress * 0.2) : 0.16
  if (viseme === VISEME_SHAPES.BILABIAL) {
    const halfWidth = Number((8.6 - lipPress * 1.8).toFixed(2))
    return <g data-viseme-shape="BILABIAL" opacity={activeOpacity}>
      <line x1={128 - halfWidth} y1="154" x2={128 + halfWidth} y2="154" stroke="rgba(52, 24, 34, 0.78)" strokeWidth="2.3" strokeLinecap="round" />
    </g>
  }
  if (viseme === VISEME_SHAPES.ROUNDED) {
    const rx = Number((4.1 + (1 - lipRound) * 2.3).toFixed(2))
    const ry = Number((2.8 + jawOpen * 4.4).toFixed(2))
    return <g data-viseme-shape="ROUNDED" opacity={activeOpacity}>
      <ellipse cx="128" cy="154.2" rx={rx} ry={ry} fill="rgba(36, 16, 25, 0.66)" stroke="rgba(245, 214, 190, 0.44)" strokeWidth="1.25" />
    </g>
  }
  if (viseme === VISEME_SHAPES.OPEN) {
    const ry = Number(Math.max(3, 2.2 + jawOpen * 5.6).toFixed(2))
    return <g data-viseme-shape="OPEN" opacity={activeOpacity}>
      <ellipse cx="128" cy="154.8" rx="8.5" ry={ry} fill="rgba(34, 14, 22, 0.7)" stroke="rgba(245, 214, 190, 0.46)" strokeWidth="1.25" />
      <path d="M 122.5 152.2 Q 128 153.1 133.5 152.2" fill="none" stroke="rgba(255, 248, 240, 0.42)" strokeWidth="1.1" strokeLinecap="round" />
    </g>
  }
  if (viseme === VISEME_SHAPES.DENTAL) {
    const ry = Number(Math.max(1.9, 1.5 + jawOpen * 3.2).toFixed(2))
    return <g data-viseme-shape="DENTAL" opacity={activeOpacity}>
      <rect x="119.5" y={154 - ry} width="17" height={ry * 2} rx={ry} fill="rgba(36, 16, 25, 0.6)" stroke="rgba(245, 214, 190, 0.4)" strokeWidth="1.15" />
    </g>
  }
  const smileCurve = mood === 'LISTENING' ? 156.2 : 155.4
  return <g data-viseme-shape="REST" opacity={speaking ? 0.28 : 0.15}>
    <path d={`M 120 154 Q 128 ${smileCurve} 136 154`} fill="none" stroke="rgba(68, 38, 48, 0.62)" strokeWidth="1.5" strokeLinecap="round" />
  </g>
}

function JdtAvatar({ busy, frame = NEUTRAL_ANIMATION_FRAME, mood = 'IDLE', lang = 'zh', animated = false }) {
  const english = lang === 'en'
  const [imageFailed, setImageFailed] = useState(false)
  const [animationFailed, setAnimationFailed] = useState(false)
  const safe = frame || NEUTRAL_ANIMATION_FRAME
  const speaking = Boolean(safe.speaking)
  const viseme = safe.viseme || VISEME_SHAPES.REST
  const jawOpen = Number(safe.jawOpen || 0)
  const lipRound = Number(safe.lipRound || 0)
  const lipPress = Number(safe.lipPress || 0)
  const blink = Math.max(0, Math.min(1, Number(safe.blink || 0)))
  const gazeX = Number(safe.gazeX || 0)
  const gazeY = Number(safe.gazeY || 0)
  const reduced = isReducedMotionPreferred()
  const showLoop = animated && !animationFailed && !reduced && !speaking && mood !== 'SPEAKING'
  const activeMood = speaking ? 'SPEAKING' : (busy ? 'THINKING' : mood)

  const pitchDeg = reduced
    ? 0
    : Number((speaking ? jawOpen * 5.2 - gazeY * 3.2 : (activeMood === 'LISTENING' ? 2.6 : (activeMood === 'THINKING' ? -2.4 : 0))).toFixed(2))
  const yawDeg = reduced
    ? 0
    : Number((speaking ? gazeX * 6.5 : (activeMood === 'THINKING' ? 3.5 : 0)).toFixed(2))
  const rollDeg = reduced
    ? 0
    : Number((speaking ? gazeX * 2.1 : (activeMood === 'THINKING' ? 2.2 : 0)).toFixed(2))
  const nodY = reduced ? 0 : Number((speaking ? jawOpen * 2.2 + gazeY * 1.1 : 0).toFixed(2))
  const scale = reduced ? 1 : Number((speaking ? 1 + jawOpen * 0.014 : 1).toFixed(4))

  const browLiftLeft = speaking
    ? jawOpen * 2.6 + (viseme === VISEME_SHAPES.OPEN ? 0.9 : 0.3)
    : (activeMood === 'LISTENING' ? 1.8 : (activeMood === 'THINKING' ? 2.1 : 0))
  const browLiftRight = speaking
    ? jawOpen * 2.5 + (viseme === VISEME_SHAPES.ROUNDED ? 0.9 : 0.3)
    : (activeMood === 'LISTENING' ? 1.8 : (activeMood === 'THINKING' ? 0.4 : 0))

  const energy = speaking
    ? Math.max(0.18, Math.min(1, jawOpen * 0.85 + lipRound * 0.25 + (1 - lipPress * 0.35) * 0.14))
    : (activeMood === 'LISTENING' ? 0.24 : 0.06)

  const cardStyle = reduced
    ? { position: 'relative', borderRadius: 16, overflow: 'hidden' }
    : {
        position: 'relative',
        borderRadius: 16,
        overflow: 'hidden',
        transform: `perspective(720px) rotateX(${-pitchDeg}deg) rotateY(${yawDeg}deg) rotateZ(${rollDeg}deg) translate3d(0, ${nodY}px, 0) scale(${scale})`,
        transition: speaking ? 'transform 75ms ease-out' : 'transform 320ms ease-out',
        transformStyle: 'preserve-3d',
      }

  const portraitImage = <img src={JDT_PORTRAIT_URL} alt={english ? 'Ling’er avatar' : '灵儿头像'}
    width={96} height={96} decoding="async" style={{ display: 'block', width: '100%', height: 'auto' }}
    onError={() => {
      if (showLoop) setAnimationFailed(true)
      else setImageFailed(true)
    }} />
  return <div
    className={`jdt-avatar ${busy ? 'is-thinking' : ''} ${speaking ? 'is-speaking' : ''} ${activeMood === 'LISTENING' ? 'is-listening' : ''}`}
    data-visual-source="linger"
    data-persona="jdt"
    data-speaking={speaking ? 'true' : 'false'}
    data-viseme={viseme}
    data-mood={activeMood}
    data-eye-blinking={blink > 0.45 ? 'true' : 'false'}
    style={{ position: 'relative' }}
  >
    <div className="jdt-avatar-3d-card" style={cardStyle}>
      {imageFailed ? (
        <div style={{ width: '100%', aspectRatio: '1', display: 'grid', alignContent: 'center', justifyItems: 'center', gap: 10 }}>
          <span role="img" aria-label={english ? 'Ling’er avatar unavailable' : '灵儿头像暂不可用'}>✦</span>
          <button type="button" className="jdt-quiet" onClick={() => setImageFailed(false)}>{english ? 'Retry avatar' : '重试头像'}</button>
        </div>
      ) : showLoop ? (
        <picture>
          <source srcSet={PORTRAIT_LOOP_URL} type="image/webp" media="(prefers-reduced-motion: no-preference)" />
          {portraitImage}
        </picture>
      ) : portraitImage}
      {!imageFailed && !showLoop && (
      <svg viewBox="0 0 256 256" focusable="false" aria-hidden="true" style={{ position: 'absolute', top: 0, left: 0, width: '100%', pointerEvents: 'none', aspectRatio: '1 / 1' }}>
        <circle cx="128" cy="128" r="122" fill="none" stroke={speaking ? '#9ff7e3' : '#79d9d5'} strokeWidth={speaking ? '2' : '1.2'} strokeOpacity={speaking ? '.82' : (busy ? '.6' : '.2')} />
        <circle className="jdt-orbit-dot" cx="224" cy="99" r="5" fill="#b1f3df" />
        <g data-testid="jdt-rig-brows" transform="translate(-15 12)" opacity={speaking || activeMood !== 'IDLE' ? 0.45 : 0.14}>
          <path d={`M 95 ${Number((86.5 - browLiftLeft).toFixed(2))} Q 104 ${Number((83.4 - browLiftLeft * 1.15).toFixed(2))} 113 ${Number((86.2 - browLiftLeft * 0.7).toFixed(2))}`} fill="none" stroke="rgba(44, 29, 25, 0.68)" strokeWidth="2.1" strokeLinecap="round" />
          <path d={`M 143 ${Number((86.2 - browLiftRight * 0.7).toFixed(2))} Q 152 ${Number((83.4 - browLiftRight * 1.15).toFixed(2))} 161 ${Number((86.5 - browLiftRight).toFixed(2))}`} fill="none" stroke="rgba(44, 29, 25, 0.68)" strokeWidth="2.1" strokeLinecap="round" />
        </g>
        {[{ cx: 89, cy: 107, id: 'jdt-rig-eye-left' }, { cx: 135, cy: 110, id: 'jdt-rig-eye-right' }].map((eye) => {
          const veilRy = Number((1.2 + blink * 3.9).toFixed(2))
          const glintX = Number((eye.cx + gazeX * 2.2).toFixed(2))
          const glintY = Number((eye.cy + gazeY * 1.3).toFixed(2))
          return <g key={eye.id} data-testid={eye.id}>
            {speaking ? (
              blink > 0.08 && <ellipse cx={eye.cx} cy={eye.cy - 1 + blink * 1.4} rx="7.2" ry={veilRy} fill={`rgba(48, 34, 30, ${Number((blink * 0.5).toFixed(3))})`} />
            ) : (
              !reduced && <ellipse className="jdt-eyelid-idle" cx={eye.cx} cy={eye.cy - 0.3} rx="7.2" ry="4.4" fill="rgba(48, 34, 30, 0.48)" />
            )}
            {blink < 0.65 && <circle className={!speaking && !reduced ? 'jdt-eye-glint-idle' : undefined} cx={glintX} cy={glintY} r="1.05" fill="rgba(255, 249, 238, 0.42)" />}
          </g>
        })}
        <g data-testid="jdt-rig-mouth" data-viseme={viseme} transform="translate(109 157) scale(.85) translate(-128 -154)">
          {renderPortraitMouth(viseme, jawOpen, lipRound, lipPress, speaking, activeMood)}
        </g>
        <g data-testid="jdt-rig-waveform" opacity={speaking || activeMood === 'LISTENING' ? 0.92 : 0.28}>
          <rect x="84" y="228" width="88" height="18" rx="9" fill="rgba(9, 18, 28, 0.64)" stroke={speaking ? 'rgba(165, 237, 218, 0.56)' : 'rgba(159, 186, 208, 0.24)'} strokeWidth="1" />
          {PORTRAIT_WAVE_WEIGHTS.map((weight, idx) => {
            const barHeight = reduced
              ? (speaking ? 5.2 : 2.4)
              : Number(Math.max(2.4, 2.4 + energy * weight * 11.4).toFixed(2))
            const x = 96 + idx * 8
            const y = Number((237 - barHeight / 2).toFixed(2))
            return <rect key={idx} x={x - 1.4} y={y} width="2.8" height={barHeight} rx="1.4" fill={speaking ? '#a5edda' : 'rgba(180, 215, 228, 0.52)'} />
          })}
        </g>
      </svg>)}
    </div>
  </div>
}

function abortPendingReply(requestRef) {
  const request = requestRef.current
  if (!request) return null
  requestRef.current = null
  clearTimeout(request.timer)
  request.controller.abort()
  return request
}

function JdtConversation({ user, allowGuest, onOpenSafety }) {
  const { lang } = useLang()
  const c = COPY[lang === 'en' ? 'en' : 'zh']
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState({ text: '', recorded: false })
  const input = draft.text
  const draftField = useRef(null)
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [awaitingAutomaticRead, setAwaitingAutomaticRead] = useState(false)
  const [configured, setConfigured] = useState(null)
  const [metaError, setMetaError] = useState(false)
  const [voiceSelection, setVoiceSelection] = useState(null)
  const [voiceGender, setVoiceGender] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [chatError, setChatError] = useState('')
  const [captureError, setCaptureError] = useState('')
  const [transcriptionRetryAvailable, setTranscriptionRetryAvailable] = useState(false)
  const [playbackError, setPlaybackError] = useState('')
  const [failedTurn, setFailedTurn] = useState(null)
  const [features, setFeatures] = useState(false)
  const [threeD, setThreeD] = useState(() => typeof globalThis.WebGL2RenderingContext === 'function')
  const [avatarModel, setAvatarModel] = useState('portrait')
  const [voiceComposer, setVoiceComposer] = useState(true)
  const heldRecording = useRef(null)
  const holdButton = useRef(null)
  const cancelCaptureButton = useRef(null)
  const [canceledCapture, setCanceledCapture] = useState(null)
  const [quickVoiceOpen, setQuickVoiceOpen] = useState(false)
  const [audioConsent, setAudioConsent] = useState(false), [voiceState, setVoiceState] = useState('IDLE')
  const [captureState, setCaptureState] = useState('IDLE')
  const [realtimeState, setRealtimeState] = useState('DISCONNECTED')
  const [realtimeResumeRequest, setRealtimeResumeRequest] = useState(null)
  const realtimeResumeVersion = useRef(0)
  const [pageHidden, setPageHidden] = useState(() => globalThis.document?.visibilityState === 'hidden')
  const [bubbleReadingIndex, setBubbleReadingIndex] = useState(null)
  const [bubblePlaybackStarted, setBubblePlaybackStarted] = useState(false)
  const [avatarFrame, setAvatarFrame] = useState(NEUTRAL_ANIMATION_FRAME)
  const captureListening = captureState === 'LISTENING' || captureState === 'WAITING_FOR_SPEECH'
  const awaitingRelease = captureState === 'AWAITING_RELEASE'
  const canFinishRecording = captureListening || awaitingRelease
  const isTranscribing = captureState === 'TRANSCRIBING'
  const captureBusy = canFinishRecording || captureState === 'MIC_REQUESTED' || isTranscribing
  const releaseRecordingLabel = lang === 'en'
    ? 'Recording limit reached. Release or press again to transcribe. Slide up or press Esc to cancel.'
    : '已达录音上限。松手或再次按键转写，上滑或按 Esc 取消。'
  const recordingButtonLabel = captureState === 'WAITING_FOR_SPEECH'
    ? (lang === 'en' ? 'Stop listening' : '结束监听')
    : canFinishRecording
      ? (lang === 'en' ? 'Finish recording' : '结束录音')
      : (lang === 'en' ? 'Start recording / listen to interrupt' : '开始录音／监听打断')
  const waitingForSpeechLabel = bubbleReadingIndex === null
    ? (lang === 'en' ? 'Listening. Go ahead with your question.' : '正在监听，请继续提问。')
    : (lang === 'en' ? 'Listening. Speak to stop playback, then continue your question.' : '正在监听。说话打断朗读后，请继续提问。')
  const displayedVoiceState = captureBusy
    ? captureState
    : (bubbleReadingIndex !== null && voiceState === 'IDLE'
      ? (bubblePlaybackStarted ? 'SPEAKING' : 'PREPARING_AUDIO')
      : (voiceState === 'IDLE' ? captureState : voiceState))
  const avatarMood = avatarFrame.speaking || displayedVoiceState === 'SPEAKING'
    ? 'SPEAKING'
    : ((captureListening || realtimeState === 'LISTENING') ? 'LISTENING' : (busy ? 'THINKING' : 'IDLE'))
  const [inputMode, setInputMode] = useState('recording'), [voiceRevision, setVoiceRevision] = useState(0)
  const [duplexTurn, setDuplexTurn] = useState(false)
  const duplexMode = inputMode === 'livekit-duplex'
  const [pendingRecordingMic, setPendingRecordingMic] = useState(null)
  const [playbackCue, setPlaybackCue] = useState(null)
  const [lipRuntime, setLipRuntime] = useState(null), [lipEnabled, setLipEnabled] = useState(false)
  const signedIn = Boolean(user?.id || user?.email)
  const [videoConfig, setVideoConfig] = useState('UNKNOWN')
  const [videoConsent, setVideoConsent] = useState(false)
  const [playerFailed, setPlayerFailed] = useState(playerLoadFailure.signal.aborted)
  const turnOffVideo = useCallback(() => setVideoConsent(false), [])
  const videoEnabled = signedIn && consent && videoConsent && videoConfig === 'CONFIGURED' && !lipEnabled && !playerFailed
  const {
    talkingVideo,
    preparingTalkingVideo,
    talkingVideoDeleteState,
    clearTalkingVideo,
    invalidateTalkingVideo,
    launchTurnTalkingVideo,
    deleteTalkingVideoData,
  } = useJdtTalkingVideo({
    signedIn, user, lang, lipEnabled, enabled: videoEnabled,
    onDeleteConfirmed: turnOffVideo, onMediaExpired: turnOffVideo,
  })

  useEffect(() => {
    if (!signedIn || playerFailed) return undefined
    const { signal } = playerLoadFailure
    const stopVideo = () => {
      setPlayerFailed(true)
      turnOffVideo()
      invalidateTalkingVideo()
    }
    if (signal.aborted) {
      stopVideo()
      return undefined
    }
    signal.addEventListener('abort', stopVideo, { once: true })
    return () => signal.removeEventListener('abort', stopVideo)
  }, [signedIn, playerFailed, turnOffVideo, invalidateTalkingVideo])

  useEffect(() => {
    if (!signedIn || !features || videoConfig !== 'UNKNOWN') return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      setVideoConfig('UNAVAILABLE')
    }, 8000)
    async function checkVideoConfig() {
      try {
        const response = await fetch(DEFAULT_TALKING_VIDEO_ENDPOINT, {
          credentials: 'omit', signal: controller.signal, cache: 'no-store', redirect: 'error',
        })
        const data = response.ok ? await response.json() : null
        if (controller.signal.aborted) return
        if (data?.schema !== 'linger-video/v1' || typeof data.configured !== 'boolean') {
          setVideoConfig('UNAVAILABLE')
          return
        }
        setVideoConfig(data.configured ? 'CONFIGURED' : 'OFF')
      } catch {
        if (!controller.signal.aborted) setVideoConfig('UNAVAILABLE')
      } finally {
        clearTimeout(timer)
      }
    }
    void checkVideoConfig()
    return () => { clearTimeout(timer); controller.abort() }
  }, [signedIn, features, videoConfig])
  const lipHost = useRef(null)
  const voice = useRef(null), mouth = useRef(0), options = useRef(null)
  const memoryChange = useRef(null)
  const [memoryRefresh, setMemoryRefresh] = useState(0)
  const expressionRef = useRef({ ...NEUTRAL_ANIMATION_FRAME, mood: 'IDLE' })
  const emotionRef = useRef('NONE') // presentation cue for the reply being spoken; never persisted
  const cueRef = useRef(null)
  const bubbleTtsRef = useRef(null), bubbleGenRef = useRef(0)
  const realtimeInput = useRef({ disconnect: null, closing: null })
  const requestRef = useRef(null)
  const endRef = useRef(null)
  const consentId = useId()
  const privacyId = useId()
  const draftLimitId = useId()
  const guest = allowGuest && !signedIn
  const canChat = signedIn || guest
  const draftOverLimit = input.length > DRAFT_LIMIT
  const suggestionsDisabled = captureBusy || Boolean(input.trim())
  const sendDisabled = !canChat || !consent || configured !== true || busy || captureBusy || draftOverLimit || !input.trim()
  const retryDisabled = busy || captureBusy || !consent
  const lastMessage = messages.at(-1)
  const canEditFailedTurn = !retryDisabled && !input.trim() && failedTurn && lastMessage?.role === 'user'
    && lastMessage.failed && lastMessage.content === failedTurn.text
  const selectedVoiceGender = voiceSelection ? voiceGender : ''
  const voiceGenderOptions = selectedVoiceGender ? { voiceGender: selectedVoiceGender } : {}
  const ordinaryVoiceGender = selectedVoiceGender || voiceSelection?.defaultGender
  const quickVoiceActive = canChat && voiceComposer && inputMode === 'recording'
  const canCancelCapture = quickVoiceActive && captureBusy

  const langRef = useRef(lang)
  langRef.current = lang
  const avatarMoodRef = useRef('IDLE')
  avatarMoodRef.current = avatarMood
  expressionRef.current = { ...avatarFrame, mood: avatarMood, emotion: emotionRef.current }

  const updateAvatarExpression = useCallback((nextFrame) => {
    const normalized = nextFrame || NEUTRAL_ANIMATION_FRAME
    mouth.current = normalized.speaking
      ? Math.max(normalized.jawOpen || 0, (normalized.lipRound || 0) * 0.45)
      : 0
    expressionRef.current = { ...normalized, mood: normalized.speaking ? 'SPEAKING' : avatarMoodRef.current, emotion: emotionRef.current }
    setAvatarFrame((prev) => (
      prev.viseme === normalized.viseme
      && prev.jawOpen === normalized.jawOpen
      && prev.lipRound === normalized.lipRound
      && prev.lipPress === normalized.lipPress
      && prev.blink === normalized.blink
      && prev.gazeX === normalized.gazeX
      && prev.gazeY === normalized.gazeY
      && prev.speaking === normalized.speaking
        ? prev
        : normalized
    ))
  }, [])

  const stopBubbleTts = useCallback(({ cancelSynth = true } = {}) => {
    bubbleGenRef.current += 1
    setAwaitingAutomaticRead(false)
    const active = bubbleTtsRef.current
    bubbleTtsRef.current = null
    cleanupBubbleSession(active, { cancelSynth })
    emotionRef.current = 'NONE'
    updateAvatarExpression(NEUTRAL_ANIMATION_FRAME)
    setBubbleReadingIndex(null)
    setBubblePlaybackStarted(false)
    clearTalkingVideo()
    setRealtimeResumeRequest(null)
    setDuplexTurn(false)
  }, [clearTalkingVideo, updateAvatarExpression])

  useEffect(() => {
    if (!canChat) return undefined
    let active = true
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(); if (active) setMetaError(true) }, 10000)
    setConfigured(null); setMetaError(false)
    const metadata = { signal: controller.signal, cache: 'no-store' }
    fetch(`${API_BASE}/agent/meta`, guest
      ? { ...metadata, credentials: 'omit' }
      : authFetchInit(getToken(), { ...metadata, headers: bearerHeaders(getToken()) })
    ).then(async (response) => {
      if (!response.ok) throw new Error('metadata unavailable')
      const data = await response.json()
      if (typeof data.jdtConfigured !== 'boolean') throw new Error('invalid metadata')
      if (!controller.signal.aborted) {
        const gender = data.jdt?.defaultVoiceGender
        setConfigured(data.jdtConfigured)
        setVoiceSelection(data.jdt?.voiceSelection === true
          ? { defaultGender: gender === 'male' || gender === 'female' ? gender : undefined }
          : null)
      }
    }).catch(() => { if (!controller.signal.aborted) setMetaError(true) })
      .finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [canChat, guest, attempt])

  useEffect(() => () => {
    abortPendingReply(requestRef)
    bubbleGenRef.current += 1
    const active = bubbleTtsRef.current
    bubbleTtsRef.current = null
    cleanupBubbleSession(active)
    voice.current?.dispose(); voice.current = null
  }, [])
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [messages, busy])

  useEffect(() => {
    function syncPageVisibility(event) {
      const hidden = event.type === 'pagehide' || document.visibilityState === 'hidden'
      setPageHidden(hidden)
      if (!hidden) return
      heldRecording.current = null
      stopBubbleTts()
      voice.current?.reset()
      setCaptureState('IDLE')
      setVoiceState('IDLE')
      realtimeInput.current.disconnect?.()
    }
    document.addEventListener('visibilitychange', syncPageVisibility)
    window.addEventListener('pagehide', syncPageVisibility)
    window.addEventListener('pageshow', syncPageVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncPageVisibility)
      window.removeEventListener('pagehide', syncPageVisibility)
      window.removeEventListener('pageshow', syncPageVisibility)
    }
  }, [stopBubbleTts])

  function clearConversation() {
    heldRecording.current = null
    setCanceledCapture(null)
    abortPendingReply(requestRef)
    stopBubbleTts()
    setMessages([]); replaceDraft(''); setBusy(false); setChatError(''); setFailedTurn(null)
    setCaptureError(''); setPlaybackError('')
    setLipEnabled(false)
    setVideoConsent(false)
    voice.current?.reset()
    setVoiceRevision((value) => value + 1)
  }

  function interruptTurn({ retryable = false } = {}) {
    stopBubbleTts()
    const request = abortPendingReply(requestRef)
    if (!request) return
    setBusy(false)
    setMessages((previous) => previous.map((m, i) => i === previous.length - 1 && m.role === 'user' ? { ...m, failed: true } : m))
    setFailedTurn(retryable ? request.retry : null)
    setChatError(retryable ? c.stopped : '')
  }

  function closeVoicePanel() {
    options.current = null
    if (!guest) {
      heldRecording.current = null
      stopBubbleTts()
      voice.current?.reset()
      setCaptureError('')
      setPlaybackError('')
      setLipEnabled(false)
      setLipRuntime(null)
    }
    setQuickVoiceOpen(false)
    setFeatures(false)
  }

  function toggleVoicePanel(fromQuickEntry = false) {
    if (features) {
      closeVoicePanel()
      return
    }
    setQuickVoiceOpen(Boolean(fromQuickEntry))
    setFeatures(true)
  }

  function invalidateCapabilities() {
    interruptTurn(); voice.current?.reset()
    setFailedTurn(null); setChatError(''); setPlaybackError('')
    setVoiceRevision((value) => value + 1)
    setMessages((previous) => previous.map((m) => ({ ...m, speechCandidate: null, playbackReviewed: false })))
  }

  function changeVoiceGender(gender) {
    if (busy || captureBusy || gender === voiceGender) return
    stopBubbleTts()
    voice.current?.reset()
    setPlaybackError('')
    setLipEnabled(false)
    setLipRuntime(null)
    setMessages((previous) => previous.map((message) => ({ ...message, speechCandidate: null, playbackReviewed: false })))
    setVoiceGender(gender)
  }

  function voiceSession() {
    if (!voice.current) voice.current = new JdtVoiceSession({ onState: (next) => {
      setVoiceState(next)
      if (next === 'IDLE' || next === 'ERROR') clearTalkingVideo()
    }, onCaptureState: (next) => {
      if (next === 'LISTENING' && heldRecording.current) heldRecording.current.started = true
      if ((next === 'IDLE' || next === 'ERROR') && bubbleTtsRef.current) {
        bubbleTtsRef.current.listeningForInterrupt = false
      }
      setCaptureState(next)
    },
      getAuthToken: guest ? () => null : getToken,
      getUiLang: () => langRef.current,
      onTranscript: (text) => setDraft((draft) => {
        const separator = draft.text && !/\s$/u.test(draft.text) ? '\n' : ''
        return { text: draft.text + separator + text, recorded: true }
      }),
      onInterrupt: () => { stopBubbleTts(); setPlaybackError('') },
      onCaptureError: (caught) => setCaptureError(caught.message),
      onTranscriptionRetryAvailable: setTranscriptionRetryAvailable,
      onError: (caught) => setPlaybackError(caught.message),
      onMouth: (energy) => {
        mouth.current = energy
        updateAvatarExpression(energy > 0 ? classifyCueViseme(cueRef.current?.character, energy) : NEUTRAL_ANIMATION_FRAME)
      },
      onVisemeFrame: (frame) => {
        mouth.current = frame.jawOpen
        updateAvatarExpression(frame)
      },
      onCue: (nextCue) => {
        cueRef.current = nextCue
        setPlaybackCue(nextCue)
        if (!nextCue && mouth.current === 0) updateAvatarExpression(NEUTRAL_ANIMATION_FRAME)
      } })
    return voice.current
  }

  function cancelRealtimeResume() {
    realtimeResumeVersion.current += 1
    setRealtimeResumeRequest(null)
  }

  function changeInputMode(mode) {
    heldRecording.current = null
    cancelRealtimeResume()
    if (duplexTurn) stopBubbleTts()
    if (requestRef.current) requestRef.current.readReply = false
    setAwaitingAutomaticRead(false)
    voice.current?.reset()
    setCaptureError('')
    setVoiceRevision((value) => value + 1)
    setInputMode(mode)
    const pending = mode !== 'recording' ? voice.current?.pendingMicrophone : null
    setPendingRecordingMic(pending ?? null)
    if (pending) {
      void pending.then(() => setPendingRecordingMic((current) => current === pending ? null : current))
    }
  }

  function toggleRecording({ hold = false } = {}) {
    if (canFinishRecording) {
      voiceSession().stopCapture()
      return
    }
    startRecording({ hold })
  }

  function startRecording({ hold = false } = {}) {
    setCanceledCapture(null)
    const bubble = bubbleTtsRef.current
    const systemSpeech = !hold && Boolean(bubble?.utteranceStarted && globalThis.speechSynthesis?.paused === false)
    const waitForSpeech = !hold && (systemSpeech || Boolean(bubble?.mediaStarted && bubble.audio && !bubble.audio.paused))
    if (waitForSpeech) bubble.listeningForInterrupt = true
    else stopBubbleTts()
    if (hold && voiceState !== 'IDLE') voice.current?.interrupt()
    setCaptureError('')
    const closing = realtimeInput.current.closing
    const beforeMicrophone = closing && (async () => {
      try {
        await closing
      } catch {
        throw new Error(lang === 'en' ? 'Realtime input could not disconnect. Recording did not start.' : '实时语音未断开，未开始录音。')
      }
    })
    void voiceSession().startCapture({
      consent: audioConsent, autoStop: !hold, beforeMicrophone, waitForSpeech, requireFullEchoCancellation: systemSpeech,
    }).catch((caught) => setCaptureError(caught.message))
  }

  function beginHeldRecording(event) {
    if (!event.isPrimary || event.button !== 0 || captureBusy || heldRecording.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    heldRecording.current = { pointerId: event.pointerId, startY: event.clientY, started: false }
    startRecording({ hold: true })
  }

  function finishHeldRecording(event, reason = 'release') {
    const held = heldRecording.current
    if (!held || held.pointerId !== event.pointerId) return
    const canceled = reason === 'cancel' || held.startY - event.clientY >= HOLD_CANCEL_UPWARD_PX
    if (reason === 'move' && !canceled) return
    if (canceled || !held.started) {
      discardCapture({ announce: canceled })
    } else {
      heldRecording.current = null
      voice.current?.stopCapture()
    }
  }

  function discardCapture({ announce = true, restoreFocus = false } = {}) {
    heldRecording.current = null
    voice.current?.cancelCapture()
    setCaptureError('')
    setCaptureState('IDLE')
    if (announce) setCanceledCapture(isTranscribing ? 'transcription' : 'recording')
    if (restoreFocus) holdButton.current?.focus()
  }

  function handleComposeKeyDown(event) {
    if (event.key !== 'Escape' || !canCancelCapture || event.defaultPrevented
      || event.isComposing || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    discardCapture({ restoreFocus: event.target === cancelCaptureButton.current })
  }

  function toggleVoiceComposer() {
    if (voiceComposer) {
      stopBubbleTts()
      voice.current?.clearTranscriptionRetry()
    }
    setVoiceComposer(!voiceComposer)
  }

  function retryVoiceTranscription() {
    if (!voice.current?.retryTranscription()) return
    setCaptureError('')
    setCanceledCapture(null)
    draftField.current?.focus()
  }

  function replaceDraft(text) {
    setDraft({ text, recorded: false })
  }

  function editFailedTurn() {
    if (!canEditFailedTurn) return
    setDraft({ text: failedTurn.text, recorded: failedTurn.recorded })
    setMessages(messages.slice(0, -1))
    setFailedTurn(null)
    setChatError('')
    draftField.current?.focus()
  }

  function skipAutomaticRead() {
    if (requestRef.current) requestRef.current.readReply = false
    setAwaitingAutomaticRead(false)
    draftField.current?.focus({ preventScroll: true })
  }

  function initiateInputRelease() {
    voice.current?.cancelCapture()
    const pendingRecording = voice.current?.pendingMicrophone
    const realtime = realtimeInput.current
    const closing = realtime.disconnect?.() ?? realtime.closing
    return (pendingRecording || closing) ? { pendingRecording, closing } : null
  }

  function awaitInputRelease(pendingRelease, signal, priorRealtimeReleased = true) {
    if (signal.aborted) return Promise.resolve({ timedOut: false, released: false })
    let timer = null
    let onAbort = null
    const settled = Promise.all([
      pendingRelease?.pendingRecording?.then(() => true, () => true) ?? true,
      pendingRelease?.closing?.then(() => true, () => false) ?? true,
      priorRealtimeReleased,
    ]).then(([, realtimeReleased, previousReleased]) => ({ timedOut: false, released: realtimeReleased && previousReleased }))
    const bounded = new Promise((resolve) => {
      onAbort = () => resolve({ timedOut: false, released: false })
      signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => resolve({ timedOut: true, released: false }), INPUT_RELEASE_TIMEOUT_MS)
    })
    return Promise.race([settled, bounded]).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    })
  }

  const realtimePlaybackError = lang === 'en'
    ? 'Realtime input could not disconnect. Reading was stopped.'
    : '实时语音未断开，已暂停朗读。'
  const inputReleaseTimeoutError = () => (langRef.current === 'en'
    ? 'Microphone or realtime input is still releasing. Reading was paused; respond to any browser prompt or try again.'
    : '麦克风或实时语音尚未释放，已暂停朗读。请先处理浏览器权限提示或重试。')

  function getDuplexMicrophone() {
    return duplexMode && audioConsent && !pageHidden ? realtimeInput.current.duplexMicrophone?.() ?? null : null
  }

  function toggleBubbleTts(message, index) {
    if (pageHidden) return
    if (bubbleReadingIndex === index) {
      stopBubbleTts()
      return
    }
    if (busy || captureBusy || message?.failed || requiresIndependentSpeechReview(message)) return
    void startBubbleTts(message, index, { requestedTrack: getDuplexMicrophone() })
  }

  async function startBubbleTts(message, index, { resumeVersion = null, priorRealtimeReleased, requestedTrack } = {}) {
    const spokenText = String(message?.content || '').trim()
    if (!spokenText) return
    stopBubbleTts()
    voice.current?.interrupt()
    stopAllAudio()
    setPlaybackError('')

    const gen = ++bubbleGenRef.current
    emotionRef.current = replyEmotionFor(spokenText, { requiresReview: requiresIndependentSpeechReview(message) })
    warmHeadAudio()
    const controller = new AbortController()
    const loop = createPreviewAnimationLoop(spokenText, {
      createAudioDriver: createMediaElementDriver,
      onAnimationFrame: (frame) => {
        if (bubbleGenRef.current !== gen) return
        updateAvatarExpression(frame)
      },
    })
    const session = {
      controller,
      loop,
      audio: null,
      objectUrl: '',
      revoke: false,
      utteranceActive: false,
      utteranceStarted: false,
      mediaStarted: false,
      listeningForInterrupt: false,
      startupTimer: null,
      synthStartupTimer: null,
      completionTimer: null,
      keepaliveTimer: null,
    }
    bubbleTtsRef.current = session
    setBubbleReadingIndex(index)

    if (requestedTrack && realtimeInput.current.duplexMicrophone?.() === requestedTrack) {
      try {
        const context = voiceSession().context()
        const analyser = context.createAnalyser()
        analyser.fftSize = 1024
        const source = context.createMediaStreamSource(new MediaStream([requestedTrack]))
        source.connect(analyser)
        const samples = new Float32Array(analyser.fftSize)
        const activity = new SpeechActivity()
        let frame
        session.stopDuplexWatch = () => {
          cancelAnimationFrame(frame)
          source.disconnect()
          analyser.disconnect()
        }
        const stopForMicrophoneChange = () => {
          if (bubbleGenRef.current !== gen) return
          stopBubbleTts()
          setPlaybackError(langRef.current === 'en'
            ? 'Duplex microphone unavailable. Reading was stopped.'
            : '双工麦克风暂不可用，已停止朗读。')
        }
        const watch = (now) => {
          if (bubbleGenRef.current !== gen) return
          if (realtimeInput.current.duplexMicrophone?.() !== requestedTrack) {
            stopForMicrophoneChange()
            return
          }
          if (context.state === 'running' && (session.mediaStarted || session.utteranceStarted)) {
            analyser.getFloatTimeDomainData(samples)
            if (activity.update(rms(samples), now) === 'START') {
              stopBubbleTts()
              return
            }
          }
          frame = requestAnimationFrame(watch)
        }
        void context.resume().catch(stopForMicrophoneChange)
        frame = requestAnimationFrame(watch)
        session.duplexTrack = requestedTrack
      } catch {
        session.stopDuplexWatch?.()
        session.stopDuplexWatch = null
      }
    }
    setDuplexTurn(Boolean(session.duplexTrack))
    const pendingRelease = session.duplexTrack ? null : initiateInputRelease()
    if (pendingRelease || priorRealtimeReleased) {
      const releaseResult = await awaitInputRelease(pendingRelease, controller.signal, priorRealtimeReleased)
      if (bubbleGenRef.current !== gen || controller.signal.aborted) return
      if (!releaseResult.released) {
        stopBubbleTts()
        setPlaybackError(releaseResult.timedOut ? inputReleaseTimeoutError() : realtimePlaybackError)
        return
      }
    }

    const incompletePlaybackMessage = () => (langRef.current === 'en'
      ? 'Voice playback could not finish; text remains available.'
      : '语音朗读未能完成，已保留文字内容。')
    const finishPlayback = (started) => {
      if (bubbleGenRef.current !== gen) return
      stopBubbleTts({ cancelSynth: false })
      if (started && resumeVersion === realtimeResumeVersion.current && document.visibilityState !== 'hidden') {
        setRealtimeResumeRequest(resumeVersion)
      }
    }
    const armCompletionTimeout = (durationSeconds) => {
      clearTimeout(session.completionTimer)
      session.completionTimer = setTimeout(() => {
        if (bubbleGenRef.current !== gen) return
        stopBubbleTts()
        setPlaybackError(incompletePlaybackMessage())
      }, bubbleCompletionTimeoutMs(spokenText, durationSeconds))
    }

    const { langCode, voiceName } = detectSpeechLocale(spokenText, lang)
    const startBrowserUtterance = () => {
      // A decode failure can fire error and also reject play().
      if (bubbleGenRef.current !== gen || session.utteranceActive) return
      if (session.listeningForInterrupt) {
        stopBubbleTts()
        setPlaybackError(incompletePlaybackMessage())
        return
      }
      clearTimeout(session.startupTimer)
      clearTimeout(session.completionTimer)
      clearInterval(session.keepaliveTimer)
      const synth = globalThis.speechSynthesis
      const Utterance = globalThis.SpeechSynthesisUtterance
      if (!synth || typeof synth.speak !== 'function' || typeof Utterance !== 'function') {
        stopBubbleTts({ cancelSynth: false })
        setPlaybackError(langRef.current === 'en'
          ? 'Voice playback is unavailable in this browser; text remains available.'
          : '当前浏览器暂不支持语音朗读，已保留文字内容。')
        return
      }
      clearTalkingVideo()
      releaseBubbleAudio(session)
      loop.stop()
      setBubblePlaybackStarted(false)
      synth.cancel?.()
      const utterance = new Utterance(spokenText)
      const matchedVoice = ordinaryVoiceGender
        ? pickVoiceFor(spokenText, { gender: ordinaryVoiceGender, language: langCode })
        : pickVoiceFor(spokenText)
      if (ordinaryVoiceGender && !matchedVoice) {
        stopBubbleTts({ cancelSynth: false })
        setPlaybackError(langRef.current === 'en'
          ? 'The selected voice is unavailable. You can still read this reply.'
          : '所选声线暂不可用，已保留文字内容。')
        return
      }
      if (matchedVoice) utterance.voice = matchedVoice
      utterance.lang = matchedVoice?.lang || langCode
      utterance.rate = 0.95
      utterance.pitch = 1.02
      utterance.onstart = () => {
        if (bubbleGenRef.current !== gen || session.utteranceStarted) return
        session.utteranceStarted = true
        clearTimeout(session.synthStartupTimer)
        setBubblePlaybackStarted(true)
        loop.start()
        session.keepaliveTimer = setInterval(() => {
          if (bubbleGenRef.current === gen && synth.speaking && !synth.paused) {
            try {
              synth.pause?.()
              synth.resume?.()
            } catch (caught) {
              void caught
            }
          }
        }, BUBBLE_SYNTH_KEEPALIVE_MS)
        armCompletionTimeout(Number.NaN)
      }
      utterance.onboundary = (event) => {
        if (bubbleGenRef.current === gen && session.utteranceStarted && typeof event?.charIndex === 'number') {
          loop.onBoundary(event.charIndex)
        }
      }
      utterance.onend = () => {
        finishPlayback(session.utteranceStarted)
      }
      utterance.onerror = (event) => {
        if (bubbleGenRef.current !== gen) return
        const code = event?.error
        stopBubbleTts({ cancelSynth: false })
        if (code !== 'canceled' && code !== 'interrupted') {
          setPlaybackError(incompletePlaybackMessage())
        }
      }
      session.utteranceActive = true
      session.synthStartupTimer = setTimeout(() => {
        if (bubbleGenRef.current !== gen || session.utteranceStarted) return
        stopBubbleTts()
        setPlaybackError(incompletePlaybackMessage())
      }, BUBBLE_STARTUP_TIMEOUT_MS)
      try {
        synth.speak(utterance)
      } catch {
        stopBubbleTts({ cancelSynth: false })
        setPlaybackError(incompletePlaybackMessage())
        return
      }
    }

    if (typeof globalThis.Audio === 'function') {
      let serverFailed = false
      // Video preparation has its own cancellable deadline. Keep the audio
      // watchdog active for download and media startup, not that optional wait.
      const armAudioStartup = () => setTimeout(() => {
        controller.abort()
        startBrowserUtterance()
      }, BUBBLE_STARTUP_TIMEOUT_MS)
      session.startupTimer = armAudioStartup()
      try {
        const response = await fetch(`${API_BASE}/tts`, {
          method: 'POST',
          signal: controller.signal,
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: spokenText, language_code: langCode, voice_name: voiceName,
            ...(ordinaryVoiceGender && { voice_gender: ordinaryVoiceGender }) }),
        })
        if (bubbleGenRef.current !== gen || controller.signal.aborted) return
        if (response?.ok && typeof response.blob === 'function') {
          const blob = await response.blob()
          if (bubbleGenRef.current !== gen || controller.signal.aborted) return
          if (blob && blob.size > 0) {
            const source = await toPlayableAudioSource(blob)
            if (bubbleGenRef.current !== gen || controller.signal.aborted) {
              if (source.revoke) URL.revokeObjectURL(source.url)
              return
            }
            session.objectUrl = source.url
            session.revoke = source.revoke
            const audio = new globalThis.Audio(source.url)
            session.audio = audio
            const videoReady = launchTurnTalkingVideo({
              audioBlob: blob,
              text: spokenText,
              langCode,
              voiceName,
              signal: controller.signal,
              mediaElement: audio,
              isCurrent: () => bubbleGenRef.current === gen,
            })
            if (videoReady) {
              clearTimeout(session.startupTimer)
              await videoReady
              if (bubbleGenRef.current !== gen || controller.signal.aborted || session.audio !== audio) return
              session.startupTimer = armAudioStartup()
            }
            audio.onended = () => {
              finishPlayback(session.mediaStarted)
            }
            audio.onerror = startBrowserUtterance
            const playPromise = audio.play?.()
            if (playPromise && typeof playPromise.then === 'function') {
              await playPromise
            }
            if (bubbleGenRef.current !== gen || controller.signal.aborted || session.audio !== audio) return
            session.mediaStarted = true
            setBubblePlaybackStarted(true)
            loop.start({ mediaElement: audio })
            armCompletionTimeout(audio.duration)
            return
          }
        }
      } catch {
        serverFailed = true
      } finally {
        clearTimeout(session.startupTimer)
      }
      if (bubbleGenRef.current !== gen || controller.signal.aborted) return
      if (serverFailed && !globalThis.speechSynthesis) {
        stopBubbleTts({ cancelSynth: false })
        setPlaybackError(lang === 'en'
          ? 'Voice playback is unavailable right now; text remains available.'
          : '语音朗读服务暂不可用，已保留文字内容。')
        return
      }
    }

    startBrowserUtterance()
  }

  async function speak(message, index) {
    if (pageHidden || busy || captureBusy || !message.playbackReviewed || !message.speechCandidate?.available) return
    stopBubbleTts()
    emotionRef.current = replyEmotionFor(message.content, { requiresReview: requiresIndependentSpeechReview(message) })
    setPlaybackError('')
    const candidate = message.speechCandidate
    const pendingRelease = initiateInputRelease()
    let player
    const host = lipHost.current, digest = lipRuntime?.voiceProfileSha256
    const presenter = lipEnabled && lipRuntime?.configured ? {
      play: async (buffer, signal, callbacks) => {
        const { JdtLipSyncPlayer } = await import('./JdtLipSyncPlayer')
        if (signal.aborted || !host || host !== lipHost.current) throw new DOMException('Cancelled', 'AbortError')
        player = new JdtLipSyncPlayer({ host, requestSession: async (tokenSignal) => {
          const result = await fetch(`${API_BASE}/agent/jdt/avatar/token`, authFetchInit(getToken(), {
            method: 'POST', signal: tokenSignal, cache: 'no-store', headers: bearerHeaders(getToken(), { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ avatarConsent: true, voiceProfileSha256: digest, ...voiceGenderOptions }),
          }))
          const data = await result.json().catch((caught) => {
            if (tokenSignal?.aborted || caught?.name === 'AbortError') throw caught
            return null
          })
          if (!result.ok) throw new Error(typeof data?.detail === 'string' && data.detail.trim() ? data.detail : c.error)
          if (!data || typeof data !== 'object' || Array.isArray(data)
            || typeof data.accessToken !== 'string' || !data.accessToken.trim()
            || !data.runtime || typeof data.runtime !== 'object' || Array.isArray(data.runtime)) {
            throw new Error(c.invalid)
          }
          return data
        } })
        await player.play(buffer, signal, callbacks)
      },
      stop: () => player?.stop(),
    } : null
    await voiceSession().play(async (signal) => {
      const releaseResult = pendingRelease ? await awaitInputRelease(pendingRelease, signal) : { timedOut: false, released: true }
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      if (!releaseResult.released) throw new Error(releaseResult.timedOut ? inputReleaseTimeoutError() : realtimePlaybackError)
      // Consume the single-use grant only as the bound speech request is submitted.
      setMessages((previous) => previous.map((m, i) => i === index ? { ...m, speechCandidate: null } : m))
      const response = await fetch(`${API_BASE}/agent/jdt/speech`, authFetchInit(getToken(), {
        method:'POST', signal, cache:'no-store', headers:bearerHeaders(getToken(), {'Content-Type':'application/json'}),
        body:JSON.stringify({ token:candidate.token, text:message.content, privatePlaybackConfirmed:true, withTiming:true, ...voiceGenderOptions }),
      }))
      if (!response.ok) {
        const data = await response.json().catch((caught) => {
          if (signal.aborted || caught?.name === 'AbortError') throw caught
          return null
        })
        throw new Error(typeof data?.detail === 'string' && data.detail.trim() ? data.detail : c.error)
      }
      const contentType = response.headers.get('content-type') || ''
      if (contentType.startsWith('audio/')) return { bytes: await response.arrayBuffer(), contentType: contentType.split(';')[0].trim() }
      if (!contentType.startsWith('application/json')) throw new Error(c.invalid)
      const bundle = await response.json().catch((caught) => {
        if (signal.aborted || caught?.name === 'AbortError') throw caught
        return null
      })
      if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)
        || bundle.contentType !== 'audio/mpeg' || typeof bundle.audioBase64 !== 'string'
        || bundle.audioBase64.length > 11184812 || !/^[a-f0-9]{64}$/.test(bundle.audioSha256)) throw new Error(c.invalid)
      const decoded = atob(bundle.audioBase64)
      if (decoded.length < 64 || decoded.length > 8 * 1024 * 1024) throw new Error(c.invalid)
      const bytes = Uint8Array.from(decoded, (char) => char.charCodeAt(0)).buffer
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), (byte) => byte.toString(16).padStart(2, '0')).join('')
      if (digest !== bundle.audioSha256) throw new Error(c.invalid)
      if (bundle.renderMode === 'SAME_GENDER_PRESET_FALLBACK'
        && bundle.timing === null && bundle.originalTiming === null
        && candidate.voiceProfile?.voiceKind === 'PROVIDER_PRESET') {
        setLipEnabled(false)
        return { bytes, skipPresenter: true }
      }
      const timing = bundle.originalTiming ?? bundle.timing
      if (!timing) throw new Error(c.invalid)
      return { bytes, timing, contentType: bundle.contentType }
    }, {
      presenter,
      onAudioLoaded: videoEnabled ? ({ bytes: copiedBytes, contentType, signal: playSignal, clock }) => {
        const { langCode, voiceName } = detectSpeechLocale(message.content, lang)
        return launchTurnTalkingVideo({
          audioBlob: new Blob([copiedBytes], { type: contentType || 'audio/mpeg' }),
          text: message.content,
          langCode,
          voiceName,
          signal: playSignal,
          mediaElement: clock,
          isCurrent: () => !playSignal.aborted,
        })
      } : null,
    })
  }

  async function send(retry = null, { readReply = false, resumeRealtime = false } = {}) {
    if (requestRef.current || captureBusy || !canChat || !consent || configured !== true) return
    if (!retry && draftOverLimit) return
    const text = retry?.text || input.trim()
    if (!text || text.length > DRAFT_LIMIT) return
    const recorded = retry?.recorded ?? draft.recorded
    const readQuickReply = recorded && !readReply && quickVoiceActive && audioConsent
    if (readReply || readQuickReply) warmHeadAudio()
    const resumeVersion = readReply && resumeRealtime && inputMode === 'livekit' && audioConsent && realtimeState === 'LISTENING'
      ? ++realtimeResumeVersion.current : null
    const requestedTrack = readReply ? getDuplexMicrophone() : null
    stopBubbleTts()
    voice.current?.reset()
    const realtime = realtimeInput.current
    const priorRealtimeReleased = requestedTrack ? undefined
      : (realtime.disconnect?.() ?? realtime.closing)?.then(() => true, () => false)
    if (!retry && !requestedTrack) setVoiceRevision((value) => value + 1)
    setDuplexTurn(Boolean(requestedTrack))
    setCaptureError(''); setPlaybackError('')
    const history = retry?.history || messages.filter((m) => !m.failed).map(({ role, content }) => ({ role, content }))
    // Keep the preceding assistant/user pair boundaries and append this user turn.
    const context = [...history.slice(guest ? -6 : -14), { role: 'user', content: text }]
    const visible = retry ? messages.map((m, index) => index === messages.length - 1 ? { ...m, failed: false } : m) : [...messages, { role: 'user', content: text }]
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, 35000)
    const request = { controller, timer, retry: { text, history, recorded }, readReply: readReply || readQuickReply, playbackGeneration: bubbleGenRef.current }
    requestRef.current = request
    setAwaitingAutomaticRead(readQuickReply)
    if (!retry) replaceDraft('')
    setMessages(visible); setBusy(true); setChatError(''); setFailedTurn(null)
    const turnOptions = options.current || {}
    try {
      const headers = { 'Content-Type': 'application/json' }
      const requestInit = { method: 'POST', signal: controller.signal, headers }
      const response = guest
        ? await fetch(`${API_BASE}/agent/jdt/guest/chat`, {
          ...requestInit, credentials: 'omit', body: JSON.stringify({ consent: true, messages: context }),
        })
        : await fetch(`${API_BASE}/agent/chat`, authFetchInit(getToken(), {
          ...requestInit, headers: bearerHeaders(getToken(), headers),
          body: JSON.stringify({ agent: 'jdt', messages: context, consent: true, ...turnOptions, ...voiceGenderOptions,
            ...(readReply && { prepareSpeech: true }) }),
        }))
      const data = await response.json().catch((caught) => {
        if (controller.signal.aborted || caught?.name === 'AbortError') throw caught
        return null
      })
      if (requestRef.current !== request) return
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (!response.ok) {
        const detail = typeof data?.detail === 'string' && data.detail.trim() ? data.detail : c.error
        const memoryRejected = (response.status === 403 && detail === '偏好记忆未启用或已撤回同意')
          || (response.status === 409 && detail === '偏好或记忆同意已改变，本轮回答已丢弃，请重新提问')
        if (turnOptions.useMemory && memoryRejected) {
          if (options.current) options.current = { ...options.current, useMemory: false }
          setMemoryRefresh((revision) => revision + 1)
        }
        throw new Error(detail)
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)
        || data.agent !== 'jdt' || typeof data.reply !== 'string' || !data.reply.trim()
        || data.contentReviewState !== 'UNREVIEWED_AI_DRAFT' || data.speechApproved !== false) throw new Error(c.invalid)
      const reply = { role: 'assistant', content: data.reply, state: data.state,
        sources: Array.isArray(data.sources) ? data.sources : [], searchState: data.searchState,
        speechCandidate: data.speechCandidate, playbackReviewed: false }
      setMessages([...visible, reply])
      if (request.readReply && request.playbackGeneration === bubbleGenRef.current
        && document.visibilityState !== 'hidden' && !requiresIndependentSpeechReview(reply)) {
        if (reply.state === 'DRAFT' && (readQuickReply || guest || (reply.speechCandidate?.available === true
          && reply.speechCandidate.reviewState === 'OWNER_REVIEW_ALLOWED'))) {
          void startBubbleTts(reply, visible.length, { resumeVersion, priorRealtimeReleased, requestedTrack })
        } else {
          setPlaybackError(langRef.current === 'en'
            ? 'Could not read this reply automatically. The text is available.'
            : '未能自动朗读，已保留文字回复。')
        }
      }
    } catch (caught) {
      if (requestRef.current !== request) return
      setChatError(timedOut ? c.timeout : (caught.name === 'AbortError' ? c.error : caught.message))
      setFailedTurn(request.retry)
      setMessages(visible.map((m, i) => i === visible.length - 1 ? { ...m, failed: true } : m))
    } finally {
      clearTimeout(timer)
      if (requestRef.current === request) {
        requestRef.current = null
        setAwaitingAutomaticRead(false)
        setBusy(false)
        if (!bubbleTtsRef.current?.duplexTrack) setDuplexTurn(false)
      }
    }
  }

  const portraitProps = { busy, frame: avatarFrame, mood: avatarMood, lang }
  const portrait = <JdtAvatar {...portraitProps} />
  const animatedPortrait = <JdtAvatar {...portraitProps} animated />
  const showVideo = talkingVideo?.url && videoEnabled
  const showLocalAvatar = threeD && !lipEnabled && !showVideo
  const portraitStage = (
    <Suspense fallback={animatedPortrait}>
      <JdtAvatarStage mouthRef={mouth} expressionRef={expressionRef} fallback={animatedPortrait} lang={lang} />
    </Suspense>
  )
  return <section className="jdt-workspace" aria-label={c.title}>
    <aside className="jdt-persona">
      <span className="jdt-eyebrow">SPIRITUAL PLANET / LING’ER</span>
      <span className="jdt-ai-badge">✦ {c.badge}</span>
      <h2>{c.name}<span> {c.tagline}</span></h2>
      <p>{c.intro}</p>
      <p className="jdt-disclosure">{c.disclosure}</p>
      {signedIn && <><button type="button" className="jdt-quiet" aria-expanded={features} onClick={() => toggleVoicePanel(false)}>{lang === 'en' ? 'Configure voice, memory and tools' : '设置语音、记忆与工具'}</button>
        {features && <JdtCapabilitiesPanel
          lang={lang} defaultOpen={quickVoiceOpen} defaultVoice={quickVoiceOpen}
          voiceGender={selectedVoiceGender} onVoiceGenderChange={voiceSelection ? changeVoiceGender : undefined}
          voiceGenderDisabled={busy || captureBusy}
          onInvalidate={invalidateCapabilities} onAvatarRuntime={setLipRuntime}
          onOptions={(value) => { options.current = value }}
          memoryChange={memoryChange} memoryRefresh={memoryRefresh}
        />}</>}
      {onOpenSafety && <button type="button" className="jdt-quiet" onClick={onOpenSafety}>{c.safety} ↗</button>}
    </aside>
    <div className="jdt-conversation">
      <header className="jdt-chat-header"><div><h3>{c.title}</h3><span role="status">{busy ? c.thinking : configured === null && canChat && !metaError ? c.loading : c.idle}</span></div>
        <button type="button" className="jdt-quiet" onClick={clearConversation}>{c.clear}</button></header>
      {playbackCue && <div className="jdt-notice" aria-label={lang === 'en' ? 'Provider-aligned audio text' : '音频逐字对齐文本'}>
        <small>{playbackCue.timing.normalization === 'PROVIDER_ORIGINAL'
          ? (lang === 'en' ? 'Original-text timing · audio-driven jaw, not phoneme visemes' : '原文逐字时间轴 · 音频张嘴，非音素口型')
          : (lang === 'en' ? 'Provider-normalized timing · audio-driven jaw, not phoneme visemes' : '服务商归一化文本时间轴 · 音频张嘴，非音素口型')}</small>
        <p>{playbackCue.timing.characters.slice(Math.max(0, playbackCue.index - 10), playbackCue.index).join('')}<mark>{playbackCue.character}</mark>{playbackCue.timing.characters.slice(playbackCue.index + 1, playbackCue.index + 11).join('')}</p>
      </div>}
      <div className="jdt-messages" role="log" aria-label={c.history} aria-live="polite" aria-relevant="additions">
        {!messages.length && <div className="jdt-welcome">
          <span aria-hidden="true">✦</span><h3>{c.greeting}</h3><p>{c.intro}</p>
          <div className="jdt-suggestions">
            {c.suggestions.map((text) => <button type="button" key={text} disabled={suggestionsDisabled}
              onClick={() => {
                replaceDraft(text)
                draftField.current?.focus()
              }}>{text} ↗</button>)}
          </div>
        </div>}
        {messages.map((m, index) => {
          const reviewBlocked = requiresIndependentSpeechReview(m)
          const readingThis = bubbleReadingIndex === index
          return <article key={index} className={`jdt-message ${m.role} ${readingThis ? 'is-speaking' : ''}`}>
            <small>{m.role === 'user' ? c.you : `${c.name} · ${c.draft}`}{m.failed ? ` · ${c.failed}` : ''}</small>
            <p>{m.content}</p>
            {m.sources?.length > 0 && <ul className="jdt-sources">{m.sources.filter((s) => typeof s.url === 'string' && SAFE_EXTERNAL_URL.test(s.url)).map((source) => <li key={source.id}><a href={source.url} target="_blank" rel="noopener noreferrer">[{source.id}] {source.title}</a></li>)}</ul>}
            {m.searchState === 'NO_RESULTS' && <small>{lang === 'en' ? 'Search returned no sources.' : '本次检索未找到来源。'}</small>}
            {!m.failed && !reviewBlocked && (
              <div className="jdt-bubble-actions">
                <button
                  type="button"
                  className={`jdt-bubble-tts ${readingThis ? 'is-speaking' : ''}`}
                  aria-pressed={readingThis}
                  disabled={pageHidden || (!readingThis && (busy || captureBusy))}
                  onClick={() => void toggleBubbleTts(m, index)}
                >
                  {lang === 'en'
                    ? (readingThis ? '⏹ Stop reading' : '🔊 Read aloud')
                    : (readingThis ? '⏹ 停止朗读' : '🔊 转语音朗读')}
                </button>
              </div>
            )}
            {m.speechCandidate?.available && <div className="jdt-playback"><label><input type="checkbox" checked={m.playbackReviewed} onChange={(e) => setMessages((previous) => previous.map((message, i) => i === index ? { ...message, playbackReviewed:e.target.checked } : message))} />{lang === 'en' ? 'I reviewed this answer; send it to the voice provider for private playback.' : '我已核对本条回答，同意发送给语音服务私下朗读。'}</label><button type="button" disabled={pageHidden || !m.playbackReviewed || busy || captureBusy} onClick={() => void speak(m, index)}>{lang === 'en' ? 'Read this answer' : '朗读本条回答'}</button></div>}
            {reviewBlocked && <small>{lang === 'en' ? 'Speech awaits independent content review.' : '朗读需独立人工内容审核。'}</small>}
          </article>
        })}
        {busy && <div className="jdt-thinking">
          <p>{c.thinking}</p>
          <button type="button" className="jdt-quiet" onClick={() => interruptTurn({ retryable: true })}>{c.stop}</button>
          {awaitingAutomaticRead && <button type="button" className="jdt-quiet" onClick={skipAutomaticRead}>
            {lang === 'en' ? 'Text only for this reply' : '本次仅显示文字'}
          </button>}
        </div>}
        <div ref={endRef} />
      </div>
      <div className="jdt-controls">
        {!canChat && <p role="status">{c.login}</p>}
        {(configured === false || metaError) && <div className="jdt-notice" role="alert"><span>{metaError ? c.metaError : c.unavailable}</span><button type="button" onClick={() => setAttempt((v) => v + 1)}>{c.reload}</button></div>}
        {chatError && <div className="jdt-notice" role="alert">
          <span>{chatError}</span>
          {failedTurn && <>
            <button type="button" disabled={retryDisabled} onClick={() => send(failedTurn)}>{c.retry}</button>
            <button type="button" disabled={!canEditFailedTurn} onClick={editFailedTurn}>{c.editFailed}</button>
          </>}
        </div>}
        {playbackError && <div className="jdt-notice" role="alert">{playbackError}</div>}
        <p id={privacyId} className="jdt-privacy">{guest ? c.guestPrivacy : c.privacy}</p>
        <label className="jdt-consent" htmlFor={consentId}><input id={consentId} type="checkbox" checked={consent} onChange={(e) => { setConsent(e.target.checked); if (!e.target.checked) clearConversation() }} />{c.consent}</label>
        {features && <div className="jdt-voice-controls">
          {(!consent || !audioConsent) && (
            <div className="jdt-wechat-auth-bar">
              <span>{lang === 'en' ? 'Confirm chat & mic consent to start voice talk:' : '开启微信式语音输入需确认对话与麦克风转写授权：'}</span>
              <button
                type="button"
                className="jdt-wechat-consent"
                onClick={() => { setConsent(true); setAudioConsent(true); setCaptureError('') }}
              >
                {lang === 'en' ? 'Agree & enable voice' : '一键同意并启用语音'}
              </button>
            </div>
          )}
          {guest && voiceSelection && <label>{lang === 'en' ? 'Reply voice' : '回答声线'}
            <select value={selectedVoiceGender} disabled={busy || captureBusy} onChange={(e) => changeVoiceGender(e.target.value)}>
              <option value="">{lang === 'en' ? 'System default' : '跟随系统'}</option>
              <option value="male">{lang === 'en' ? 'Male voice' : '男声'}</option>
              <option value="female">{lang === 'en' ? 'Female voice' : '女声'}</option>
            </select>
          </label>}
          {signedIn && <>
            <label><input type="checkbox" checked={lipEnabled} disabled={!consent || !lipRuntime?.configured} onChange={(e) => {
              stopBubbleTts()
              voice.current?.reset()
              setVideoConsent(false)
              setLipEnabled(e.target.checked)
            }} />{lang === 'en' ? 'Allow reviewed speech audio to be sent to the third-party avatar provider' : '允许将核对后朗读的语音发送给第三方数字人口型服务'}</label>
            {!lipRuntime?.configured && <p>{lang === 'en' ? 'Avatar playback awaits provider configuration and reviewed assets. Ordinary voice remains available.' : '口型服务或审核资产尚未配置，仍可使用普通语音。'}</p>}
            {videoConfig === 'CONFIGURED' ? <>
              <label><input type="checkbox" checked={videoEnabled}
                disabled={!consent || lipEnabled || playerFailed || talkingVideoDeleteState === 'DELETING'}
                onChange={(e) => setVideoConsent(e.target.checked)} />
                {lang === 'en'
                  ? 'For this chat, send Ling’er’s portrait and read-aloud audio to a third party to create lip-sync video.'
                  : '本次对话中，允许将灵儿头像和朗读音频发送给第三方生成口型视频。'}
              </label>
              <p>{lang === 'en'
                ? 'The service saves the portrait and temporarily stores clips. Turn this off to stop new uploads. Delete stored data below.'
                : '视频服务会保存头像、暂存视频。取消勾选可停止后续上传，已存数据可在下方删除。'}</p>
              {playerFailed && <p role="status">{lang === 'en'
                ? 'The video player failed to load. Uploads have stopped. Reload the page to try again.'
                : '口型播放器加载失败，已停止视频上传。刷新页面后可重试。'}</p>}
            </> : videoConfig === 'UNKNOWN' ? (
              <p role="status">{lang === 'en' ? 'Checking video settings…' : '正在检查口型视频配置…'}</p>
            ) : <>
              <p>{videoConfig === 'OFF'
                ? (lang === 'en' ? 'Photo video is not configured. You can still use voice and local 3D.' : '口型视频未配置，仍可使用朗读和本地 3D。')
                : (lang === 'en' ? 'Video settings are unavailable. Voice still works.' : '无法确认口型视频配置，仍可使用朗读。')}</p>
              <button type="button" className="jdt-quiet" onClick={() => setVideoConfig('UNKNOWN')}>
                {lang === 'en' ? 'Check photo video again' : '重新检查口型视频'}
              </button>
            </>}
            <button
              type="button"
              className="jdt-quiet"
              disabled={talkingVideoDeleteState === 'DELETING'}
              onClick={() => void deleteTalkingVideoData()}
            >{lang === 'en' ? 'Delete my talking-video data' : '删除我的口型视频数据'}</button>
            {talkingVideoDeleteState && <p role="status">{({
              DELETING: lang === 'en' ? 'Deleting stored media…' : '正在删除口型视频数据…',
              DELETED: lang === 'en' ? 'Your talking-video data was deleted.' : '已删除你的口型视频数据。',
              GRANT_FAILED: lang === 'en'
                ? 'Video could not be enabled. You can still use audio. Select the checkbox again later.'
                : '暂时无法开启口型视频，仍可普通朗读。请稍后重新勾选。',
              EXPIRED: lang === 'en'
                ? 'Video permission expired. Audio will keep playing. Select the checkbox again to resume video.'
                : '口型视频授权已失效，已切回普通朗读。需要时请重新勾选。',
              EMPTY: lang === 'en' ? 'No stored media was found for this account.' : '未找到当前账号的口型视频数据。',
              UNAVAILABLE: lang === 'en' ? 'The service is unavailable. Deletion could not be confirmed.' : '视频服务不可用，无法确认是否已删除。',
              ERROR: lang === 'en' ? 'Deletion did not complete. Please try again later.' : '删除未完成，请稍后重试。',
            })[talkingVideoDeleteState]}</p>}
          </>}
          <label><input type="checkbox" checked={audioConsent} onChange={(e) => { setAudioConsent(e.target.checked); if (!e.target.checked) { cancelRealtimeResume(); stopBubbleTts(); voice.current?.reset(); setCaptureError('') } }} />{lang === 'en' ? 'Allow microphone recording and upload for transcription; review the text before sending.' : '同意麦克风录音并上传转写，识别后核对文字再发送。'}</label>
          {signedIn && <label>{lang === 'en' ? 'Voice input mode' : '语音输入方式'} <select value={inputMode} onChange={(e) => changeInputMode(e.target.value)}><option value="recording">{lang === 'en' ? 'Recorded input / speech interruption' : '录音转写／说话打断'}</option><option value="livekit">{lang === 'en' ? 'LiveKit realtime (half duplex)' : 'LiveKit 实时（半双工）'}</option><option value="livekit-duplex">{lang === 'en' ? 'LiveKit duplex (microphone stays on during replies)' : 'LiveKit 双工（朗读时继续收音）'}</option></select></label>}
          {inputMode !== 'recording' && <Suspense fallback={null}><JdtRealtimeInput consent={consent && audioConsent} duplex={duplexMode} blocked={pageHidden || Boolean(pendingRecordingMic) || (!duplexTurn && (busy || bubbleReadingIndex !== null)) || ['SPEAKING','PREPARING_AUDIO','WAITING_FOR_TOUCH'].includes(voiceState)} lifecycle={realtimeInput.current} revision={voiceRevision} lang={lang} draft={input} onTranscript={replaceDraft} onStateChange={setRealtimeState} resumeRequest={realtimeResumeRequest} onCancelResume={cancelRealtimeResume} /></Suspense>}
          {pendingRecordingMic && <p role="status">{lang === 'en' ? 'Respond to the browser microphone prompt before starting realtime input.' : '请先处理浏览器的麦克风权限提示，再开始实时转写。'}</p>}
          {inputMode === 'recording' && <button type="button" className={`jdt-wechat-talk ${captureListening ? 'is-listening' : ''} ${captureState === 'TRANSCRIBING' ? 'is-transcribing' : ''}`} disabled={pageHidden || !consent || !audioConsent || !canChat || ['MIC_REQUESTED','TRANSCRIBING'].includes(captureState)} onClick={toggleRecording}>{recordingButtonLabel}</button>}
          <button type="button" disabled={pageHidden || sendDisabled} onClick={() => void send(null, { readReply: true })}>{lang === 'en' ? 'Ask and hear reply' : '发出并听回复'}</button>
          {inputMode === 'livekit' && audioConsent && realtimeState === 'LISTENING' && <button type="button" disabled={pageHidden || sendDisabled} onClick={() => void send(null, { readReply: true, resumeRealtime: true })}>{lang === 'en' ? 'Ask, hear the reply, then resume listening' : '发出并听回复，听完继续转写'}</button>}
          <button type="button" onClick={() => { stopBubbleTts(); voice.current?.interrupt(); interruptTurn(); setVoiceRevision((value) => value + 1) }}>{lang === 'en' ? 'Interrupt' : '打断'}</button>
          <button type="button" onClick={() => { stopBubbleTts(); voice.current?.reset(); setCaptureError(''); setPlaybackError(''); interruptTurn(); setVoiceRevision((value) => value + 1) }}>{lang === 'en' ? 'Cancel voice' : '取消语音'}</button>
          {voiceState === 'WAITING_FOR_TOUCH' && <p role="status">{lang === 'en' ? 'Tap the avatar to allow audio playback, or cancel.' : '请轻点人物播放声音，或取消本次朗读。'}</p>}
          <span role="status">{({ IDLE:lang === 'en' ? 'Voice idle' : '语音空闲', MIC_REQUESTED:lang === 'en' ? 'Requesting microphone' : '正在申请麦克风', LISTENING:lang === 'en' ? 'Listening; sustained speech interrupts playback' : '正在录音；持续说话可打断朗读', WAITING_FOR_SPEECH:waitingForSpeechLabel, AWAITING_RELEASE:releaseRecordingLabel, TRANSCRIBING:lang === 'en' ? 'Transcribing' : '正在转写', PREPARING_AUDIO:lang === 'en' ? 'Preparing audio' : '正在生成语音', SPEAKING:lang === 'en' ? 'Speaking' : '正在朗读', ERROR:lang === 'en' ? 'Voice unavailable; use text' : '语音未完成，可使用文字' })[displayedVoiceState]}</span>
        </div>}
        {captureError && <div className="jdt-notice">
          <span role="alert">{captureError}</span>
          {transcriptionRetryAvailable && consent && audioConsent && !pageHidden && <>
            <p>{lang === 'en'
              ? 'This page keeps the clip for 30 seconds. Retrying uploads it once more.'
              : '录音在当前页面保留 30 秒，重试会再次上传。'}</p>
            <button type="button" onClick={retryVoiceTranscription} disabled={busy || captureBusy}>
              {lang === 'en' ? 'Retry transcription' : '重试转写'}
            </button>
            <button type="button" onClick={() => {
              discardCapture()
              draftField.current?.focus()
            }}>{lang === 'en' ? 'Discard recording' : '丢弃录音'}</button>
          </>}
        </div>}
        <form className="jdt-compose-form" onSubmit={(e) => { e.preventDefault(); void send() }} onKeyDown={handleComposeKeyDown}>
          {canChat && <div className="jdt-compose-toolbar">
            {quickVoiceActive && <button
              ref={holdButton}
              type="button"
              className={`jdt-hold-to-talk ${captureListening ? 'is-listening' : ''}`}
              disabled={pageHidden || !consent || !audioConsent}
              aria-label={lang === 'en' ? 'Hold to talk' : '按住说话'}
              onPointerDown={beginHeldRecording}
              onPointerMove={(event) => finishHeldRecording(event, 'move')}
              onPointerUp={(event) => finishHeldRecording(event)}
              onPointerCancel={(event) => finishHeldRecording(event, 'cancel')}
              onLostPointerCapture={(event) => finishHeldRecording(event, 'cancel')}
              onContextMenu={(event) => event.preventDefault()}
              onClick={(event) => {
                if (event.detail === 0 && !heldRecording.current && (!captureBusy || canFinishRecording)) toggleRecording({ hold: true })
              }}
            >{captureListening
                ? (lang === 'en' ? 'Recording…' : '正在录音…')
                : awaitingRelease ? (lang === 'en' ? 'Recording limit reached' : '已达录音上限')
                  : (lang === 'en' ? 'Hold to talk' : '按住说话')}</button>}
            {canCancelCapture && <button type="button" ref={cancelCaptureButton}
              className="jdt-compose-secondary" aria-keyshortcuts="Escape"
              onClick={() => discardCapture({ restoreFocus: true })}>
              {isTranscribing
                ? (lang === 'en' ? 'Cancel transcription' : '取消转写')
                : (lang === 'en' ? 'Cancel recording' : '取消录音')}
            </button>}
            <button type="button" className="jdt-compose-secondary" disabled={captureBusy} onClick={toggleVoiceComposer}>
              {lang === 'en' ? (voiceComposer ? 'Switch to text' : 'Switch to voice') : (voiceComposer ? '切换文字' : '切换语音')}
            </button>
            <button type="button" className={`jdt-voice-entry ${features ? 'is-open' : ''}`} aria-expanded={features} onClick={() => toggleVoicePanel(true)}>
              {lang === 'en' ? (features ? 'Hide voice settings' : 'Enable voice settings') : (features ? '收起语音设置' : '开启语音设置')}
            </button>
          </div>}
          {quickVoiceActive && <div className="jdt-compose-voice-help">
            {!features && voiceSelection && <label className="jdt-quick-voice">
              {lang === 'en' ? 'Reply voice' : '回答声线'}
              <select value={selectedVoiceGender} disabled={busy || captureBusy} onChange={(e) => changeVoiceGender(e.target.value)}>
                <option value="">{lang === 'en' ? 'System default' : '跟随系统'}</option>
                <option value="male">{lang === 'en' ? 'Male voice' : '男声'}</option>
                <option value="female">{lang === 'en' ? 'Female voice' : '女声'}</option>
              </select>
            </label>}
            {!audioConsent && <>
              <span>{lang === 'en' ? 'Allow recording and upload for transcription.' : '录音将上传转写，发送前可核对文字。'}</span>
              <button type="button" className="jdt-compose-secondary" onClick={() => setAudioConsent(true)}>
                {lang === 'en' ? 'Allow recording and transcription' : '同意录音转写'}
              </button>
            </>}
            {captureBusy && <span role="status">{isTranscribing
              ? (lang === 'en' ? 'Transcribing to draft…' : '正在转写到草稿…')
              : captureState === 'MIC_REQUESTED'
                ? (lang === 'en' ? 'Requesting microphone access…' : '正在申请麦克风权限…')
                : (awaitingRelease ? releaseRecordingLabel : (lang === 'en' ? 'Release to transcribe. Slide up or press Esc to cancel. Keyboard users can press again to finish.' : '松手后转写，上滑或按 Esc 取消。键盘可再次按键结束。'))}</span>}
            {audioConsent && !captureBusy && canceledCapture && <span role="status">{canceledCapture === 'transcription'
              ? (lang === 'en' ? 'Transcription canceled' : '已取消转写')
              : (lang === 'en' ? 'Recording canceled' : '已取消录音')}</span>}
            {audioConsent && !captureBusy && !canceledCapture && <span role="status">{displayedVoiceState === 'SPEAKING' || displayedVoiceState === 'PREPARING_AUDIO'
              ? (lang === 'en' ? 'Hold to interrupt the reply.' : '按住说话可打断朗读。')
              : (lang === 'en' ? 'Send a voice draft to hear the reply.' : '确认发送转写稿后，自动朗读回复。')}</span>}
          </div>}
          <div className="jdt-compose-avatar">
            <div className="jdt-compose-avatar-view">
              {showVideo ? (
                <Suspense fallback={animatedPortrait}>
                  <JdtTalkingVideoPlayer
                    fallback={animatedPortrait}
                    videoUrl={talkingVideo.url}
                    posterUrl={JDT_PORTRAIT_URL}
                    mediaElement={talkingVideo.mediaElement || null}
                    status={talkingVideo.status}
                    onFirstFrame={talkingVideo.onFirstFrame}
                    lang={lang}
                    muted
                    onEnded={clearTalkingVideo}
                    onError={invalidateTalkingVideo}
                  />
                </Suspense>
              ) : showLocalAvatar && avatarModel === 'expressive' ? (
                <Suspense fallback={portraitStage}>
                  <ExpressiveAvatarStage
                    manifestUrl={EXPRESSIVE_AVATAR_MANIFEST_PATH}
                    expressionRef={expressionRef}
                    allowDevOnly={import.meta.env.MODE !== 'production'}
                    lang={lang}
                    fallback={portraitStage}
                  />
                </Suspense>
              ) : showLocalAvatar ? portraitStage : portrait}
              {lipEnabled && <div
                className="jdt-compose-lipsync"
                ref={lipHost}
                aria-label={lang === 'en' ? 'Same-audio avatar playback' : '同音频口型播放区域'}
              />}
            </div>
            <div className="jdt-compose-avatar-actions">
              {showLocalAvatar ? (
                <select
                  className="jdt-quiet"
                  style={{ maxWidth: '100%', colorScheme: 'dark' }}
                  aria-label={lang === 'en' ? '3D avatar' : '3D 形象'}
                  value={avatarModel}
                  onChange={event => setAvatarModel(event.target.value)}
                >
                  <option value="portrait">{lang === 'en' ? 'Ling’er' : '灵儿原貌'}</option>
                  <option value="expressive">{lang === 'en' ? 'Generic' : '通用模型'}</option>
                </select>
              ) : <span>{c.name}</span>}
              {preparingTalkingVideo && videoEnabled && <>
                <span role="status" className="jdt-talking-video-status" data-talking-video="GENERATING">
                  {lang === 'en' ? 'Preparing lip-sync video…' : '正在生成口型视频…'}
                </span>
                <button type="button" className="jdt-quiet" onClick={clearTalkingVideo}>
                  {lang === 'en' ? 'Play audio now' : '直接朗读'}
                </button>
              </>}
              <button
                type="button"
                className={`jdt-quiet jdt-3d-toggle ${threeD && !lipEnabled ? 'is-active' : ''}`}
                aria-pressed={threeD && !lipEnabled}
                onClick={() => {
                  if (lipEnabled) {
                    stopBubbleTts()
                    voice.current?.reset()
                    setLipEnabled(false)
                    setThreeD(true)
                  } else {
                    setThreeD(!threeD)
                  }
                }}
              >{lang === 'en'
                  ? (threeD && !lipEnabled ? 'Close 3D preview' : 'Enable 3D preview')
                  : (threeD && !lipEnabled ? '关闭 3D 预览' : '启用 3D 预览')}</button>
              {lipEnabled && <small>{lang === 'en'
                ? 'The avatar loads when a reviewed answer is played. Its audio is sent to the avatar provider.'
                : '核对回答并朗读时加载人物；该段语音将发送给口型服务。'}</small>}
            </div>
          </div>
          <textarea ref={draftField} aria-label={c.input} aria-describedby={draftOverLimit ? `${privacyId} ${draftLimitId}` : privacyId}
            aria-invalid={draftOverLimit || undefined} maxLength={DRAFT_LIMIT} rows={2} value={input} placeholder={c.placeholder}
            onChange={(e) => {
              const text = e.target.value
              setDraft((draft) => ({ text, recorded: Boolean(text.trim()) && draft.recorded }))
            }} onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() }
            }} />
          <div className="jdt-send-row">
            <button type="submit" disabled={sendDisabled}>{c.send} ↑</button>
          </div>
        </form>
        {draftOverLimit && <p id={draftLimitId} className="jdt-notice" role="status">{lang === 'en'
          ? `The draft exceeds ${DRAFT_LIMIT} characters. Shorten it to send.`
          : `草稿超过 ${DRAFT_LIMIT} 字符，删减后即可发送。`}</p>}
        <div className="jdt-input-help"><span>{c.help}</span><span>{input.length}/{DRAFT_LIMIT}</span></div>
      </div>
    </div>
  </section>
}

export default function JdtChat(props) {
  // Account/tenant changes unmount the entire ephemeral conversation, including pending requests.
  const identity = JSON.stringify([props.user?.id, props.user?.email, props.user?.tenant_id, props.user?.tenantId, props.allowGuest])
  return <JdtConversation key={identity} {...props} />
}
