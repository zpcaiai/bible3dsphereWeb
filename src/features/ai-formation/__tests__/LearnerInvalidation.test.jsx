import { BroadcastChannel as NativeChannel } from 'node:worker_threads'
import { setImmediate } from 'node:timers/promises'
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from '../api'
import useLearnerAccess from '../useLearnerAccess'

const name = 'ai-formation:learner:v1'
const invalidate = 'invalidate'
const contentId = 'test-content-id'
const digest = 'b'.repeat(64)
const payload = { age_band: 'adult', note: 'private data' }
const writes = [
  ['record', () => api.saveAiFormationRecord('learner_context', payload, 'key')],
  ['schema', () => api.saveAiFormationSchemaRecord('learner_context', payload, 'key')],
  ['profile', () => api.updateAiFormationRecord('test-id', payload, 1)],
  ['pause', () => api.transitionAiFormationRecord('test-id', 'pause', 1)],
  ['delete', () => api.deleteAiFormationRecord('test-id')],
  ['delete all', () => api.deleteAllAiFormationRecords()],
  ['review', () => api.reviewAiFormationContent(contentId, '1', { ...payload, decision: 'reject' })],
  ['publish', () => api.publishAiFormationContent(contentId, '1', digest)],
  ['retire', () => api.retireAiFormationContent(contentId, '1')],
]
let peer
let observer
let messages

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', NativeChannel)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, result: payload })))
  peer = new NativeChannel(name)
  observer = new NativeChannel(name)
  messages = []
  observer.onmessage = ({ data }) => { messages.push(data) }
})

afterEach(() => {
  cleanup()
  peer.close()
  observer.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// Flush the actual message port, without a timer-based delivery assumption.
async function drain() {
  const fence = new Promise((resolve) => peer.addEventListener('message', ({ data }) => {
    if (data === 'barrier') resolve()
  }))
  observer.postMessage('barrier')
  await fence
  await setImmediate()
}

it.each(writes)('%s sends one content-free invalidation without changing the result', async (_, write) => {
  expect(await write()).toEqual({ ok: true, result: payload })
  await drain()
  expect(messages).toEqual([invalidate])
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('does not claim completion or reissue a pending request', async () => {
  let reject
  const disconnected = new Error('lost response')
  fetch.mockImplementationOnce(() => new Promise((resolve, fail) => { reject = fail }))
  const task = api.retireAiFormationContent(contentId, '1')
  await drain()
  expect(messages).toEqual([])
  reject(disconnected)
  await expect(task).rejects.toBe(disconnected)
  await drain()
  expect(messages).toEqual([invalidate])
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('preserves a denial while clearing stale access in other tabs', async () => {
  fetch.mockResolvedValueOnce(Response.json({ detail: 'Denied' }, { status: 403 }))
  await expect(api.deleteAllAiFormationRecords()).rejects.toMatchObject({ status: 403 })
  await drain()
  expect(messages).toEqual([invalidate])
})

it('does not send a notification on reads', async () => {
  fetch.mockResolvedValueOnce(Response.json({ ok: true, records: [] }))
  await api.fetchAiFormationRecords('04')
  await drain()
  expect(messages).toEqual([])
})

function View({ read }) {
  const { phase, data } = useLearnerAccess('10', read)
  return <span>{data?.label || phase}</span>
}
const fresh = () => ({ scope: 'first', label: 'current lesson' })
async function mount(read) {
  const view = render(<View read={read} />)
  await screen.findByText('current lesson')
  return view
}
async function send(data) {
  await act(async () => {
    peer.postMessage(data)
    await drain()
  })
}

it('immediately drops stale content and ignores a superseded network reply', async () => {
  let resolve
  const late = new Promise((done) => { resolve = done })
  const read = vi.fn().mockResolvedValueOnce(fresh()).mockReturnValueOnce(late)
    .mockResolvedValueOnce({ scope: 'second', label: 'withdrawn' })
  await mount(read)
  await send(invalidate)
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0][1].aborted).toBe(true)
  expect(screen.getByText('loading')).toBeTruthy()
  await send(invalidate)
  expect(read.mock.calls[1][1].aborted).toBe(true)
  expect(screen.getByText('withdrawn')).toBeTruthy()
  await act(async () => { resolve(fresh()) })
  expect(screen.queryByText('current lesson')).toBeNull()
})

it('does not trust message payloads, channel lookalikes, or grant requests', async () => {
  const read = vi.fn(async () => fresh())
  await mount(read)
  await send({ data: invalidate, label: 'untrusted approval' })
  await send('grant')
  const wrong = new NativeChannel(name + '-other')
  try {
    wrong.postMessage(invalidate)
    await drain()
  } finally {
    wrong.close()
  }
  expect(read).toHaveBeenCalledTimes(1)
  expect(screen.getByText('current lesson')).toBeTruthy()
})

it('cannot reopen on notification after logout or while offline', async () => {
  const read = vi.fn(async () => fresh())
  await mount(read)
  act(() => { window.dispatchEvent(new Event('offline')) })
  await send(invalidate)
  expect(screen.getByText('unavailable')).toBeTruthy()
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'bible-sphere-user' })) })
  act(() => { window.dispatchEvent(new Event('online')) })
  await send(invalidate)
  expect(screen.getByText('signedOut')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)
})

it('closes native subscriptions on unmount', async () => {
  const close = vi.spyOn(NativeChannel.prototype, 'close')
  const read = vi.fn(async () => fresh())
  const view = await mount(read)
  view.unmount()
  expect(close).toHaveBeenCalledTimes(1)
  await send(invalidate)
  expect(read).toHaveBeenCalledTimes(1)
})

it.each(['absent', 'blocked', 'post failure'])('preserves normal HTTP outcomes if the channel is %s', async (mode) => {
  if (mode === 'absent') vi.stubGlobal('BroadcastChannel', undefined)
  if (mode === 'blocked') vi.stubGlobal('BroadcastChannel', class {
    constructor() { throw new DOMException('storage denied', 'SecurityError') }
  })
  if (mode === 'post failure') {
    vi.spyOn(NativeChannel.prototype, 'postMessage').mockImplementation(() => {
      throw new DOMException('closed', 'InvalidStateError')
    })
  }
  await mount(async () => fresh())
  expect(await api.deleteAiFormationRecord('test')).toEqual({ ok: true, result: payload })
  const denied = new Error('denied')
  fetch.mockRejectedValueOnce(denied)
  await expect(api.deleteAllAiFormationRecords()).rejects.toBe(denied)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('shares one port within the current document and isolates each subscription lifetime', async () => {
  const close = vi.spyOn(NativeChannel.prototype, 'close')
  const first = vi.fn()
  const second = vi.fn()
  const leave = api.subscribeFormationInvalidation(first)
  const finish = api.subscribeFormationInvalidation(second)
  try {
    await api.deleteAiFormationRecord('test')
    await drain()
    expect(messages).toEqual([invalidate])
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    await send(invalidate)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    leave()
    leave()
    expect(close).not.toHaveBeenCalled()
    await send(invalidate)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  } finally {
    finish()
    leave()
  }
  expect(close).toHaveBeenCalledTimes(1)
})

it('closes the ephemeral sender and cannot change the HTTP result if closing fails', async () => {
  const close = NativeChannel.prototype.close
  const guard = vi.spyOn(NativeChannel.prototype, 'close').mockImplementation(function () {
    close.call(this)
    throw new DOMException('closed', 'InvalidStateError')
  })
  try {
    expect(await api.deleteAiFormationRecord('test')).toEqual({ ok: true, result: payload })
    expect(guard).toHaveBeenCalledTimes(1)
  } finally {
    guard.mockRestore()
  }
})
