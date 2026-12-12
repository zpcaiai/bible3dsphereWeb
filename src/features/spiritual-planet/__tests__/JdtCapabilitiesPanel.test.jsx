import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import JdtCapabilitiesPanel from '../digital-human/JdtCapabilitiesPanel'

afterEach(() => vi.unstubAllGlobals())
it('uses server consent, saves explicit preferences and actually revokes them through API', async () => {
  const calls = []; let enabled = false, items = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push([url, init])
    if (url.endsWith('/runtime')) return { ok:true, json:async () => ({ voice:{configured:false}, livekit:{configured:false} }) }
    if (url.endsWith('/consent')) { enabled = JSON.parse(init.body).enabled; if (!enabled) items = [] }
    else if (init.method === 'POST') items = [{id:'one', ...JSON.parse(init.body)}]
    return { ok:true, json:async () => ({enabled,items}) }
  }))
  const options = vi.fn(), invalidate = vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} onInvalidate={invalidate} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('音色尚未配置', {exact:false})
  expect(screen.getByLabelText('偏好内容').disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('我同意保存并使用偏好记忆'))
  await waitFor(() => expect(screen.getByLabelText('偏好内容').disabled).toBe(false))
  fireEvent.change(screen.getByLabelText('偏好内容'), {target:{value:'中文'}})
  fireEvent.click(screen.getByText('确认保存偏好'))
  await screen.findByText('语言：中文')
  fireEvent.click(screen.getByLabelText('我同意保存并使用偏好记忆'))
  await waitFor(() => expect(screen.queryByText('语言：中文')).toBeNull())
  expect(calls.some(([url, init]) => url.endsWith('/consent') && init.body === '{"enabled":false}')).toBe(true)
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({useMemory:false}))
  expect(invalidate).toHaveBeenCalled()
})

it('suspends old preferences and hides the old export while saving', async () => {
  const initial = { enabled: true, items: [{ id: 'first', kind: 'language', value: '日语' }] }
  const updated = { enabled: true, items: [{ id: 'second', kind: 'language', value: '中文' }] }
  const response = (data) => ({ ok: true, json: async () => data })
  let save, snapshot = initial
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url.endsWith('/runtime')) return response({})
    if (init.method === 'POST') return new Promise((resolve) => {
      save = () => { snapshot = updated; resolve(response(updated)) }
    })
    return response(snapshot)
  }))
  const options = vi.fn()
  const invalidate = vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} onInvalidate={invalidate} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('语言：日语')
  await waitFor(() => expect(options).toHaveBeenLastCalledWith(expect.objectContaining({ useMemory: true })))
  fireEvent.click(screen.getByRole('button', { name: '查看导出' }))
  expect((await screen.findByLabelText('偏好导出')).textContent).toContain('日语')
  fireEvent.change(screen.getByLabelText('偏好内容'), { target: { value: '中文' } })
  fireEvent.click(screen.getByRole('button', { name: '确认保存偏好' }))
  expect.soft(screen.queryByLabelText('偏好导出')).toBeNull()
  expect.soft(options).toHaveBeenLastCalledWith(expect.objectContaining({ useMemory: false }))
  expect.soft(invalidate).toHaveBeenCalledOnce()
  await act(async () => { save() })
  await screen.findByText('语言：中文')
  expect.soft(screen.queryByLabelText('偏好导出')).toBeNull()
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({ useMemory: true }))
  fireEvent.click(screen.getByRole('button', { name: '查看导出' }))
  expect((await screen.findByLabelText('偏好导出')).textContent).toContain('中文')
})

it('treats a malformed success response as an unconfirmed preference mutation', async () => {
  const response = (data) => ({ ok: true, json: async () => data })
  let reads = 0
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url.endsWith('/runtime')) return response({})
    if (init.method === 'DELETE') return response({ enabled: 'true', items: [] })
    return response({ enabled: ++reads === 1, items: [] })
  }))
  const options = vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  const consent = screen.getByLabelText('我同意保存并使用偏好记忆')
  await waitFor(() => expect(consent.checked).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: '删除全部偏好' }))
  expect((await screen.findByRole('alert')).textContent).toContain('记忆变更结果未确认')
  expect(consent.disabled).toBe(true)
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({ useMemory: false }))
  fireEvent.click(screen.getByRole('button', { name: '重新读取偏好记忆' }))
  await waitFor(() => expect(consent.disabled).toBe(false))
  expect(consent.checked).toBe(false)
  expect(reads).toBe(2)
})

it('shows actual service failure and keeps search disabled without consent', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ok:false,json:async () => ({detail:'服务尚未配置'})})))
  render(<JdtCapabilitiesPanel />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  expect((await screen.findByRole('alert')).textContent).toContain('服务尚未配置')
  expect(screen.getByLabelText('提问时检索以上关键词并显示来源').disabled).toBe(true)
})

it('shows configured voice metadata without inventing preset, cloning or exclusivity claims', async () => {
  vi.stubGlobal('fetch',vi.fn(async (url)=>({ok:true,json:async()=>url.endsWith('/runtime')
    ? {voice:{configured:true,profile:{voiceKind:'CONFIGURED_VOICE',name:'小迪原创候选'},timingKind:'PROVIDER_CHARACTER_ALIGNMENT'}}
    : {enabled:false,items:[]}})))
  render(<JdtCapabilitiesPanel />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('当前音色：小迪原创候选')
  expect(screen.getByText(/来源、克隆属性及独占授权尚未自动核实/)).toBeTruthy()
  expect(screen.getByText(/尚不是精确音素口型/)).toBeTruthy()
  expect(screen.queryByText(/小迪标准音色采用服务商预设音色/)).toBeNull()
})

it('keeps voice and avatar runtime usable when memory fails, then independently reloads memory', async () => {
  let memoryAvailable = false
  const runtime = { voice:{configured:true,profile:{voiceKind:'CONFIGURED_VOICE',name:'独立音色'}}, avatar:{lipSync:{configured:true}} }
  const fetcher = vi.fn(async (url) => url.endsWith('/runtime')
    ? {ok:true,json:async()=>runtime}
    : {ok:memoryAvailable,json:async()=>memoryAvailable ? {enabled:true,items:[]} : {detail:'记忆服务暂不可用'}})
  vi.stubGlobal('fetch', fetcher)
  const options = vi.fn(), avatar = vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} onAvatarRuntime={avatar} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('当前音色：独立音色')
  expect(avatar).toHaveBeenLastCalledWith(runtime.avatar.lipSync)
  expect(screen.getByLabelText('我同意保存并使用偏好记忆').disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('为新回答准备朗读（逐条核对确认）'))
  await waitFor(()=>expect(options).toHaveBeenLastCalledWith(expect.objectContaining({prepareSpeech:true,useMemory:false})))
  memoryAvailable = true
  fireEvent.click(screen.getByText('重新读取偏好记忆'))
  await waitFor(()=>expect(screen.getByLabelText('我同意保存并使用偏好记忆').checked).toBe(true))
  expect(fetcher.mock.calls.filter(([url])=>url.endsWith('/runtime'))).toHaveLength(1)
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({useMemory:true}))
})

it('keeps confirmed memory when runtime fails and can retry runtime without reloading memory', async () => {
  let runtimeAvailable = false
  const fetcher = vi.fn(async (url)=>url.endsWith('/memory')
    ? {ok:true,json:async()=>({enabled:true,items:[{id:'one',kind:'language',value:'中文'}]})}
    : {ok:runtimeAvailable,json:async()=>runtimeAvailable ? {voice:{configured:true,profile:{name:'恢复音色'}}} : {detail:'语音状态暂不可用'}})
  vi.stubGlobal('fetch',fetcher)
  render(<JdtCapabilitiesPanel />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('语言：中文')
  expect(screen.getByLabelText('偏好内容').disabled).toBe(false)
  runtimeAvailable = true
  fireEvent.click(screen.getByText('重新读取语音状态'))
  await screen.findByText('当前音色：恢复音色')
  expect(fetcher.mock.calls.filter(([url])=>url.endsWith('/memory'))).toHaveLength(1)
})

it('does not allow consent changes before loading and ignores runtime arriving after unmount', async () => {
  let resolveMemory, resolveRuntime
  vi.stubGlobal('fetch',vi.fn((url)=>new Promise((resolve)=>{
    if(url.endsWith('/memory')) resolveMemory=resolve
    else resolveRuntime=resolve
  })))
  const options=vi.fn(), avatar=vi.fn()
  const {unmount}=render(<JdtCapabilitiesPanel onOptions={options} onAvatarRuntime={avatar} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  expect(screen.getByLabelText('我同意保存并使用偏好记忆').disabled).toBe(true)
  unmount()
  resolveMemory({ok:true,json:async()=>({enabled:true,items:[]})})
  resolveRuntime({ok:true,json:async()=>({avatar:{lipSync:{configured:true}}})})
  await Promise.resolve(); await Promise.resolve()
  expect(avatar).not.toHaveBeenCalled()
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({useMemory:false}))
})

it('requires a fresh server read after an uncertain preference mutation', async () => {
  vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
    if(url.endsWith('/runtime'))return {ok:true,json:async()=>({})}
    if(init.method==='PUT')throw new TypeError('Network unavailable')
    return {ok:true,json:async()=>({enabled:true,items:[]})}
  }))
  const options=vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await waitFor(()=>expect(screen.getByLabelText('我同意保存并使用偏好记忆').checked).toBe(true))
  fireEvent.click(screen.getByLabelText('我同意保存并使用偏好记忆'))
  await screen.findByRole('alert')
  expect(screen.getByLabelText('我同意保存并使用偏好记忆').disabled).toBe(true)
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({useMemory:false}))
  fireEvent.click(screen.getByText('重新读取偏好记忆'))
  await waitFor(()=>expect(screen.getByLabelText('我同意保存并使用偏好记忆').disabled).toBe(false))
  expect(options).toHaveBeenLastCalledWith(expect.objectContaining({useMemory:true}))
})

it('unchecks web search and emits webSearch false when public query shrinks below 2 trimmed characters', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url) => ({
    ok: true,
    json: async () => url.endsWith('/runtime') ? { voice: { configured: false }, livekit: { configured: false } } : { enabled: false, items: [] },
  })))
  const options = vi.fn()
  render(<JdtCapabilitiesPanel onOptions={options} />)
  fireEvent.click(screen.getByText('语音、记忆与工具'))
  await screen.findByText('音色尚未配置', { exact: false })
  const queryInput = screen.getByLabelText('公开检索关键词')
  const consentCheckbox = screen.getByLabelText('同意将以上公开关键词发送给检索服务；不包含私密叙述')
  const searchCheckbox = screen.getByLabelText('提问时检索以上关键词并显示来源')
  fireEvent.change(queryInput, { target: { value: 'Python 文档' } })
  fireEvent.click(consentCheckbox)
  expect(searchCheckbox.disabled).toBe(false)
  fireEvent.click(searchCheckbox)
  await waitFor(() => expect(options).toHaveBeenLastCalledWith(expect.objectContaining({ webSearch: true, searchQuery: 'Python 文档', searchConsent: true })))
  fireEvent.change(queryInput, { target: { value: ' a ' } })
  expect(searchCheckbox.disabled).toBe(true)
  expect(searchCheckbox.checked).toBe(false)
  await waitFor(() => expect(options).toHaveBeenLastCalledWith(expect.objectContaining({ webSearch: false, searchQuery: ' a ', searchConsent: true })))
})
