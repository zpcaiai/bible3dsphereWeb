import { Room, RoomEvent, Track } from 'livekit-client'

const MAX_PENDING_TRANSCRIPT_READS = 16

async function readContinuousText(reader, signal) {
  const encoder = new TextEncoder()
  let bytes = 0
  let text = ''
  for await (const chunk of reader.withAbortSignal(signal)) {
    bytes += encoder.encode(chunk).byteLength
    if (bytes > 16_000) throw new Error('LiveKit transcription exceeds the 16,000-byte limit')
    text += chunk
  }
  return text
}

export const REALTIME_STATES = Object.freeze({
  DISCONNECTED: 'DISCONNECTED', CONNECTING: 'CONNECTING', IDLE: 'IDLE', LISTENING: 'LISTENING',
  PROCESSING: 'PROCESSING', AVATAR_SPEAKING: 'AVATAR_SPEAKING', RECOVERING: 'RECOVERING', ERROR: 'ERROR',
})

export class LiveKitRealtimeSession {
  constructor({ onStateChange = () => {}, onFinalTranscript = () => {}, roomFactory = (options) => new Room(options), continuousTranscription = false } = {}) {
    this.onStateChange = onStateChange
    this.onFinalTranscript = onFinalTranscript
    this.state = REALTIME_STATES.DISCONNECTED
    this.room = null
    this.roomFactory = roomFactory
    this.seenSegments = new Set()
    this.microphoneTrackSid = null
    this.transcriptInFlight = false
    this.activeTranscript = null
    this.turnBlocked = false
    this.avatarSpeaking = false
    this.connectionState = REALTIME_STATES.DISCONNECTED
    this.microphoneRevision = 0
    this.reconnectMute = null
    this.continuousTranscription = continuousTranscription === true
    this.resetContinuousCapture()
  }

  async connect(token, wsUrl) {
    if (this.room) await this.disconnect()
    this.setState(REALTIME_STATES.CONNECTING)
    this.connectionState = REALTIME_STATES.CONNECTING
    const room = this.roomFactory({ adaptiveStream: true, dynacast: true, disconnectOnPageLeave: true })
    this.room = room
    room.on(RoomEvent.Reconnecting, () => {
      if (this.room !== room) return
      this.connectionState = REALTIME_STATES.RECOVERING
      this.invalidateCapture()
      this.setState(REALTIME_STATES.RECOVERING)
      const pendingMute = room.localParticipant.setMicrophoneEnabled(false)
      this.reconnectMute = pendingMute
      void pendingMute.catch(() => {
        if (this.room === room && this.reconnectMute === pendingMute) return this.disconnect().catch(() => {})
      })
    })
    room.on(RoomEvent.Reconnected, () => { if (this.room === room) { this.connectionState = REALTIME_STATES.IDLE; this.setState(this.avatarSpeaking ? REALTIME_STATES.AVATAR_SPEAKING : this.turnBlocked ? REALTIME_STATES.PROCESSING : REALTIME_STATES.IDLE) } })
    room.on(RoomEvent.Disconnected, () => {
      if (this.room !== room) return
      this.invalidateCapture()
      this.connectionState = REALTIME_STATES.DISCONNECTED
      this.setState(REALTIME_STATES.DISCONNECTED)
    })
    room.registerTextStreamHandler('lk.transcription', (reader, participantInfo) => {
      if (this.room !== room) return
      const attributes = reader.info?.attributes || {}
      const discard = () => void this.discardTranscript(reader, room)
      if (String(attributes['lk.transcription_final']).toLowerCase() !== 'true') { discard(); return }
      const segmentId = attributes['lk.segment_id'] || reader.info?.id
      const trackSid = attributes['lk.transcribed_track_id']
      const senderIdentity = participantInfo?.identity
      const localIdentity = room.localParticipant?.identity
      if (
        !segmentId || this.seenSegments.has(segmentId) || (!this.continuousTranscription && this.transcriptInFlight) || this.turnBlocked || this.avatarSpeaking ||
        this.state !== REALTIME_STATES.LISTENING || !trackSid || trackSid !== this.microphoneTrackSid ||
        (senderIdentity && localIdentity && senderIdentity !== localIdentity)
      ) { discard(); return }
      this.seenSegments.add(segmentId)
      if (this.seenSegments.size > 256) this.seenSegments.delete(this.seenSegments.values().next().value)
      if (this.continuousTranscription) {
        this.readContinuous(reader, room, this.microphoneRevision)
        return
      }
      this.transcriptInFlight = true
      const captureRevision = this.microphoneRevision
      const transcriptToken = {}
      this.activeTranscript = transcriptToken
      reader.readAll({ maxSize: 16_000 }).then(async (text) => {
        const trimmed = text.trim()
        if (!trimmed || this.room !== room || captureRevision !== this.microphoneRevision) return
        await room.localParticipant.setMicrophoneEnabled(false)
        if (this.room !== room || captureRevision !== this.microphoneRevision) return
        this.setState(REALTIME_STATES.PROCESSING)
        await this.onFinalTranscript(trimmed)
        if (this.state === REALTIME_STATES.PROCESSING) this.setState(REALTIME_STATES.IDLE)
      }).catch(async () => {
        if (this.room !== room || captureRevision !== this.microphoneRevision) return
        this.invalidateCapture()
        const failureRevision = this.microphoneRevision
        try {
          await room.localParticipant.setMicrophoneEnabled(false)
        } catch {
          if (this.room === room) await this.disconnect().catch(() => {})
        }
        if (this.room === room && this.microphoneRevision === failureRevision) this.setState(REALTIME_STATES.ERROR)
      }).finally(() => {
        if (this.activeTranscript === transcriptToken) { this.transcriptInFlight = false; this.activeTranscript = null }
      })
    })
    try {
      await room.connect(wsUrl, token, { autoSubscribe: true })
      if (this.room !== room) { await room.disconnect(); return }
      this.connectionState = REALTIME_STATES.IDLE
      this.setState(this.avatarSpeaking ? REALTIME_STATES.AVATAR_SPEAKING : this.turnBlocked ? REALTIME_STATES.PROCESSING : REALTIME_STATES.IDLE)
    } catch (error) {
      if (this.room === room) {
        this.room = null
        this.connectionState = REALTIME_STATES.DISCONNECTED
        this.setState(REALTIME_STATES.ERROR)
      }
      await room.disconnect().catch(() => {})
      throw error
    }
  }

  async discardTranscript(reader, room) {
    const capture = this.continuousCapture
    const { signal } = capture.controller
    if (capture.pendingIgnored >= MAX_PENDING_TRANSCRIPT_READS) {
      await this.failCapture(room, this.microphoneRevision)
      return
    }
    capture.pendingIgnored += 1
    try {
      for await (const _chunk of reader.withAbortSignal(signal)) {
        if (signal.aborted) break
      }
    } catch {
      // Ignored streams can close or abort independently of accepted transcripts.
    } finally {
      capture.pendingIgnored -= 1
    }
  }

  readContinuous(reader, room, revision) {
    const capture = this.continuousCapture
    const { signal } = capture.controller
    if (capture.pending >= MAX_PENDING_TRANSCRIPT_READS) {
      void this.failCapture(room, revision)
      return
    }
    capture.pending += 1
    // Read streams immediately, then deliver them in arrival order. Attach a
    // rejection handler now, even when an earlier stream is still incomplete.
    const result = Promise.resolve().then(() => {
      if (signal.aborted) throw signal.reason
      return readContinuousText(reader, signal)
    })
      .then((text) => ({ ok: true, text }), (error) => ({ ok: false, error }))
    capture.queue = capture.queue.then(async () => {
      const value = await result
      if (signal.aborted || this.room !== room || revision !== this.microphoneRevision || this.turnBlocked || this.avatarSpeaking || this.state !== REALTIME_STATES.LISTENING) return
      if (!value.ok) throw value.error
      const text = value.text.trim()
      if (text) await this.onFinalTranscript(text)
    }).catch(() => this.failCapture(room, revision)).finally(() => {
      capture.pending -= 1
    })
  }

  async failCapture(room, revision) {
    if (this.room !== room || revision !== this.microphoneRevision) return
    const closing = this.disconnect()
    const failureRevision = this.microphoneRevision
    const markError = () => {
      if (!this.room && this.microphoneRevision === failureRevision) this.setState(REALTIME_STATES.ERROR)
    }
    await closing.then(markError, markError)
  }

  async setMicrophoneEnabled(enabled) {
    if (!this.room) throw new Error('LiveKit room is not connected')
    if (enabled && (this.connectionState !== REALTIME_STATES.IDLE || this.turnBlocked || this.avatarSpeaking || [REALTIME_STATES.AVATAR_SPEAKING, REALTIME_STATES.PROCESSING, REALTIME_STATES.CONNECTING, REALTIME_STATES.RECOVERING].includes(this.state))) {
      throw new Error('Half-duplex policy blocks microphone while a turn is in progress')
    }
    const room = this.room
    const microphoneRevision = ++this.microphoneRevision
    this.resetContinuousCapture()
    if (enabled && this.reconnectMute) {
      await this.reconnectMute
      if (room !== this.room || microphoneRevision !== this.microphoneRevision || this.turnBlocked || this.avatarSpeaking) throw new Error('Microphone activation was cancelled')
      this.reconnectMute = null
    }
    const publication = await room.localParticipant.setMicrophoneEnabled(enabled)
    if (enabled) {
      if (room !== this.room || microphoneRevision !== this.microphoneRevision || this.turnBlocked || this.avatarSpeaking) {
        if (room === this.room) await this.setMicrophoneEnabled(false)
        else await room.localParticipant.setMicrophoneEnabled(false)
        throw new Error('Half-duplex policy cancelled microphone activation')
      }
      this.microphoneTrackSid = publication?.trackSid || this.room.localParticipant.getTrackPublication?.(Track.Source.Microphone)?.trackSid || null
      if (!this.microphoneTrackSid) {
        await this.room.localParticipant.setMicrophoneEnabled(false).catch(() => {})
        throw new Error('LiveKit microphone track was not published')
      }
    }
    if (room !== this.room || microphoneRevision !== this.microphoneRevision) return
    this.setState(enabled ? REALTIME_STATES.LISTENING : this.avatarSpeaking ? REALTIME_STATES.AVATAR_SPEAKING : this.turnBlocked ? REALTIME_STATES.PROCESSING : this.connectionState)
  }

  setAvatarSpeaking(speaking) {
    if (speaking === this.avatarSpeaking) return
    this.avatarSpeaking = speaking
    if (speaking) {
      const room = this.room
      this.microphoneRevision += 1
      this.resetContinuousCapture()
      this.setState(REALTIME_STATES.AVATAR_SPEAKING)
      if (room) {
        void room.localParticipant.setMicrophoneEnabled(false).catch(() => {
          if (this.room === room) return this.disconnect().catch(() => {})
        })
      }
    } else if (this.state === REALTIME_STATES.AVATAR_SPEAKING) {
      this.setState(!this.room ? REALTIME_STATES.DISCONNECTED : this.turnBlocked ? REALTIME_STATES.PROCESSING : this.connectionState)
    }
  }

  async beginTurn() {
    this.microphoneRevision += 1
    this.activeTranscript = null
    this.transcriptInFlight = false
    this.turnBlocked = true
    const room = this.room
    if (room) {
      try { await this.setMicrophoneEnabled(false) }
      catch (error) {
        if (this.room === room) await this.disconnect()
        throw error
      }
    }
  }

  finishTurn() {
    this.turnBlocked = false
    if (this.state === REALTIME_STATES.PROCESSING) this.setState(this.room ? this.connectionState : REALTIME_STATES.DISCONNECTED)
  }

  getState() { return this.state }

  resetContinuousCapture() {
    const previous = this.continuousCapture
    this.continuousCapture = { controller: new AbortController(), queue: Promise.resolve(), pending: 0, pendingIgnored: 0 }
    previous?.controller.abort()
  }

  invalidateCapture() {
    this.microphoneRevision += 1
    this.activeTranscript = null
    this.transcriptInFlight = false
    this.microphoneTrackSid = null
    this.resetContinuousCapture()
  }

  async disconnect() {
    this.invalidateCapture()
    const room = this.room
    this.room = null
    this.reconnectMute = null
    this.seenSegments.clear()
    this.turnBlocked = false
    this.avatarSpeaking = false
    this.connectionState = REALTIME_STATES.DISCONNECTED
    this.setState(REALTIME_STATES.DISCONNECTED)
    if (room) {
      room.unregisterTextStreamHandler('lk.transcription')
      await room.localParticipant.setMicrophoneEnabled(false).catch(() => {})
      await room.disconnect()
    }
  }

  setState(next) {
    this.state = next
    this.onStateChange(next)
  }
}
