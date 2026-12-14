import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE, authFetchInit, bearerHeaders } from '../../../api'
import { getToken } from '../../../auth'

function isMemorySnapshot(snapshot) {
  return typeof snapshot?.enabled === 'boolean' && Array.isArray(snapshot.items)
    && snapshot.items.every((item) => typeof item?.id === 'string' && typeof item.kind === 'string' && typeof item.value === 'string')
}

export default function JdtCapabilitiesPanel({
  onOptions, onInvalidate, onAvatarRuntime, memoryChange, memoryRefresh = 0,
  lang = 'zh', defaultOpen = false, defaultVoice = false,
  voiceGender = '', onVoiceGenderChange, voiceGenderDisabled = false,
}) {
  const en = lang === 'en'
  const text = useCallback((zh, english) => en ? english : zh, [en])
  const [memory, setMemory] = useState({ enabled: false, items: [] })
  const [runtime, setRuntime] = useState(null)
  const [memoryState, setMemoryState] = useState('loading'), [memoryError, setMemoryError] = useState('')
  const [memoryMutationPending, setMemoryMutationPending] = useState(false)
  const [confirmedMemoryRefresh, setConfirmedMemoryRefresh] = useState(null)
  const memoryReady = memoryState === 'ready' && confirmedMemoryRefresh === memoryRefresh
  const [runtimeError, setRuntimeError] = useState('')
  const [memoryRevision, setMemoryRevision] = useState(0), [runtimeRevision, setRuntimeRevision] = useState(0)
  const [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [kind, setKind] = useState('language'), [value, setValue] = useState('')
  const [query, setQuery] = useState(''), [searchConsent, setSearchConsent] = useState(false)
  const [search, setSearch] = useState(false), [voice, setVoice] = useState(() => Boolean(defaultVoice))
  const [tool, setTool] = useState('calculator'), [argument, setArgument] = useState('')
  const [result, setResult] = useState(null), [exported, setExported] = useState(null)
  const detailsRef = useRef(null)
  const localMemoryChange = useRef(null)
  const pendingMemoryChange = memoryChange ?? localMemoryChange
  const requests = useRef(new Set()), active = useRef(true), options = useRef(onOptions)
  options.current = onOptions
  const avatarRuntime = useRef(onAvatarRuntime); avatarRuntime.current = onAvatarRuntime
  const api = useCallback(async (path, method = 'GET', body, { keepOnUnmount = false } = {}) => {
    const controller = new AbortController()
    if (!keepOnUnmount) requests.current.add(controller)
    const timer = setTimeout(() => controller.abort(), 16000)
    try {
      const response = await fetch(`${API_BASE}/agent/jdt/${path}`, authFetchInit(getToken(), {
        method, signal: controller.signal, cache: 'no-store', headers: bearerHeaders(getToken(), { 'Content-Type':'application/json' }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }))
      const data = await response.json().catch((caught) => {
        if (controller.signal.aborted || caught?.name === 'AbortError') throw caught
        return null
      })
      if (!response.ok) throw new Error(typeof data?.detail === 'string' && data.detail.trim() ? data.detail : text('操作未完成', 'Action failed'))
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(text('服务响应格式无效，请稍后重试。', 'Invalid service response; try again later.'))
      }
      return data
    } finally { clearTimeout(timer); requests.current.delete(controller) }
  }, [text])
  useEffect(() => {
    active.current = true
    const inFlight = requests.current
    return () => { active.current = false; inFlight.forEach((r) => r.abort()); inFlight.clear() }
  }, [])
  useEffect(() => {
    let current = true
    setMemoryState('loading'); setMemoryError('')
    const previousChange = pendingMemoryChange.current
    const snapshotRequest = previousChange ? previousChange.then(() => current ? api('memory') : null) : api('memory')
    snapshotRequest.then((snapshot) => {
      if (!current) return
      if (!isMemorySnapshot(snapshot)) throw new Error(text('记忆服务暂不可用', 'Memory unavailable'))
      setMemory(snapshot)
      setConfirmedMemoryRefresh(memoryRefresh)
      setMemoryState('ready')
    }).catch((caught) => { if (current) { setMemoryState('error'); setMemoryError(caught.name === 'AbortError' ? text('记忆读取超时，请重新读取。', 'Memory timed out; reload to reconcile.') : caught.message) } })
    return () => { current = false }
  }, [api, text, memoryRevision, memoryRefresh, pendingMemoryChange]) // Account/tenant changes remount the parent conversation.
  useEffect(() => {
    let current = true
    setRuntime(null); setRuntimeError('')
    api(voiceGender ? `runtime?voiceGender=${voiceGender}` : 'runtime').then((status) => {
      if (!current) return
      setRuntime(status); avatarRuntime.current?.(status.avatar?.lipSync || null)
    }).catch((caught) => {
      if (current) { setRuntime(null); avatarRuntime.current?.(null); setRuntimeError(caught.name === 'AbortError' ? text('语音状态读取超时，请重新读取。', 'Voice status timed out; reload to reconcile.') : caught.message) }
    })
    return () => { current = false }
  }, [api, text, runtimeRevision, voiceGender])
  useEffect(() => {
    options.current?.({ useMemory: !memoryMutationPending && memoryReady && memory.enabled, webSearch: search && searchConsent && query.trim().length >= 2, searchQuery: query, searchConsent, prepareSpeech: voice })
  }, [memoryMutationPending, memoryReady, memory.enabled, search, query, searchConsent, voice])
  async function action(run, memoryMutation = false) {
    if (pending) return
    setPending(true); setError('')
    try {
      if (memoryMutation) {
        setMemoryMutationPending(true)
        setExported(null)
        onInvalidate?.()
      }
      await run()
    } catch (caught) {
      if (active.current) {
        setError(caught.name === 'AbortError' ? text('操作超时，结果未确认，请重新读取。', 'Timed out; reload to reconcile.') : caught.message)
        if (memoryMutation) {
          setMemoryState('error')
          setMemoryError(text('记忆变更结果未确认，请重新读取。', 'Preference change is unconfirmed; reload to reconcile.'))
        }
      }
    } finally {
      if (active.current) {
        setPending(false)
        if (memoryMutation) setMemoryMutationPending(false)
      }
    }
  }
  function changeMemory(path, method, body) {
    return action(async () => {
      // A visibility change does not cancel an already submitted write. A
      // reopened panel waits for it to settle before reading a fresh snapshot.
      const operation = api(path, method, body, { keepOnUnmount: true })
      const clearPending = () => {
        if (pendingMemoryChange.current === settled) pendingMemoryChange.current = null
      }
      const settled = operation.then(clearPending, clearPending)
      pendingMemoryChange.current = settled
      const snapshot = await operation
      if (!active.current) return
      if (!isMemorySnapshot(snapshot)) throw new Error(text('记忆服务返回的状态不完整。', 'The memory service returned an incomplete status.'))
      setMemory(snapshot)
      setMemoryState('ready')
      setMemoryError('')
      if (method === 'POST') setValue('')
    }, true)
  }
  useEffect(() => {
    if (defaultOpen && detailsRef.current) detailsRef.current.open = true
  }, [defaultOpen])
  useEffect(() => {
    if (defaultVoice) setVoice(true)
  }, [defaultVoice])
  const labels = { preferred_name:text('称呼', 'Preferred name'), language:text('语言', 'Language'), reply_style:text('表达风格', 'Reply style'), learning_goal:text('学习目标', 'Learning goal'), interests:text('兴趣', 'Interests') }
  const customVoice = runtime?.voice?.profile?.voiceKind === 'CONFIGURED_VOICE'
  const waitingForMemory = memoryMutationPending || (memoryState === 'loading' && Boolean(pendingMemoryChange.current))
  return <details ref={detailsRef} className="jdt-capabilities"><summary>{text('语音、记忆与工具', 'Voice, memory and tools')}</summary>
    {(error || memoryError || runtimeError) && <p role="alert">{[error, memoryError, runtimeError].filter(Boolean).join(' · ')}</p>}
    {memoryError && <button type="button" disabled={pending} onClick={() => { onInvalidate?.(); setError(''); setMemoryRevision((revision) => revision + 1) }}>{text('重新读取偏好记忆', 'Reload preferences')}</button>}
    {runtimeError && <button type="button" disabled={pending} onClick={() => setRuntimeRevision((revision) => revision + 1)}>{text('重新读取语音状态', 'Reload voice status')}</button>}
    <fieldset disabled={pending}><legend>{text('语音回答', 'Spoken answers')}</legend>
      {onVoiceGenderChange && <label>{text('回答声线', 'Reply voice')}
        <select value={voiceGender} disabled={voiceGenderDisabled} onChange={(e) => onVoiceGenderChange(e.target.value)}>
          <option value="">{text('跟随系统', 'System default')}</option>
          <option value="male">{text('男声', 'Male voice')}</option>
          <option value="female">{text('女声', 'Female voice')}</option>
        </select>
      </label>}
      <label><input type="checkbox" checked={voice} onChange={(e) => { onInvalidate?.(); setVoice(e.target.checked) }} />{text('为新回答准备朗读（逐条核对确认）', 'Prepare new answers for private playback (review each answer)')}</label>
      <p>{customVoice ? text('当前使用配置音色。来源、克隆属性及独占授权尚未自动核实，请以账号信息和授权记录为准。', 'A configured voice is selected. Its origin, clone status and exclusive rights are not automatically verified.') : text('灵儿标准音色采用服务商预设音色，并非真人克隆或独占定制音色。信仰与敏感内容须独立审核。', 'Ling’er uses a provider preset, not an exclusive or cloned voice. Faith and sensitive content need independent review.')}</p>
      {runtime?.voice?.profile?.name && <p>{text('当前音色：', 'Selected voice: ')}{runtime.voice.profile.name}</p>}
      {onVoiceGenderChange && customVoice && <p>{text('逐条核对后的朗读使用专属音色。快捷朗读使用同档默认声线。', 'Reviewed playback uses the configured voice. Quick playback uses the corresponding preset.')}</p>}
      {runtime?.voice?.timingKind === 'PROVIDER_CHARACTER_ALIGNMENT' && <p>{text('已接入服务商逐字时间轴与音频张嘴；尚不是精确音素口型。', 'Provider character timing and audio-driven jaw are supported; exact phoneme visemes are not available.')}</p>}
      <p>{text('本应用不保存录音。AI、转写、检索和音色服务商按各自条款处理与保留数据；请勿提交私密信息。', 'This app does not store recordings. AI, transcription, search and voice providers process and retain data under their own terms; exclude private information.')}</p>
      {runtime && <p>{runtime.voice?.configured ? (customVoice ? text('配置音色已配置', 'Custom voice configured') : text('标准音色已配置', 'Standard voice configured')) : text('音色尚未配置', 'Voice unconfigured')} · {runtime.livekit?.configured ? text('实时语音已配置，待运行验收', 'Realtime configured; validation pending') : text('实时语音未配置；使用录音转写', 'Realtime unconfigured; use recorded transcription')}</p>}
    </fieldset>
    <fieldset disabled={pending || !memoryReady}><legend>{text('偏好记忆', 'Preference memory')}</legend>
      <p>{text('默认关闭。只保存你明确填写的简短非敏感偏好，保留 7 天，可查看、删除、导出或关闭。不会保存聊天记录。', 'Off by default. Save only explicit non-sensitive preferences for 7 days; view, delete, export or revoke. Chat is not stored.')}</p>
      {waitingForMemory && <p role="status">{text('正在确认偏好变更，本次等待期间的新对话不会使用偏好记忆。', 'Confirming your preference change. New messages will use no saved preferences while it is pending.')}</p>}
      {!waitingForMemory && memoryRefresh > 0 && !memoryReady && !memoryError && <p role="status">{text('正在重新读取偏好记忆。', 'Refreshing saved preferences.')}</p>}
      <label><input type="checkbox" checked={memory.enabled} disabled={pending || !memoryReady} onChange={(e) => void changeMemory('memory/consent', 'PUT', { enabled: e.target.checked })} />{text('我同意保存并使用偏好记忆', 'I consent to storing and using preferences')}</label>
      <form onSubmit={(e) => { e.preventDefault(); void changeMemory('memory', 'POST', { kind, value }) }}>
        <select aria-label={text('偏好类型', 'Preference type')} value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <input aria-label={text('偏好内容', 'Preference value')} value={value} maxLength={240} disabled={!memory.enabled} onChange={(e) => setValue(e.target.value)} />
        <button disabled={!memory.enabled || !value.trim()}>{text('确认保存偏好', 'Confirm preference')}</button>
      </form>
      <ul>{memory.items.map((item) => <li key={item.id}>{labels[item.kind]}：{item.value} <button type="button" onClick={() => void changeMemory(`memory/${item.id}`, 'DELETE')}>{text('删除', 'Delete')}</button></li>)}</ul>
      <button type="button" onClick={() => void action(async () => { const data = await api('memory/export'); if (active.current) setExported(data) })}>{text('查看导出', 'View export')}</button>
      <button type="button" onClick={() => void changeMemory('memory', 'DELETE')}>{text('删除全部偏好', 'Delete all preferences')}</button>
      {exported && <pre aria-label={text('偏好导出', 'Preference export')}>{JSON.stringify(exported, null, 2)}</pre>}
    </fieldset>
    <fieldset disabled={pending}><legend>{text('联网检索', 'Web search')}</legend>
      <input aria-label={text('公开检索关键词', 'Public search query')} maxLength={200} value={query} onChange={(e) => { const next = e.target.value; setQuery(next); if (next.trim().length < 2) setSearch(false) }} />
      <label><input type="checkbox" checked={searchConsent} onChange={(e) => { setSearchConsent(e.target.checked); if (!e.target.checked) setSearch(false) }} />{text('同意将以上公开关键词发送给检索服务；不包含私密叙述', 'Send only the public query above to the search provider; exclude private narratives')}</label>
      <label><input type="checkbox" checked={search} disabled={!searchConsent || query.trim().length < 2} onChange={(e) => setSearch(e.target.checked)} />{text('提问时检索以上关键词并显示来源', 'Search this query when asking and show sources')}</label>
    </fieldset>
    <fieldset disabled={pending}><legend>{text('只读工具', 'Read-only tools')}</legend>
      <select aria-label={text('工具', 'Tool')} value={tool} onChange={(e) => { setTool(e.target.value); setResult(null) }}><option value="calculator">{text('计算器', 'Calculator')}</option><option value="current_time">{text('当前时间', 'Current time')}</option></select>
      {tool === 'calculator' && <input aria-label={text('计算表达式', 'Arithmetic expression')} value={argument} maxLength={160} onChange={(e) => setArgument(e.target.value)} />}
      <button type="button" disabled={tool === 'calculator' && !argument.trim()} onClick={() => void action(async () => {
        setResult(null)
        const data = await api('tools', 'POST', { tool, arguments: tool === 'calculator' ? { expression: argument } : { timezone:'Asia/Shanghai' } })
        const validValue = (typeof data.result?.value === 'number' && Number.isFinite(data.result.value))
          || (typeof data.result?.value === 'string' && data.result.value.trim().length > 0)
        const validTime = typeof data.result?.time === 'string' && data.result.time.trim().length > 0
        if (!validValue && !validTime) throw new Error(text('工具返回结果无效，请稍后重试。', 'Invalid tool result; try again later.'))
        if (active.current) setResult(data.result)
      })}>{text('执行工具', 'Run tool')}</button>
      {result && <output aria-label={text('工具结果', 'Tool result')}>{result.value ?? result.time}</output>}
    </fieldset>
  </details>
}
