import { afterEach, expect, it, vi } from 'vitest'
import { JdtVoiceSession, rms, SpeechActivity } from '../digital-human/JdtVoiceSession'
import { cueAt, validateSpeechTiming } from '../digital-human/JdtSpeechTiming'
import { getRuntimeLang, setRuntimeLang } from '../../../i18n/runtime'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['reset', 'dispose'])('does not request microphone after %s while audio context resumes', async (cancel) => {
  let resume
  class Context { resume() { return new Promise((resolve) => { resume = resolve }) } close() { return Promise.resolve() } }
  const stop = vi.fn(), getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }))
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('MediaRecorder', class {})
  vi.stubGlobal('isSecureContext', true)
  const session = new JdtVoiceSession()
  const pending = session.startCapture({ consent: true })
  session[cancel](); resume()
  await pending
  expect(getUserMedia).not.toHaveBeenCalled()
  session.dispose()
})

it.each(['reset', 'dispose'])('does not consume a speech grant after %s while audio context resumes', async (cancel) => {
  let resume
  class Context { resume() { return new Promise((resolve) => { resume = resolve }) } close() { return Promise.resolve() } }
  vi.stubGlobal('AudioContext', Context)
  const loadAudio = vi.fn(async () => new ArrayBuffer(100))
  const session = new JdtVoiceSession()
  const pending = session.play(loadAudio)
  session[cancel](); resume()
  await pending
  expect(loadAudio).not.toHaveBeenCalled()
  session.dispose()
})

it('uses sustained audio energy and silence hysteresis instead of single noisy frames', () => {
  const vad = new SpeechActivity()
  expect(rms(new Float32Array([0.5, -0.5]))).toBe(0.5)
  expect(vad.update(0.1, 0)).toBe(null)
  expect(vad.update(0, 100)).toBe(null)
  expect(vad.update(0.1, 200)).toBe(null)
  expect(vad.update(0.1, 380)).toBe('START')
  expect(vad.update(0, 1000)).toBe(null)
  expect(vad.update(0, 1230)).toBe('END')
})

it('does not decode or play a late audio response after interruption', async () => {
  let resolve
  const decodeAudioData = vi.fn()
  class Context { resume() { return Promise.resolve() } decodeAudioData = decodeAudioData; close = vi.fn() }
  vi.stubGlobal('AudioContext', Context)
  const interrupted = vi.fn(), mouth = vi.fn()
  const session = new JdtVoiceSession({ onInterrupt: interrupted, onMouth: mouth })
  let signal
  const pending = session.play((s) => { signal = s; return new Promise((r) => { resolve = r }) })
  await Promise.resolve()
  session.interrupt(); resolve(new ArrayBuffer(100))
  await pending
  expect(signal.aborted).toBe(true)
  expect(decodeAudioData).not.toHaveBeenCalled()
  expect(interrupted).toHaveBeenCalledOnce()
  expect(mouth).toHaveBeenLastCalledWith(0)
  session.dispose()
})

it.each([
  ['resume', 'zh'], ['load', 'en'], ['decode', 'zh'], ['interrupt', 'zh'], ['presenter', 'zh'],
])('bounds reviewed audio preparation (%s)', async (phase, language) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(language)
  vi.useFakeTimers()
  let finish
  const pendingPhase = new Promise((resolve) => { finish = resolve })
  const bytes = new ArrayBuffer(128)
  const decoded = { duration: 2 }
  const output = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }
  const createBufferSource = vi.fn(() => output)
  const loadAudio = vi.fn(() => ['load', 'interrupt'].includes(phase) ? pendingPhase : Promise.resolve(bytes))
  const decodeAudioData = vi.fn(() => phase === 'decode' ? pendingPhase : Promise.resolve(decoded))
  class Context {
    resume() { return phase === 'resume' ? pendingPhase : Promise.resolve() }
    close() { return Promise.resolve() }
    decodeAudioData = decodeAudioData
    createBufferSource = createBufferSource
    createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn() } }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const presenter = phase === 'presenter' ? {
    play: vi.fn((_buffer, _signal, { onState }) => {
      onState('WAITING_FOR_TOUCH')
      return pendingPhase
    }),
    stop: vi.fn(),
  } : null
  const onState = vi.fn()
  const onError = vi.fn()
  const session = new JdtVoiceSession({ onState, onError })
  const pending = session.play(loadAudio, { presenter })
  const signal = session.playbackRequest.signal
  try {
    await vi.advanceTimersByTimeAsync(34999)
    expect(onError).not.toHaveBeenCalled()
    expect(signal.aborted).toBe(false)
    if (phase === 'interrupt') session.interrupt()
    await vi.advanceTimersByTimeAsync(1)

    if (phase === 'presenter') {
      expect(presenter.play).toHaveBeenCalledOnce()
      expect(onState).toHaveBeenLastCalledWith('WAITING_FOR_TOUCH')
      expect(signal.aborted).toBe(false)
      expect(onError).not.toHaveBeenCalled()
      finish()
      await pending
      expect(onState).toHaveBeenLastCalledWith('IDLE')
      return
    }

    expect.soft(signal.aborted).toBe(true)
    expect.soft(session.playbackRequest).toBeNull()
    if (phase === 'interrupt') {
      expect(onError).not.toHaveBeenCalled()
      expect(onState).toHaveBeenLastCalledWith('IDLE')
    } else {
      expect.soft(onState).toHaveBeenLastCalledWith('ERROR')
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0][0].message).toBe(language === 'en'
        ? 'Speech preparation timed out. You can continue in text.'
        : '语音准备超时，可以继续文字对话。')
    }

    finish(phase === 'decode' ? decoded : bytes)
    await pending
    expect(createBufferSource).not.toHaveBeenCalled()
    if (phase === 'resume') expect(loadAudio).not.toHaveBeenCalled()
    if (phase === 'load' || phase === 'interrupt') expect(decodeAudioData).not.toHaveBeenCalled()
  } finally {
    session.dispose()
    finish()
    await pending
    vi.useRealTimers()
    setRuntimeLang(previousLanguage)
  }
})

it('requires explicit consent before requesting hardware and rejects unavailable capture', async () => {
  const getUserMedia = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('isSecureContext', false)
  const session = new JdtVoiceSession()
  await expect(session.startCapture()).rejects.toThrow('同意')
  await expect(session.startCapture({ consent: true })).rejects.toThrow('HTTPS')
  expect(getUserMedia).not.toHaveBeenCalled()
  session.dispose()
})

it('stops owned tracks and aborts transcription when cleared', () => {
  const session = new JdtVoiceSession()
  const stop = vi.fn(), abort = vi.fn(), disconnect = vi.fn()
  session.stream = { getTracks: () => [{ stop }] }
  session.micSource = { disconnect }; session.transcription = { abort }
  session.reset()
  expect(stop).toHaveBeenCalledOnce(); expect(abort).toHaveBeenCalledOnce()
  expect(disconnect).toHaveBeenCalledOnce(); expect(session.stream).toBeNull()
})

it.each([
  'flush', 'cancel', 'held release before final event', 'held release after final event',
  'held cancel before final event', 'held cancel after final event',
])('handles the final chunk without leaving the microphone on (%s)', async (action) => {
  vi.useFakeTimers()
  const held = action.startsWith('held')
  const canceled = action.includes('cancel')
  const decisionBeforeFlush = !held || action.includes('before')
  const microphoneStop = vi.fn()
  const state = vi.fn()
  const transcript = vi.fn()
  const transcribe = vi.fn(async () => ({ transcript: 'final chunk' }))
  let finalize
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { disconnect: vi.fn() } }
  }
  class Recorder {
    static isTypeSupported() { return true }
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      finalize = async () => {
        this.ondataavailable?.({ data: new Blob(['last sample'], { type: this.mimeType }) })
        await this.onstop?.()
      }
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: microphoneStop }] }) } })
  const session = new JdtVoiceSession({ onCaptureState: state, onTranscript: transcript, transcribe })
  try {
    await session.startCapture({ consent: true, autoStop: !held })
    if (held) {
      await vi.advanceTimersByTimeAsync(29999)
      expect(microphoneStop).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
    } else {
      session.stopCapture()
    }
    expect(microphoneStop).toHaveBeenCalledOnce()
    expect(state).toHaveBeenLastCalledWith(held ? 'AWAITING_RELEASE' : 'TRANSCRIBING')
    expect(transcribe).not.toHaveBeenCalled()

    if (decisionBeforeFlush) {
      if (canceled) session.reset()
      else if (held) await session.stopCapture()
    }
    await finalize()
    if (!decisionBeforeFlush) {
      expect(transcribe).not.toHaveBeenCalled()
      expect(state).toHaveBeenLastCalledWith('AWAITING_RELEASE')
      if (canceled) session.reset()
      else await session.stopCapture()
    }
    await session.stopCapture()
    expect(microphoneStop).toHaveBeenCalledOnce()
    expect(state).toHaveBeenLastCalledWith('IDLE')
    if (canceled) {
      expect(transcribe).not.toHaveBeenCalled()
      expect(transcript).not.toHaveBeenCalled()
    } else {
      expect(transcribe).toHaveBeenCalledOnce()
      expect(transcribe.mock.calls[0][0].size).toBe(11)
      expect(transcript).toHaveBeenCalledOnce()
      expect(transcript).toHaveBeenCalledWith('final chunk')
    }
  } finally {
    session.dispose()
    vi.useRealTimers()
  }
})

it.each([
  ['timeout', 'zh'], ['timeout', 'en'], ['cancel', 'zh'], ['complete', 'zh'],
])('bounds the final recorder event (%s, %s)', async (outcome, language) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(language)
  vi.useFakeTimers()
  const stopped = vi.fn()
  const state = vi.fn()
  const error = vi.fn()
  const onTranscript = vi.fn()
  const flush = []
  let resolveUpload
  const transcribe = vi.fn(() => outcome === 'complete'
    ? new Promise((resolve) => { resolveUpload = resolve })
    : Promise.resolve({ transcript: '新录音的识别文字' }))
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { disconnect: vi.fn() } }
  }
  class Recorder {
    static isTypeSupported() { return true }
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      const data = this.ondataavailable
      const finish = this.onstop
      flush.push(async () => {
        data?.({ data: new Blob(['sample'], { type: this.mimeType }) })
        await finish?.()
      })
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopped }] }) } })
  const session = new JdtVoiceSession({ onCaptureState: state, onCaptureError: error, onTranscript, transcribe })
  try {
    await session.startCapture({ consent: true })
    session.stopCapture()
    expect(stopped).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(4999)
    expect(state).toHaveBeenLastCalledWith('TRANSCRIBING')
    expect(error).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()

    if (outcome === 'complete') {
      const upload = flush[0]()
      await vi.advanceTimersByTimeAsync(2000)
      expect(error).not.toHaveBeenCalled()
      expect(transcribe).toHaveBeenCalledOnce()
      resolveUpload({ transcript: '录音草稿' })
      await upload
      expect(onTranscript).toHaveBeenCalledWith('录音草稿')
      expect(state).toHaveBeenLastCalledWith('IDLE')
      return
    }

    if (outcome === 'cancel') session.reset()
    await vi.advanceTimersByTimeAsync(1)
    if (outcome === 'timeout') {
      expect.soft(state).toHaveBeenLastCalledWith('ERROR')
      expect(error).toHaveBeenCalledOnce()
      expect(error.mock.calls[0][0].message).toBe(language === 'en'
        ? 'Recording did not finish. Record again or continue in text.'
        : '录音未完成，可以重录或使用文字。')
    } else {
      expect(error).not.toHaveBeenCalled()
      expect(state).toHaveBeenLastCalledWith('IDLE')
    }

    await session.startCapture({ consent: true })
    await flush[0]()
    expect(transcribe).not.toHaveBeenCalled()
    expect(state).toHaveBeenLastCalledWith('LISTENING')
    session.stopCapture()
    await flush[1]()
    expect(transcribe).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledWith('新录音的识别文字')
    expect(stopped).toHaveBeenCalledTimes(2)
  } finally {
    session.dispose()
    vi.useRealTimers()
    setRuntimeLang(previousLanguage)
  }
})

it.each([
  ['ended event first', 'zh'],
  ['recorder stopped first', 'en'],
  ['manual stop after device loss', 'zh'],
  ['track already ended at acquisition', 'en'],
])('recovers from an unexpected microphone ending (%s, %s)', async (scenario, lang) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(lang)
  class MicrophoneTrack extends EventTarget {
    readyState = 'live'
    stop = vi.fn(() => { this.readyState = 'ended' })
  }
  const lost = new MicrophoneTrack()
  const replacement = new MicrophoneTrack()
  if (scenario === 'track already ended at acquisition') lost.readyState = 'ended'
  const getUserMedia = vi.fn()
    .mockResolvedValueOnce({ getTracks: () => [lost] })
    .mockResolvedValueOnce({ getTracks: () => [replacement] })
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createAnalyser() { return { disconnect() {} } }
  }
  const recorders = []
  class Recorder {
    constructor() { recorders.push(this) }
    static isTypeSupported() { return true }
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
    async flush() {
      this.ondataavailable?.({ data: new Blob(['recorded sample'], { type: this.mimeType }) })
      await this.onstop?.()
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const onCaptureState = vi.fn(), onCaptureError = vi.fn(), onTranscript = vi.fn()
  const transcribe = vi.fn(async () => ({ transcript: '下一次录音的识别文字' }))
  const session = new JdtVoiceSession({ onCaptureState, onCaptureError, onTranscript, transcribe })
  try {
    await session.startCapture({ consent: true, autoStop: false })
    const retired = recorders[0]
    const lateStop = retired?.onstop
    lost.readyState = 'ended'
    if (scenario === 'ended event first') lost.dispatchEvent(new Event('ended'))
    if (scenario === 'recorder stopped first') {
      retired.stop()
      await retired.flush()
    }
    if (scenario === 'manual stop after device loss') {
      session.stopCapture()
      await retired.flush()
    }
    expect.soft(onCaptureState).toHaveBeenLastCalledWith('ERROR')
    expect.soft(onCaptureError).toHaveBeenCalledOnce()
    expect.soft(onCaptureError).toHaveBeenCalledWith(expect.objectContaining({ message: lang === 'en'
      ? 'The microphone disconnected. This recording was not uploaded. Try recording again.'
      : '麦克风已断开，本次录音未上传。请重新录音。' }))
    expect.soft(lost.stop).toHaveBeenCalledOnce()
    expect.soft(session.recorder).toBeNull()
    expect.soft(transcribe).not.toHaveBeenCalled()
    expect(onTranscript).not.toHaveBeenCalled()

    await session.startCapture({ consent: true, autoStop: false })
    lost.dispatchEvent(new Event('ended'))
    await lateStop?.()
    expect(onCaptureError).toHaveBeenCalledOnce()
    expect(onCaptureState).toHaveBeenLastCalledWith('LISTENING')
    session.stopCapture()
    await recorders.at(-1).flush()
    expect(transcribe).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledWith('下一次录音的识别文字')
    expect(replacement.stop).toHaveBeenCalledOnce()
  } finally {
    session.dispose()
    setRuntimeLang(previousLanguage)
  }
})

it.each([['zh', 'zh-CN'], ['en', 'en-US']])('uploads a %s recording with %s', async (lang, expectedLanguage) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(lang)
  const microphoneStop = vi.fn()
  const disconnect = vi.fn()
  let upload
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: vi.fn(), disconnect } }
    createAnalyser() { return { disconnect } }
  }
  class Recorder {
    static isTypeSupported() { return true }
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['recording-fixture'], { type: this.mimeType }) })
      upload = this.onstop?.()
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: microphoneStop }] }) } })
  const fetch = vi.fn(async () => ({
    ok: true,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ transcript: 'review-before-send' }),
  }))
  vi.stubGlobal('fetch', fetch)
  const onTranscript = vi.fn()
  const session = new JdtVoiceSession({ onTranscript })
  try {
    await session.startCapture({ consent: true })
    session.stopCapture()
    await upload
    expect(fetch).toHaveBeenCalledOnce()
    const [url, request] = fetch.mock.calls[0]
    expect(url).toMatch(/\/speech\/transcribe$/)
    expect(request.method).toBe('POST')
    expect(request.body.get('language')).toBe(expectedLanguage)
    expect(request.body.get('file').size).toBeGreaterThan(0)
    expect(onTranscript).toHaveBeenCalledWith('review-before-send')
    expect(microphoneStop).toHaveBeenCalledOnce()
  } finally {
    session.dispose()
    setRuntimeLang(previousLanguage)
  }
})

it('uses exact provider intervals including silence and punctuation without pretending to infer visemes', () => {
  const timing={kind:'PROVIDER_CHARACTER_ALIGNMENT',phonemeVisemes:false,characters:['你','，','好'],starts:[0,0.2,0.6],ends:[0.2,0.3,1]}
  expect(validateSpeechTiming(timing,1)).toBe(timing)
  expect(cueAt(timing,0.1)).toEqual({index:0,character:'你',speaking:true})
  expect(cueAt(timing,0.25).speaking).toBe(false)
  expect(cueAt(timing,0.4)).toBeNull()
  expect(cueAt(timing,1)).toBeNull()
  expect(() => validateSpeechTiming({...timing,ends:[0.2,0.3,2]},1)).toThrow()
  expect(() => validateSpeechTiming({...timing,phonemeVisemes:true})).toThrow()
})

it('drives actual playback callbacks from the audio sample clock and resets timeline on interruption', async () => {
  let frame
  const stop=vi.fn(),mouth=vi.fn(),onCue=vi.fn()
  const source={connect:vi.fn(),start:vi.fn(),stop,disconnect:vi.fn()}
  const analyser={fftSize:1024,connect:vi.fn(),disconnect:vi.fn(),getFloatTimeDomainData:(values)=>values.fill(0.1)}
  let context
  class Context {
    currentTime=10;destination={}
    constructor(){context=this}
    resume(){return Promise.resolve()}
    decodeAudioData(){return Promise.resolve({duration:1})}
    createBufferSource(){return source}
    createAnalyser(){return analyser}
    close(){return Promise.resolve()}
  }
  vi.stubGlobal('AudioContext',Context);vi.stubGlobal('requestAnimationFrame',(fn)=>{frame=fn;return 1})
  const session=new JdtVoiceSession({onMouth:mouth,onCue})
  const timing={kind:'PROVIDER_CHARACTER_ALIGNMENT',phonemeVisemes:false,characters:['你'],starts:[0.1],ends:[0.5]}
  await session.play(async()=>({bytes:new ArrayBuffer(100),timing}))
  context.currentTime=10.2;frame()
  expect(onCue).toHaveBeenLastCalledWith(expect.objectContaining({character:'你'}))
  expect(mouth.mock.calls.at(-1)[0]).toBeGreaterThan(0)
  context.currentTime=10.6;frame();expect(mouth).toHaveBeenLastCalledWith(0)
  session.interrupt();expect(stop).toHaveBeenCalledOnce();expect(onCue).toHaveBeenLastCalledWith(null)
  expect(session.timing).toBeNull();session.dispose()
})

it.each(['ready', 'reject', 'throw', 'timeout', 'interrupt', 'dispose'])(
  'coordinates the decoded sample clock with optional video on %s', async (event) => {
    vi.useFakeTimers()
    let finish, fail, payload, context
    const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() }
    const decode = vi.fn(async (buf) => {
      new Uint8Array(buf).fill(0)
      return { duration: 2 }
    })
    class Context {
      constructor() { context = this }
      destination = {}
      currentTime = 10
      async resume() {}
      async close() {}
      decodeAudioData = decode
      createBufferSource() { return source }
      createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn() } }
    }
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const onState = vi.fn()
    const onError = vi.fn()
    const session = new JdtVoiceSession({ onState, onError })
    try {
      const pending = session.play(async () => new Uint8Array([7, 9]).buffer, {
        onAudioLoaded: (data) => {
          payload = data
          if (event === 'throw') throw new Error('optional video failed')
          return new Promise((resolve, reject) => { finish = resolve; fail = reject })
        },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(decode).toHaveBeenCalledOnce()
      expect([...new Uint8Array(payload.bytes)]).toEqual([7, 9])
      if (event !== 'throw') {
        expect(source.start).not.toHaveBeenCalled()
        expect(payload.clock.paused).toBe(true)
        expect(onState).toHaveBeenLastCalledWith('PREPARING_AUDIO')
        context.currentTime = 15
        expect(payload.clock.currentTime).toBe(0)
        if (event === 'timeout') await vi.advanceTimersByTimeAsync(30000)
        else if (event === 'reject') fail(new Error('worker unavailable'))
        else if (event === 'ready') finish()
        else session[event]()
      }
      await pending
      expect(onError).not.toHaveBeenCalled()
      if (event === 'interrupt' || event === 'dispose') {
        expect(payload.signal.aborted).toBe(true)
        expect(payload.clock.ended).toBe(true)
        finish()
        await vi.advanceTimersByTimeAsync(0)
        expect(source.start).not.toHaveBeenCalled()
      } else {
        expect(source.start).toHaveBeenCalledOnce()
        expect(onState).toHaveBeenLastCalledWith('SPEAKING')
        context.currentTime += 0.25
        expect(payload.clock.currentTime).toBeCloseTo(0.25)
      }
    } finally {
      session.dispose()
      vi.useRealTimers()
    }
  },
)

it('delegates the same decoded audio once and blocks late presenter states after interruption', async () => {
  const decoded = { duration: 1 }, localSource = vi.fn(), states = []
  class Context { resume() { return Promise.resolve() } decodeAudioData() { return Promise.resolve(decoded) } createBufferSource = localSource; close() { return Promise.resolve() } }
  vi.stubGlobal('AudioContext', Context)
  let finish, signal, report
  const presenter = { play: vi.fn((buffer, inputSignal, options) => {
    expect(buffer).toBe(decoded); signal = inputSignal; report = options.onState
    return new Promise((resolve) => { finish = resolve })
  }), stop: vi.fn() }
  const session = new JdtVoiceSession({ onState: (state) => states.push(state) })
  const onAudioLoaded = vi.fn()
  const pending = session.play(async () => new ArrayBuffer(100), { presenter, onAudioLoaded })
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(onAudioLoaded).not.toHaveBeenCalled()
  expect(presenter.play).toHaveBeenCalledOnce(); expect(localSource).not.toHaveBeenCalled()
  report('SPEAKING'); expect(states.at(-1)).toBe('SPEAKING')
  session.interrupt(); expect(signal.aborted).toBe(true); expect(presenter.stop).toHaveBeenCalledOnce()
  report('SPEAKING'); finish(); await pending
  expect(states.at(-1)).toBe('IDLE'); expect(session.presenter).toBeNull(); session.dispose()
})

it('plays a verified fallback locally without sending it to an avatar bound to another voice', async () => {
  const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() }
  const analyser = { fftSize: 1024, connect: vi.fn(), disconnect: vi.fn() }
  class Context {
    destination = {}
    currentTime = 0
    async resume() {}
    async close() {}
    async decodeAudioData() { return { duration: 1 } }
    createBufferSource() { return source }
    createAnalyser() { return analyser }
  }
  const presenter = { play: vi.fn(), stop: vi.fn() }
  vi.stubGlobal('AudioContext', Context)
  const session = new JdtVoiceSession({})
  await session.play(async () => ({ bytes: new ArrayBuffer(100), skipPresenter: true }), { presenter })
  expect(source.start).toHaveBeenCalledOnce()
  expect(presenter.play).not.toHaveBeenCalled()
  expect(session.timing).toBeNull()
  session.dispose()
  expect(source.stop).toHaveBeenCalledOnce()
})

it.each([
  ['bearer', 'fixture-jwt-token', 'en', 'Bearer fixture-jwt-token'],
  ['cookie', 'cookie-session', 'zh', undefined],
])('forwards %s credentials to /speech/transcribe and rejects non-string transcripts', async (_kind, token, uiLang, expectedAuth) => {
  const microphoneStop = vi.fn()
  let upload
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { disconnect: vi.fn() } }
  }
  class Recorder {
    static isTypeSupported() { return true }
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['recording-fixture'], { type: this.mimeType }) })
      upload = this.onstop?.()
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: microphoneStop }] }) } })
  const fetch = vi.fn(async () => ({
    ok: false,
    status: 502,
    headers: new Headers({ 'content-type': 'text/html' }),
    json: async () => { throw new SyntaxError('Unexpected token <') },
  }))
  vi.stubGlobal('fetch', fetch)
  const onCaptureError = vi.fn()
  const onTranscript = vi.fn()
  const session = new JdtVoiceSession({
    onTranscript,
    onCaptureError,
    getAuthToken: () => token,
    getUiLang: () => uiLang,
  })
  try {
    await session.startCapture({ consent: true })
    session.stopCapture()
    await upload
    expect(fetch).toHaveBeenCalledOnce()
    const [, init] = fetch.mock.calls[0]
    expect(init.headers?.Authorization).toBe(expectedAuth)
    expect(init.credentials).toBe('same-origin')
    expect(onCaptureError).toHaveBeenCalledWith(expect.objectContaining({
      message: uiLang === 'en'
        ? 'Speech transcription failed. Please try again or continue in text.'
        : '语音识别失败，请检查网络连接',
    }))
    expect(onTranscript).not.toHaveBeenCalled()
  } finally {
    session.dispose()
  }

  const nonStringErrors = []
  const customSession = new JdtVoiceSession({
    onTranscript,
    onCaptureError: (err) => nonStringErrors.push(err.message),
    getUiLang: () => uiLang,
    transcribe: async () => ({ transcript: { unexpected: true } }),
  })
  try {
    await customSession.startCapture({ consent: true })
    customSession.stopCapture()
    await upload
    expect(onTranscript).not.toHaveBeenCalled()
    expect(nonStringErrors).toEqual([
      uiLang === 'en'
        ? 'No clear speech was detected. Try again or continue in text.'
        : '未识别到清晰语音，请重试或使用文字。',
    ])
  } finally {
    customSession.dispose()
  }
})

it.each(['zh', 'en'])('localizes capture guard and recorder errors (%s)', async (uiLang) => {
  const english = uiLang === 'en'
  vi.stubGlobal('AudioContext', undefined)
  vi.stubGlobal('webkitAudioContext', undefined)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true } })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } })

  const noAudioCtx = new JdtVoiceSession({ getUiLang: () => uiLang })
  await expect(noAudioCtx.startCapture({ consent: false })).rejects.toThrow(
    english ? 'Please consent to recording and transcription upload first.' : '请先同意录音上传转写。',
  )
  await expect(noAudioCtx.startCapture({ consent: true })).rejects.toThrow(
    english
      ? 'Audio analysis is unavailable in this browser; continue in text or try another browser.'
      : '浏览器不支持音频分析，请使用文字或更换浏览器。',
  )
  noAudioCtx.dispose()
  await expect(noAudioCtx.startCapture({ consent: true })).rejects.toThrow(
    english ? 'Voice session is closed.' : '语音会话已关闭。',
  )

  vi.stubGlobal('isSecureContext', false)
  const insecure = new JdtVoiceSession({ getUiLang: () => uiLang })
  await expect(insecure.startCapture({ consent: true })).rejects.toThrow(
    english
      ? 'HTTPS and a browser with audio recording are required; you can continue in text.'
      : '需要 HTTPS 和支持录音的浏览器；可以继续文字对话。',
  )
  insecure.dispose()

  let activeRecorder
  class Context {
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { disconnect: vi.fn() } }
  }
  class Recorder {
    constructor() { activeRecorder = this }
    static isTypeSupported() { return true }
    mimeType = 'audio/webm'
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
  }
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) } })

  const errors = []
  const session = new JdtVoiceSession({
    getUiLang: () => uiLang,
    onCaptureError: (err) => errors.push(err.message),
  })
  try {
    await session.startCapture({ consent: true })
    activeRecorder.ondataavailable({ data: { size: 10 * 1024 * 1024 + 1 } })
    expect(errors.at(-1)).toBe(
      english ? 'Recording exceeds 10MB. Shorten it and try again.' : '录音超过 10MB，请缩短后重试。',
    )

    await session.startCapture({ consent: true })
    activeRecorder.onerror()
    expect(errors.at(-1)).toBe(
      english ? 'Recording failed. Continue in text or try again.' : '录音失败，请使用文字或重试。',
    )

    await session.startCapture({ consent: true })
    const emptyRecorder = activeRecorder
    session.stopCapture()
    await emptyRecorder.onstop()
    expect(errors.at(-1)).toBe(
      english ? 'No valid recording was captured.' : '没有采集到有效录音。',
    )
  } finally {
    session.dispose()
  }
})

it.each([
  ['timeout', 'zh'],
  ['timeout', 'en'],
  ['ended', 'zh'],
  ['interrupt', 'zh'],
  ['nonfinite-duration', 'en'],
])('bounds reviewed WebAudio playback completion (%s, %s)', async (outcome, language) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(language)
  vi.useFakeTimers()
  const stopSource = vi.fn()
  let sourceNode
  const duration = outcome === 'nonfinite-duration' ? Number.NaN : 2.5
  class Context {
    currentTime = 0
    destination = {}
    async resume() {}
    async close() {}
    async decodeAudioData() { return { duration } }
    createBufferSource() {
      sourceNode = { start: vi.fn(), stop: stopSource, connect: vi.fn(), disconnect: vi.fn() }
      return sourceNode
    }
    createAnalyser() {
      return { fftSize: 1024, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: (v) => v.fill(0.08) }
    }
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const onState = vi.fn()
  const onError = vi.fn()
  const onMouth = vi.fn()
  const onCue = vi.fn()
  const session = new JdtVoiceSession({
    onState,
    onError,
    onMouth,
    onCue,
    ...(outcome === 'nonfinite-duration' ? { getUiLang: () => language } : {}),
  })
  const deadlineMs = outcome === 'nonfinite-duration' ? 30000 : 32500
  try {
    await session.play(async () => new ArrayBuffer(128))
    expect(sourceNode.start).toHaveBeenCalledOnce()
    expect(onState).toHaveBeenLastCalledWith('SPEAKING')
    await vi.advanceTimersByTimeAsync(deadlineMs - 1)
    expect(onError).not.toHaveBeenCalled()
    expect(onState).toHaveBeenLastCalledWith('SPEAKING')

    if (outcome === 'ended') {
      sourceNode.onended()
      expect(onState).toHaveBeenLastCalledWith('IDLE')
      await vi.advanceTimersByTimeAsync(10000)
      expect(onError).not.toHaveBeenCalled()
      return
    }
    if (outcome === 'interrupt') {
      session.interrupt()
      expect(stopSource).toHaveBeenCalledOnce()
      expect(onState).toHaveBeenLastCalledWith('IDLE')
      await vi.advanceTimersByTimeAsync(10000)
      expect(onError).not.toHaveBeenCalled()
      return
    }

    await vi.advanceTimersByTimeAsync(1)
    expect(stopSource).toHaveBeenCalledOnce()
    expect(onMouth).toHaveBeenLastCalledWith(0)
    expect(onCue).toHaveBeenLastCalledWith(null)
    expect(onState).toHaveBeenLastCalledWith('ERROR')
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0].message).toBe(language === 'en'
      ? 'Speech playback did not finish. You can continue in text.'
      : '语音播报未能完成，可以继续文字对话。')
  } finally {
    session.dispose()
    vi.useRealTimers()
    setRuntimeLang(previousLanguage)
  }
})

it.each([
  ['resume', 'zh'],
  ['handoff', 'en'],
  ['permission', 'zh'],
  ['permission-reject', 'en'],
  ['cancel', 'en'],
])('bounds capture startup across stalled phases and stops late microphone grants (%s, %s)', async (phase, language) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(language === 'en' ? 'zh' : 'en')
  vi.useFakeTimers()
  let finishPhase, rejectPhase
  const stalled = new Promise((resolve, reject) => { finishPhase = resolve; rejectPhase = reject })
  const stopLateTrack = vi.fn()
  const lateStream = { getTracks: () => [{ readyState: 'live', stop: stopLateTrack }] }
  const getUserMedia = vi.fn(() => ['permission', 'permission-reject', 'cancel'].includes(phase) ? stalled : Promise.resolve(lateStream))
  const startRecorder = vi.fn()
  class Context {
    resume() { return phase === 'resume' ? stalled : Promise.resolve() }
    close() { return Promise.resolve() }
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
  }
  class Recorder {
    static isTypeSupported() { return true }
    start = startRecorder
    stop = vi.fn()
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const onCaptureState = vi.fn()
  const onCaptureError = vi.fn()
  const session = new JdtVoiceSession({
    onCaptureState,
    onCaptureError,
    ...(phase === 'handoff' ? { getUiLang: () => language } : {}),
  })
  if (phase !== 'handoff') setRuntimeLang(language)
  const pending = session.startCapture({
    consent: true,
    beforeMicrophone: phase === 'handoff' ? () => stalled : undefined,
  })
  try {
    expect(onCaptureState).toHaveBeenLastCalledWith('MIC_REQUESTED')
    await vi.advanceTimersByTimeAsync(14999)
    expect(onCaptureError).not.toHaveBeenCalled()
    expect(onCaptureState).toHaveBeenLastCalledWith('MIC_REQUESTED')

    if (phase === 'cancel') {
      session.reset()
      expect(onCaptureState).toHaveBeenLastCalledWith('IDLE')
      await vi.advanceTimersByTimeAsync(5000)
      expect(onCaptureError).not.toHaveBeenCalled()
      finishPhase(lateStream)
      await pending
      expect(stopLateTrack).toHaveBeenCalledOnce()
      expect(startRecorder).not.toHaveBeenCalled()
      return
    }

    await vi.advanceTimersByTimeAsync(1)
    expect(onCaptureState).toHaveBeenLastCalledWith('ERROR')
    expect(onCaptureError).toHaveBeenCalledOnce()
    expect(onCaptureError.mock.calls[0][0].message).toBe(language === 'en'
      ? 'Microphone startup timed out. Respond to any browser permission prompt and try again, or continue in text.'
      : '麦克风启动超时，请处理浏览器权限提示后重试，或继续文字对话。')

    if (phase === 'permission-reject') {
      expect(session.pendingMicrophone).not.toBeNull()
      rejectPhase(new DOMException('Permission dismissed late', 'NotAllowedError'))
      await pending
      expect(session.pendingMicrophone).toBeNull()
      expect(onCaptureError).toHaveBeenCalledOnce()
      expect(startRecorder).not.toHaveBeenCalled()
      return
    }

    finishPhase(phase === 'permission' ? lateStream : undefined)
    await pending
    expect(startRecorder).not.toHaveBeenCalled()
    if (phase === 'permission') expect(stopLateTrack).toHaveBeenCalledOnce()
    else expect(getUserMedia).not.toHaveBeenCalled()
  } finally {
    session.dispose()
    finishPhase?.(lateStream)
    await pending.catch(() => {})
    vi.useRealTimers()
    setRuntimeLang(previousLanguage)
  }
})

it.each(['zh', 'en'])('recreates a closed AudioContext and prioritizes getUiLang across runtime errors (%s)', async (language) => {
  const previousLanguage = getRuntimeLang()
  setRuntimeLang(language === 'en' ? 'zh' : 'en')
  vi.useFakeTimers()
  const instances = []
  class Context {
    constructor() {
      this.state = 'running'
      instances.push(this)
    }
    async resume() {}
    async close() { this.state = 'closed' }
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
    createAnalyser() { return { connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
  }
  class HangingFlushRecorder {
    static isTypeSupported() { return true }
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
  }
  let trackState = 'live'
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('MediaRecorder', HangingFlushRecorder)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [{ readyState: trackState, stop: vi.fn(), addEventListener: vi.fn() }],
      })),
    },
  })
  const onCaptureError = vi.fn()
  const onError = vi.fn()
  const session = new JdtVoiceSession({
    onCaptureState: vi.fn(),
    onCaptureError,
    onError,
    getUiLang: () => language,
  })
  try {
    const first = session.context()
    expect(instances).toHaveLength(1)
    first.state = 'closed'
    const second = session.context()
    expect(instances).toHaveLength(2)
    expect(second).not.toBe(first)

    await session.startCapture({ consent: true })
    session.stopCapture()
    await vi.advanceTimersByTimeAsync(5000)
    expect(onCaptureError).toHaveBeenLastCalledWith(expect.objectContaining({
      message: language === 'en'
        ? 'Recording did not finish. Record again or continue in text.'
        : '录音未完成，可以重录或使用文字。',
    }))

    trackState = 'ended'
    await session.startCapture({ consent: true })
    expect(onCaptureError).toHaveBeenLastCalledWith(expect.objectContaining({
      message: language === 'en'
        ? 'The microphone disconnected. This recording was not uploaded. Try recording again.'
        : '麦克风已断开，本次录音未上传。请重新录音。',
    }))

    let finishPlay
    const hangingPlay = session.play(() => new Promise((resolve) => { finishPlay = resolve }))
    await vi.advanceTimersByTimeAsync(35000)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: language === 'en'
        ? 'Speech preparation timed out. You can continue in text.'
        : '语音准备超时，可以继续文字对话。',
    }))
    finishPlay(new ArrayBuffer(128))
    await hangingPlay
  } finally {
    session.dispose()
    vi.useRealTimers()
    setRuntimeLang(previousLanguage)
  }
})
