import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import GovernanceWorkspace from '../GovernanceWorkspace'

const role = 'theology_reviewer'
const one = {
  id: 'example', version: '1', content_sha256: 'a'.repeat(64), review_status: 'approved',
  content_kind: 'First', batch_id: '10', required_reviews_json: [role],
}
const two = { ...one, version: '2', content_kind: 'Second', content_sha256: 'b'.repeat(64) }
const user = { email: 'admin@example.test', is_admin: true }
const reviewer = 'reviewer@example.test'
const calls = []
let reply

function decision(item = one, approved = true) {
  return {
    content: { ...item, content_json: { prompt: 'private version ' + item.version } },
    reviews: [{ id: 'recent', reviewer_email: reviewer, reviewer_role: role, decision: 'approve' }],
    reviewSummary: {
      approvedRoles: approved ? [role] : [], pendingRoles: approved ? [] : [role],
      requiredAttestations: { [role]: ['READ_CURRENT_SOURCE'] },
    },
  }
}

function response(data = {}, status = 200) {
  return new Response(JSON.stringify({ ok: status === 200, ...data }), {
    status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' },
  })
}
function deny(status = 403) {
  return response({ detail: 'private failure text' }, status)
}
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
function normal({ path, method }) {
  if (path === '/content/review-queue') return response({ content: [one, two] })
  if (method === 'POST') return response()
  return response(decision(path.endsWith('/2') ? two : one))
}
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const button = (name) => screen.getByRole('button', { name })
const heading = (name) => screen.getByRole('heading', { name })
const writes = () => calls.filter(({ method }) => method === 'POST')
const click = async (name) => {
  fireEvent.click(button(name))
  await tick()
}
const first = /B10 · First/
const second = /B10 · Second/
async function start() {
  const view = render(<GovernanceWorkspace releaseGates={['theology']} user={user} />)
  await tick()
  return view
}
async function selected() {
  const view = await start()
  await click(first)
  expect(heading('First')).toBeTruthy()
  return view
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  calls.length = 0
  reply = normal
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const call = {
      path: String(url).split('/ai-formation')[1], method: options.method || 'GET',
      signal: options.signal, body: options.body,
    }
    calls.push(call)
    return reply(call)
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('reports the real queue length and selects the exact version, even with one shared id', async () => {
  await start()
  expect(heading(/内容审核队列/).textContent).toContain('（2）')
  await click(second)
  expect(button(first).getAttribute('aria-current')).toBeNull()
  expect(button(second).getAttribute('aria-current')).toBe('true')
  expect(screen.getByText(two.content_sha256)).toBeTruthy()
})

it('cancels a superseded detail and cannot redisplay a late result', async () => {
  await start()
  const old = deferred()
  reply = (call) => call.path.endsWith('/1') ? old.promise : normal(call)
  await click(first)
  const request = calls.find(({ path }) => path.endsWith('/1'))
  await click(second)
  expect(request.signal?.aborted).toBe(true)
  old.resolve(response(decision(one)))
  await tick()
  expect(heading('Second')).toBeTruthy()
  expect(screen.queryByText(one.content_sha256)).toBeNull()
})

it('removes the old selection before the next read resolves', async () => {
  await selected()
  const next = deferred()
  reply = () => next.promise
  await click(second)
  expect(screen.queryByText(one.content_sha256)).toBeNull()
  expect(screen.queryByRole('button', { name: '独立发布' })).toBeNull()
  next.resolve(response(decision(two)))
  await tick()
  expect(heading('Second')).toBeTruthy()
})

it.each([401, 403, 404, 409, 500])('drops prior private details and draft attestations after HTTP %i', async (code) => {
  await selected()
  fireEvent.change(screen.getByLabelText('review_note'), { target: { value: 'local note' } })
  reply = () => deny(code)
  await click(second)
  expect(screen.queryByText(new RegExp(reviewer))).toBeNull()
  expect(screen.queryByDisplayValue('local note')).toBeNull()
  expect(screen.queryByText(/private failure/)).toBeNull()
  expect(screen.queryByRole('button', { name: first })).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(writes()).toHaveLength(0)
  if (code === 401 || code === 403) {
    expect(screen.queryByText('生产认证与人工发布决策')).toBeNull()
    expect(screen.queryByRole('button', { name: '展开资格工单与盲评工作台' })).toBeNull()
  }
  reply = normal
  await click('重试')
  expect(button(first)).toBeTruthy()
  expect(screen.queryByText(new RegExp(reviewer))).toBeNull()
})

it('refuses a different hash returned under the same id and version', async () => {
  await start()
  reply = () => response(decision({ ...one, content_sha256: two.content_sha256 }))
  await click(first)
  expect(screen.queryByText(two.content_sha256)).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('does not publish when the persisted approval lost a required role', async () => {
  await start()
  reply = () => response(decision(one, false))
  await click(first)
  expect(screen.getByText(role + ' · PENDING')).toBeTruthy()
  expect(button('独立发布').disabled).toBe(true)
  await click('独立发布')
  expect(writes()).toHaveLength(0)
})

it('cannot replace a pending lifecycle state with a complete role count', async () => {
  await start()
  reply = () => response(decision({ ...one, review_status: 'theology_review' }))
  await click(first)
  expect(button('独立发布').disabled).toBe(true)
})

it('rechecks an open approval while preserving a draft only across identical reads', async () => {
  await selected()
  fireEvent.click(screen.getByLabelText('READ_CURRENT_SOURCE'))
  fireEvent.change(screen.getByLabelText('review_note'), { target: { value: 'temporary note' } })
  await tick(10000)
  expect(screen.getByLabelText('READ_CURRENT_SOURCE').checked).toBe(true)
  expect(screen.getByDisplayValue('temporary note')).toBeTruthy()
  reply = (call) => call.path.endsWith('/1') ? response(decision(one, false)) : normal(call)
  await tick(10000)
  expect(button('独立发布').disabled).toBe(true)
  expect(screen.getByLabelText('READ_CURRENT_SOURCE').checked).toBe(false)
  expect(screen.queryByDisplayValue('temporary note')).toBeNull()
  expect(writes()).toHaveLength(0)
})

it('hides the entire workspace when the refreshed queue denies authority', async () => {
  await selected()
  reply = (call) => call.path.endsWith('review-queue') ? deny(403) : normal(call)
  await tick(10000)
  expect(screen.queryByText(new RegExp(reviewer))).toBeNull()
  expect(screen.queryByText('生产认证与人工发布决策')).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('does not extend a lease for a stalled read or accept a late completion', async () => {
  await selected()
  const late = deferred()
  reply = (call) => call.path.endsWith('/1') ? late.promise : normal(call)
  await tick(14999)
  expect(heading('First')).toBeTruthy()
  await tick(1)
  expect(screen.queryByText(one.content_sha256)).toBeNull()
  late.resolve(response(decision(one)))
  await tick()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByText(one.content_sha256)).toBeNull()
})

it('checks the absolute deadline before a write even when timer delivery is delayed', async () => {
  await selected()
  vi.setSystemTime(Date.now() + 15001)
  await click('独立发布')
  expect(writes()).toHaveLength(0)
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('accepts just one exact publication request and confirms it only after readback', async () => {
  await selected()
  const write = deferred()
  const readback = deferred()
  reply = (call) => call.method === 'POST' ? write.promise : call.path.endsWith('/1') ? readback.promise : normal(call)
  const publish = button('独立发布')
  fireEvent.click(publish)
  fireEvent.click(publish)
  expect(writes()).toHaveLength(1)
  expect(writes()[0].path).toBe('/content/example/versions/1/publish')
  expect(JSON.parse(writes()[0].body).content_sha256).toBe(one.content_sha256)
  write.resolve(response())
  await tick()
  expect(screen.queryByText(/已由独立发布者/)).toBeNull()
  readback.resolve(response(decision({ ...one, published_at: '2026-01-01T00:00:00Z' })))
  await tick()
  expect(screen.getByText(/已由独立发布者/)).toBeTruthy()
  expect(writes()).toHaveLength(1)
})

it('does not resurrect a review when its acknowledged write is followed by a 403', async () => {
  await selected()
  reply = (call) => call.method === 'POST' ? response() : deny()
  fireEvent.click(screen.getByLabelText('READ_CURRENT_SOURCE'))
  await click('提交当前哈希审核')
  expect(writes()).toHaveLength(1)
  expect(screen.queryByText(/审核已绑定/)).toBeNull()
  expect(screen.queryByText(new RegExp(reviewer))).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('never reissues an unconfirmed retirement on retry', async () => {
  await start()
  reply = () => response(decision({ ...one, published_at: '2026-01-01T00:00:00Z' }))
  await click(first)
  const pending = deferred()
  reply = () => pending.promise
  await click('停用版本')
  await tick(15000)
  expect(screen.getByRole('alert')).toBeTruthy()
  reply = normal
  await click('重试')
  pending.resolve(response())
  await tick()
  expect(writes()).toHaveLength(1)
  expect(screen.queryByText(/该版本已停用/)).toBeNull()
  expect(screen.queryByText(new RegExp(reviewer))).toBeNull()
})

it('aborts the selected and queue refresh on unmount', async () => {
  const { unmount } = await selected()
  const wait = deferred()
  reply = () => wait.promise
  const before = calls.length
  await tick(10000)
  expect(calls.slice(before)).toHaveLength(2)
  unmount()
  expect(calls.slice(before).every((call) => call.signal?.aborted)).toBe(true)
  wait.resolve(deny())
  await tick(30000)
  expect(calls).toHaveLength(before + 2)
})

it('requires every attestation and the actual new review before displaying confirmation', async () => {
  await selected()
  await click('提交当前哈希审核')
  expect(writes()).toHaveLength(0)
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('READ_CURRENT_SOURCE'))
  const detail = decision(one)
  detail.reviews.unshift({ ...detail.reviews[0], id: 'new', content_sha256: one.content_sha256 })
  reply = (call) => {
    if (call.method === 'POST') return response({ reviewId: 'new' })
    return call.path.endsWith('/1') ? response(detail) : normal(call)
  }
  await click('提交当前哈希审核')
  const posted = JSON.parse(writes()[0].body)
  expect(posted.reason_codes).toEqual(['READ_CURRENT_SOURCE'])
  expect(posted.content_sha256).toBe(one.content_sha256)
  expect(screen.getByText(/审核已绑定/)).toBeTruthy()
  expect(screen.getByLabelText('READ_CURRENT_SOURCE').checked).toBe(false)
})

it.each(['id', 'decision', 'reviewer_role', 'content_sha256'])('rejects a review receipt with a mismatched %s', async (field) => {
  await selected()
  fireEvent.click(screen.getByLabelText('READ_CURRENT_SOURCE'))
  const detail = decision(one)
  detail.reviews[0] = { ...detail.reviews[0], content_sha256: one.content_sha256, [field]: 'wrong' }
  reply = (call) => {
    if (call.method === 'POST') return response({ reviewId: 'recent' })
    return call.path.endsWith('/1') ? response(detail) : normal(call)
  }
  await click('提交当前哈希审核')
  expect(writes()).toHaveLength(1)
  expect(screen.queryByText(/审核已绑定/)).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('结果尚未确认')
})

it('requires a positive acknowledgement before looking for a publication', async () => {
  await selected()
  const before = calls.length
  reply = () => response({ ok: false })
  await click('独立发布')
  expect(calls).toHaveLength(before + 1)
  expect(screen.getByRole('alert').textContent).toContain('结果尚未确认')
})

it('refuses a stale publication readback', async () => {
  await selected()
  await click('独立发布')
  expect(screen.queryByText(/已由独立发布者/)).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('结果尚未确认')
})

it('checks retirement against the exact fresh version before confirming the result', async () => {
  await start()
  const published = { ...one, published_at: '2026-01-01T00:00:00Z' }
  reply = () => response(decision(published))
  await click(first)
  expect(button('独立发布').disabled).toBe(true)
  reply = (call) => call.path.endsWith('/1')
    ? response(decision({ ...published, retired_at: '2026-01-02T00:00:00Z' }))
    : normal(call)
  await click('停用版本')
  expect(screen.getByText(/该版本已停用/)).toBeTruthy()
  expect(button('停用版本').disabled).toBe(true)
  expect(writes()[0].path).toBe('/content/example/versions/1/retire')
})

it('invalidates open material if the queue changes despite an identical detail response', async () => {
  await selected()
  reply = (call) => call.path.endsWith('review-queue') ? response({ content: [two] }) : normal(call)
  await tick(10000)
  expect(screen.queryByText(one.content_sha256)).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it.each([401, 403])('unmounts all tools even when the first read is denied with %i', async (code) => {
  reply = () => deny(code)
  await start()
  expect(screen.queryByText('生产认证与人工发布决策')).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})
