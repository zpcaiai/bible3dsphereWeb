import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getRuntimeLang, lookupTranslation, setRuntimeLang, t } from '../../../i18n/runtime'
import { mergeAutoEn } from '../../../i18n/translations'
import autoEn from '../../../i18n/auto-en'
import AiFormationPage from '../AiFormationPage'
import GovernanceWorkspace from '../GovernanceWorkspace'

const messages = [
  ['暂时无法读取课程，请检查网络连接。',
    'We could not load the lesson. Check your internet connection.'],
  ['操作结果尚未确认。请重新读取记录，核实后再决定是否提交。',
    'We could not confirm the result. Reload the record and check it before submitting again.'],
  ['暂时无法确认审核权限或内容版本，请重新读取。',
    'We could not verify your review access or the content version. Reload the record.'],
]
const initial = getRuntimeLang()

beforeEach(() => {
  mergeAutoEn(autoEn)
  setRuntimeLang('en')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setRuntimeLang(initial)
})

it.each(messages)('resolves the local message for %s before any remote translation', (key, translation) => {
  vi.stubGlobal('fetch', vi.fn())
  expect(lookupTranslation(key)).toBe(translation)
  expect(t(key)).toBe(translation)
  setRuntimeLang('zh')
  expect(t(key)).toBe(key)
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['en', 'zh'])('announces offline access in %s without loading a manifest', (language) => {
  setRuntimeLang(language)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const load = vi.fn()
  render(<AiFormationPage user={{ id: 'test' }} enabled manifestLoader={load} />)
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toBe(messages[0][language === 'en' ? 1 : 0])
  expect(load).not.toHaveBeenCalled()
})

it.each(['en', 'zh'])('provides a focusable read-only retry after a denial in %s', async (language) => {
  setRuntimeLang(language)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: 'private' }, { status: 403 })))
  render(<GovernanceWorkspace user={{ is_admin: true }} releaseGates={['theology']} />)
  const alert = await screen.findByRole('alert')
  const index = language === 'en' ? 1 : 0
  expect(within(alert).getByText(messages[2][index])).toBeTruthy()
  expect(alert.textContent).not.toContain('private')
  const retry = within(alert).getByRole('button', { name: language === 'en' ? 'Retry' : '重试' })
  retry.focus()
  expect(document.activeElement).toBe(retry)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][1].method || 'GET').toBe('GET')
})

it('loads the local English alerts even if the lazy dictionary fails to load', async () => {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  const saved = localStorage.getItem('app-lang')
  localStorage.setItem('app-lang', 'en')
  vi.resetModules()
  const fault = vi.fn(() => { throw new Error('offline chunk') })
  vi.doMock('../../../i18n/auto-en.js', fault)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  // Keep the real bootstrap, language provider and offline formation route.
  // Other product routes are not required to test dictionary loading.
  vi.doMock('../../../App', async () => {
    const { default: Page } = await import('../AiFormationPage')
    return { default: () => <Page user={{ id: 'test' }} enabled /> }
  })
  const { default: ReactDOM } = await import('react-dom/client')
  const start = vi.spyOn(ReactDOM, 'createRoot')
  try {
    await act(async () => { await import('../../../main.jsx') })
    const { t: translate } = await import('../../../i18n/runtime')
    expect(fault).toHaveBeenCalled()
    expect((await within(root).findByRole('alert')).textContent).toBe(messages[0][1])
    for (const [key, en] of messages) expect(translate(key)).toBe(en)
    expect(translate('重试')).toBe('Retry')
    expect(translate('加载失败')).toBe('Failed to load')
    expect(translate('请先登录')).toBe('Please log in')
  } finally {
    const mounted = start.mock.results[0]?.value
    if (mounted) act(() => mounted.unmount())
    root.remove()
    if (saved === null) localStorage.removeItem('app-lang')
    else localStorage.setItem('app-lang', saved)
    vi.doUnmock('../../../i18n/auto-en.js')
    vi.doUnmock('../../../App')
    vi.resetModules()
  }
})
