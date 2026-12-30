// @vitest-environment node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let api
let server
let response
let requests

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({ url: req.url, method: req.method, headers: req.headers })
    if (response.hold) {
      response.started(res)
      return
    }
    res.writeHead(response.status, response.headers)
    res.end(JSON.stringify(response.body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  vi.stubEnv('VITE_API_BASE', `http://127.0.0.1:${server.address().port}/api`)
  api = await import('../api')
})

beforeEach(() => {
  requests = []
  response = {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, NO-STORE' },
  }
})

afterAll(async () => {
  vi.unstubAllEnvs()
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
})

const paths = [
  ['schemas', 'schemas?batch_id=10%26a', (signal) => api.fetchAiFormationSchemas('10&a', signal)],
  ['records', 'records?batch_id=10%26a', (signal) => api.fetchAiFormationRecords('10&a', signal)],
  ['content', 'content?batch_id=10%26a&age_band=7_12', (signal) => api.fetchApprovedAiFormationContent('10&a', '7_12', signal)],
  ['scenarios', 'scenarios', (signal) => api.fetchAiFormationScenarios(signal)],
]

describe.each(paths)('learner %s', (collection, path, read) => {
  it('preserves query boundaries, requires fresh network results and returns the original envelope', async () => {
    response.body = { ok: true, [collection]: [{ id: 'current' }], contextRequired: false, ageBand: '7_12' }
    await expect(read()).resolves.toEqual(response.body)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ method: 'GET', url: `/api/v1/sunday-school/ai-formation/${path}` })
    expect(requests[0].headers['cache-control']).toContain('no-cache')
  })

  it('rejects a malformed success instead of treating it as empty', async () => {
    for (const body of [{}, { ok: false, [collection]: [] }, { ok: true, [collection]: {} }, { ok: true, [collection]: [null] }]) {
      response.body = body
      await expect(read()).rejects.toThrow()
    }
  })

  it('aborts an in-flight read without replay', async () => {
    const controller = new AbortController()
    const started = new Promise((resolve) => { response = { hold: true, started: resolve } })
    const reading = read(controller.signal)
    const pending = await started
    controller.abort()
    let deadline
    try {
      await expect(Promise.race([
        reading,
        new Promise((resolve) => { deadline = setTimeout(() => resolve('abort ignored'), 750) }),
      ])).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      clearTimeout(deadline)
      pending.destroy()
      await Promise.allSettled([reading])
    }
    expect(requests).toHaveLength(1)
  })
})

it('preserves the server rejection status without retry', async () => {
  response.status = 403
  response.body = { detail: 'no access' }
  await expect(api.fetchAiFormationRecords('10')).rejects.toMatchObject({ status: 403, message: 'no access' })
  expect(requests).toHaveLength(1)
})

it.each(['content', 'scenarios'])('requires current context and explicit response no-store for %s', async (collection) => {
  const read = collection === 'content' ? api.fetchApprovedAiFormationContent : api.fetchAiFormationScenarios
  response.body = { ok: true, [collection]: [], contextRequired: true }
  await expect(read()).resolves.toEqual(response.body)
  response.body[collection] = [{ id: 'ineligible' }]
  await expect(read()).rejects.toThrow()
  response.body[collection] = []
  delete response.body.contextRequired
  await expect(read()).rejects.toThrow()
  response.body.contextRequired = false
  response.body.ageBand = 'adult'
  for (const policy of ['private, no-cache', 'public, x-no-store', 'no-store=off', '']) {
    response.headers['Cache-Control'] = policy
    await expect(read()).rejects.toThrow()
  }
})
