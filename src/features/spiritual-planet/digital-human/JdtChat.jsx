import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { API_BASE, authFetchInit, bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { useLang } from '../../../i18n/LanguageContext'
import { JdtVoiceSession } from './JdtVoiceSession'
import JdtCapabilitiesPanel from './JdtCapabilitiesPanel'
import CharacterPortrait from './CharacterPortrait'
import './jdt.css'

const JdtAvatarStage = lazy(() => import('./JdtAvatarStage'))
const JdtRealtimeInput = lazy(() => import('./JdtRealtimeInput'))
const DRAFT_LIMIT = 4000

const COPY = {
  zh: {
    name: '小迪', title: '和小迪聊聊', tagline: '一个话题，开启新的想法。', badge: 'AI 数字人',
    intro: '生活、学习、工作、科技、创作或信仰，都可以从这里聊起。',
    disclosure: '小迪是 AI，回答可能出错；不能替代真人关系、牧养或专业帮助。信仰与敏感内容均为未经人工审核的草稿。',
    privacy: '对话仅保留在当前页面；最近最多 16 条消息会发送给 AI 服务处理。请勿输入密码、身份信息或私密叙述。清空或离开后不保留聊天记录。',
    consent: '我同意将本次对话发送给 AI 服务，并知晓上述边界。',
    login: '请先登录，再与小迪对话。', loading: '正在连接', idle: '文字对话', thinking: '小迪正在思考…',
    unavailable: '小迪的 AI 服务尚未配置，请稍后再试。', metaError: '暂时无法读取 AI 服务状态。',
    reload: '重新连接', placeholder: '有什么想和小迪聊的？', input: '发给小迪的消息',
    send: '发送', clear: '清空会话', retry: '重试这条消息', failed: '未完成',
    timeout: '请求超时，上次是否完成未确认。你可以主动重试。', error: '小迪暂时无法回应，请稍后重试。',
    invalid: '未收到有效的小迪回答，请稍后重试。', draft: 'AI 草稿 · 待核实',
    safety: '打开安全帮助', history: '与小迪的对话', you: '你', help: 'Enter 发送 · Shift + Enter 换行',
    greeting: '你好，我是小迪。今天想聊些什么？',
    suggestions: ['帮我安排一周学习计划', '和我聊聊最近的压力', '解释一个有趣的科技概念', '一起讨论一个信仰问题'],
  },
  en: {
    name: 'Xiaodi', title: 'Talk with Xiaodi', tagline: 'One conversation. A new perspective.', badge: 'AI digital human',
    intro: 'Talk about life, learning, work, technology, creativity or faith.',
    disclosure: 'Xiaodi is AI and can be wrong. It cannot replace real relationships, pastoral care or professional help. Faith and sensitive content remain drafts without human approval.',
    privacy: 'Chat stays on this page only. Up to 16 recent messages are sent to the AI service. Avoid passwords, identifying details and private narratives. Clearing or leaving removes this page’s chat.',
    consent: 'I agree to send this conversation to the AI service and understand these boundaries.',
    login: 'Please sign in to talk with Xiaodi.', loading: 'Connecting', idle: 'Text conversation', thinking: 'Xiaodi is thinking…',
    unavailable: 'Xiaodi’s AI service is not configured yet. Please try again later.', metaError: 'Unable to check the AI service.',
    reload: 'Reconnect', placeholder: 'What would you like to talk about?', input: 'Message to Xiaodi',
    send: 'Send', clear: 'Clear conversation', retry: 'Retry this message', failed: 'Unfinished',
    timeout: 'Request timed out; completion is unconfirmed. You can retry explicitly.', error: 'Xiaodi could not respond. Please try again.',
    invalid: 'No valid Xiaodi reply was received. Please try again.', draft: 'AI draft · verify before use',
    safety: 'Open safety support', history: 'Conversation with Xiaodi', you: 'You', help: 'Enter to send · Shift + Enter for a new line',
    greeting: 'Hi, I’m Xiaodi. What’s on your mind today?',
    suggestions: ['Help me plan a week of learning', 'Let’s talk about everyday stress', 'Explain an interesting technology concept', 'Let’s discuss a question about faith'],
  },
}

function JdtAvatar({ busy, lang = 'zh' }) {
  const english = lang === 'en'
  return <div className={`jdt-avatar ${busy ? 'is-thinking' : ''}`} data-visual-source="david" data-persona="jdt" style={{ position:'relative' }}>
    <CharacterPortrait characterId="david" name={english ? 'Xiaodi' : '小迪'} size={260} compact={false} context="xiaodi" />
    <svg viewBox="0 0 240 240" focusable="false" aria-hidden="true" style={{ position:'absolute', top:0, left:0, pointerEvents:'none', aspectRatio:'1 / 1' }}>
      <circle cx="120" cy="120" r="116" fill="none" stroke="#79d9d5" strokeOpacity={busy ? '.6' : '.17'} />
      <circle className="jdt-orbit-dot" cx="210" cy="93" r="5" fill="#b1f3df" />
    </svg>
    <p>{english ? 'Reusing David’s artistic portrait · the conversational persona remains Xiaodi' : '复用大卫艺术肖像 · 对话角色仍为小迪'}</p>
  </div>
}

function JdtConversation({ user, onOpenSafety }) {
  const { lang } = useLang()
  const c = COPY[lang === 'en' ? 'en' : 'zh']
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [configured, setConfigured] = useState(null)
  const [metaError, setMetaError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [chatError, setChatError] = useState('')
  const [captureError, setCaptureError] = useState('')
  const [playbackError, setPlaybackError] = useState('')
  const [failedTurn, setFailedTurn] = useState(null)
  const [features, setFeatures] = useState(false), [threeD, setThreeD] = useState(false)
  const [audioConsent, setAudioConsent] = useState(false), [voiceState, setVoiceState] = useState('IDLE')
  const [captureState, setCaptureState] = useState('IDLE')
  const captureBusy = ['MIC_REQUESTED', 'LISTENING', 'TRANSCRIBING'].includes(captureState)
  const displayedVoiceState = captureBusy || voiceState === 'IDLE' ? captureState : voiceState
  const [inputMode, setInputMode] = useState('recording'), [voiceRevision, setVoiceRevision] = useState(0)
  const [playbackCue, setPlaybackCue] = useState(null)
  const [lipRuntime, setLipRuntime] = useState(null), [lipEnabled, setLipEnabled] = useState(false)
  const lipHost = useRef(null)
  const voice = useRef(null), mouth = useRef(0), options = useRef(null)
  const requestRef = useRef(null)
  const sending = useRef(false)
  const endRef = useRef(null)
  const consentId = useId()
  const privacyId = useId()
  const signedIn = Boolean(user?.id || user?.email)

  useEffect(() => {
    if (!signedIn) return undefined
    let active = true
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(); if (active) setMetaError(true) }, 10000)
    setConfigured(null); setMetaError(false)
    fetch(`${API_BASE}/agent/meta`, authFetchInit(getToken(), {
      signal: controller.signal, cache: 'no-store', headers: bearerHeaders(getToken()),
    })).then(async (response) => {
      if (!response.ok) throw new Error('metadata unavailable')
      const data = await response.json()
      if (typeof data.jdtConfigured !== 'boolean') throw new Error('invalid metadata')
      if (!controller.signal.aborted) setConfigured(data.jdtConfigured)
    }).catch(() => { if (!controller.signal.aborted) setMetaError(true) })
      .finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [signedIn, attempt])

  useEffect(() => () => { requestRef.current?.abort(); requestRef.current = null; voice.current?.dispose(); voice.current = null }, [])
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [messages, busy])

  function clearConversation() {
    requestRef.current?.abort(); requestRef.current = null; sending.current = false
    setMessages([]); setInput(''); setBusy(false); setChatError(''); setFailedTurn(null)
    setCaptureError(''); setPlaybackError('')
    setLipEnabled(false)
    voice.current?.reset()
    setVoiceRevision((value) => value + 1)
  }

  function interruptTurn() {
    if (!requestRef.current) return
    requestRef.current.abort(); requestRef.current = null; sending.current = false; setBusy(false)
    setMessages((previous) => previous.map((m, i) => i === previous.length - 1 && m.role === 'user' ? { ...m, failed: true } : m))
    setFailedTurn(null); setChatError('')
  }

  function invalidateCapabilities() {
    interruptTurn(); voice.current?.reset()
    setFailedTurn(null); setChatError(''); setPlaybackError('')
    setVoiceRevision((value) => value + 1)
    setMessages((previous) => previous.map((m) => ({ ...m, speechCandidate: null, playbackReviewed: false })))
  }

  function voiceSession() {
    if (!voice.current) voice.current = new JdtVoiceSession({ onState: setVoiceState, onCaptureState: setCaptureState,
      onTranscript: (text) => setInput((draft) => {
        const separator = draft && !/\s$/u.test(draft) ? '\n' : ''
        const remaining = DRAFT_LIMIT - draft.length - separator.length
        const addition = text.slice(0, Math.max(0, remaining)).replace(/[\uD800-\uDBFF]$/u, '')
        return addition ? draft + separator + addition : draft
      }),
      onInterrupt: () => { setPlaybackError(''); interruptTurn() },
      onCaptureError: (caught) => setCaptureError(caught.message),
      onError: (caught) => setPlaybackError(caught.message), onMouth: (energy) => { mouth.current = energy }, onCue: setPlaybackCue })
    return voice.current
  }

  function toggleRecording() {
    if (captureState === 'LISTENING') {
      voiceSession().stopCapture()
      return
    }
    setCaptureError('')
    void voiceSession().startCapture({ consent: audioConsent }).catch((caught) => setCaptureError(caught.message))
  }

  async function speak(message, index) {
    if (captureBusy || !message.playbackReviewed || !message.speechCandidate?.available) return
    setPlaybackError('')
    const candidate = message.speechCandidate
    // The server grant is single-use and bound to this exact answer, owner, tenant and voice.
    setMessages((previous) => previous.map((m, i) => i === index ? { ...m, speechCandidate: null } : m))
    let player
    const host = lipHost.current, digest = lipRuntime?.voiceProfileSha256
    const presenter = lipEnabled && lipRuntime?.configured ? {
      play: async (buffer, signal, callbacks) => {
        const { JdtLipSyncPlayer } = await import('./JdtLipSyncPlayer')
        if (signal.aborted || !host || host !== lipHost.current) throw new DOMException('Cancelled', 'AbortError')
        player = new JdtLipSyncPlayer({ host, requestSession: async (tokenSignal) => {
          const result = await fetch(`${API_BASE}/agent/jdt/avatar/token`, authFetchInit(getToken(), {
            method: 'POST', signal: tokenSignal, cache: 'no-store', headers: bearerHeaders(getToken(), { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ avatarConsent: true, voiceProfileSha256: digest }),
          }))
          const data = await result.json()
          if (!result.ok) throw new Error(typeof data.detail === 'string' ? data.detail : c.error)
          return data
        } })
        await player.play(buffer, signal, callbacks)
      },
      stop: () => player?.stop(),
    } : null
    await voiceSession().play(async (signal) => {
      const response = await fetch(`${API_BASE}/agent/jdt/speech`, authFetchInit(getToken(), {
        method:'POST', signal, cache:'no-store', headers:bearerHeaders(getToken(), {'Content-Type':'application/json'}),
        body:JSON.stringify({ token:candidate.token, text:message.content, privatePlaybackConfirmed:true, withTiming:true }),
      }))
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(typeof data.detail === 'string' ? data.detail : c.error) }
      const contentType = response.headers.get('content-type') || ''
      if (contentType.startsWith('audio/')) return response.arrayBuffer()
      if (!contentType.startsWith('application/json')) throw new Error(c.invalid)
      const bundle = await response.json()
      if (bundle.contentType !== 'audio/mpeg' || typeof bundle.audioBase64 !== 'string'
        || bundle.audioBase64.length > 11184812 || !/^[a-f0-9]{64}$/.test(bundle.audioSha256)) throw new Error(c.invalid)
      const decoded = atob(bundle.audioBase64)
      if (decoded.length < 64 || decoded.length > 8 * 1024 * 1024) throw new Error(c.invalid)
      const bytes = Uint8Array.from(decoded, (char) => char.charCodeAt(0)).buffer
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), (byte) => byte.toString(16).padStart(2, '0')).join('')
      const timing = bundle.originalTiming ?? bundle.timing
      if (digest !== bundle.audioSha256 || !timing) throw new Error(c.invalid)
      return { bytes, timing }
    }, { presenter })
  }

  async function send(retry = null) {
    if (sending.current || !signedIn || !consent || configured !== true) return
    const text = retry?.text || input.trim()
    if (!text || text.length > DRAFT_LIMIT) return
    voice.current?.reset()
    setCaptureError(''); setPlaybackError('')
    const history = retry?.history || messages.filter((m) => !m.failed).map(({ role, content }) => ({ role, content }))
    // Keep the preceding assistant/user pair boundaries and append this user turn.
    const context = [...history.slice(-14), { role: 'user', content: text }]
    const visible = retry ? messages.map((m, index) => index === messages.length - 1 ? { ...m, failed: false } : m) : [...messages, { role: 'user', content: text }]
    const controller = new AbortController()
    requestRef.current = controller; sending.current = true
    if (!retry) setInput('')
    setMessages(visible); setBusy(true); setChatError(''); setFailedTurn(null)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, 35000)
    try {
      const response = await fetch(`${API_BASE}/agent/chat`, authFetchInit(getToken(), {
        method: 'POST', signal: controller.signal,
        headers: bearerHeaders(getToken(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ agent: 'jdt', messages: context, consent: true, ...(options.current || {}) }),
      }))
      const data = await response.json().catch(() => ({}))
      if (requestRef.current !== controller) return
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : c.error)
      if (data.agent !== 'jdt' || typeof data.reply !== 'string' || !data.reply.trim()
        || data.contentReviewState !== 'UNREVIEWED_AI_DRAFT' || data.speechApproved !== false) throw new Error(c.invalid)
      setMessages([...visible, { role: 'assistant', content: data.reply, state: data.state,
        sources: Array.isArray(data.sources) ? data.sources : [], searchState: data.searchState,
        speechCandidate: data.speechCandidate, playbackReviewed: false }])
    } catch (caught) {
      if (requestRef.current !== controller) return
      setChatError(timedOut ? c.timeout : (caught.name === 'AbortError' ? c.error : caught.message))
      setFailedTurn({ text, history })
      setMessages(visible.map((m, i) => i === visible.length - 1 ? { ...m, failed: true } : m))
    } finally {
      clearTimeout(timer)
      if (requestRef.current === controller) {
        requestRef.current = null; sending.current = false; setBusy(false)
      }
    }
  }

  return <section className="jdt-workspace" aria-label={c.title}>
    <aside className="jdt-persona">
      <span className="jdt-eyebrow">SPIRITUAL PLANET / XIAODI</span>
      {lipEnabled ? <figure><div ref={lipHost} aria-label={lang === 'en' ? 'Same-audio avatar playback' : '同音频口型播放区域'} /><figcaption>{lang === 'en' ? 'The avatar loads when a reviewed answer is played. Its audio is sent to the avatar provider.' : '核对回答并朗读时加载人物；该段语音将发送给口型服务。'}</figcaption></figure>
        : threeD ? <Suspense fallback={<JdtAvatar busy={busy} lang={lang} />}><JdtAvatarStage mouthRef={mouth} lang={lang} /></Suspense> : <JdtAvatar busy={busy} lang={lang} />}
      <button type="button" className="jdt-quiet" onClick={() => { voice.current?.reset(); setLipEnabled(false); setThreeD((value) => !value) }}>{lang === 'en' ? (threeD ? 'Close 3D preview' : 'Enable 3D preview') : (threeD ? '关闭 3D 预览' : '启用 3D 预览')}</button>
      <span className="jdt-ai-badge">✦ {c.badge}</span>
      <h2>{c.name}<span> {c.tagline}</span></h2>
      <p>{c.intro}</p>
      <p className="jdt-disclosure">{c.disclosure}</p>
      {signedIn && <><button type="button" className="jdt-quiet" aria-expanded={features} onClick={() => { if (features) { options.current = null; voice.current?.reset(); setCaptureError(''); setPlaybackError(''); setLipEnabled(false); setLipRuntime(null) } setFeatures((value) => !value) }}>{lang === 'en' ? 'Configure voice, memory and tools' : '设置语音、记忆与工具'}</button>
        {features && <JdtCapabilitiesPanel lang={lang} onInvalidate={invalidateCapabilities} onAvatarRuntime={setLipRuntime} onOptions={(value) => { options.current = value }} />}</>}
      {onOpenSafety && <button type="button" className="jdt-quiet" onClick={onOpenSafety}>{c.safety} ↗</button>}
    </aside>
    <div className="jdt-conversation">
      <header className="jdt-chat-header"><div><h3>{c.title}</h3><span role="status">{busy ? c.thinking : configured === null && signedIn && !metaError ? c.loading : c.idle}</span></div>
        <button type="button" className="jdt-quiet" onClick={clearConversation}>{c.clear}</button></header>
      {playbackCue && <div className="jdt-notice" aria-label={lang === 'en' ? 'Provider-aligned audio text' : '音频逐字对齐文本'}>
        <small>{playbackCue.timing.normalization === 'PROVIDER_ORIGINAL'
          ? (lang === 'en' ? 'Original-text timing · audio-driven jaw, not phoneme visemes' : '原文逐字时间轴 · 音频张嘴，非音素口型')
          : (lang === 'en' ? 'Provider-normalized timing · audio-driven jaw, not phoneme visemes' : '服务商归一化文本时间轴 · 音频张嘴，非音素口型')}</small>
        <p>{playbackCue.timing.characters.slice(Math.max(0, playbackCue.index - 10), playbackCue.index).join('')}<mark>{playbackCue.character}</mark>{playbackCue.timing.characters.slice(playbackCue.index + 1, playbackCue.index + 11).join('')}</p>
      </div>}
      <div className="jdt-messages" role="log" aria-label={c.history} aria-live="polite" aria-relevant="additions">
        {!messages.length && <div className="jdt-welcome"><span aria-hidden="true">✦</span><h3>{c.greeting}</h3><p>{c.intro}</p><div className="jdt-suggestions">{c.suggestions.map((text) => <button type="button" key={text} onClick={() => setInput(text)}>{text} ↗</button>)}</div></div>}
        {messages.map((m, index) => <article key={index} className={`jdt-message ${m.role}`}><small>{m.role === 'user' ? c.you : `${c.name} · ${c.draft}`}{m.failed ? ` · ${c.failed}` : ''}</small><p>{m.content}</p>
          {m.sources?.length > 0 && <ul className="jdt-sources">{m.sources.filter((s) => typeof s.url === 'string' && /^https:\/\/[^\s]+$/i.test(s.url)).map((source) => <li key={source.id}><a href={source.url} target="_blank" rel="noopener noreferrer">[{source.id}] {source.title}</a></li>)}</ul>}
          {m.searchState === 'NO_RESULTS' && <small>{lang === 'en' ? 'Search returned no sources.' : '本次检索未找到来源。'}</small>}
          {m.speechCandidate?.available && <div className="jdt-playback"><label><input type="checkbox" checked={m.playbackReviewed} onChange={(e) => setMessages((previous) => previous.map((message, i) => i === index ? { ...message, playbackReviewed:e.target.checked } : message))} />{lang === 'en' ? 'I reviewed this answer; send it to the voice provider for private playback.' : '我已核对本条回答，同意发送给语音服务私下朗读。'}</label><button type="button" disabled={!m.playbackReviewed || busy || captureBusy} onClick={() => void speak(m, index)}>{lang === 'en' ? 'Read this answer' : '朗读本条回答'}</button></div>}
          {m.speechCandidate?.reviewState === 'INDEPENDENT_REVIEW_REQUIRED' && <small>{lang === 'en' ? 'Speech awaits independent content review.' : '朗读需独立人工内容审核。'}</small>}
        </article>)}
        {busy && <p className="jdt-thinking">{c.thinking}</p>}
        <div ref={endRef} />
      </div>
      <div className="jdt-controls">
        {!signedIn && <p role="status">{c.login}</p>}
        {(configured === false || metaError) && <div className="jdt-notice" role="alert"><span>{metaError ? c.metaError : c.unavailable}</span><button type="button" onClick={() => setAttempt((v) => v + 1)}>{c.reload}</button></div>}
        {chatError && <div className="jdt-notice" role="alert"><span>{chatError}</span>{failedTurn && <button type="button" disabled={busy || !consent} onClick={() => send(failedTurn)}>{c.retry}</button>}</div>}
        {playbackError && <div className="jdt-notice" role="alert">{playbackError}</div>}
        <p id={privacyId} className="jdt-privacy">{c.privacy}</p>
        <label className="jdt-consent" htmlFor={consentId}><input id={consentId} type="checkbox" checked={consent} onChange={(e) => { setConsent(e.target.checked); if (!e.target.checked) clearConversation() }} />{c.consent}</label>
        {features && <div className="jdt-voice-controls">
          <label><input type="checkbox" checked={lipEnabled} disabled={!consent || !lipRuntime?.configured} onChange={(e) => { voice.current?.reset(); setLipEnabled(e.target.checked) }} />{lang === 'en' ? 'Allow reviewed speech audio to be sent to the third-party avatar provider' : '允许将核对后朗读的语音发送给第三方数字人口型服务'}</label>
          {!lipRuntime?.configured && <p>{lang === 'en' ? 'Avatar playback awaits provider configuration and reviewed assets. Ordinary voice remains available.' : '口型服务或审核资产尚未配置，仍可使用普通语音。'}</p>}
          <label><input type="checkbox" checked={audioConsent} onChange={(e) => { setAudioConsent(e.target.checked); if (!e.target.checked) { voice.current?.reset(); setCaptureError('') } }} />{lang === 'en' ? 'Allow microphone recording and upload for transcription; review the text before sending.' : '同意麦克风录音并上传转写，识别后核对文字再发送。'}</label>
          <label>{lang === 'en' ? 'Voice input mode' : '语音输入方式'} <select value={inputMode} onChange={(e) => { voice.current?.reset(); setCaptureError(''); setVoiceRevision((value) => value + 1); setInputMode(e.target.value) }}><option value="recording">{lang === 'en' ? 'Recorded input / speech interruption' : '录音转写／说话打断'}</option><option value="livekit">{lang === 'en' ? 'LiveKit realtime (half duplex)' : 'LiveKit 实时（半双工）'}</option></select></label>
          {inputMode === 'livekit' && <Suspense fallback={null}><JdtRealtimeInput consent={consent && audioConsent} blocked={busy || ['SPEAKING','PREPARING_AUDIO','WAITING_FOR_TOUCH'].includes(voiceState)} revision={voiceRevision} lang={lang} draft={input} onTranscript={(text) => setInput(text)} /></Suspense>}
          {inputMode === 'recording' && <button type="button" disabled={!consent || !audioConsent || !signedIn || ['MIC_REQUESTED','TRANSCRIBING'].includes(captureState)} onClick={toggleRecording}>{lang === 'en' ? (captureState === 'LISTENING' ? 'Finish recording' : 'Start recording / listen to interrupt') : (captureState === 'LISTENING' ? '结束录音' : '开始录音／监听打断')}</button>}
          {captureError && <div className="jdt-notice" role="alert">{captureError}</div>}
          <button type="button" onClick={() => { voice.current?.interrupt(); interruptTurn(); setVoiceRevision((value) => value + 1) }}>{lang === 'en' ? 'Interrupt' : '打断'}</button>
          <button type="button" onClick={() => { voice.current?.reset(); setCaptureError(''); setPlaybackError(''); interruptTurn(); setVoiceRevision((value) => value + 1) }}>{lang === 'en' ? 'Cancel voice' : '取消语音'}</button>
          {voiceState === 'WAITING_FOR_TOUCH' && <p role="status">{lang === 'en' ? 'Tap the avatar to allow audio playback, or cancel.' : '请轻点人物播放声音，或取消本次朗读。'}</p>}
          <span role="status">{({ IDLE:lang === 'en' ? 'Voice idle' : '语音空闲', MIC_REQUESTED:lang === 'en' ? 'Requesting microphone' : '正在申请麦克风', LISTENING:lang === 'en' ? 'Listening; sustained speech interrupts playback' : '正在录音；持续说话可打断朗读', TRANSCRIBING:lang === 'en' ? 'Transcribing' : '正在转写', PREPARING_AUDIO:lang === 'en' ? 'Preparing audio' : '正在生成语音', SPEAKING:lang === 'en' ? 'Speaking' : '正在朗读', ERROR:lang === 'en' ? 'Voice unavailable; use text' : '语音未完成，可使用文字' })[displayedVoiceState]}</span>
        </div>}
        <form onSubmit={(e) => { e.preventDefault(); void send() }}>
          <textarea aria-label={c.input} aria-describedby={privacyId} maxLength={DRAFT_LIMIT} rows={2} value={input} placeholder={c.placeholder}
            onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() }
            }} />
          <button type="submit" disabled={!signedIn || !consent || configured !== true || busy || !input.trim()}>{c.send} ↑</button>
        </form>
        <div className="jdt-input-help"><span>{c.help}</span><span>{input.length}/{DRAFT_LIMIT}</span></div>
      </div>
    </div>
  </section>
}

export default function JdtChat(props) {
  // Account/tenant changes unmount the entire ephemeral conversation, including pending requests.
  const identity = JSON.stringify([props.user?.id, props.user?.email, props.user?.tenant_id, props.user?.tenantId])
  return <JdtConversation key={identity} {...props} />
}
