import { render, cleanup } from '@testing-library/react'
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
