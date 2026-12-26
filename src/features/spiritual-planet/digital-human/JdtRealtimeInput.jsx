import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { API_BASE, authFetchInit, bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'
import { LiveKitRealtimeSession } from './LiveKitRealtimeSession'

const DRAFT_LIMIT = 4000
const REALTIME_STARTUP_MS = 10_000

export default function JdtRealtimeInput({
  consent, blocked, revision, onTranscript, onStateChange, lang, draft = '', lifecycle, resumeRequest = null, onCancelResume,
  duplex = false,
}) {
  const session = useRef(null), request = useRef(null), epoch = useRef(0), transcript = useRef(onTranscript), stateCallback = useRef(onStateChange)
  const localLifecycle = useRef({ disconnect: null, closing: null })
  const startLatest = useRef(null), consumedResume = useRef(null)
  const connectionLifecycle = lifecycle ?? localLifecycle.current
  transcript.current = onTranscript
  stateCallback.current = onStateChange
  const hasDraftCapacity = draft.length < DRAFT_LIMIT
  const controls = useRef({ consent, blocked, revision, hasDraftCapacity })
  controls.current = { consent, blocked, revision, hasDraftCapacity, duplex }
  // Reconcile changed parent drafts, including manual edits. Keep an optimistic
  // projection between batched final callbacks until the parent acknowledges it.
  const currentDraft = useRef({ prop: draft, value: draft, revision })
  if (currentDraft.current.prop !== draft || currentDraft.current.revision !== revision) {
    currentDraft.current = { prop: draft, value: draft, revision }
  }
  const [state, setState] = useState('DISCONNECTED'), [error, setError] = useState('')
  const canStart = consent && !blocked && hasDraftCapacity && !['CONNECTING', 'LISTENING', 'PROCESSING', 'RECOVERING'].includes(state)
  const en = lang === 'en'
  const draftLimitMessage = en
    ? 'The draft reached the input length limit. Review or shorten it to resume realtime input.'
    : '草稿已达到长度限制。请核对内容，或缩短后再开始实时转写。'
  const disconnect = useCallback(() => {
    ++epoch.current; request.current?.abort(); request.current = null
    const previous = session.current; session.current = null
    if (previous) {
      const closing = previous.disconnect()
      connectionLifecycle.closing = closing
      const settled = () => {
        if (connectionLifecycle.closing === closing) connectionLifecycle.closing = null
      }
      void closing.then(settled, settled)
    }
    setState('DISCONNECTED')
    return connectionLifecycle.closing
  }, [connectionLifecycle])
  useLayoutEffect(() => {
    const duplexMicrophone = () => {
      if (!controls.current.consent || controls.current.blocked || !controls.current.duplex) return null
      return session.current?.getDuplexMicrophone() ?? null
    }
    connectionLifecycle.disconnect = disconnect
    connectionLifecycle.duplexMicrophone = duplexMicrophone
    return () => {
      disconnect()
      if (connectionLifecycle.disconnect === disconnect) connectionLifecycle.disconnect = null
      if (connectionLifecycle.duplexMicrophone === duplexMicrophone) connectionLifecycle.duplexMicrophone = null
    }
  }, [connectionLifecycle, disconnect])
  useEffect(() => { disconnect() }, [consent, revision, duplex, disconnect])
  useEffect(() => {
    if (blocked) { disconnect() }
  }, [blocked, disconnect])
  useEffect(() => {
    if (!hasDraftCapacity && (request.current || session.current)) {
      disconnect()
      setError(draftLimitMessage)
    }
  }, [hasDraftCapacity, draftLimitMessage, disconnect])
  useEffect(() => { stateCallback.current?.(state) }, [state])
  useEffect(() => () => { stateCallback.current?.('DISCONNECTED') }, [])
  async function start() {
    if (!canStart || request.current || session.current?.getState() === 'RECOVERING') return
    const priorClose = disconnect()
    const current = epoch.current
    const allowed = () => epoch.current === current && controls.current.consent === true
      && !controls.current.blocked && controls.current.revision === revision && controls.current.duplex === duplex
      && controls.current.hasDraftCapacity
    const controller = new AbortController(); request.current = controller
    const timeoutMessage = en ? 'Realtime timed out; use recorded input.' : '实时语音超时，可使用录音转写。'
    const unavailableMessage = en
      ? 'Realtime input is unavailable; use recorded input.'
      : '实时语音暂不可用，可使用录音转写。'
    const armStartupTimeout = () => setTimeout(() => {
      if (epoch.current !== current) return
      disconnect()
      setError(timeoutMessage)
    }, REALTIME_STARTUP_MS)
    let timer = armStartupTimeout()
    setError(''); setState('CONNECTING')
    try {
      if (priorClose) await priorClose
      if (!allowed()) return
      const response = await fetch(`${API_BASE}/agent/jdt/livekit/token`, authFetchInit(getToken(), {
        method:'POST', signal:controller.signal, headers:bearerHeaders(getToken(), {'Content-Type':'application/json'}),
        body:JSON.stringify({audioConsent:true}), cache:'no-store',
      }))
      const data = await response.json().catch((caught) => {
        if (controller.signal.aborted || caught?.name === 'AbortError') throw caught
        return null
      })
      if (controller.signal.aborted || !allowed()) return
      const invalidTokenMessage = en
        ? 'Invalid realtime token response; use recorded input.'
        : '实时语音响应无效，可使用录音转写。'
      if (!response.ok) throw new Error(typeof data?.detail === 'string' && data.detail.trim() ? data.detail : unavailableMessage)
      if (typeof data?.token !== 'string' || !data.token.trim() || typeof data.url !== 'string' || !data.url.startsWith('wss://')) {
        throw new Error(invalidTokenMessage)
      }
      const connection = new LiveKitRealtimeSession({
        continuousTranscription: true,
        requestFullEchoCancellation: duplex,
        onStateChange: (next) => {
          if (!allowed()) return
          // The room can be joined before its transcription agent is listening.
          setState(request.current === controller && next === 'IDLE' ? 'CONNECTING' : next)
          if (request.current !== controller && (next === 'DISCONNECTED' || next === 'ERROR')) {
            setError(en
              ? 'Realtime input disconnected. Your draft is kept. Start again or use recorded input.'
              : '实时转写已断开。草稿已保留，可重新开始或使用录音转写。')
          }
        },
        onFinalTranscript: (text) => {
          if (!allowed()) return
          const previous = currentDraft.current.value
          const separator = /[A-Za-z0-9.!?;:,]$/.test(previous) && /^[A-Za-z0-9]/.test(text) ? ' ' : ''
          const combined = previous + separator + text
          let bounded = combined.slice(0, DRAFT_LIMIT)
          const last = bounded.charCodeAt(bounded.length - 1)
          if (last >= 0xD800 && last <= 0xDBFF) bounded = bounded.slice(0, -1)
          currentDraft.current.value = bounded
          transcript.current?.(bounded)
          if (combined.length >= DRAFT_LIMIT) {
            disconnect()
            setError(draftLimitMessage)
          }
        },
      })
      session.current = connection
      const stillActive = () => {
        if (allowed()) return true
        if (session.current === connection) disconnect()
        return false
      }
      await connection.connect(data.token, data.url)
      if (!stillActive()) return
      clearTimeout(timer)
      await connection.waitForTranscriptionAgent(controller.signal)
      if (!stillActive()) return
      timer = armStartupTimeout()
      await connection.setMicrophoneEnabled(true)
      stillActive()
    } catch (caught) {
      if (epoch.current === current) {
        disconnect()
        const detail = typeof caught?.message === 'string' ? caught.message.trim() : ''
        setError(['AbortError', 'TimeoutError'].includes(caught?.name) ? timeoutMessage : (detail || unavailableMessage))
      }
    } finally { clearTimeout(timer); if (request.current === controller) request.current = null }
  }
  startLatest.current = start
  useEffect(() => {
    if (resumeRequest === null || resumeRequest === consumedResume.current) return
    consumedResume.current = resumeRequest
    if (document.visibilityState !== 'hidden') void startLatest.current()
  }, [resumeRequest])

  const duplexAvailable = duplex && state === 'LISTENING' && Boolean(session.current?.getDuplexMicrophone())
  return <div className="jdt-voice-controls"><p>{duplexAvailable
    ? (en ? 'LiveKit duplex · microphone stays on during ordinary replies' : 'LiveKit 双工 · 普通回复朗读时继续收音')
    : (en ? 'LiveKit realtime transcription · half duplex · text review before sending' : 'LiveKit 实时转写 · 半双工 · 核对文字后发送')}</p>
    {duplex && state === 'LISTENING' && !duplexAvailable && <p>{en
      ? 'Full system echo cancellation is unavailable. Playback uses half duplex.'
      : '当前麦克风未启用完整回声消除，朗读时使用半双工。'}</p>}
    <button type="button" disabled={!canStart} onClick={() => void start()}>{en ? 'Start realtime input' : '开始实时转写'}</button>
    <button type="button" onClick={() => { onCancelResume?.(); disconnect() }}>{en ? 'Disconnect realtime' : '断开实时语音'}</button>
    <span role="status">{state}</span>{error && <p role="alert">{error}</p>}
  </div>
}
