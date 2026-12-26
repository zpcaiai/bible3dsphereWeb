import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { setRuntimeLang } from '../i18n/runtime'

vi.mock('../EmotionSphereScene', () => ({
  EmotionSphereScene: () => <div data-testid="emotion-sphere-stub" />,
}))

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Discipleship bottom-tab host routing closure', () => {
  it('opens fail-closed AI Formation from bottom nav and routes to SOS safety modal and active sibling portal', async () => {
    setRuntimeLang('zh')
    const signedInUser = { email: 'disciple@example.test', nickname: '门徒测试' }
    localStorage.setItem('bible-sphere-user', JSON.stringify(signedInUser))
    localStorage.setItem('bible-sphere-token', 'cookie-session')

    const fetchMock = vi.fn(async (input) => {
      const url = String(input)
      let payload = { ok: true, items: [], results: [], actions: [], consents: [], logs: [], timeline: [] }
      if (url.includes('/auth/me')) payload = { ok: true, user: signedInUser }
      else if (url.includes('/church/me')) payload = { ok: true, church: null }
      else if (url.includes('/stats')) payload = { page_views: 1, unique_visitors: 1 }
      else if (url.includes('/home')) payload = { ok: true, home: { data_status: 'INSUFFICIENT_DATA', message: '尚无已确认摘要' } }
      else if (url.includes('/recommendations/current')) payload = { ok: true, recommendation: null }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { default: App } = await import('../App')
    render(<App />)

    const discipleshipTab = await screen.findByRole('button', { name: '门训' }, { timeout: 10000 })
    fireEvent.click(discipleshipTab)

    expect(await screen.findByText('NOT_CERTIFIED', {}, { timeout: 10000 })).toBeTruthy()
    const safetyBtn = screen.getByRole('button', { name: '打开安全帮助' })
    fireEvent.click(safetyBtn)

    const sosDialog = await screen.findByRole('alertdialog', { name: '你不是一个人' }, { timeout: 10000 })
    expect(sosDialog).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '我明白了，继续' }))
    expect(screen.queryByRole('alertdialog', { name: '你不是一个人' })).toBeNull()

    const portalBtn = screen.getByRole('button', { name: /属灵星球统一门户/ })
    fireEvent.click(portalBtn)

    expect(await screen.findByRole('navigation', { name: '属灵星球导航' }, { timeout: 10000 })).toBeTruthy()
    expect(screen.getByText('一个镜像 · 一个问题 · 一个可选行动')).toBeTruthy()
  }, 20000)
})
