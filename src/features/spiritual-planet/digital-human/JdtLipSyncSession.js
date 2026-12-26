import { PCM_RATE, validatePcm, VISEMES } from './JdtLipSyncMedia'

const ORIGIN = 'https://metaperson.avatarsdk.com'
const abortError = () => new DOMException('Cancelled', 'AbortError')

export class JdtLipSyncSession {
  constructor({ host, onState = () => {}, timeoutMs = 30000 }) {
    if (!host?.appendChild) throw new Error('Avatar playback requires a host element')
    this.host = host; this.onState = onState; this.timeoutMs = timeoutMs
  }

  async play({ samples, session, assetProof }, signal) {
    this.stop()
    if (signal?.aborted) throw abortError()
    validatePcm(samples)
    const config = session?.runtime, url = new URL(config?.embedUrl)
    if (config?.configured !== true || config.mode !== 'raw_stream' || config.origin !== ORIGIN
      || url.origin !== ORIGIN || url.pathname !== '/livespeak/index.html' || url.username || url.password
      || url.searchParams.get('mode') !== 'raw_stream' || !url.searchParams.has('custom_model')
      || config.asset?.reviewState !== 'APPROVED' || config.asset.visemeBlendshapes !== true
      || assetProof?.sha256 !== config.asset.modelSha256 || !VISEMES.every((v) => assetProof?.visemes?.includes(v))
      || typeof session.accessToken !== 'string' || !session.accessToken.trim() || session.accessToken.length > 8192
      || !Number.isInteger(session.expiresIn) || session.expiresIn < 1 || session.expiresIn > 36000) throw new Error('Invalid reviewed avatar session')
    const op = { samples, config, token: session.accessToken, expires: Date.now() + session.expiresIn * 1000,
      phase: 'BOOTING', loaded: false, authRequired: false, authSent: false, modelSent: false, spoken: false,
      signal, cancelled: false, frame: document.createElement('iframe') }
    // The temporary token is kept only until authentication, never in URL/storage.
    session.accessToken = ''
    this.operation = op
    op.frame.title = '灵儿同音频口型 / Ling’er audio-driven avatar'
    op.frame.allow = 'autoplay'; op.frame.sandbox = 'allow-scripts allow-same-origin'
    op.frame.referrerPolicy = 'no-referrer'; op.frame.style.cssText = 'width:100%;height:320px;border:0'
    op.listener = (event) => this.handleMessage(op, event)
    op.abort = () => { if (this.operation === op) this.stop() }
    window.addEventListener('message', op.listener); signal?.addEventListener('abort', op.abort, { once: true })
    this.state(op, 'PREPARING_AUDIO')
    try {
      this.host.appendChild(op.frame)
      const completion = new Promise((resolve, reject) => { op.resolve = resolve; op.reject = reject })
      this.arm(op, this.timeoutMs, 'Avatar initialization timed out')
      op.frame.src = url.href
      await completion
    } finally {
      this.cleanup(op)
      if (this.operation === op) { this.operation = null; this.onState('IDLE') }
    }
  }

  state(op, state) { if (this.operation === op && !op.cancelled) this.onState(state) }
  post(op, payload, transfer = []) {
    if (this.operation !== op || op.cancelled || !op.frame.contentWindow) throw abortError()
    op.frame.contentWindow.postMessage(payload, ORIGIN, transfer)
  }
  arm(op, ms, message) { clearTimeout(op.timer); op.timer = setTimeout(() => this.fail(op, new Error(message)), ms) }
  armPlayback(op) { this.arm(op, op.playbackTimeoutMs, 'Avatar playback completion was not confirmed') }
  fail(op, error) { if (this.operation === op && !op.cancelled) op.reject?.(error) }
  cleanup(op) {
    clearTimeout(op.timer); window.removeEventListener('message', op.listener)
    op.signal?.removeEventListener('abort', op.abort); op.token = ''; op.samples?.fill(0); op.samples = null
    // No documented stop command exists. Navigation + removal ends the old
    // document/audio and prevents any old source from completing a new turn.
    op.frame.src = 'about:blank'; op.frame.remove()
  }
  stop() {
    const op = this.operation
    if (!op) return
    op.cancelled = true; this.operation = null; op.reject?.(abortError()); this.cleanup(op); this.onState('IDLE')
  }

  authenticate(op) {
    if (!op.loaded || !op.authRequired || op.authSent) return
    if (Date.now() >= op.expires - 1000) throw new Error('Avatar token expired')
    op.authSent = true
    this.post(op, { eventName: 'authenticate', accessToken: op.token }); op.token = ''
  }
  sendAudio(op) {
    op.phase = 'PREPARING_AUDIO'
    for (let offset = 0; offset < op.samples.length; offset += 16384) {
      const chunk = op.samples.slice(offset, offset + 16384)
      this.post(op, { eventName: 'pcm', buffer: chunk.buffer }, [chunk.buffer])
    }
    op.playbackTimeoutMs = (op.samples.length / PCM_RATE + 30) * 1000
    op.samples.fill(0); op.samples = null; op.audioEnded = true
    this.post(op, { eventName: 'audio_end' })
    this.armPlayback(op)
  }
  handleMessage(op, event) {
    if (this.operation !== op || op.cancelled || event.origin !== ORIGIN || event.source !== op.frame.contentWindow
      || event.data?.source !== 'livespeak') return
    const data = event.data
    try {
      if (data.eventName === 'livespeak_loaded') { op.loaded = true; this.authenticate(op); return }
      if (data.eventName === 'message_processing_error' && ['authenticate', 'load_model', 'pcm', 'audio_end'].includes(data.failedEventName)) {
        throw new Error('Avatar service rejected playback; text remains available')
      }
      if (data.eventName !== 'avatar_state_changed') return
      switch (data.avatarState) {
        case 'WaitingForAuthentication':
          if (op.phase !== 'BOOTING') return
          op.authRequired = true; this.authenticate(op); break
        case 'ModelAwaiting':
          if (!op.authSent || op.modelSent) return
          op.modelSent = true; op.phase = 'MODEL_LOADING'
          this.post(op, { eventName: 'load_model', modelUrl: op.config.asset.modelUrl }); break
        case 'Ready':
          if (op.phase === 'MODEL_LOADING') this.sendAudio(op)
          else if (op.spoken && op.phase === 'SPEAKING') op.resolve()
          else if (op.audioEnded) throw new Error('Avatar did not confirm audio playback')
          break
        case 'Speaking':
          if (!op.audioEnded || !['PREPARING_AUDIO', 'WAITING_FOR_TOUCH'].includes(op.phase)) return
          op.spoken = true; op.phase = 'SPEAKING'
          this.armPlayback(op)
          this.state(op, 'SPEAKING'); break
        case 'WaitingForTouch':
          if (!op.audioEnded || op.phase !== 'PREPARING_AUDIO') return
          op.phase = 'WAITING_FOR_TOUCH'; this.state(op, 'WAITING_FOR_TOUCH')
          this.arm(op, this.timeoutMs, 'Tap the avatar to play, or cancel'); break
        case 'Error': throw new Error('Avatar service error; text remains available')
        default: break
      }
    } catch (error) { this.fail(op, error) }
  }
}
