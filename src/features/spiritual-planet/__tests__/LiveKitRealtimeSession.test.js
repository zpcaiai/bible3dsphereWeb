import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { RoomEvent, TrackEvent } from 'livekit-client'
import { LiveKitRealtimeSession, REALTIME_STATES } from '../digital-human/LiveKitRealtimeSession'

function streamMethods(readAll) {
  return { readAll, async *withAbortSignal(signal) { yield await readAll({ signal }) } }
}

function publishedParticipant(trackSid = 'mic-track', setMicrophoneEnabled = vi.fn().mockResolvedValue({ trackSid })) {
  return { identity: 'local-user', getTrackPublication: () => ({ trackSid }), setMicrophoneEnabled }
}

function roomFixture() {
  let handler
  const events = new Map()
  const room = {
    on: (event, callback) => events.set(event, callback),
    connect: vi.fn().mockResolvedValue(), disconnect: vi.fn().mockResolvedValue(),
    registerTextStreamHandler: (_topic, next) => { handler = next }, unregisterTextStreamHandler: vi.fn(),
    localParticipant: publishedParticipant(),
  }
  const sendStream = (id, methods, identity = 'local-user', track = 'mic-track', final = true) => {
    handler({ info: { id, attributes: { 'lk.transcription_final': String(final), 'lk.transcribed_track_id': track } }, ...methods }, { identity })
  }
  const send = (id, readAll, identity, track) => sendStream(id, streamMethods(readAll), identity, track)
  const sendInterim = (id, methods) => sendStream(id, methods, undefined, undefined, false)
  return { room, events, send, sendStream, sendInterim }
}

async function connectedFixture(onFinalTranscript, continuousTranscription) {
  const fixture = roomFixture()
  const session = new LiveKitRealtimeSession({ continuousTranscription, roomFactory: () => fixture.room, onFinalTranscript })
  await session.connect('fixture-token', 'wss://unused.example.test')
  await session.setMicrophoneEnabled(true)
  return { ...fixture, session, onFinalTranscript }
}

function continuousFixture(onFinalTranscript = vi.fn()) {
  return connectedFixture(onFinalTranscript, true)
}

function microphonePublication(readyState = 'live') {
  const track = new EventEmitter()
  track.mediaStreamTrack = { readyState }
  return { trackSid: 'mic-track', track }
}

function deferMicrophonePermission() {
  let resolve, reject
  const promise = new Promise((onGrant, onDeny) => { resolve = onGrant; reject = onDeny })
  return { promise, resolve, reject }
}

describe('pending realtime microphone handoff', () => {
  it('stops a late microphone grant before allowing another capture', async () => {
    const { room } = roomFixture()
    const session = new LiveKitRealtimeSession({ roomFactory: () => room })
    const microphone = microphonePublication()
    microphone.track.stop = vi.fn(() => { microphone.track.mediaStreamTrack.readyState = 'ended' })
    const permission = deferMicrophonePermission()
    room.localParticipant.setMicrophoneEnabled.mockReturnValueOnce(permission.promise)
    await session.connect('room-token', 'wss://unused.example.test')
    const activation = expect(session.setMicrophoneEnabled(true)).rejects.toThrow('cancelled microphone')
    const handoff = vi.fn(() => microphone.track.mediaStreamTrack.readyState)
    const closing = session.disconnect().then(handoff)
    await vi.waitFor(() => expect(room.disconnect).toHaveBeenCalledOnce())
    expect.soft(handoff).not.toHaveBeenCalled()
    permission.resolve(microphone)
    await activation
    await expect(closing).resolves.toBe('ended')
    expect(microphone.track.stop).toHaveBeenCalledOnce()
    expect(session.getState()).toBe(REALTIME_STATES.DISCONNECTED)
  })

  it('releases the handoff when the browser denies a pending microphone grant', async () => {
    const { room } = roomFixture()
    const session = new LiveKitRealtimeSession({ roomFactory: () => room })
    const permission = deferMicrophonePermission()
    room.localParticipant.setMicrophoneEnabled.mockReturnValueOnce(permission.promise)
    await session.connect('room-token', 'wss://unused.example.test')
    const denied = new DOMException('Microphone permission denied', 'NotAllowedError')
    const activation = expect(session.setMicrophoneEnabled(true)).rejects.toBe(denied)
    const handoff = vi.fn()
    const closing = session.disconnect().then(handoff)
    await vi.waitFor(() => expect(room.disconnect).toHaveBeenCalledOnce())
    expect.soft(handoff).not.toHaveBeenCalled()
    permission.reject(denied)
    await activation
    await closing
    expect(handoff).toHaveBeenCalledOnce()
  })

  it('waits for every pending activation before opening a new room', async () => {
    const { room } = roomFixture()
    const replacement = roomFixture().room
    const roomFactory = vi.fn().mockReturnValueOnce(room).mockReturnValueOnce(replacement)
    const session = new LiveKitRealtimeSession({ roomFactory })
    const first = deferMicrophonePermission()
    const second = deferMicrophonePermission()
    room.localParticipant.setMicrophoneEnabled.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await session.connect('room-token', 'wss://unused.example.test')
    const firstActivation = expect(session.setMicrophoneEnabled(true)).rejects.toThrow('cancelled microphone')
    const secondActivation = expect(session.setMicrophoneEnabled(true)).rejects.toThrow('cancelled microphone')
    const closing = session.disconnect()
    const restarting = session.connect('new-room-token', 'wss://unused.example.test')
    await vi.waitFor(() => expect(room.disconnect).toHaveBeenCalledOnce())
    second.resolve({ trackSid: 'second' })
    await secondActivation
    expect.soft(replacement.connect).not.toHaveBeenCalled()
    first.resolve({ trackSid: 'first' })
    await firstActivation
    await closing
    await restarting
    expect(replacement.connect).toHaveBeenCalledOnce()
  })
})

describe('fresh realtime microphone capture', () => {
  async function unpublishedFixture(options = {}) {
    const { room } = roomFixture()
    const participant = room.localParticipant
    const microphone = microphonePublication()
    microphone.track.stop = vi.fn()
    participant.getTrackPublication = vi.fn()
    participant.createTracks = vi.fn().mockResolvedValue([microphone.track])
    participant.publishTrack = vi.fn().mockResolvedValue(microphone)
    const session = new LiveKitRealtimeSession({ roomFactory: () => room, ...options })
    await session.connect('room-token', 'wss://unused.example.test')
    return { room, participant, session, microphone }
  }

  it.each(['all', 'remote-only', true, false, undefined])(
    'qualifies the current duplex microphone only with full system echo cancellation (%s)',
    async (echoCancellation) => {
      const { session, participant, microphone, room } = await unpublishedFixture({
        continuousTranscription: true, requestFullEchoCancellation: true,
      })
      const track = microphone.track.mediaStreamTrack
      track.enabled = true
      track.getSettings = () => ({ echoCancellation })
      participant.publishTrack.mockImplementation(async () => {
        participant.getTrackPublication.mockReturnValue(microphone)
        return microphone
      })
      expect(session.getDuplexMicrophone()).toBeNull()
      await session.setMicrophoneEnabled(true)
      expect(participant.createTracks).toHaveBeenCalledWith({ audio: { echoCancellation: { ideal: 'all' } } })
      expect(session.getDuplexMicrophone()).toBe(echoCancellation === 'all' ? track : null)
      track.enabled = false
      expect(session.getDuplexMicrophone()).toBeNull()
      track.enabled = true
      participant.getTrackPublication.mockReturnValue({ ...microphone, trackSid: 'other-track' })
      expect(session.getDuplexMicrophone()).toBeNull()
      participant.getTrackPublication.mockReturnValue(microphone)
      await session.disconnect()
      expect(room.disconnect).toHaveBeenCalledOnce()
      expect(session.getDuplexMicrophone()).toBeNull()
    },
  )

  it('publishes a newly granted track and unmutes its existing publication on the next turn', async () => {
    const { session, participant, microphone } = await unpublishedFixture()
    await session.setMicrophoneEnabled(true)
    expect(participant.createTracks).toHaveBeenCalledWith({ audio: true })
    expect(participant.publishTrack.mock.calls).toEqual([[microphone.track]])
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
    await session.setMicrophoneEnabled(false)
    participant.getTrackPublication.mockReturnValue(microphone)
    await session.setMicrophoneEnabled(true)
    expect(participant.createTracks).toHaveBeenCalledOnce()
    expect(participant.setMicrophoneEnabled.mock.calls).toEqual([[false], [true]])
    expect(microphone.track.stop).not.toHaveBeenCalled()
  })

  it('stops a newly granted track without publishing to a retired room', async () => {
    const { session, room, participant, microphone } = await unpublishedFixture()
    const permission = deferMicrophonePermission()
    participant.createTracks.mockReturnValueOnce(permission.promise)
    const activation = Promise.allSettled([session.setMicrophoneEnabled(true)])
    const closing = session.disconnect()
    await vi.waitFor(() => expect(room.disconnect).toHaveBeenCalledOnce())
    permission.resolve([microphone.track])
    const [outcome] = await activation
    expect(outcome).toMatchObject({
      status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('cancelled microphone') }),
    })
    await closing
    expect(participant.publishTrack).not.toHaveBeenCalled()
    expect(microphone.track.stop).toHaveBeenCalledOnce()
    expect(session.getState()).toBe(REALTIME_STATES.DISCONNECTED)
  })

  it('stops a created track when publishing rejects', async () => {
    const { session, participant, microphone } = await unpublishedFixture()
    const failed = new Error('publish rejected')
    participant.publishTrack.mockRejectedValueOnce(failed)
    await expect(session.setMicrophoneEnabled(true)).rejects.toBe(failed)
    expect(microphone.track.stop).toHaveBeenCalledOnce()
    expect(session.getState()).toBe(REALTIME_STATES.IDLE)
  })

  it('keeps one permission request when a second activation is attempted', async () => {
    const { session, participant, microphone } = await unpublishedFixture()
    const permission = deferMicrophonePermission()
    participant.createTracks.mockReturnValueOnce(permission.promise)
    const first = Promise.allSettled([session.setMicrophoneEnabled(true)])
    const [duplicate] = await Promise.allSettled([session.setMicrophoneEnabled(true)])
    permission.resolve([microphone.track])
    expect(duplicate).toMatchObject({
      status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('already being requested') }),
    })
    expect(await first).toMatchObject([{ status: 'fulfilled' }])
    expect(participant.createTracks).toHaveBeenCalledOnce()
    expect(participant.publishTrack).toHaveBeenCalledOnce()
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
  })
})

describe('unexpected realtime microphone loss', () => {
  it('retires the published microphone and suppresses a final waiting on transport', async () => {
    const fixture = roomFixture()
    const microphone = microphonePublication()
    const transcript = vi.fn()
    fixture.room.localParticipant.setMicrophoneEnabled.mockResolvedValue(microphone)
    const session = new LiveKitRealtimeSession({
      continuousTranscription: true, roomFactory: () => fixture.room, onFinalTranscript: transcript,
    })
    await session.connect('room-token', 'wss://unused.example.test')
    await session.setMicrophoneEnabled(true)
    let deliver, readSignal
    fixture.send('interrupted-segment', ({ signal }) => new Promise(resolve => {
      readSignal = signal
      deliver = resolve
    }))
    await vi.waitFor(() => expect(deliver).toBeTypeOf('function'))
    microphone.track.mediaStreamTrack.readyState = 'ended'
    microphone.track.emit(TrackEvent.Ended)
    expect.soft(readSignal.aborted).toBe(true)
    await vi.waitFor(() => expect(fixture.room.disconnect).toHaveBeenCalledOnce())
    deliver('late segment from the lost microphone')
    await vi.waitFor(() => expect(session.getState()).toBe(REALTIME_STATES.ERROR))
    expect(transcript).not.toHaveBeenCalled()
    expect(microphone.track.listenerCount(TrackEvent.Ended)).toBe(0)
  })

  it('rejects an already ended microphone before showing realtime listening', async () => {
    const fixture = roomFixture()
    const microphone = microphonePublication('ended')
    fixture.room.localParticipant.setMicrophoneEnabled.mockResolvedValue(microphone)
    const onStateChange = vi.fn()
    const session = new LiveKitRealtimeSession({ roomFactory: () => fixture.room, onStateChange })
    await session.connect('room-token', 'wss://unused.example.test')
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow('Microphone disconnected')
    expect(onStateChange).not.toHaveBeenCalledWith(REALTIME_STATES.LISTENING)
    expect(session.getState()).toBe(REALTIME_STATES.ERROR)
    expect(fixture.room.disconnect).toHaveBeenCalledOnce()
  })

  it('does not restart the room before a failed microphone has finished disconnecting', async () => {
    const fixture = roomFixture()
    const next = roomFixture()
    const microphone = microphonePublication()
    fixture.room.localParticipant.setMicrophoneEnabled.mockResolvedValue(microphone)
    let finishDisconnect
    fixture.room.disconnect.mockImplementation(() => new Promise(resolve => { finishDisconnect = resolve }))
    const session = new LiveKitRealtimeSession({ roomFactory: () => fixture.room })
    await session.connect('room-token', 'wss://unused.example.test')
    await session.setMicrophoneEnabled(true)
    microphone.track.emit(TrackEvent.Ended)
    await vi.waitFor(() => expect(finishDisconnect).toBeTypeOf('function'))
    const closeAgain = vi.fn()
    const pendingClose = session.disconnect().then(closeAgain)
    session.roomFactory = () => next.room
    const restart = session.connect('replacement-token', 'wss://unused.example.test')
    await Promise.resolve()
    expect.soft(closeAgain).not.toHaveBeenCalled()
    expect.soft(next.room.connect).not.toHaveBeenCalled()
    finishDisconnect()
    await pendingClose
    await restart
    expect(fixture.room.disconnect).toHaveBeenCalledOnce()
    expect(next.room.connect).toHaveBeenCalledOnce()
    expect(session.getState()).toBe(REALTIME_STATES.IDLE)
  })

  it('detaches the retired track listener on intentional mute and keeps a renewed track active', async () => {
    const fixture = roomFixture()
    const first = microphonePublication()
    const next = microphonePublication()
    fixture.room.localParticipant.setMicrophoneEnabled.mockResolvedValue(first)
    const session = new LiveKitRealtimeSession({ roomFactory: () => fixture.room })
    await session.connect('room-token', 'wss://unused.example.test')
    await session.setMicrophoneEnabled(true)
    expect(first.track.listenerCount(TrackEvent.Ended)).toBe(1)
    const retiredListener = first.track.listeners(TrackEvent.Ended)[0]
    await session.setMicrophoneEnabled(false)
    expect(first.track.listenerCount(TrackEvent.Ended)).toBe(0)
    fixture.room.localParticipant.setMicrophoneEnabled.mockResolvedValue(next)
    await session.setMicrophoneEnabled(true)
    retiredListener()
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
    expect(fixture.room.disconnect).not.toHaveBeenCalled()
    await session.disconnect()
    expect(next.track.listenerCount(TrackEvent.Ended)).toBe(0)
  })
})

describe('opt-in continuous transcription', () => {
  it('delivers every final in arrival order without muting between clauses', async () => {
    const fixture = await continuousFixture()
    let finishFirst
    const first = vi.fn(() => new Promise((resolve) => { finishFirst = resolve }))
    fixture.send('one', first)
    fixture.send('two', vi.fn().mockResolvedValue('今天我们一起学习新的知识。'))
    await vi.waitFor(() => expect(first).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) }))
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
    finishFirst('你好，')
    await vi.waitFor(() => expect(fixture.onFinalTranscript.mock.calls.map(([text]) => text)).toEqual(['你好，', '今天我们一起学习新的知识。']))
    expect(fixture.room.localParticipant.setMicrophoneEnabled.mock.calls).toEqual([[true]])
    expect(fixture.session.getState()).toBe(REALTIME_STATES.LISTENING)
  })

  it('retains duplicate, sender and track guards for continuous finals', async () => {
    const fixture = await continuousFixture()
    fixture.send('wrong-track', vi.fn().mockResolvedValue('wrong'), 'local-user', 'other-track')
    fixture.send('wrong-sender', vi.fn().mockResolvedValue('wrong'), 'other-user')
    fixture.send('valid', vi.fn().mockResolvedValue('你好'))
    fixture.send('valid', vi.fn().mockResolvedValue('duplicate'))
    await vi.waitFor(() => expect(fixture.onFinalTranscript).toHaveBeenCalledTimes(1))
    expect(fixture.onFinalTranscript).toHaveBeenCalledWith('你好')
    expect(fixture.session.getState()).toBe(REALTIME_STATES.LISTENING)
  })

  it('ignores a retired room callback before reserving a segment ID', async () => {
    const fixture = await continuousFixture()
    const replacement = roomFixture()
    fixture.session.roomFactory = () => replacement.room
    await fixture.session.connect('replacement-token', 'wss://unused.example.test')
    await fixture.session.setMicrophoneEnabled(true)

    const retiredRead = vi.fn().mockResolvedValue('旧房间文字')
    fixture.send('segment-1', retiredRead)
    replacement.send('segment-1', vi.fn().mockResolvedValue('当前房间文字'))
    await vi.waitFor(() => expect(fixture.onFinalTranscript.mock.calls).toEqual([['当前房间文字']]))
    expect(retiredRead).not.toHaveBeenCalled()
    expect(replacement.room.disconnect).not.toHaveBeenCalled()
  })

  it.each(['disconnect', 'turn', 'reconnect'])('discards delayed text after %s and releases the new capture queue', async (action) => {
    const fixture = await continuousFixture()
    let finishRead
    const pending = vi.fn(() => new Promise((resolve) => { finishRead = resolve }))
    fixture.send('old', pending)
    await vi.waitFor(() => expect(pending).toHaveBeenCalled())
    if (action === 'disconnect') await fixture.session.disconnect()
    else if (action === 'turn') { await fixture.session.beginTurn(); fixture.session.finishTurn() }
    else { fixture.events.get(RoomEvent.Reconnecting)(); fixture.events.get(RoomEvent.Reconnected)() }
    if (action !== 'disconnect') {
      await fixture.session.setMicrophoneEnabled(true)
      fixture.send('fresh', vi.fn().mockResolvedValue('新的话'))
      await vi.waitFor(() => expect(fixture.onFinalTranscript).toHaveBeenCalledWith('新的话'))
    }
    finishRead('已经撤销的旧话')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fixture.onFinalTranscript.mock.calls.map(([text]) => text)).not.toContain('已经撤销的旧话')
  })

  it.each(['recovery', 'room replacement'])('gives the new capture its own queue after %s', async (transition) => {
    const fixture = await continuousFixture()
    const outstanding = []
    for (let index = 0; index < 16; index += 1) {
      fixture.send(`retired-${index}`, ({ signal }) => new Promise((resolve, reject) => {
        outstanding.push({ signal, resolve, reject })
      }))
    }
    await vi.waitFor(() => expect(outstanding).toHaveLength(16))

    let current = fixture
    if (transition === 'room replacement') {
      current = roomFixture()
      fixture.session.roomFactory = () => current.room
      await fixture.session.connect('replacement-token', 'wss://unused.example.test')
    } else {
      fixture.events.get(RoomEvent.Reconnecting)()
      fixture.events.get(RoomEvent.Reconnected)()
    }
    await fixture.session.setMicrophoneEnabled(true)
    const readFresh = vi.fn().mockResolvedValue('新会话的文字')
    current.send('fresh', readFresh)
    expect.soft(fixture.session.getState()).toBe(REALTIME_STATES.LISTENING)
    try {
      await vi.waitFor(() => expect(fixture.onFinalTranscript).toHaveBeenCalledWith('新会话的文字'))
      expect(readFresh).toHaveBeenCalledOnce()
      expect(outstanding.every(read => read.signal?.aborted)).toBe(true)
    } finally {
      outstanding.forEach((read, index) => {
        if (index % 2) read.resolve('上一轮的文字')
        else read.reject(new Error('retired reader completed with an error'))
      })
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.onFinalTranscript.mock.calls).toEqual([['新会话的文字']])
    expect(current.room.disconnect).not.toHaveBeenCalled()
  })

  it('disconnects instead of accumulating more than sixteen pending final reads', async () => {
    const fixture = await continuousFixture()
    const finishes = []
    for (let index = 0; index < 17; index += 1) {
      fixture.send(`segment-${index}`, vi.fn(() => new Promise((resolve) => finishes.push(resolve))))
    }
    await vi.waitFor(() => expect(fixture.room.disconnect).toHaveBeenCalledTimes(1))
    for (const finish of finishes) finish('stale')
    expect(fixture.session.getState()).toBe(REALTIME_STATES.ERROR)
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
  })

  it.each([
    ['at the UTF-8 limit', 1000],
    ['over the UTF-8 limit', 1001],
  ])('uses the actual streamed byte count %s', async (_label, asciiBytes) => {
    const fixture = await continuousFixture()
    const exceedsLimit = asciiBytes > 1000
    const chunks = ['语'.repeat(5000), 'a'.repeat(asciiBytes)]
    if (exceedsLimit) chunks.push('the reader must not reach this chunk')
    const all = vi.fn().mockResolvedValue(chunks.join(''))
    const readChunk = vi.fn()
    fixture.sendStream('multibyte-final', {
      readAll: all,
      async *withAbortSignal() {
        for (const chunk of chunks) {
          readChunk()
          yield chunk
        }
      },
    })
    if (exceedsLimit) {
      await vi.waitFor(() => expect(fixture.room.disconnect).toHaveBeenCalledOnce())
      expect(fixture.session.getState()).toBe(REALTIME_STATES.ERROR)
      expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
    } else {
      await vi.waitFor(() => expect(fixture.onFinalTranscript).toHaveBeenCalledWith(chunks.join('')))
      expect(fixture.session.getState()).toBe(REALTIME_STATES.LISTENING)
    }
    expect(readChunk).toHaveBeenCalledTimes(2)
    expect(all).not.toHaveBeenCalled()
  })

  it('closes capture after a stream read failure without accepting later text', async () => {
    const fixture = await continuousFixture()
    fixture.send('failed', vi.fn().mockRejectedValue(new Error('stream failed')))
    await vi.waitFor(() => expect(fixture.room.disconnect).toHaveBeenCalledTimes(1))
    expect(fixture.session.getState()).toBe(REALTIME_STATES.ERROR)
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
  })

  it('drains ignored text without joining it and cancels when capture stops', async () => {
    const fixture = await continuousFixture()
    const readAll = vi.fn().mockResolvedValue('unreviewed interim')
    let readSignal
    const released = vi.fn()
    fixture.sendInterim('interim', {
      readAll,
      async *withAbortSignal(signal) {
        readSignal = signal
        try {
          yield 'not a final transcript'
          if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        } finally { released() }
      },
    })
    await vi.waitFor(() => expect(readSignal).toBeDefined())
    expect(readAll).not.toHaveBeenCalled()
    await fixture.session.setMicrophoneEnabled(false)
    expect(readSignal.aborted).toBe(true)
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce())
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
    expect(fixture.room.disconnect).not.toHaveBeenCalled()
  })

  it('closes the capture rather than starting a seventeenth ignored read', async () => {
    const fixture = await continuousFixture()
    const started = vi.fn()
    const released = vi.fn()
    const reader = {
      readAll: vi.fn().mockResolvedValue('ignored'),
      async *withAbortSignal(signal) {
        started()
        try {
          yield 'ignored'
          if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        } finally { released() }
      },
    }
    for (let index = 0; index < 16; index += 1) fixture.sendInterim(`waiting-${index}`, reader)
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(16))
    fixture.sendInterim('overflow', reader)
    await vi.waitFor(() => expect(fixture.room.disconnect).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(16))
    expect(started).toHaveBeenCalledTimes(16)
    expect(reader.readAll).not.toHaveBeenCalled()
    expect(fixture.session.getState()).toBe(REALTIME_STATES.ERROR)
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
  })
})

describe('LiveKitRealtimeSession half-duplex policy', () => {
  it('rejects a single-turn final arriving while an explicit mute is pending', async () => {
    const fixture = await connectedFixture(vi.fn(), false)
    const microphone = fixture.room.localParticipant.setMicrophoneEnabled
    let finishMute
    microphone.mockImplementationOnce(() => new Promise(resolve => { finishMute = resolve }))
    const muting = fixture.session.setMicrophoneEnabled(false)
    const late = vi.fn().mockResolvedValue('停麦后的旧音轨文字')
    fixture.send('late-single', late)
    await vi.waitFor(() => expect(late).toHaveBeenCalledOnce())
    await new Promise(resolve => setTimeout(resolve, 0))
    finishMute()
    await muting
    expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
    expect(microphone.mock.calls).toEqual([[true], [false]])
  })

  it.each(['mute', 'manual turn', 'recovery'])('cancels a pending single-turn final on %s', async (transition) => {
    const fixture = await connectedFixture(vi.fn(), false)
    let finishRead
    const pending = vi.fn(() => new Promise(resolve => { finishRead = resolve }))
    fixture.send('retired-single', pending)
    await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce())
    const signal = pending.mock.calls[0][0].signal

    if (transition === 'mute') await fixture.session.setMicrophoneEnabled(false)
    if (transition === 'manual turn') {
      await fixture.session.beginTurn()
      fixture.session.finishTurn()
    }
    if (transition === 'recovery') {
      fixture.events.get(RoomEvent.Reconnecting)()
      fixture.events.get(RoomEvent.Reconnected)()
    }
    await fixture.session.setMicrophoneEnabled(true)
    fixture.send('fresh-single', vi.fn().mockResolvedValue('当前收音'))

    try {
      expect.soft(signal?.aborted).toBe(true)
      await vi.waitFor(() => expect(fixture.onFinalTranscript).toHaveBeenCalledWith('当前收音'))
    } finally {
      finishRead('旧收音')
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.onFinalTranscript.mock.calls).toEqual([['当前收音']])
    expect(fixture.session.getState()).toBe(REALTIME_STATES.IDLE)
    expect(fixture.room.disconnect).not.toHaveBeenCalled()
  })

  it('keeps a replacement room processing when the previous single-turn callback finishes', async () => {
    const finish = new Map()
    const onFinalTranscript = vi.fn(text => new Promise(resolve => finish.set(text, resolve)))
    const fixture = await connectedFixture(onFinalTranscript, false)
    fixture.send('same-id', vi.fn().mockResolvedValue('旧问答'))
    await vi.waitFor(() => expect(finish.has('旧问答')).toBe(true))

    const replacement = roomFixture()
    fixture.session.roomFactory = () => replacement.room
    await fixture.session.connect('replacement-token', 'wss://unused.example.test')
    await fixture.session.setMicrophoneEnabled(true)
    replacement.send('same-id', vi.fn().mockResolvedValue('新问答'))
    await vi.waitFor(() => expect(finish.has('新问答')).toBe(true))
    expect(fixture.session.getState()).toBe(REALTIME_STATES.PROCESSING)

    finish.get('旧问答')()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect.soft(fixture.session.getState()).toBe(REALTIME_STATES.PROCESSING)
    finish.get('新问答')()
    await vi.waitFor(() => expect(fixture.session.getState()).toBe(REALTIME_STATES.IDLE))
  })

  it.each([1000, 1001])('enforces the streamed byte limit for a single-turn final with %i ASCII bytes', async (asciiBytes) => {
    const fixture = await connectedFixture(vi.fn(), false)
    const chunks = ['语'.repeat(5000), 'a'.repeat(asciiBytes)]
    const readAll = vi.fn().mockResolvedValue(chunks.join(''))
    const readChunk = vi.fn()
    fixture.sendStream('single-byte-limit', {
      readAll,
      async *withAbortSignal() {
        for (const chunk of chunks) {
          readChunk()
          yield chunk
        }
      },
    })
    await vi.waitFor(() => expect(fixture.session.getState()).toBe(
      asciiBytes === 1000 ? REALTIME_STATES.IDLE : REALTIME_STATES.ERROR,
    ))
    if (asciiBytes === 1000) expect(fixture.onFinalTranscript.mock.calls).toEqual([[chunks.join('')]])
    else expect(fixture.onFinalTranscript).not.toHaveBeenCalled()
    expect(readChunk).toHaveBeenCalledTimes(2)
    expect(readAll).not.toHaveBeenCalled()
    expect(fixture.room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
  })

  it.each([
    ['avatar playback', 'retired'],
    ['text turn', 'retired'],
    ['avatar playback', 'current'],
    ['text turn', 'current'],
  ])('scopes a rejected mute during %s to the %s room', async (operation, ownership) => {
    const fixture = await continuousFixture()
    let rejectMute
    fixture.room.localParticipant.setMicrophoneEnabled.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectMute = reject
    }))
    let turnRejected
    if (operation === 'avatar playback') fixture.session.setAvatarSpeaking(true)
    else turnRejected = expect(fixture.session.beginTurn()).rejects.toThrow('fixture mute failed')

    let active = fixture
    if (ownership === 'retired') {
      active = roomFixture()
      fixture.session.roomFactory = () => active.room
      await fixture.session.connect('replacement-token', 'wss://unused.example.test')
      await fixture.session.setMicrophoneEnabled(true)
    }
    rejectMute(new Error('fixture mute failed'))
    await turnRejected
    await new Promise(resolve => setTimeout(resolve, 0))
    if (ownership === 'retired') {
      expect(fixture.session.room).toBe(active.room)
      expect(fixture.session.getState()).toBe(REALTIME_STATES.LISTENING)
      expect(active.room.disconnect).not.toHaveBeenCalled()
    } else {
      expect(active.room.disconnect).toHaveBeenCalledOnce()
      expect(fixture.session.getState()).toBe(REALTIME_STATES.DISCONNECTED)
    }
  })

  it.each([
    [RoomEvent.Reconnecting, REALTIME_STATES.RECOVERING],
    [RoomEvent.Disconnected, REALTIME_STATES.DISCONNECTED],
  ])('keeps the room state after a delayed mute completes during %s', async (event, state) => {
    const { session, room, events } = await continuousFixture()
    let completeMute
    const microphone = room.localParticipant.setMicrophoneEnabled
    microphone.mockImplementationOnce(() => new Promise(resolve => { completeMute = resolve }))
    const muting = session.setMicrophoneEnabled(false)

    events.get(event)()
    completeMute()
    await muting

    expect.soft(session.getState()).toBe(state)
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow('Half-duplex')
    expect(microphone.mock.calls.filter(([enabled]) => enabled)).toEqual([[true]])
  })

  it('keeps the room state when muting during recovery and waits for a new gesture', async () => {
    const { session, room, events } = await continuousFixture()
    const microphone = room.localParticipant.setMicrophoneEnabled
    events.get(RoomEvent.Reconnecting)()
    await session.setMicrophoneEnabled(false)
    expect.soft(session.getState()).toBe(REALTIME_STATES.RECOVERING)
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow('Half-duplex')
    expect(microphone.mock.calls).toEqual([[true], [false], [false]])

    events.get(RoomEvent.Reconnected)()
    expect(session.getState()).toBe(REALTIME_STATES.IDLE)
    expect(microphone).toHaveBeenLastCalledWith(false)
    await session.setMicrophoneEnabled(true)
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
  })

  it('blocks microphone activation while avatar speech is authoritative', async () => {
    const session = new LiveKitRealtimeSession()
    session.room = { localParticipant: { setMicrophoneEnabled: vi.fn().mockResolvedValue(), getTrackPublication: vi.fn() } }
    session.setAvatarSpeaking(true)
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow(/Half-duplex/)
    expect(session.room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false)
    expect(session.room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true)
  })

  it('returns to idle after avatar speech completes', () => {
    const seen = []
    const session = new LiveKitRealtimeSession({ onStateChange: (state) => seen.push(state) })
    session.room = { localParticipant: { setMicrophoneEnabled: vi.fn().mockResolvedValue() } }
    session.connectionState = REALTIME_STATES.IDLE
    session.setAvatarSpeaking(true)
    session.setAvatarSpeaking(false)
    expect(seen).toEqual([REALTIME_STATES.AVATAR_SPEAKING, REALTIME_STATES.IDLE])
  })

  it('accepts only final unique transcription segments', async () => {
    let handler
    const room = {
      on: vi.fn(), connect: vi.fn().mockResolvedValue(), disconnect: vi.fn().mockResolvedValue(),
      registerTextStreamHandler: vi.fn((_topic, next) => { handler = next }),
      unregisterTextStreamHandler: vi.fn(),
      localParticipant: publishedParticipant('mic-track-1'),
    }
    const transcripts = []
    const session = new LiveKitRealtimeSession({ roomFactory: () => room, onFinalTranscript: async (text) => transcripts.push(text) })
    await session.connect('token', 'wss://livekit.example.test')
    await session.setMicrophoneEnabled(true)
    const reader = (id, final, text) => ({
      info: { id, attributes: { 'lk.segment_id': id, 'lk.transcription_final': final, 'lk.transcribed_track_id': 'mic-track-1' } },
      ...streamMethods(vi.fn().mockResolvedValue(text)),
    })
    handler(reader('segment-a', 'false', 'interim'), { identity: 'local-user' })
    handler(reader('segment-a', 'true', 'final words'), { identity: 'local-user' })
    handler(reader('segment-a', 'true', 'duplicate'), { identity: 'local-user' })
    await vi.waitFor(() => expect(transcripts).toEqual(['final words']))
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
    expect(session.getState()).toBe(REALTIME_STATES.IDLE)
  })

  it('rejects final streams that are not bound to the local microphone track', async () => {
    let handler
    const room = {
      on: vi.fn(), connect: vi.fn().mockResolvedValue(), disconnect: vi.fn().mockResolvedValue(),
      registerTextStreamHandler: vi.fn((_topic, next) => { handler = next }),
      unregisterTextStreamHandler: vi.fn(),
      localParticipant: publishedParticipant('mic-track-1'),
    }
    const onFinalTranscript = vi.fn()
    const session = new LiveKitRealtimeSession({ roomFactory: () => room, onFinalTranscript })
    await session.connect('token', 'wss://livekit.example.test')
    await session.setMicrophoneEnabled(true)
    const forged = {
      info: { id: 'forged', attributes: { 'lk.segment_id': 'forged', 'lk.transcription_final': 'true', 'lk.transcribed_track_id': 'other-track' } },
      ...streamMethods(vi.fn().mockResolvedValue('ignore me')),
    }
    handler(forged, { identity: 'other-user' })
    await vi.waitFor(() => expect(forged.readAll).toHaveBeenCalled())
    expect(onFinalTranscript).not.toHaveBeenCalled()
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
  })

  it('cleans up and enters error state when the provider connection fails', async () => {
    const room = {
      on: vi.fn(), connect: vi.fn().mockRejectedValue(new Error('provider down')),
      disconnect: vi.fn().mockResolvedValue(), registerTextStreamHandler: vi.fn(),
    }
    const session = new LiveKitRealtimeSession({ roomFactory: () => room })
    await expect(session.connect('token', 'wss://livekit.example.test')).rejects.toThrow('provider down')
    expect(session.getState()).toBe(REALTIME_STATES.ERROR)
    expect(room.disconnect).toHaveBeenCalled()
    expect(session.room).toBeNull()
  })

  it.each(['DISCONNECTED', 'CONNECTING', 'RECOVERING', 'LISTENING', 'PROCESSING'])('Avatar ready does not overwrite actual %s state', (state) => {
    const session = new LiveKitRealtimeSession()
    session.setState(state)
    session.setAvatarSpeaking(false)
    expect(session.getState()).toBe(state)
  })

  it('returns to disconnected when speech ends without any voice room', () => {
    const session = new LiveKitRealtimeSession()
    session.setAvatarSpeaking(true)
    session.setAvatarSpeaking(false)
    expect(session.getState()).toBe('DISCONNECTED')
  })

  it('stops collection before a text turn and blocks late microphone activation', async () => {
    let finishEnable
    const setMicrophoneEnabled = vi.fn((enabled) => enabled ? new Promise((resolve) => { finishEnable = resolve }) : Promise.resolve())
    const session = new LiveKitRealtimeSession()
    session.room = { localParticipant: publishedParticipant('mic-track', setMicrophoneEnabled) }
    session.connectionState = REALTIME_STATES.IDLE
    session.setState(REALTIME_STATES.IDLE)
    const activating = session.setMicrophoneEnabled(true)
    const rejected = expect(activating).rejects.toThrow('cancelled microphone')
    await session.beginTurn()
    expect(setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
    expect(session.getState()).toBe('PROCESSING')
    finishEnable({ trackSid: 'mic-track' })
    await rejected
    expect(setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow('Half-duplex')
    session.setAvatarSpeaking(false)
    expect(session.getState()).toBe('PROCESSING')
    session.finishTurn()
    expect(session.getState()).toBe('IDLE')
  })

  it('still cancels an old activation after a fast text turn has already finished', async () => {
    let finishEnable
    const setMicrophoneEnabled = vi.fn((enabled) => enabled ? new Promise((resolve) => { finishEnable = resolve }) : Promise.resolve())
    const session = new LiveKitRealtimeSession()
    session.room = { localParticipant: publishedParticipant('mic-track', setMicrophoneEnabled) }
    session.connectionState = REALTIME_STATES.IDLE
    session.setState(REALTIME_STATES.IDLE)
    const oldEnable = session.setMicrophoneEnabled(true)
    const assertion = expect(oldEnable).rejects.toThrow('cancelled microphone')
    await session.beginTurn()
    session.finishTurn()
    finishEnable({ trackSid: 'old-track' })
    await assertion
    expect(setMicrophoneEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([true, false, false])
    expect(session.getState()).toBe('IDLE')
  })

  it('drops delayed final text superseded by a complete manual text turn', async () => {
    let handler, finishRead
    const room = {
      on: vi.fn(), connect: vi.fn().mockResolvedValue(), disconnect: vi.fn().mockResolvedValue(),
      registerTextStreamHandler: vi.fn((_topic, next) => { handler = next }), unregisterTextStreamHandler: vi.fn(),
      localParticipant: publishedParticipant('mic-track-1'),
    }
    const onFinalTranscript = vi.fn()
    const session = new LiveKitRealtimeSession({ roomFactory: () => room, onFinalTranscript })
    await session.connect('token', 'wss://unused.example.test')
    await session.setMicrophoneEnabled(true)
    handler({ info: { id: 'old-final', attributes: { 'lk.transcription_final': 'true', 'lk.transcribed_track_id': 'mic-track-1' } }, ...streamMethods(() => new Promise((resolve) => { finishRead = resolve })) }, { identity: 'local-user' })
    await session.beginTurn()
    session.finishTurn()
    finishRead('superseded voice question')
    await Promise.resolve()
    await Promise.resolve()
    expect(onFinalTranscript).not.toHaveBeenCalled()
    expect(session.getState()).toBe('IDLE')
  })

  it('mutes before reconnecting, discards the old capture, and waits for another microphone gesture', async () => {
    let onTranscript, finishRead
    const events = new Map()
    const setMicrophoneEnabled = vi.fn().mockResolvedValue({ trackSid: 'mic-track-1' })
    const room = {
      on: (event, callback) => events.set(event, callback),
      connect: vi.fn().mockResolvedValue(), disconnect: vi.fn().mockResolvedValue(),
      registerTextStreamHandler: (_topic, next) => { onTranscript = next },
      localParticipant: publishedParticipant('mic-track-1', setMicrophoneEnabled),
    }
    const onFinalTranscript = vi.fn()
    const session = new LiveKitRealtimeSession({ roomFactory: () => room, onFinalTranscript })
    await session.connect('token', 'wss://unused.example.test')
    await session.setMicrophoneEnabled(true)
    onTranscript({ info: { id: 'before-reconnect', attributes: {
      'lk.transcription_final': 'true', 'lk.transcribed_track_id': 'mic-track-1',
    } }, ...streamMethods(() => new Promise((resolve) => { finishRead = resolve })) }, { identity: 'local-user' })
    events.get(RoomEvent.Reconnecting)()
    expect(session.getState()).toBe(REALTIME_STATES.RECOVERING)
    await expect(session.setMicrophoneEnabled(true)).rejects.toThrow('Half-duplex')
    events.get(RoomEvent.Reconnected)()
    finishRead('interrupted old question')
    await Promise.resolve()
    expect(setMicrophoneEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([true, false])
    expect(onFinalTranscript).not.toHaveBeenCalled()
    expect(session.getState()).toBe(REALTIME_STATES.IDLE)
    await session.setMicrophoneEnabled(true)
    expect(session.getState()).toBe(REALTIME_STATES.LISTENING)
  })
})
