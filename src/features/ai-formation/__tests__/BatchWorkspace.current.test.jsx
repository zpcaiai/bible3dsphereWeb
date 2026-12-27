import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setRuntimeLang } from '../../../i18n/runtime'
import BatchWorkspace from '../BatchWorkspace'

const published = {
  id: 'example', batch_id: '04', version: '1', content_kind: 'Lesson',
  content_sha256: 'c'.repeat(64), published_at: '2026-01-02T03:04:05.579001Z',
}
const record = { id: 'item', batch_id: '04', record_type: 'Entry', status: 'active', revision: 3 }
const schema = {
  key: 'entry', title: 'Entry form', batchId: '04',
  schema: { type: 'object', properties: { note: { type: 'string' } } },
}
let calls
let answer

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function ok(data) {
  return { ok: true, status: 200, headers: new Headers({ 'Cache-Control': 'no-store' }), json: async () => ({ ok: true, ...data }) }
}

function rejectRequest(status = 403) {
  return { ok: false, status, json: async () => ({ detail: 'untrusted private text' }) }
}

function defaultAnswer({ path, batch }) {
  if (path === 'schemas') return ok({ schemas: [{ ...schema, batchId: batch }] })
  if (path === 'records') return ok({ records: [{ ...record, batch_id: batch }] })
  if (path === 'content') return ok({ content: [{ ...published, batch_id: batch }], ageBand: 'adult', contextRequired: false })
  throw new Error(`Unexpected path ${path}`)
}

beforeEach(() => {
  setRuntimeLang('zh')
  vi.useFakeTimers()
  calls = []
  answer = defaultAnswer
  vi.stubGlobal('fetch', async (raw, options) => {
    const url = new URL(raw, 'https://example.invalid')
    const request = { path: url.pathname.split('/ai-formation/')[1], batch: url.searchParams.get('batch_id'), ...options }
    calls.push(request)
    return answer(request)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setRuntimeLang('en')
})

const button = (name) => screen.getByRole('button', { name })
const reads = () => calls.filter((r) => r.path === 'content')
const tick = (duration = 0) => act(async () => { await vi.advanceTimersByTimeAsync(duration) })
const event = (type) => act(() => { window.dispatchEvent(new Event(type)) })
async function open(batch = '04') {
  const view = render(<BatchWorkspace batchId={batch} />)
  await tick()
  return view
}
function draft() {
  expect(screen.getByText('Lesson · v1')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'private draft' } })
}
function expectCleared() {
  expect(screen.queryByText('Entry')).toBeNull()
  expect(screen.queryByText('Lesson · v1')).toBeNull()
  expect(screen.queryByDisplayValue('private draft')).toBeNull()
  expect(screen.queryByText(/untrusted private text/)).toBeNull()
}

it('drops the old DOM immediately on batch change and suppresses a reversed response', async () => {
  const delayed = deferred()
  answer = (r) => r.batch === '04' && r.path === 'content' ? delayed.promise : defaultAnswer(r)
  const page = await open()
  page.rerender(<BatchWorkspace batchId="05" />)
  await tick()
  expect(screen.getByText('Lesson · v1')).toBeTruthy()
  expect(reads()[0].signal.aborted).toBe(true)
  delayed.resolve(ok({ content: [{ ...published, content_kind: 'Old' }], ageBand: 'adult', contextRequired: false }))
  await tick()
  expect(screen.queryByText('Old · v1')).toBeNull()
  draft()
  answer = () => rejectRequest()
  page.rerender(<BatchWorkspace batchId="06" />)
  expectCleared()
  await tick()
  expectCleared()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it.each([['pagehide', 'pageshow'], ['offline', 'online']])('invalidates on %s and obtains a fresh result only after %s', async (hide, show) => {
  await open()
  draft()
  event(hide)
  expectCleared()
  await tick(30000)
  expect(reads()).toHaveLength(1)
  event(show)
  await tick()
  expect(reads()).toHaveLength(2)
  expect(screen.getByRole('textbox').value).toBe('')
})

it('drops a hidden tab, rejects its late read and resumes without stale values', async () => {
  const pending = deferred()
  let hidden = false
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => hidden ? 'hidden' : 'visible')
  await open()
  draft()
  answer = (r) => r.path === 'content' ? pending.promise : defaultAnswer(r)
  await tick(10000)
  hidden = true
  fireEvent(document, new Event('visibilitychange'))
  expectCleared()
  pending.resolve(defaultAnswer({ path: 'content', batch: '04' }))
  await tick()
  expectCleared()
  hidden = false
  answer = defaultAnswer
  fireEvent(document, new Event('visibilitychange'))
  await tick()
  expect(screen.getByRole('textbox').value).toBe('')
})

it.each(['bible-sphere-user', null])('stops reloading after a cross-tab identity change (%s)', async (key) => {
  await open()
  draft()
  fireEvent(window, new StorageEvent('storage', { key: 'other' }))
  expect(screen.getByDisplayValue('private draft')).toBeTruthy()
  fireEvent(window, new StorageEvent('storage', { key }))
  expectCleared()
  event('pageshow')
  event('online')
  await tick(20000)
  expect(reads()).toHaveLength(1)
  expectCleared()
})

it('keeps drafts for unchanged live data, then drops withdrawn items and resets the prior editor', async () => {
  await open()
  draft()
  await tick(10000)
  expect(reads()).toHaveLength(2)
  expect(screen.getByDisplayValue('private draft')).toBeTruthy()
  answer = (r) => r.path === 'content' ? ok({ content: [], contextRequired: true }) : defaultAnswer(r)
  await tick(10000)
  expect(screen.queryByText('Lesson · v1')).toBeNull()
  expect(screen.getByRole('textbox').value).toBe('')
  expect(screen.getByText(/最小年龄与同意上下文/)).toBeTruthy()
})

it('aborts a hung revalidation at the hard age limit and only retries explicitly', async () => {
  await open()
  draft()
  const deferredRead = deferred()
  answer = (r) => r.path === 'content' ? deferredRead.promise : defaultAnswer(r)
  await tick(14999)
  expect(screen.getByDisplayValue('private draft')).toBeTruthy()
  await tick(1)
  expectCleared()
  expect(reads()[1].signal.aborted).toBe(true)
  await tick(15000)
  expect(reads()).toHaveLength(2)
  answer = defaultAnswer
  fireEvent.click(button('重试'))
  await tick()
  expect(reads()).toHaveLength(3)
  expect(screen.getByRole('textbox').value).toBe('')
})

it.each(['schemas', 'records', 'content'])('blocks a response belonging to a different batch in %s', async (resource) => {
  answer = (r) => defaultAnswer(r.path === resource ? { ...r, batch: '09' } : r)
  await open()
  expectCleared()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it.each(['content_sha256', 'published_at', 'version'])('refuses a publication without %s', async (field) => {
  answer = (r) => r.path === 'content'
    ? ok({ content: [{ ...published, [field]: '' }], contextRequired: false, ageBand: 'adult' })
    : defaultAnswer(r)
  await open()
  expectCleared()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('prevents a double write, keeps a rejected draft editable and hides the private body', async () => {
  await open()
  draft()
  const result = deferred()
  answer = (r) => r.method === 'POST' ? result.promise : defaultAnswer(r)
  const form = button('校验并保存').form
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(calls.filter((r) => r.method === 'POST')).toHaveLength(1)
  result.resolve(rejectRequest(422))
  await tick()
  expect(screen.getByDisplayValue('private draft')).toBeTruthy()
  expect(screen.queryByText(/untrusted private text/)).toBeNull()
  expect(button('校验并保存').disabled).toBe(false)
  answer = (r) => r.method === 'POST' ? ok({ record: { id: 'saved' } }) : defaultAnswer(r)
  fireEvent.submit(form)
  await tick()
  expect(screen.getByRole('textbox').value).toBe('')
  expect(reads()).toHaveLength(2)
})

it('does not export a late result to a new account or replay a timed out write', async () => {
  const create = vi.fn(() => 'blob:private')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await open()
  const delayed = deferred()
  answer = (r) => r.path === 'data-rights/export' ? delayed.promise : defaultAnswer(r)
  fireEvent.click(button('导出本人数据'))
  event('pagehide')
  delayed.resolve(ok({ owner: 'old', records: [], excludesOtherPeopleData: true }))
  await tick()
  expect(create).not.toHaveBeenCalled()
  event('pageshow')
  await tick()
  answer = (r) => r.path === 'data-rights/export' ? ok({ owner: 'current', records: [], excludesOtherPeopleData: true }) : defaultAnswer(r)
  fireEvent.click(button('导出本人数据'))
  await tick()
  expect(click).toHaveBeenCalledOnce()
  expect(revoke).toHaveBeenCalledWith('blob:private')
  const pending = deferred()
  answer = (r) => r.method === 'POST' ? pending.promise : defaultAnswer(r)
  fireEvent.click(button('暂停'))
  await tick(15000)
  expectCleared()
  pending.resolve(ok({ record }))
  await tick()
  expectCleared()
  expect(calls.filter((r) => r.method === 'POST')).toHaveLength(1)
})

it('uses the actual revision for transitions, confirms deletion and never retries denied writes', async () => {
  await open()
  answer = (r) => r.method === 'POST' ? ok({ record }) : r.method === 'DELETE' ? ok({ status: 'deleted', deletedRecords: 1 }) : defaultAnswer(r)
  fireEvent.click(button('暂停'))
  await tick()
  expect(JSON.parse(calls.find((r) => r.method === 'POST').body)).toMatchObject({ expected_revision: 3, transition: 'pause' })
  fireEvent.click(button('删除'))
  await tick()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  fireEvent.click(button('删除全部记录'))
  fireEvent.click(button('删除全部记录'))
  await tick()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(calls.filter((r) => r.method === 'DELETE')).toHaveLength(2)
  answer = () => rejectRequest()
  fireEvent.click(button('删除'))
  await tick(20000)
  expectCleared()
  expect(calls.filter((r) => r.method === 'DELETE')).toHaveLength(3)
})

it('opens offline without reading, then reloads after connectivity returns', async () => {
  let online = false
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  await open()
  expectCleared()
  expect(calls).toHaveLength(0)
  online = true
  event('online')
  await tick()
  draft()
})

it('refuses an expired action even when the timer queue has been suspended', async () => {
  await open()
  draft()
  vi.setSystemTime(Date.now() + 15001)
  fireEvent.click(button('暂停'))
  expectCleared()
  expect(calls.some((r) => r.method === 'POST')).toBe(false)
})

it('refuses a malformed successful write without reusing its old view', async () => {
  await open()
  draft()
  answer = () => ok({ ok: false })
  fireEvent.click(button('暂停'))
  await tick()
  expectCleared()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('never exports an unconfirmed owner-only bundle', async () => {
  const create = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create })
  await open()
  answer = () => ok({ owner: 'old', records: [], excludesOtherPeopleData: false })
  fireEvent.click(button('导出本人数据'))
  await tick()
  expectCleared()
  expect(create).not.toHaveBeenCalled()
})

it('does not carry typed fields into a different schema or publication epoch', async () => {
  const another = { ...schema, key: 'other', title: 'Other' }
  answer = (r) => r.path === 'schemas' ? ok({ schemas: [schema, another] }) : defaultAnswer(r)
  await open()
  draft()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'other' } })
  expect(screen.getByRole('textbox').value).toBe('')
  draft()
  answer = (r) => r.path === 'content' ? ok({
    content: [{ ...published, published_at: '2026-01-02T03:04:05.579002Z' }], ageBand: 'adult', contextRequired: false,
  }) : defaultAnswer(r)
  await tick(10000)
  expect(screen.getByRole('textbox').value).toBe('')
})

it.each([
  ['non-text identifier', [{ ...published, id: true }]],
  ['malformed revision', [{ ...published, version: { invalid: true } }]],
  ['ambiguous publication', [published, { ...published, content_sha256: 'd'.repeat(64) }]],
  ['non-text timestamp', [{ ...published, published_at: 1 }]],
])('fails closed for %s', async (_, content) => {
  answer = (r) => r.path === 'content' ? ok({ content, contextRequired: false, ageBand: 'adult' }) : defaultAnswer(r)
  await open()
  expectCleared()
  expect(screen.getByRole('alert')).toBeTruthy()
})
