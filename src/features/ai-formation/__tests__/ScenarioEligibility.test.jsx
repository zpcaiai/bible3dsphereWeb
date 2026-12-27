import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setRuntimeLang } from '../../../i18n/runtime'
import BatchWorkspace from '../BatchWorkspace'

const release = {
  id: 'published', batch_id: '10', content_kind: 'test', version: '7',
  content_sha256: 'a'.repeat(64), published_at: '2026-01-01T00:00:00.002901Z',
}
const offer = {
  id: 'safe', contentId: release.id, contentVersion: release.version,
  contentSha256: release.content_sha256, title: 'Live case', trigger: 'Opening', formationTension: 'Observe',
}
let offers
let contextRequired
let publication

beforeEach(() => {
  setRuntimeLang('zh')
  vi.useFakeTimers()
  offers = [offer]
  publication = [release]
  contextRequired = false
  vi.stubGlobal('fetch', async (path) => {
    const resource = path.split('/ai-formation/')[1].split('?')[0]
    const body = {
      content: { contextRequired, content: publication, ageBand: 'adult' },
      scenarios: { contextRequired: false, scenarios: offers },
      records: { records: [] },
      schemas: { schemas: [] },
    }[resource]
    if (!body) throw new Error(resource)
    return { ok: true, headers: new Headers({ 'Cache-Control': 'no-store' }), json: async () => ({ ok: true, ...body }) }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setRuntimeLang('en')
})

async function display() {
  render(<BatchWorkspace batchId="10" />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}

function blocked() {
  expect(screen.queryByText('Opening')).toBeNull()
  expect(screen.queryByRole('button', { name: '开始情境' })).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
}

it.each([
  ['id', ''], ['contentId', 'unpublished'], ['contentVersion', '6'], ['contentSha256', 'f'.repeat(64)],
  ['formationTension', null], ['title', {}], ['trigger', '  '],
])('blocks the full batch on an inconsistent %s', async (field, value) => {
  offers = [{ ...offer, [field]: value }]
  await display()
  blocked()
})

it('rejects a role listing that disagrees with the current consent state, even when both lists are empty', async () => {
  offers = []
  publication = []
  contextRequired = true
  await display()
  blocked()
})

it('rejects two candidates for the same scenario even on different versions', async () => {
  publication.push({ ...release, version: '8' })
  offers.push({ ...offer, contentVersion: '8' })
  await display()
  blocked()
})

it('drops the previously allowed scenario when only eligibility changes', async () => {
  await display()
  expect(screen.getByText('Opening')).toBeTruthy()
  offers = []
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(screen.queryByText('Opening')).toBeNull()
  expect(screen.getByText(/没有已完成全部人工审核/)).toBeTruthy()
  expect(screen.getByText('test · v7')).toBeTruthy()
})

it('does not render a prompt that no longer has any publication', async () => {
  await display()
  expect(screen.getByText('Opening')).toBeTruthy()
  publication = []
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  blocked()
})
