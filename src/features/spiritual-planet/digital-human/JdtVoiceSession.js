import { transcribeAudioBlob } from '../../../api'
import { createHeadAudioDriver } from './HeadAudioViseme'
import { assistVisemeWithTextCue } from './LocalPortraitVisemeAdapter'
import { getToken } from '../../../auth'
import { getRuntimeLang } from '../../../i18n/runtime'
import { cueAt, validateSpeechTiming } from './JdtSpeechTiming'
import { createSyntheticMediaClock } from './JdtTalkingVideo'

const PLAYBACK_PREPARATION_TIMEOUT_MS = 35000
const PLAYBACK_COMPLETION_SLACK_MS = 30000
const MAX_PLAYBACK_COMPLETION_MS = 210000
const CAPTURE_STARTUP_TIMEOUT_MS = 15000
const RECORDING_LIMIT_MS = 30000
const RECORDING_FLUSH_TIMEOUT_MS = 5000
const TRANSCRIPTION_RETRY_WINDOW_MS = 30000
const VIDEO_PREPARATION_TIMEOUT_MS = 30000

// The clip is optional. Its promise may reject, ignore cancellation or never
// settle. All three cases must leave the caller free to play or stop the audio.
function preparePhotoVideo(onAudioLoaded, payload) {
  const { signal } = payload
  return new Promise((resolve) => {
    const release = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', release)
      resolve()
    }
    const timer = setTimeout(release, VIDEO_PREPARATION_TIMEOUT_MS)
    signal.addEventListener('abort', release, { once: true })
    const prepare = async () => onAudioLoaded(payload)
    prepare().then(release, release)
  })
}

function playbackCompletionTimeoutMs(durationSeconds) {
  const durationMs = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.ceil(durationSeconds * 1000)
    : 0
  return Math.min(MAX_PLAYBACK_COMPLETION_MS, durationMs + PLAYBACK_COMPLETION_SLACK_MS)
}

export function rms(samples) {
  return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
}

// Sustained speech plus silence hysteresis; no audio or transcript is retained here.
export class SpeechActivity {
  constructor() { this.reset() }
  reset() { this.started = false; this.above = null; this.lastVoice = null }
  update(level, now) {
    if (level >= 0.035) {
      this.above ??= now
      this.lastVoice = now
      if (!this.started && now - this.above >= 180) { this.started = true; return 'START' }
    } else {
      this.above = null
      if (this.started && now - this.lastVoice >= 850) return 'END'
    }
    return null
  }
}

export class JdtVoiceSession {
  constructor({ onState = () => {}, onCaptureState = null, onTranscript = () => {}, onInterrupt = () => {},
    onError = () => {}, onCaptureError = onError, onMouth = () => {}, onCue = () => {},
    onVisemeFrame = null, createVisemeDriver = createHeadAudioDriver,
    transcribe = transcribeAudioBlob, getAuthToken = getToken, getUiLang = null, onTranscriptionRetryAvailable = () => {} } = {}) {
    Object.assign(this, { onState, onCaptureState, onTranscript, onInterrupt, onError, onCaptureError, onMouth, onCue,
      onVisemeFrame, createVisemeDriver, transcribe, getAuthToken, getUiLang, onTranscriptionRetryAvailable })
    this.captureRevision = 0; this.playRevision = 0; this.disposed = false
    this.pendingMicrophone = null
    this.activity = new SpeechActivity()
  }

  isEnglish() {
    return (this.getUiLang ? this.getUiLang() : 'zh') === 'en'
  }

  runtimeEnglish() {
    return this.getUiLang ? this.isEnglish() : getRuntimeLang() === 'en'
  }

  microphoneEndedError() {
    return new Error(this.runtimeEnglish()
      ? 'The microphone disconnected. This recording was not uploaded. Try recording again.'
      : '麦克风已断开，本次录音未上传。请重新录音。')
  }

  context() {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Context) {
      throw new Error(this.isEnglish()
        ? 'Audio analysis is unavailable in this browser; continue in text or try another browser.'
        : '浏览器不支持音频分析，请使用文字或更换浏览器。')
    }
    if (!this.audioContext || this.audioContext.state === 'closed') {
      this.audioContext = new Context()
    }
    return this.audioContext
  }

  reportCaptureState(state) {
    if (this.onCaptureState) this.onCaptureState(state)
    else this.onState(state)
  }

  reportPlaybackState(state) {
    this.onState(state === 'IDLE' && !this.onCaptureState && this.stream ? 'LISTENING' : state)
  }

  async startCapture({
    consent = false, autoStop = true, beforeMicrophone, waitForSpeech = false, requireFullEchoCancellation = false,
  } = {}) {
    if (!consent) {
      throw new Error(this.isEnglish()
        ? 'Please consent to recording and transcription upload first.'
        : '请先同意录音上传转写。')
    }
    if (this.disposed) {
      throw new Error(this.isEnglish() ? 'Voice session is closed.' : '语音会话已关闭。')
    }
    if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error(this.isEnglish()
        ? 'HTTPS and a browser with audio recording are required; you can continue in text.'
        : '需要 HTTPS 和支持录音的浏览器；可以继续文字对话。')
    }
    this.cancelCapture()
    const revision = ++this.captureRevision
    this.reportCaptureState('MIC_REQUESTED')
    this.captureStartupTimer = setTimeout(() => {
      if (this.disposed || revision !== this.captureRevision) return
      this.failCapture(new Error(this.runtimeEnglish()
        ? 'Microphone startup timed out. Respond to any browser permission prompt and try again, or continue in text.'
        : '麦克风启动超时，请处理浏览器权限提示后重试，或继续文字对话。'))
    }, CAPTURE_STARTUP_TIMEOUT_MS)
    let stream
    try {
      const context = this.context()
      await context.resume()
      if (this.disposed || revision !== this.captureRevision) return
      if (beforeMicrophone) {
        await beforeMicrophone()
        if (this.disposed || revision !== this.captureRevision) return
      }
      if (this.pendingMicrophone) {
        await this.pendingMicrophone
        if (this.disposed || revision !== this.captureRevision) return
      }
      // A browser permission request cannot be revoked by reset(). Release any
      // late stream before allowing this or the realtime mode to request a mic.
      let finishMicrophoneRequest
      this.pendingMicrophone = new Promise((resolve) => { finishMicrophoneRequest = resolve })
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: requireFullEchoCancellation ? { ideal: 'all' } : true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        })
        if (this.disposed || revision !== this.captureRevision) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
      } finally {
        this.pendingMicrophone = null
        finishMicrophoneRequest()
      }
      this.stream = stream
      const tracks = stream.getTracks()
      const micEvents = new AbortController()
      this.micEvents = micEvents
      const handleMicEnd = () => {
        if (!this.disposed && revision === this.captureRevision && this.stream === stream) {
          this.failCapture(this.microphoneEndedError())
        }
      }
      for (const track of tracks) track.addEventListener?.('ended', handleMicEnd, { signal: micEvents.signal })
      if (tracks.some((track) => track.readyState === 'ended')) {
        handleMicEnd()
        return
      }
      if (waitForSpeech && !tracks.every((track) => {
        const echoCancellation = track.getSettings?.()?.echoCancellation
        return echoCancellation === 'all' || (!requireFullEchoCancellation && echoCancellation === true)
      })) {
        this.interrupt()
      }
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t))
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {})
      this.recorder = recorder
      const chunks = []
      let bytes = 0
      recorder.ondataavailable = ({ data }) => {
        if (revision !== this.captureRevision) return
        bytes += data.size
        if (bytes > 10 * 1024 * 1024) {
          this.failCapture(new Error(this.isEnglish()
            ? 'Recording exceeds 10MB. Shorten it and try again.'
            : '录音超过 10MB，请缩短后重试。'))
          return
        }
        if (data.size) chunks.push(data)
      }
      recorder.onerror = () => this.failCapture(new Error(this.isEnglish()
        ? 'Recording failed. Continue in text or try again.'
        : '录音失败，请使用文字或重试。'))
      recorder.onstop = async () => {
        recorder.ondataavailable = null; recorder.onerror = null; recorder.onstop = null
        if (this.recorder !== recorder || revision !== this.captureRevision || this.disposed) return
        // MediaRecorder also emits stop when the input stream ends by itself.
        const requestedStop = this.requestedRecorderStop
        if (requestedStop?.recorder !== recorder) {
          handleMicEnd()
          return
        }
        this.requestedRecorderStop = null
        clearTimeout(this.recordingFlushTimer); this.recordingFlushTimer = null
        this.recorder = null
        this.releaseMic()
        const blob = new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' })
        if (!blob.size) {
          this.failCapture(new Error(this.isEnglish()
            ? 'No valid recording was captured.'
            : '没有采集到有效录音。'))
          return
        }
        if (requestedStop.upload) await this.transcribeRecording(blob, revision)
        else this.pendingRecording = { blob, revision }
      }
      this.activity.reset()
      this.micSource = context.createMediaStreamSource(stream)
      this.micAnalyser = context.createAnalyser(); this.micAnalyser.fftSize = 1024
      this.micSource.connect(this.micAnalyser)
      const samples = new Float32Array(1024)
      this.waitingForSpeech = waitForSpeech
      const startRecorder = () => {
        recorder.start(250)
        this.waitingForSpeech = false
        this.reportCaptureState('LISTENING')
      }
      const analyse = (now) => {
        if (revision !== this.captureRevision || !this.stream) return
        this.micAnalyser.getFloatTimeDomainData(samples)
        const event = this.activity.update(rms(samples), now)
        if (event === 'START') {
          this.interrupt()
          if (this.waitingForSpeech) {
            try {
              startRecorder()
            } catch (error) {
              this.failCapture(error)
              return
            }
          }
        }
        if (event === 'END' && autoStop) { this.stopCapture(); return }
        this.micFrame = requestAnimationFrame(analyse)
      }
      if (this.waitingForSpeech) this.reportCaptureState('WAITING_FOR_SPEECH')
      else startRecorder()
      clearTimeout(this.captureStartupTimer); this.captureStartupTimer = null
      this.micFrame = requestAnimationFrame(analyse)
      this.captureTimer = setTimeout(() => this.finishRecording(autoStop), RECORDING_LIMIT_MS)
    } catch (error) {
      if (revision === this.captureRevision && !this.disposed) { this.failCapture(error); throw error }
      stream?.getTracks().forEach((t) => t.stop())
    }
  }

  releaseMic() {
    clearTimeout(this.captureTimer); cancelAnimationFrame(this.micFrame)
    this.micEvents?.abort(); this.micEvents = null
    this.micSource?.disconnect(); this.micAnalyser?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null; this.micSource = null; this.micAnalyser = null
  }

  stopCapture() {
    const recording = this.pendingRecording
    if (recording) {
      this.pendingRecording = null
      return this.transcribeRecording(recording.blob, recording.revision)
    }
    this.finishRecording(true)
  }

  finishRecording(upload) {
    clearTimeout(this.captureTimer)
    if (this.waitingForSpeech) {
      this.cancelCapture()
      this.reportCaptureState('IDLE')
      return
    }
    const recorder = this.recorder
    const pendingStop = this.requestedRecorderStop
    if (recorder && pendingStop?.recorder === recorder) {
      // Release can arrive while the browser is still flushing the final chunk.
      if (upload && !pendingStop.upload) {
        pendingStop.upload = true
        this.reportCaptureState('TRANSCRIBING')
      }
      return
    }
    if (recorder?.state !== 'recording') return
    if (this.stream?.getTracks().some((track) => track.readyState === 'ended')) {
      this.failCapture(this.microphoneEndedError())
      return
    }
    this.requestedRecorderStop = { recorder, upload }
    try {
      recorder.stop()
    } catch (error) {
      this.failCapture(error)
      return
    }
    if (this.recorder !== recorder) {
      if (this.pendingRecording) this.reportCaptureState('AWAITING_RELEASE')
      return
    }
    this.releaseMic()
    // The browser emits the final chunk and stop event after stop() returns.
    this.recordingFlushTimer = setTimeout(() => {
      if (this.recorder !== recorder) return
      this.failCapture(new Error(this.runtimeEnglish()
        ? 'Recording did not finish. Record again or continue in text.'
        : '录音未完成，可以重录或使用文字。'))
    }, RECORDING_FLUSH_TIMEOUT_MS)
    this.reportCaptureState(upload ? 'TRANSCRIBING' : 'AWAITING_RELEASE')
  }

  async transcribeRecording(blob, revision, { allowRetry = true } = {}) {
    if (revision !== this.captureRevision || this.disposed) return
    const controller = new AbortController(); this.transcription = controller
    this.reportCaptureState('TRANSCRIBING')
    try {
      const token = this.getAuthToken?.()
      const english = this.isEnglish()
      const result = await this.transcribe(blob, {
        signal: controller.signal,
        contentType: blob.type,
        ...(token ? { token } : {}),
        ...(english ? { uiLang: 'en' } : {}),
      })
      if (controller.signal.aborted || revision !== this.captureRevision || this.disposed) return
      const text = typeof result?.transcript === 'string' ? result.transcript.trim() : ''
      if (!text) {
        throw new Error(english
          ? 'No clear speech was detected. Try again or continue in text.'
          : '未识别到清晰语音，请重试或使用文字。')
      }
      this.reportCaptureState('IDLE'); this.onTranscript(text)
    } catch (error) {
      if (!controller.signal.aborted && revision === this.captureRevision) {
        this.failCapture(error)
        if (allowRetry && error?.retryable === true) {
          this.transcriptionRetry = { blob, expiresAt: Date.now() + TRANSCRIPTION_RETRY_WINDOW_MS }
          this.transcriptionRetryTimer = setTimeout(() => this.clearTranscriptionRetry(), TRANSCRIPTION_RETRY_WINDOW_MS)
          this.onTranscriptionRetryAvailable(true)
        }
      }
    } finally { if (this.transcription === controller) this.transcription = null }
  }

  clearTranscriptionRetry() {
    if (!this.transcriptionRetry) return
    clearTimeout(this.transcriptionRetryTimer)
    this.transcriptionRetryTimer = null
    this.transcriptionRetry = null
    this.onTranscriptionRetryAvailable(false)
  }

  retryTranscription() {
    const retry = this.transcriptionRetry
    this.clearTranscriptionRetry()
    if (!retry || this.disposed || Date.now() >= retry.expiresAt) return
    return this.transcribeRecording(retry.blob, this.captureRevision, { allowRetry: false })
  }

  cancelCapture() {
    this.clearTranscriptionRetry()
    this.waitingForSpeech = false
    clearTimeout(this.captureStartupTimer); this.captureStartupTimer = null
    clearTimeout(this.recordingFlushTimer); this.recordingFlushTimer = null
    ++this.captureRevision; this.transcription?.abort(); this.transcription = null
    this.requestedRecorderStop = null
    this.pendingRecording = null
    const recorder = this.recorder; this.recorder = null
    if (recorder) {
      recorder.ondataavailable = null; recorder.onstop = null; recorder.onerror = null
      if (recorder.state === 'recording') recorder.stop()
    }
    this.releaseMic()
  }

  failCapture(error) { this.cancelCapture(); this.reportCaptureState('ERROR'); this.onCaptureError(error) }

  /** HeadAudio audio-driven visemes; null (RMS fallback) when unavailable or not requested. */
  async visemeDriver(context) {
    if (!this.onVisemeFrame) return null
    if (!this.visemeDrivers) this.visemeDrivers = new WeakMap()
    if (!this.visemeDrivers.has(context)) {
      this.visemeDrivers.set(context, Promise.resolve().then(() => this.createVisemeDriver(context)).catch(() => null))
    }
    return this.visemeDrivers.get(context)
  }

  stopPlayback() {
    clearTimeout(this.playbackStartupTimer); this.playbackStartupTimer = null
    clearTimeout(this.playbackCompletionTimer); this.playbackCompletionTimer = null
    ++this.playRevision; this.playbackRequest?.abort(); this.playbackRequest = null
    const clock = this.playbackClock; this.playbackClock = null; clock?.notifyEnded()
    const presenter = this.presenter; this.presenter = null; presenter?.stop()
    cancelAnimationFrame(this.mouthFrame)
    if (this.source) { this.source.onended = null; this.source.stop(); this.source.disconnect(); this.source = null }
    this.outputAnalyser?.disconnect(); this.outputAnalyser = null
    this.timing = null; this.activeCueIndex = null
    this.onMouth(0); this.onCue(null)
  }

  interrupt() { this.stopPlayback(); this.onInterrupt(); this.reportPlaybackState('IDLE') }

  failPlayback(error) { this.stopPlayback(); this.onState('ERROR'); this.onError(error) }

  async play(loadAudio, { presenter = null, onAudioLoaded = null } = {}) {
    if (this.disposed) return
    this.stopPlayback()
    const revision = this.playRevision
    const controller = new AbortController(); this.playbackRequest = controller
    this.onState('PREPARING_AUDIO')
    this.playbackStartupTimer = setTimeout(() => {
      if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      this.failPlayback(new Error(this.runtimeEnglish()
        ? 'Speech preparation timed out. You can continue in text.'
        : '语音准备超时，可以继续文字对话。'))
    }, PLAYBACK_PREPARATION_TIMEOUT_MS)
    try {
      const context = this.context(); await context.resume()
      void this.visemeDriver(context) // warm up while the audio downloads
      if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      const loaded = await loadAudio(controller.signal)
      if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      const bytes = loaded?.bytes || loaded
      const timing = loaded?.timing ? validateSpeechTiming(loaded.timing) : null
      const usePresenter = Boolean(presenter && loaded?.skipPresenter !== true)
      let started = false
      let clock = null
      let videoReady = null
      if (!usePresenter) {
        clock = createSyntheticMediaClock({
          getTimeSec: () => (started && revision === this.playRevision
            ? Math.max(0, context.currentTime - this.playbackStartedAt)
            : 0),
        })
        this.playbackClock = clock
        if (typeof onAudioLoaded === 'function' && bytes instanceof ArrayBuffer && bytes.byteLength > 0) {
          // Copy before decodeAudioData detaches `bytes` in real browsers.
          videoReady = preparePhotoVideo(onAudioLoaded, {
            bytes: bytes.slice(0),
            contentType: loaded?.contentType || 'audio/mpeg',
            signal: controller.signal,
            clock,
          })
        }
      }
      const buffer = await context.decodeAudioData(bytes)
      if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      clearTimeout(this.playbackStartupTimer); this.playbackStartupTimer = null
      this.timing = timing ? validateSpeechTiming(timing, buffer.duration) : null
      if (videoReady) {
        await videoReady
        if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      }
      if (usePresenter) {
        this.presenter = presenter; this.timing = null
        await presenter.play(buffer, controller.signal, { onState: (next) => {
          if (!controller.signal.aborted && revision === this.playRevision && !this.disposed) this.reportPlaybackState(next)
        } })
        if (!controller.signal.aborted && revision === this.playRevision && !this.disposed) {
          this.presenter = null; this.playbackRequest = null
          this.reportPlaybackState('IDLE')
        }
        return
      }
      const driver = await this.visemeDriver(context)
      if (controller.signal.aborted || revision !== this.playRevision || this.disposed) return
      this.source = context.createBufferSource(); this.source.buffer = buffer
      if (driver) { driver.reset(); this.source.connect(driver.node) }
      this.outputAnalyser = context.createAnalyser(); this.outputAnalyser.fftSize = 1024
      this.source.connect(this.outputAnalyser); this.outputAnalyser.connect(context.destination)
      const samples = new Float32Array(1024)
      let lastTick = performance.now()
      const animate = () => {
        if (revision !== this.playRevision || !this.outputAnalyser) return
        this.outputAnalyser.getFloatTimeDomainData(samples)
        const cue = cueAt(this.timing, context.currentTime - this.playbackStartedAt)
        const cueIndex = cue?.index ?? null
        if (cueIndex !== this.activeCueIndex) { this.activeCueIndex = cueIndex; this.onCue(cue ? { ...cue, timing: this.timing } : null) }
        if (driver) {
          const now = performance.now()
          const frame = driver.tick(Math.min(100, now - lastTick), rms(samples)); lastTick = now
          this.onVisemeFrame(assistVisemeWithTextCue(frame, cue))
        } else {
          this.onMouth(this.timing && !cue?.speaking ? 0 : Math.min(1, rms(samples) * 6))
        }
        this.mouthFrame = requestAnimationFrame(animate)
      }
      this.source.onended = () => { if (revision === this.playRevision) { this.stopPlayback(); this.reportPlaybackState('IDLE') } }
      this.playbackStartedAt = context.currentTime
      this.source.start()
      started = true
      clock?.notifyPlay()
      this.mouthFrame = requestAnimationFrame(animate)
      const english = this.runtimeEnglish()
      this.playbackCompletionTimer = setTimeout(() => {
        if (revision !== this.playRevision || this.disposed) return
        this.failPlayback(new Error(english
          ? 'Speech playback did not finish. You can continue in text.'
          : '语音播报未能完成，可以继续文字对话。'))
      }, playbackCompletionTimeoutMs(buffer?.duration))
      this.onState('SPEAKING')
    } catch (error) {
      if (!controller.signal.aborted && revision === this.playRevision && !this.disposed) {
        this.failPlayback(error)
      }
    }
  }

  reset() { this.cancelCapture(); this.stopPlayback(); this.onCaptureState?.('IDLE'); this.onState('IDLE') }
  dispose() { this.disposed = true; this.reset(); void this.audioContext?.close(); this.audioContext = null }
}
