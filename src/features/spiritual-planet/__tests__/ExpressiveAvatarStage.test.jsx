import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ExpressiveAvatarStage from '../digital-human/ExpressiveAvatarStage'

const fallback = <div data-testid="fallback">standard preview</div>
const props = { manifestUrl: '/assets/digital-human/expressive/manifest.json', expressionRef: { current: null }, fallback }

function respond({ ok = true, type = 'application/json', body = {} } = {}) {
  return vi.fn(async () => ({ ok, headers: { get: () => type }, json: async () => body }))
}

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('renders only the fallback, silently, when no manifest is committed (404)', async () => {
  const fetchMock = respond({ ok: false, type: 'text/html' })
  vi.stubGlobal('fetch', fetchMock)
  const { container } = render(<ExpressiveAvatarStage {...props} />)
  await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ABSENT"]')).not.toBeNull())
  expect(screen.getByTestId('fallback')).toBeTruthy()
  expect(container.querySelector('[data-expressive-avatar]').hidden).toBe(true)
  expect(screen.queryByRole('status')).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('treats the single-page-app HTML fallback as no manifest', async () => {
  vi.stubGlobal('fetch', respond({ ok: true, type: 'text/html; charset=utf-8' }))
  const { container } = render(<ExpressiveAvatarStage {...props} />)
  await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ABSENT"]')).not.toBeNull())
  expect(screen.queryByRole('status')).toBeNull()
})

it('shows an error and keeps the fallback when a manifest lacks review evidence', async () => {
  vi.stubGlobal('fetch', respond({ body: { schema: 'expressive-avatar/v1', reviewState: 'APPROVED', productionApproved: true } }))
  const { container } = render(<ExpressiveAvatarStage {...props} />)
  await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ERROR"]')).not.toBeNull())
  expect(screen.getByTestId('fallback')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toMatch(/unavailable|暂不可用/)
  expect(screen.getByRole('button').textContent).toMatch(/重试|Retry/)
})

it('keeps the fallback mounted (same node) across the check so the 3D preview never reloads', async () => {
  vi.stubGlobal('fetch', respond({ ok: false, type: 'text/html' }))
  const { container } = render(<ExpressiveAvatarStage {...props} />)
  const before = screen.getByTestId('fallback')
  await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ABSENT"]')).not.toBeNull())
  expect(screen.getByTestId('fallback')).toBe(before)
})
