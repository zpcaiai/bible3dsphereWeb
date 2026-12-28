import { render, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import JdtTalkingVideoPlayer from '../digital-human/JdtTalkingVideoPlayer'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeFakeAudio({ currentTime = 0, paused = false, ended = false } = {}) {
  const listeners = new Map()
  return {
    currentTime,
    paused,
    ended,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    emit(type) {
      for (const fn of listeners.get(type) || []) fn()
    },
  }
}

describe('JdtTalkingVideoPlayer', () => {
  it('signals once per visible first frame, ignores metadata and retired sources', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const audio = makeFakeAudio({ paused: true })
    const onFirstFrame = vi.fn()
    const player = (src) => <JdtTalkingVideoPlayer
      videoUrl={src} mediaElement={audio} muted onFirstFrame={onFirstFrame}
    />
    const { container, rerender, unmount } = render(player('blob:first'))
    const old = container.querySelector('video')
    let state = 1
    Object.defineProperty(old, 'readyState', { get: () => state })
    fireEvent.loadedMetadata(old)
    fireEvent.loadedData(old)
    expect(onFirstFrame).not.toHaveBeenCalled()
    state = 2
    fireEvent.loadedData(old)
    expect(onFirstFrame).not.toHaveBeenCalled()
    Object.defineProperty(old, 'videoWidth', { value: 64 })
    Object.defineProperty(old, 'videoHeight', { value: 64 })
    fireEvent.loadedData(old)
    fireEvent.canPlay(old)
    expect(onFirstFrame).toHaveBeenCalledTimes(1)
    rerender(player('blob:second'))
    const next = container.querySelector('video')
    expect(old).not.toBe(next)
    fireEvent.loadedData(old)
    expect(onFirstFrame).toHaveBeenCalledTimes(1)
    Object.defineProperty(next, 'readyState', { value: 3 })
    Object.defineProperty(next, 'videoWidth', { value: 64 })
    Object.defineProperty(next, 'videoHeight', { value: 64 })
    fireEvent.canPlay(next)
    expect(onFirstFrame).toHaveBeenCalledTimes(2)
    unmount()
    fireEvent.loadedData(next)
    expect(onFirstFrame).toHaveBeenCalledTimes(2)
  })

  it('observes a frame decoded before subscribing without releasing an already ended turn', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4)
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(64)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(64)
    const onFirstFrame = vi.fn()
    const audio = makeFakeAudio({ paused: true })
    const { rerender } = render(<JdtTalkingVideoPlayer videoUrl="blob:loaded" mediaElement={audio} muted onFirstFrame={onFirstFrame} />)
    expect(onFirstFrame).toHaveBeenCalledTimes(1)
    audio.ended = true
    rerender(<JdtTalkingVideoPlayer videoUrl="blob:ended" mediaElement={audio} muted onFirstFrame={onFirstFrame} />)
    expect(onFirstFrame).toHaveBeenCalledTimes(1)
  })

  it('aligns video.currentTime to a late-arriving audio clock and mirrors pause/play/ended', () => {
    const audio = makeFakeAudio({ currentTime: 2.8, paused: false, ended: false })
    const onEnded = vi.fn()
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

    const { container } = render(
      <JdtTalkingVideoPlayer
        videoUrl="/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4"
        mediaElement={audio}
        muted
        onEnded={onEnded}
      />,
    )

    const video = container.querySelector('video')
    expect(video).toBeTruthy()
    expect(video.currentTime).toBeCloseTo(2.8, 2)
    expect(playSpy).toHaveBeenCalled()

    audio.paused = true
    audio.emit('pause')
    expect(pauseSpy).toHaveBeenCalled()

    audio.currentTime = 4.1
    audio.emit('seeked')
    expect(video.currentTime).toBeCloseTo(4.1, 2)

    audio.paused = false
    audio.emit('play')
    expect(playSpy.mock.calls.length).toBeGreaterThanOrEqual(2)

    audio.ended = true
    audio.emit('ended')
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('calls onEnded immediately instead of playing if audio already finished', () => {
    const audio = makeFakeAudio({ currentTime: 5.0, paused: true, ended: true })
    const onEnded = vi.fn()
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)

    render(
      <JdtTalkingVideoPlayer
        videoUrl="/api/v1/digital-human/talking-video/clips/0123456789abcdef0123456789abcdef.mp4"
        mediaElement={audio}
        muted
        onEnded={onEnded}
      />,
    )

    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(playSpy).not.toHaveBeenCalled()
  })
})
