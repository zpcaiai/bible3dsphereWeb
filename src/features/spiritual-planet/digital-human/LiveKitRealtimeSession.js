import { Room, RoomEvent, Track, TrackEvent } from 'livekit-client'

const MAX_PENDING_TRANSCRIPT_READS = 16
const TRANSCRIPTION_AGENT_READY_MS = 35_000

async function readFinalText(reader, signal) {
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
  constructor({
    onStateChange = () => {}, onFinalTranscript = () => {}, roomFactory = (options) => new Room(options),
    continuousTranscription = false, requestFullEchoCancellation = false,
  } = {}) {
    this.onStateChange = onStateChange
    this.onFinalTranscript = onFinalTranscript
    this.state = REALTIME_STATES.DISCONNECTED
    this.room = null
    this.roomFactory = roomFactory
    this.seenSegments = new Set()
    this.microphoneTrackSid = null
    this.transcriptionAgentSid = null
    this.turnBlocked = false
    this.avatarSpeaking = false
    this.connectionState = REALTIME_STATES.DISCONNECTED
    this.microphoneRevision = 0
    this.pendingMicrophoneActivations = new Set()
    this.creatingMicrophone = false
    this.reconnectMute = null
    this.continuousTranscription = continuousTranscription === true
    this.requestFullEchoCancellation = this.continuousTranscription && requestFullEchoCancellation === true
    this.resetTranscriptCapture()
  }

  async connect(token, wsUrl) {
    if (this.room || this.closing) await this.disconnect()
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
      this.transcriptionAgentSid = null
      this.invalidateCapture()
      this.connectionState = REALTIME_STATES.DISCONNECTED
      this.setState(REALTIME_STATES.DISCONNECTED)
    })
    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      if (this.room === room && this.transcriptionAgentSid && participant.sid === this.transcriptionAgentSid) {
        void this.failCapture(room, this.microphoneRevision)
      }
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
        !segmentId || this.seenSegments.has(segmentId) || this.transcriptCapture.singleTurnPending || this.turnBlocked || this.avatarSpeaking ||
        this.state !== REALTIME_STATES.LISTENING || !trackSid || trackSid !== this.microphoneTrackSid ||
        (senderIdentity && localIdentity && senderIdentity !== localIdentity)
      ) { discard(); return }
      this.seenSegments.add(segmentId)
      if (this.seenSegments.size > 256) this.seenSegments.delete(this.seenSegments.values().next().value)
      if (this.continuousTranscription) {
        this.readContinuous(reader, room, this.microphoneRevision)
        return
      }
      void this.readSingleTranscript(reader, room, this.microphoneRevision)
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

  async waitForTranscriptionAgent(signal) {
    const room = this.room
    if (!room) throw new Error('LiveKit room is not connected')
    if (signal.aborted) throw signal.reason

    return new Promise((resolve, reject) => {
      const finish = (callback, error) => {
        clearTimeout(timer)
        room.off(RoomEvent.ParticipantConnected, check)
        room.off(RoomEvent.ParticipantAttributesChanged, check)
        room.off(RoomEvent.Disconnected, cancel)
        signal.removeEventListener('abort', cancel)
        callback(error)
      }
      const cancel = () => finish(reject, signal.reason ?? new DOMException('Realtime startup was cancelled', 'AbortError'))
      const check = () => {
        if (signal.aborted || this.room !== room) {
          cancel()
          return
        }
        const agent = Array.from(room.remoteParticipants.values()).find(participant =>
          participant.sid && participant.isAgent && participant.attributes['lk.agent.state'] === 'listening'
        )
        if (!agent) return
        this.transcriptionAgentSid = agent.sid
        finish(resolve)
      }
      const timer = setTimeout(() => {
        finish(reject, new DOMException('The transcription agent did not become ready', 'TimeoutError'))
      }, TRANSCRIPTION_AGENT_READY_MS)
      room.on(RoomEvent.ParticipantConnected, check)
      room.on(RoomEvent.ParticipantAttributesChanged, check)
      room.on(RoomEvent.Disconnected, cancel)
      signal.addEventListener('abort', cancel, { once: true })
      check()
    })
  }

  async readSingleTranscript(reader, room, revision) {
    const capture = this.transcriptCapture
    const { signal } = capture.controller
    const isCurrent = () => !signal.aborted && this.room === room && revision === this.microphoneRevision
    capture.singleTurnPending = true
    try {
      const text = (await readFinalText(reader, signal)).trim()
      if (!text || !isCurrent()) return
      await room.localParticipant.setMicrophoneEnabled(false)
      if (!isCurrent()) return
      this.setState(REALTIME_STATES.PROCESSING)
      await this.onFinalTranscript(text)
      if (isCurrent() && this.state === REALTIME_STATES.PROCESSING) this.setState(REALTIME_STATES.IDLE)
    } catch {
      if (!isCurrent()) return
      this.invalidateCapture()
      const failureRevision = this.microphoneRevision
      try {
        await room.localParticipant.setMicrophoneEnabled(false)
      } catch {
        if (this.room === room && this.microphoneRevision === failureRevision) await this.disconnect().catch(() => {})
      }
      if (this.room === room && this.microphoneRevision === failureRevision) this.setState(REALTIME_STATES.ERROR)
    } finally {
      capture.singleTurnPending = false
    }
  }

  async discardTranscript(reader, room) {
    const capture = this.transcriptCapture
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
    const capture = this.transcriptCapture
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
      return readFinalText(reader, signal)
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

  async publishNewMicrophone(participant, isCurrent) {
    this.creatingMicrophone = true
    let track
    try {
      [track] = await participant.createTracks({
        audio: this.requestFullEchoCancellation ? { echoCancellation: { ideal: 'all' } } : true,
      })
      if (!isCurrent()) throw new Error('Half-duplex policy cancelled microphone activation')
      if (!track) throw new Error('LiveKit microphone track was not created')
      return await participant.publishTrack(track)
    } catch (error) {
      track?.stop()
      throw error
    } finally {
      this.creatingMicrophone = false
    }
  }

  async setMicrophoneEnabled(enabled) {
    if (!this.room) throw new Error('LiveKit room is not connected')
    if (enabled && (this.connectionState !== REALTIME_STATES.IDLE || this.turnBlocked || this.avatarSpeaking || [REALTIME_STATES.AVATAR_SPEAKING, REALTIME_STATES.PROCESSING, REALTIME_STATES.CONNECTING, REALTIME_STATES.RECOVERING].includes(this.state))) {
      throw new Error('Half-duplex policy blocks microphone while a turn is in progress')
    }
    if (enabled && this.creatingMicrophone) throw new Error('Microphone is already being requested')
    const room = this.room
    const participant = room.localParticipant
    this.invalidateCapture()
    const microphoneRevision = this.microphoneRevision
    const isCurrent = () => room === this.room && microphoneRevision === this.microphoneRevision && !this.turnBlocked && !this.avatarSpeaking
    if (enabled && this.reconnectMute) {
      await this.reconnectMute
      if (!isCurrent()) throw new Error('Microphone activation was cancelled')
      this.reconnectMute = null
    }
    if (enabled) {
      let finishActivation
      const activation = new Promise(resolve => { finishActivation = resolve })
      this.pendingMicrophoneActivations.add(activation)
      let publication
      try {
        publication = participant.getTrackPublication(Track.Source.Microphone)
          ? await participant.setMicrophoneEnabled(true)
          : await this.publishNewMicrophone(participant, isCurrent)
        if (!isCurrent()) {
          if (room === this.room) {
            await this.setMicrophoneEnabled(false)
          } else {
            publication?.track?.stop()
            await room.localParticipant.setMicrophoneEnabled(false)
          }
          throw new Error('Half-duplex policy cancelled microphone activation')
        }
      } finally {
        this.pendingMicrophoneActivations.delete(activation)
        finishActivation()
      }
      const microphone = publication?.trackSid ? publication
        : room.localParticipant.getTrackPublication?.(Track.Source.Microphone)
      this.microphoneTrackSid = microphone?.trackSid || null
      if (!this.microphoneTrackSid) {
        await this.room.localParticipant.setMicrophoneEnabled(false).catch(() => {})
        throw new Error('LiveKit microphone track was not published')
      }
      const localTrack = microphone.track
      if (localTrack) {
        const ended = () => { void this.failCapture(room, microphoneRevision) }
        localTrack.on(TrackEvent.Ended, ended)
        this.unwatchMicrophone = () => localTrack.off(TrackEvent.Ended, ended)
        if (localTrack.mediaStreamTrack.readyState === 'ended') {
          await this.failCapture(room, microphoneRevision)
          throw new Error('Microphone disconnected before realtime input started')
        }
      }
    } else {
      await room.localParticipant.setMicrophoneEnabled(false)
    }
    if (room !== this.room || microphoneRevision !== this.microphoneRevision) return
    this.setState(enabled ? REALTIME_STATES.LISTENING : this.avatarSpeaking ? REALTIME_STATES.AVATAR_SPEAKING : this.turnBlocked ? REALTIME_STATES.PROCESSING : this.connectionState)
  }

  setAvatarSpeaking(speaking) {
    if (speaking === this.avatarSpeaking) return
    this.avatarSpeaking = speaking
    if (speaking) {
      const room = this.room
      this.invalidateCapture()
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
    this.turnBlocked = true
    const room = this.room
    if (!room) {
      this.invalidateCapture()
      return
    }
    try { await this.setMicrophoneEnabled(false) }
    catch (error) {
      if (this.room === room) await this.disconnect()
      throw error
    }
  }

  finishTurn() {
    this.turnBlocked = false
    if (this.state === REALTIME_STATES.PROCESSING) this.setState(this.room ? this.connectionState : REALTIME_STATES.DISCONNECTED)
  }

  getState() { return this.state }

  getDuplexMicrophone() {
    if (!this.requestFullEchoCancellation || this.state !== REALTIME_STATES.LISTENING || !this.microphoneTrackSid) return null
    const publication = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)
    const track = publication?.track?.mediaStreamTrack
    return publication?.trackSid === this.microphoneTrackSid && !publication.isMuted
      && track?.readyState === 'live' && track.enabled && !track.muted
      && track.getSettings?.()?.echoCancellation === 'all' ? track : null
  }

  resetTranscriptCapture() {
    const previous = this.transcriptCapture
    this.transcriptCapture = { controller: new AbortController(), queue: Promise.resolve(), pending: 0, pendingIgnored: 0, singleTurnPending: false }
    previous?.controller.abort()
  }

  invalidateCapture() {
    this.microphoneRevision += 1
    this.microphoneTrackSid = null
    this.unwatchMicrophone?.()
    this.unwatchMicrophone = null
    this.resetTranscriptCapture()
  }

  async disconnect() {
    if (this.closing) return this.closing
    this.invalidateCapture()
    const room = this.room
    this.room = null
    this.transcriptionAgentSid = null
    this.reconnectMute = null
    this.seenSegments.clear()
    this.turnBlocked = false
    this.avatarSpeaking = false
    this.connectionState = REALTIME_STATES.DISCONNECTED
    const closing = room ? (async () => {
      room.unregisterTextStreamHandler('lk.transcription')
      try {
        await room.localParticipant.setMicrophoneEnabled(false).catch(() => {})
        await room.disconnect()
      } finally {
        // LiveKit can finish disconnecting while the browser is still waiting for microphone permission.
        await Promise.all(this.pendingMicrophoneActivations)
      }
    })() : null
    this.closing = closing
    this.setState(REALTIME_STATES.DISCONNECTED)
    try {
      await closing
    } finally {
      if (this.closing === closing) this.closing = null
    }
  }

  setState(next) {
    this.state = next
    this.onStateChange(next)
  }
}
