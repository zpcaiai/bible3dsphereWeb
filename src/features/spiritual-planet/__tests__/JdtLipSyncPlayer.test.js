import { afterEach, describe, expect, it } from 'vitest'
import { JdtLipSyncPlayer } from '../digital-human/JdtLipSyncPlayer'

afterEach(() => document.body.replaceChildren())
describe('Xiaodi avatar preparation cancellation boundary', () => {
  it('requires the authenticated session callback and a real host', () => {
    expect(() => new JdtLipSyncPlayer({ host: null, requestSession: async () => ({}) })).toThrow()
    expect(() => new JdtLipSyncPlayer({ host: document.createElement('div') })).toThrow()
  })
  it('does not request credentials or create a frame for cancelled/invalid audio', async () => {
    const host = document.createElement('div'); document.body.appendChild(host)
    let requests = 0
    const player = new JdtLipSyncPlayer({ host, requestSession: async () => { requests++; throw new Error('Must not call') } })
    const controller = new AbortController(); controller.abort()
    await expect(player.play({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(player.play({ duration: -1 })).rejects.toThrow(/Invalid decoded/)
    expect(requests).toBe(0); expect(host.querySelector('iframe')).toBeNull(); expect(player.operation).toBeNull()
    player.stop()
  })
})
