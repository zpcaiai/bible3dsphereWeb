import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import JdtRealtimeInput from '../digital-human/JdtRealtimeInput'

afterEach(() => vi.unstubAllGlobals())
it('does not request a room without audio consent and shows actual unconfigured failure', async () => {
  const fetch = vi.fn(async () => ({ok:false,json:async () => ({detail:'转写 worker 尚未配置'})}))
  vi.stubGlobal('fetch', fetch)
  const {rerender} = render(<JdtRealtimeInput consent={false} revision={0} />)
  expect(screen.getByText('开始实时转写').disabled).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
  rerender(<JdtRealtimeInput consent revision={0} />)
  fireEvent.click(screen.getByText('开始实时转写'))
  expect((await screen.findByRole('alert')).textContent).toBe('转写 worker 尚未配置')
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({audioConsent:true})
})

it('aborts and discards an unconfirmed token when cleared or consent is withdrawn', async () => {
  let finish
  const fetch = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('fetch', fetch)
  const {rerender} = render(<JdtRealtimeInput consent revision={0} />)
  fireEvent.click(screen.getByText('开始实时转写'))
  const signal = fetch.mock.calls[0][1].signal
  rerender(<JdtRealtimeInput consent={false} revision={1} />)
  expect(signal.aborted).toBe(true)
  await act(async () => { finish({ok:true,json:async () => ({token:'fixture-token',url:'wss://unused.example.test'})}) })
  expect(screen.getByText('DISCONNECTED')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
