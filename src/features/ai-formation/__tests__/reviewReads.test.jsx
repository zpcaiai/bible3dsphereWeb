// @vitest-environment node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const row = {
  id: 'case & A', version: '1+2', content_sha256: 'c'.repeat(64),
  required_reviews_json: ['theology_reviewer'], review_status: 'approved',
}
const detail = {
  ok: true, content: { ...row, content_json: { private: 'local' } }, reviews: [],
  reviewSummary: {
    approvedRoles: [], pendingRoles: ['theology_reviewer'],
    requiredAttestations: { theology_reviewer: ['SCRIPTURE_CONTEXT_CHECKED'] },
  },
}
const queue = { ok: true, content: [row] }
let api, endpoint, calls, hold, status, policy, response

beforeAll(async () => {
  endpoint = createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, cache: req.headers['cache-control'] })
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': policy })
    if (hold) {
      res.write('{')
      hold(res)
      return
    }
    res.end(JSON.stringify(response))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  vi.stubEnv('VITE_API_BASE', `http://127.0.0.1:${endpoint.address().port}/api`)
  api = await import('../api')
})
beforeEach(() => {
  calls = []
  status = 200
  policy = 'private, NO-STORE'
  hold = null
})
afterAll(async () => {
  vi.unstubAllEnvs()
  const closed = once(endpoint, 'close')
  endpoint.close()
  endpoint.closeAllConnections()
  await closed
})

const readQueue = (signal) => api.fetchAiFormationReviewQueue('10&20', signal)
const readVersion = (signal) => api.fetchAiFormationContentVersion(row.id, row.version, signal)
describe.each([
  ['queue', readQueue, queue, 'content/review-queue?batch_id=10%2620'],
  ['version', readVersion, detail, 'content/case%20%26%20A/versions/1%2B2'],
])('%s access', (_, read, result, path) => {
  it('uses an encoded non-cacheable GET', async () => {
    response = result
    await expect(read()).resolves.toEqual(result)
    expect(calls).toEqual([{
      method: 'GET', path: '/api/v1/sunday-school/ai-formation/' + path,
      cache: expect.stringContaining('no-cache'),
    }])
  })
  it('preserves a genuine authorization denial', async () => {
    status = 403
    response = { detail: 'reviewer permission revoked' }
    await expect(read()).rejects.toMatchObject({ status: 403 })
    expect(calls).toHaveLength(1)
  })
  it('refuses a cacheable content response', async () => {
    response = result
    for (policy of ['public', 'private, X-no-store', 'no-store=0']) {
      await expect(read()).rejects.toThrow()
    }
  })
  it('never accepts a partial or negative envelope as a successful read', async () => {
    for (response of [{}, { ...result, ok: false }, { ...result, content: null }]) {
      await expect(read()).rejects.toThrow()
    }
  })
  it('cancels an in-flight response body without replay', async () => {
    const controller = new AbortController()
    const started = new Promise((resolve) => { hold = resolve })
    const pending = read(controller.signal)
    const writer = await started
    let deadline
    try {
      controller.abort()
      const expired = new Promise((resolve) => { deadline = setTimeout(() => resolve('ignored abort'), 1000) })
      await expect(Promise.race([pending, expired])).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      clearTimeout(deadline)
      writer.destroy()
      await Promise.allSettled([pending])
    }
    expect(calls).toHaveLength(1)
  })
})

it('rejects duplicate identities without conflating another version of the same asset', async () => {
  response = { ...queue, content: [row, { ...row, version: 'next' }] }
  await expect(readQueue()).resolves.toEqual(response)
  response = { ...queue, content: [row, { ...row, content_sha256: 'b'.repeat(64) }] }
  await expect(readQueue()).rejects.toThrow()
})

it.each([
  ['other version', { version: 'previous' }],
  ['other content', { id: 'case B' }],
  ['short hash', { content_sha256: 'c'.repeat(63) }],
  ['bad digest', { content_sha256: 'g'.repeat(64) }],
  ['no requirements', { required_reviews_json: [] }],
  ['duplicated requirement', { required_reviews_json: ['a', 'a'] }],
])('refuses %s even when the server returns HTTP 200', async (_, change) => {
  response = { ...detail, content: { ...detail.content, ...change } }
  await expect(readVersion()).rejects.toThrow()
})

it('requires usable review history and current policy', async () => {
  for (const patch of [
    { reviews: null }, { reviews: [null] }, { reviewSummary: {} },
    { reviewSummary: { ...detail.reviewSummary, requiredAttestations: {} } },
    { reviewSummary: { ...detail.reviewSummary, approvedRoles: ['theology_reviewer'] } },
    { reviewSummary: { ...detail.reviewSummary, pendingRoles: [] } },
    { reviewSummary: { ...detail.reviewSummary, pendingRoles: ['different'] } },
  ]) {
    response = { ...detail, ...patch }
    await expect(readVersion()).rejects.toThrow()
  }
})
