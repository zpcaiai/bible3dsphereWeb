// @vitest-environment node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

let api, server, content, summary, history
const role = 'theology_reviewer'

beforeAll(async () => {
  server = createServer((request, response) => {
    response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' })
    const isQueue = request.url.endsWith('/review-queue')
    response.end(JSON.stringify(isQueue ? { ok: true, content: [content] } : {
      ok: true, content, reviewSummary: summary, reviews: history,
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  vi.stubEnv('VITE_API_BASE', `http://127.0.0.1:${server.address().port}/api`)
  api = await import('../api')
})

beforeEach(() => {
  content = { id: 'test-policy', version: '1', required_reviews_json: [role], content_sha256: 'd'.repeat(64) }
  summary = {
    approvedRoles: [], pendingRoles: [role], requiredAttestations: { [role]: ['SCOPE_REVIEWED'] },
  }
  history = []
})

afterAll(async () => {
  vi.unstubAllEnvs()
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
})

const view = () => api.fetchAiFormationContentVersion(content.id, content.version)

it('rejects duplicate required roles in the queue even without a detail response', async () => {
  content.required_reviews_json.push(role)
  await expect(api.fetchAiFormationReviewQueue()).rejects.toThrow()
})

it('rejects duplicate attestation codes independently of the role count', async () => {
  summary.requiredAttestations[role].push('SCOPE_REVIEWED')
  await expect(view()).rejects.toThrow()
})

it('rejects a surplus role even if every required role is covered', async () => {
  summary.approvedRoles.push('unexpected_reviewer')
  await expect(view()).rejects.toThrow()
})

it('allows an unresolved role to remain pending', async () => {
  summary.ambiguousRoles = [role]
  await expect(view()).resolves.toMatchObject({ reviewSummary: summary })
})

it('cannot turn an ambiguous review into a current approval', async () => {
  summary.ambiguousRoles = [role]
  summary.pendingRoles = []
  summary.approvedRoles = [role]
  await expect(view()).rejects.toThrow()
})

it.each([
  ['string', role], ['null', null], ['unknown', ['foreign_reviewer']],
  ['duplicate', [role, role]],
])('refuses %s ambiguity metadata', async (_, value) => {
  summary.ambiguousRoles = value
  await expect(view()).rejects.toThrow()
})

it('accepts an explicitly empty ambiguity list', async () => {
  summary.ambiguousRoles = []
  await expect(view()).resolves.toMatchObject({ reviewSummary: summary })
})

it('does not treat a malformed reviewer identity as a renderable history row', async () => {
  history.push({ id: 'rev-1', reviewer_role: role, reviewer_email: { value: 'invalid' }, decision: 'approve' })
  await expect(view()).rejects.toThrow()
})

it('preserves historical rejection rows without treating them as approval', async () => {
  history.push({ id: 'rev-1', reviewer_role: role, reviewer_email: 'past@example.test', decision: 'reject' })
  await expect(view()).resolves.toMatchObject({ reviews: history, reviewSummary: summary })
})
