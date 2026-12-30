import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setRuntimeLang } from '../../../i18n/runtime'
import BatchWorkspace from '../BatchWorkspace'

const published = {
  id: 'btps-kae.cases.EXAMPLE', batch_id: '10', version: '2', content_kind: 'case',
  content_sha256: 'b'.repeat(64), published_at: '2026-03-04T06:07:08.123401Z',
}
const scenario = {
  id: 'example', title: 'Current title', trigger: 'Visible prompt', formationTension: 'Review boundary',
  contentId: published.id, contentVersion: published.version, contentSha256: published.content_sha256,
  caseContract: { caseId: 'EXAMPLE' },
}
const choices = [{ id: 'observe', label: 'Observe' }, { id: 'skip', label: 'Skip' }, { id: 'complete', label: 'Finish' }]
function session(revision = 1, status = 'active') {
  return {
    id: 'session-1', batch_id: '10', revision, status, record_type: 'scenario_session',
    created_at: '2026-03-04T06:07:08.123402Z',
    payload_json: {
      scenario_id: scenario.id, scenario_version: scenario.contentVersion,
      practice_case_source: { content_id: published.id, content_sha256: published.content_sha256 },
    },
  }
}
function reply(data, status = 200) {
  return {
    ok: status < 400, status,
    headers: new Headers({ 'Cache-Control': 'no-store' }),
    json: async () => ({ ok: status < 400, ...data }),
  }
}
function delay() {
  let resolve
  const promise = new Promise((accept) => { resolve = accept })
  return { promise, resolve }
}
let available
let offers
let history
let calls
let post
let missingContext

beforeEach(() => {
  setRuntimeLang('zh')
  vi.useFakeTimers()
  available = [published]
  offers = [scenario]
  history = []
  missingContext = false
  calls = []
  post = () => reply({ session: session(), scenario, choices })
  vi.stubGlobal('fetch', async (url, init) => {
    const path = url.split('/ai-formation/')[1].split('?')[0]
    if (init.method === 'POST') {
      const call = { path, body: JSON.parse(init.body) }
      calls.push(call)
      return post(call)
    }
    if (path === 'schemas') return reply({ schemas: [] })
    if (path === 'records') return reply({ records: history })
    if (path === 'content') return reply({ content: available, contextRequired: missingContext, ageBand: 'adult' })
    if (path === 'scenarios') return reply({ scenarios: offers, contextRequired: missingContext })
    throw new Error(`Unexpected path ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setRuntimeLang('en')
})

const tick = (duration = 0) => act(async () => { await vi.advanceTimersByTimeAsync(duration) })
const button = (name) => screen.getByRole('button', { name })
const absent = () => {
  expect(screen.queryByText('Review boundary')).toBeNull()
  expect(screen.queryByText('Observe')).toBeNull()
  expect(screen.queryByText('Skip')).toBeNull()
  expect(screen.queryByText(/PRIVATE_SERVER_DETAIL/)).toBeNull()
}
const noScenario = () => {
  absent()
  expect(screen.queryByText('Current title')).toBeNull()
  expect(screen.queryByText('Visible prompt')).toBeNull()
  expect(screen.queryByRole('button', { name: '开始情境' })).toBeNull()
}
async function open() {
  const page = render(<BatchWorkspace batchId="10" />)
  await tick()
  return page
}
async function start() {
  const page = await open()
  fireEvent.click(button('开始情境'))
  await tick()
  expect(screen.getByText('Review boundary')).toBeTruthy()
  return page
}

it('joins active publication and session, preserves focus and uses only the latest revision', async () => {
  await start()
  expect(document.activeElement).toBe(screen.getByText('Current title'))
  expect(calls[0].body.scenario_id).toBe(scenario.id)
  post = () => reply({ session: session(2) })
  fireEvent.click(button('Observe'))
  await tick()
  history = [session(2)]
  await tick(10000)
  expect(calls[1]).toEqual({ path: 'scenarios/sessions/session-1/choices', body: { choice: 'observe', expected_revision: 1 } })
  post = () => reply({ session: session(3, 'completed') })
  fireEvent.click(button('Finish'))
  await tick()
  expect(calls[2].body).toEqual({ choice: 'complete', expected_revision: 2 })
  absent()
  expect(screen.getByText('已完成')).toBeTruthy()
})

it.each(['Skip', '停止'])('keeps the explicit %s exit without old prompt or choice controls', async (label) => {
  await start()
  post = () => reply({ session: session(2, label === 'Skip' ? 'completed' : 'paused') })
  fireEvent.click(button(label))
  await tick()
  expect(calls[1].body).toEqual({ choice: label === 'Skip' ? 'skip' : 'safety_interrupt', expected_revision: 1 })
  noScenario()
  expect(document.activeElement).toBe(screen.getByText(label === 'Skip' ? '已完成' : '已暂停'))
  fireEvent.click(button('← 返回列表'))
  await tick()
  expect(button('开始情境')).toBeTruthy()
  expect(calls).toHaveLength(2)
})

it.each(['context', 'withdrawn', 'ineligible'])('removes the session on %s at revalidation', async (reason) => {
  await start()
  history = [session()]
  offers = []
  if (reason !== 'ineligible') available = []
  missingContext = reason === 'context'
  await tick(10000)
  noScenario()
  expect(calls).toHaveLength(1)
  if (missingContext) expect(screen.getByText('请先保存年龄与同意上下文。')).toBeTruthy()
})

it('does not reactivate a session after the same hash and version are published again', async () => {
  await start()
  history = [session()]
  available = [{ ...published, published_at: '2026-03-04T06:07:08.123403Z' }]
  await tick(10000)
  absent()
  expect(button('开始情境')).toBeTruthy()
  expect(calls).toHaveLength(1)
})

it.each(['missing', 'paused', 'outdated'])('does not keep a %s session from another tab', async (kind) => {
  await start()
  if (kind !== 'missing') history = [kind === 'paused' ? session(1, 'paused') : session(2)]
  await tick(10000)
  absent()
  history = [session()]
  await tick(10000)
  absent()
})

it.each([401, 403, 404, 409, 500])('discards titles and choices on server denial %d', async (status) => {
  await start()
  post = () => reply({ detail: 'PRIVATE_SERVER_DETAIL' }, status)
  fireEvent.click(button('Observe'))
  await tick()
  noScenario()
  expect(screen.getByRole('alert')).toBeTruthy()
  await tick(20000)
  expect(calls).toHaveLength(2)
})

it.each(['contentId', 'contentVersion', 'contentSha256'])('never shows an unmatched %s', async (field) => {
  offers = [{ ...scenario, [field]: 'stale' }]
  await open()
  noScenario()
})

it('refuses ambiguous scenarios even if they have the same publication', async () => {
  offers = [scenario, { ...scenario }]
  await open()
  noScenario()
})

it.each(['id', 'contentSha256', 'payload', 'created', 'choices'])('refuses an inconsistent start %s', async (kind) => {
  const record = session()
  const item = { ...scenario }
  if (kind === 'id') item.id = 'other'
  if (kind === 'contentSha256') item.contentSha256 = 'c'.repeat(64)
  if (kind === 'payload') record.payload_json.practice_case_source.content_id = 'other'
  if (kind === 'created') record.created_at = '2026-03-04T06:07:08.123400Z'
  post = () => reply({ scenario: item, session: record, choices: kind === 'choices' ? [{ id: 'other', label: 'Other' }] : choices })
  await open()
  fireEvent.click(button('开始情境'))
  await tick()
  noScenario()
})

it.each(['wrong id', 'stale revision', 'cross-source'])('rejects a choice response with %s', async (mode) => {
  await start()
  const returned = session(2)
  if (mode === 'wrong id') returned.id = 'different'
  if (mode === 'stale revision') returned.revision = 1
  if (mode === 'cross-source') returned.payload_json.scenario_version = '3'
  post = () => reply({ session: returned })
  fireEvent.click(button('Observe'))
  await tick()
  noScenario()
})

it('does not revive a withdrawn item with a delayed start and prevents double submission', async () => {
  await open()
  const pending = delay()
  post = () => pending.promise
  const startButton = button('开始情境')
  fireEvent.click(startButton)
  fireEvent.click(startButton)
  expect(calls).toHaveLength(1)
  offers = []
  available = []
  await tick(10000)
  pending.resolve(reply({ session: session(), scenario, choices }))
  await tick()
  noScenario()
})

it('seals a delayed choice on offline and only lists newly fetched items on reconnect', async () => {
  const page = await start()
  const delayed = delay()
  post = () => delayed.promise
  const article = screen.getByText('Review boundary').closest('article')
  const observe = within(article).getByRole('button', { name: 'Observe' })
  fireEvent.click(observe)
  fireEvent.click(observe)
  expect(calls).toHaveLength(2)
  fireEvent(window, new Event('offline'))
  noScenario()
  fireEvent(window, new Event('online'))
  await tick()
  delayed.resolve(reply({ session: session(2) }))
  await tick()
  absent()
  expect(button('开始情境')).toBeTruthy()
  page.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
