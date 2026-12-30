import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AiFormationPage from '../AiFormationPage'
import { MODULE_MANIFEST } from '../program'

const account = {
  id: 'user-a', email: 'a@example.test', role: 'member', tenant_id: 'home',
  is_admin: false, lastLoginAt: '2026-01-01T00:00:00Z',
}
const consent = /我理解这里只保存角色/
const ready = { enabled: true, manifest: MODULE_MANIFEST }
const button = (name) => screen.getByRole('button', { name })
const storage = (key) => fireEvent(window, new StorageEvent('storage', {
  key, newValue: JSON.stringify({ ...account, is_admin: true }),
}))
function mount(overrides = {}) {
  const props = {
    user: account, enabled: true, onBack: vi.fn(), onOpen: vi.fn(),
    manifestLoader: vi.fn(async () => ready), recordSaver: vi.fn(), ...overrides,
  }
  const view = render(<AiFormationPage {...props} />)
  return { ...view, ...props, update: (user) => view.rerender(<AiFormationPage {...props} user={user} />) }
}

async function edit() {
  fireEvent.click(await screen.findByRole('button', { name: '选择路径' }))
  fireEvent.change(screen.getByLabelText('年龄带'), { target: { value: '13_15' } })
  fireEvent.click(screen.getByLabelText(consent))
  expect(screen.getByLabelText(consent).checked).toBe(true)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('formation session ownership', () => {
  it.each([
    ['account', { id: 'user-b' }], ['email', { email: 'b@example.test' }],
    ['tenant', { tenant_id: 'other' }], ['role', { role: 'teacher' }],
    ['administrator', { is_admin: true }], ['new login', { lastLoginAt: '2026-01-02T00:00:00Z' }],
    ['logout', null],
  ])('drops private drafts immediately after a change in %s', async (_, delta) => {
    const { update, manifestLoader, recordSaver } = mount()
    await edit()
    update(delta ? { ...account, ...delta } : null)
    expect(screen.queryByLabelText(consent)).toBeNull()
    if (delta) {
      fireEvent.click(await screen.findByRole('button', { name: '选择路径' }))
      expect(screen.getByLabelText('年龄带').value).toBe('adult')
      expect(screen.getByLabelText(consent).checked).toBe(false)
      expect(manifestLoader).toHaveBeenCalledTimes(2)
    } else {
      expect(screen.getByRole('alert').textContent).toContain('请先登录')
      expect(manifestLoader).toHaveBeenCalledTimes(1)
    }
    expect(recordSaver).not.toHaveBeenCalled()
  })

  it('keeps a draft on a presentation-only update', async () => {
    const { update, manifestLoader } = mount()
    await edit()
    update({ ...account, name: 'Different display name' })
    storage('site-theme')
    expect(screen.getByLabelText('年龄带').value).toBe('13_15')
    expect(screen.getByLabelText(consent).checked).toBe(true)
    expect(manifestLoader).toHaveBeenCalledTimes(1)
  })

  it('never treats a string flag as a platform administrator', async () => {
    mount({ user: { ...account, is_admin: 'false' } })
    await screen.findByRole('button', { name: '选择路径' })
    expect(screen.queryByRole('button', { name: '审核与发布' })).toBeNull()
  })

  it.each(['bible-sphere-user', null])('locks on storage key %s until identity is re-established', async (key) => {
    const { update, onOpen, manifestLoader } = mount({ user: { ...account, role: 'admin' } })
    await edit()
    storage(key)
    expect(screen.queryByLabelText(consent)).toBeNull()
    expect(screen.queryByRole('button', { name: '审核与发布' })).toBeNull()
    fireEvent(window, new Event('pageshow'))
    fireEvent(window, new Event('online'))
    expect(screen.getByRole('alert').textContent).toContain('请先登录')
    expect(manifestLoader).toHaveBeenCalledTimes(1)
    fireEvent.click(button('打开安全帮助'))
    expect(onOpen).toHaveBeenCalledWith('sos')
    update({ ...account, id: 'new' })
    await screen.findByRole('button', { name: '选择路径' })
    expect(manifestLoader).toHaveBeenCalledTimes(2)
  })

  it.each([['pagehide', 'pageshow'], ['offline', 'online']])('requires a fresh manifest after %s', async (stop, resume) => {
    const { manifestLoader, onBack } = mount()
    await edit()
    fireEvent(window, new Event(stop))
    expect(screen.queryByLabelText(consent)).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(button('打开安全帮助')).toBeTruthy()
    fireEvent(window, new Event(resume))
    await screen.findByRole('button', { name: '选择路径' })
    expect(screen.queryByLabelText(consent)).toBeNull()
    expect(manifestLoader).toHaveBeenCalledTimes(2)
    expect(onBack).not.toHaveBeenCalled()
  })

  it('does not reopen while the page is hidden or still offline', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const { manifestLoader } = mount()
    expect(manifestLoader).not.toHaveBeenCalled()
    fireEvent(window, new Event('offline'))
    visibility.mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))
    expect(manifestLoader).not.toHaveBeenCalled()
    fireEvent(window, new Event('online'))
    await edit()
    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    expect(screen.queryByLabelText(consent)).toBeNull()
    fireEvent(window, new Event('online'))
    expect(manifestLoader).toHaveBeenCalledTimes(1)
  })

  it('does not load when mounted offline', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { manifestLoader } = mount()
    expect(manifestLoader).not.toHaveBeenCalled()
    online.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    await screen.findByRole('button', { name: '选择路径' })
    expect(manifestLoader).toHaveBeenCalledTimes(1)
  })

  it('ignores an old manifest completing after an account change', async () => {
    let finish
    const loader = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValue(ready)
    const { update } = mount({ manifestLoader: loader })
    update({ ...account, email: 'new@example.test' })
    expect(loader).toHaveBeenCalledTimes(2)
    await screen.findByRole('button', { name: '选择路径' })
    await act(async () => finish({ enabled: false }))
    expect(screen.queryByText('NOT_CERTIFIED')).toBeNull()
    expect(button('选择路径')).toBeTruthy()
  })

  it('does not navigate a new account on a late write acknowledgement', async () => {
    let finish
    const saver = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const { update } = mount({ recordSaver: saver })
    await edit()
    fireEvent.click(screen.getByLabelText(/已完成适用的监护人/))
    fireEvent.click(button('生成课程路径'))
    expect(saver).toHaveBeenCalledTimes(1)
    update({ ...account, id: 'user-b' })
    await act(async () => finish({ ok: true }))
    expect((await screen.findByRole('button', { name: '总览' })).getAttribute('aria-current')).toBe('page')
    expect(saver).toHaveBeenCalledTimes(1)
  })

  it('keeps the disabled route disabled even after storage events', () => {
    const { manifestLoader } = mount({ enabled: false })
    storage(null)
    expect(screen.getByText('NOT_CERTIFIED')).toBeTruthy()
    expect(manifestLoader).not.toHaveBeenCalled()
  })
})
