import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ExpressiveAvatarStage from '../digital-human/ExpressiveAvatarStage'
import { selectExpressiveModelVariant, validateExpressiveAvatarManifest } from '../digital-human/ExpressiveAvatarManifest'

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

const validManifest = () => ({
  schema: 'expressive-avatar/v1',
  id: 'linger-expressive',
  version: '1.0.0',
  modelUrl: '/assets/digital-human/expressive/full.glb',
  modelBytes: 18_000_000,
  modelSha256: 'a'.repeat(64),
  licenseNote: 'CC0 MPFB sample avatar, RIGHTS-1111',
  reviewState: 'APPROVED',
  productionApproved: true,
  review: {
    rightsReviewId: 'RIGHTS-1111',
    theologyReviewId: 'THEO-1111',
    accessibilityReviewId: 'A11Y-1111',
  },
})

it('validates optional mobile model manifest fields all-or-nothing and selects variants deterministically', () => {
  const base = validManifest()
  const withMobile = {
    ...base,
    mobileModelUrl: '/assets/digital-human/expressive/mobile.glb',
    mobileModelBytes: 2_500_000,
    mobileModelSha256: 'b'.repeat(64),
  }
  expect(validateExpressiveAvatarManifest(withMobile, { origin: 'https://holiness.uk' }).ok).toBe(true)
  expect(validateExpressiveAvatarManifest({ ...base, mobileModelUrl: '/assets/mobile.glb' }, { origin: 'https://holiness.uk' }).ok).toBe(false)
  expect(validateExpressiveAvatarManifest({ ...withMobile, mobileModelUrl: 'http://insecure.example/m.glb' }, { origin: 'https://holiness.uk' }).ok).toBe(false)
  expect(validateExpressiveAvatarManifest({ ...withMobile, mobileModelSha256: 'B'.repeat(64) }, { origin: 'https://holiness.uk' }).ok).toBe(false)

  // With mobileModelUrl configured:
  expect(selectExpressiveModelVariant(withMobile, { isMobileViewport: false, saveData: false, effectiveType: '4g' }))
    .toEqual({ url: base.modelUrl, bytes: base.modelBytes, sha256: base.modelSha256, tier: 'default' })
  expect(selectExpressiveModelVariant(withMobile, { isMobileViewport: true, saveData: false, effectiveType: '4g' }))
    .toEqual({ url: withMobile.mobileModelUrl, bytes: withMobile.mobileModelBytes, sha256: withMobile.mobileModelSha256, tier: 'mobile' })
  expect(selectExpressiveModelVariant(withMobile, { isMobileViewport: false, saveData: true, effectiveType: '4g' }))
    .toEqual({ url: withMobile.mobileModelUrl, bytes: withMobile.mobileModelBytes, sha256: withMobile.mobileModelSha256, tier: 'mobile' })

  // Without mobileModelUrl configured: normal mobile 4g stays on default, saveData / 2g skips cleanly.
  expect(selectExpressiveModelVariant(base, { isMobileViewport: true, saveData: false, effectiveType: '4g' }))
    .toEqual({ url: base.modelUrl, bytes: base.modelBytes, sha256: base.modelSha256, tier: 'default' })
  expect(selectExpressiveModelVariant(base, { isMobileViewport: true, saveData: true, effectiveType: '4g' })).toBeNull()
  expect(selectExpressiveModelVariant(base, { isMobileViewport: false, saveData: false, effectiveType: '2g' })).toBeNull()
})

it('skips the 18 MB GLB download silently and keeps the lightweight fallback on saveData connections', async () => {
  const originalConnection = navigator.connection
  Object.defineProperty(navigator, 'connection', {
    configurable: true,
    value: { saveData: true, effectiveType: '4g' },
  })
  try {
    const fetchMock = respond({ body: validManifest() })
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<ExpressiveAvatarStage {...props} />)
    await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ABSENT"]')).not.toBeNull())
    expect(container.querySelector('[data-expressive-tier="save-data"]')).not.toBeNull()
    expect(screen.getByTestId('fallback')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    // Only the tiny manifest JSON was fetched; the 18 MB GLB URL was never requested.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(props.manifestUrl)
  } finally {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: originalConnection })
  }
})

it('requests mobileModelUrl instead of full modelUrl on mobile viewports when configured', async () => {
  vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(max-width: 768px)' }))
  const manifest = {
    ...validManifest(),
    mobileModelUrl: '/assets/digital-human/expressive/mobile.glb',
    mobileModelBytes: 4,
    mobileModelSha256: 'c'.repeat(64),
  }
  const requestedUrls = []
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    requestedUrls.push(url)
    if (url === props.manifestUrl) {
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => manifest }
    }
    return { ok: false, headers: { get: () => 'application/octet-stream' } }
  }))
  const { container } = render(<ExpressiveAvatarStage {...props} />)
  await waitFor(() => expect(container.querySelector('[data-expressive-avatar="ERROR"]')).not.toBeNull())
  expect(container.querySelector('[data-expressive-tier="mobile"]')).not.toBeNull()
  expect(requestedUrls).toEqual([props.manifestUrl, manifest.mobileModelUrl])
})
