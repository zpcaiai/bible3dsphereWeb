import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearToken, fetchCurrentUser, getCachedUser, setCachedUser } from '../../../auth'

const key = 'bible-sphere-user'
const user = {
  id: 7, email: 'training@example.invalid', role: 'admin', is_admin: true,
  tenant_id: 'training', settings: { language: 'zh' },
}
const saved = { ...user, lastLoginAt: '2026-01-01T00:00:00.000Z' }

function result(profile, status = 200) {
  return Response.json({ ok: status === 200, user: profile }, { status })
}

beforeEach(() => {
  localStorage.setItem(key, JSON.stringify(saved))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearToken()
})

describe('formation session restoration across tabs', () => {
  it('does not manufacture a new sign-in event for another tab verifying the same cookie', async () => {
    const before = localStorage.getItem(key)
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const request = vi.fn(async () => result(user))
    vi.stubGlobal('fetch', request)
    expect(await fetchCurrentUser()).toEqual(user)
    expect(request).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe(before)
  })

  it('accepts a reordered response with identical server fields and keeps the previous sign-in time', async () => {
    const ordered = Object.fromEntries(Object.entries(user).reverse())
    vi.stubGlobal('fetch', async () => result(ordered))
    expect(await fetchCurrentUser()).toEqual(ordered)
    expect(getCachedUser()).toEqual(saved)
  })

  it.each([
    ['account', { ...user, id: 8 }],
    ['role', { ...user, role: 'learner' }],
    ['demotion', { ...user, is_admin: false }],
    ['tenant', { ...user, tenant_id: 'changed' }],
    ['changed settings', { ...user, settings: { language: 'en' } }],
    ['new field', { ...user, display_name: 'Fresh' }],
    ['missing field', { id: 7, email: user.email }],
    ['replaced field', { ...user, settings: undefined, preferences: user.settings }],
  ])('still broadcasts a changed %s', async (_, profile) => {
    const server = JSON.parse(JSON.stringify(profile))
    vi.stubGlobal('fetch', async () => result(server))
    expect(await fetchCurrentUser()).toEqual(server)
    expect(getCachedUser()).toEqual({ ...server, lastLoginAt: expect.any(String) })
    expect(getCachedUser().lastLoginAt).not.toBe(saved.lastLoginAt)
  })

  it.each([null, '{', 'null', JSON.stringify(user), JSON.stringify({ ...user, lastLoginAt: 123 })])(
    'initializes an absent or malformed cache after server authentication (case %#)', async (raw) => {
      if (raw === null) localStorage.removeItem(key)
      else localStorage.setItem(key, raw)
      vi.stubGlobal('fetch', async () => result(user))
      expect(await fetchCurrentUser()).toEqual(user)
      expect(getCachedUser()).toEqual({ ...user, lastLoginAt: expect.any(String) })
    },
  )

  it('retains explicit new login invalidation even with an identical profile', () => {
    setCachedUser(user)
    expect(getCachedUser().lastLoginAt).not.toBe(saved.lastLoginAt)
  })

  it('clears an expired session with unchanged storage', async () => {
    vi.stubGlobal('fetch', async () => result(null, 401))
    expect(await fetchCurrentUser()).toBeNull()
    expect(getCachedUser()).toBeNull()
  })

  it('never trusts a cached administrator during a network outage', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
    expect(await fetchCurrentUser()).toBeNull()
  })

  it.each([
    ['logout', null, 200],
    ['same-account re-login', user, 200],
    ['account replacement', { ...user, id: 9 }, 200],
    ['late denial', { ...user, id: 9 }, 401],
  ])('does not apply an earlier response after %s', async (_, next, status) => {
    let finish
    vi.stubGlobal('fetch', () => new Promise((resolve) => { finish = resolve }))
    const pending = fetchCurrentUser()
    if (next) setCachedUser(next)
    else clearToken()
    const current = localStorage.getItem(key)
    finish(result(user, status))
    expect(await pending).toBeNull()
    expect(localStorage.getItem(key)).toBe(current)
  })

  it('rechecks after decoding a response that raced logout', async () => {
    const response = result(user)
    vi.spyOn(response, 'json').mockImplementation(async () => {
      clearToken()
      return { ok: true, user }
    })
    vi.stubGlobal('fetch', async () => response)
    expect(await fetchCurrentUser()).toBeNull()
    expect(getCachedUser()).toBeNull()
  })
})
