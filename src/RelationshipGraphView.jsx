import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { API_BASE } from './api'
import { getRuntimeLang } from './i18n/runtime'
import { AutoText } from './autoTranslate'
import { a11yClickProps } from './lib/a11yClick';
import CharacterPortrait from './features/spiritual-planet/digital-human/CharacterPortrait'
import { getArtisticPortrait } from './features/spiritual-planet/digital-human/portraitCatalog'
import { getMirrorDigitalHumanId } from './features/spiritual-planet/digital-human/mirrorCharacterMap'
import { prefersReducedMotion } from './prefersReducedMotion'

// 圣经人物关系图谱 —— 无第三方依赖的力导向图（SVG + requestAnimationFrame）
// 数据来源：GET /api/characters/knowledge-graph

const NODE_COLORS = {
  character: '#5ac8fa',
  event: '#ff9f0a',
  place: '#34c759',
  nation: '#ff6b6b',
  group: '#bf5af2',
  theme: '#ffd60a',
  book: '#8e8e93',
}
const NODE_TYPE_LABEL = {
  all: { zh: '全部', en: 'All' },
  character: { zh: '人物', en: 'People' },
  event: { zh: '事件', en: 'Events' },
  place: { zh: '地点', en: 'Places' },
  nation: { zh: '邦国', en: 'Nations' },
  group: { zh: '群体', en: 'Groups' },
  theme: { zh: '主题', en: 'Themes' },
  book: { zh: '书卷', en: 'Books' },
}
const colorOf = (t) => NODE_COLORS[t] || '#aeaeb2'

// The public site already proxies /api. Keep graph requests on that origin
// even when an older build setting points directly at the HF runtime.
export function graphApiBase(base, hostname) {
  return ['holiness.uk', 'www.holiness.uk'].includes(hostname.toLowerCase()) ? '/api' : base
}

// ── 时间先后排序：用 era（时代）+ firstAppearance（首次经文）派生年代序 ──
const ERA_ORDER = [
  ['创世', 0], ['起初', 0], ['创造', 0], ['族长', 1], ['出埃及', 2], ['旷野', 2], ['西奈', 2], ['律法', 2],
  ['征服', 3], ['进入迦南', 3], ['迦南', 3], ['约书亚', 3], ['士师', 4],
  ['统一王国', 5], ['联合王国', 5], ['王国时代', 5], ['列王初', 5], ['王国初', 5],
  ['分裂', 6], ['列王', 6], ['先知', 6],
  ['被掳', 7], ['流亡', 7], ['巴比伦', 7],
  ['归回', 8], ['波斯', 8], ['重建', 8], ['两约', 9],
  ['新约', 10], ['福音', 10], ['耶稣', 10], ['使徒', 11], ['教会', 11], ['书信', 11], ['启示', 12],
]
function eraIndex(era) {
  const s = String(era || '')
  for (const [kw, idx] of ERA_ORDER) if (s.includes(kw)) return idx
  return 5.5
}
const BOOK_ORDER = { '创':1,'出':2,'利':3,'民':4,'申':5,'书':6,'士':7,'得':8,'撒上':9,'撒下':10,'王上':11,'王下':12,'代上':13,'代下':14,'拉':15,'尼':16,'斯':17,'伯':18,'诗':19,'箴':20,'传':21,'歌':22,'赛':23,'耶':24,'哀':25,'结':26,'但':27,'何':28,'珥':29,'摩':30,'俄':31,'拿':32,'弥':33,'鸿':34,'哈':35,'番':36,'该':37,'亚':38,'玛':39,'太':40,'可':41,'路':42,'约':43,'徒':44,'罗':45,'林前':46,'林后':47,'加':48,'弗':49,'腓':50,'西':51,'帖前':52,'帖后':53,'提前':54,'提后':55,'多':56,'门':57,'来':58,'雅':59,'彼前':60,'彼后':61,'约一':62,'约二':63,'约三':64,'犹':65,'启':66 }
const BOOK_KEYS = Object.keys(BOOK_ORDER).sort((a, b) => b.length - a.length)
function bookChapter(ref) {
  const s = String(ref || '').trim()
  if (!s) return 0
  for (const b of BOOK_KEYS) { if (s.startsWith(b)) { const m = s.slice(b.length).match(/\d+/); return BOOK_ORDER[b] * 1000 + (m ? Math.min(parseInt(m[0], 10), 999) : 0) } }
  return 0
}
function chronoKey(node) {
  if (!node) return 9e9
  return eraIndex(node.era) * 1e6 + bookChapter(node.firstAppearance)
}

const EMPTY_CHARACTERS = []
const validCharacterId = id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
const graphPortraitId = node => node?.type === 'character' && validCharacterId(node.characterId) ? getMirrorDigitalHumanId({ id: node.characterId }) : null
const stripParen = (x) => String(x || '').replace(/[（(][^)）]*[)）]/g, '').trim()
function cardResolver(characters) {
 const byId = new Map(characters.map(c => [Number(c.id), c]))
 const byName = new Map()
 for (const c of characters) if (!byName.has(c.name)) byName.set(c.name, c)
 return function resolveCard(node) {
  if (!node || (node.type && node.type !== 'character')) return null
  // An explicit DTO identity must never fall through to an ambiguous name.
  if (Object.hasOwn(node, 'characterId') && node.characterId !== undefined) return validCharacterId(node.characterId) ? byId.get(node.characterId) || null : null
  const cands = [node.chineseName, node.name, ...(node.aliases || [])].filter(Boolean)
  for (const nm of cands) { if (byName.has(nm)) return byName.get(nm) }
  const bases = cands.map(stripParen).filter(Boolean)
  for (const c of characters) { if (bases.includes(stripParen(c.name))) return c }
  return null
 }
}

export default function RelationshipGraphView({ token, onBack, initialFocus = '', onOpenChar, onFocusChange, characters = EMPTY_CHARACTERS }) {
  const en = getRuntimeLang() === 'en'
  const resolveCard = useMemo(() => cardResolver(characters), [characters])
  const [raw, setRaw] = useState({ nodes: [], edges: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [requestVersion, setRequestVersion] = useState(0)
  const [focusInput, setFocusInput] = useState(initialFocus)
  const [focus, setFocus] = useState(initialFocus)
  const [depth, setDepth] = useState(1)
  const [typeFilter, setTypeFilter] = useState('all')
  const [selected, setSelected] = useState(null)
  const [failedPortraits, setFailedPortraits] = useState(() => new Set())
  const [portraitRetryRevision, setPortraitRetryRevision] = useState(0)

  const wrapRef = useRef(null)
  const [size, setSize] = useState({ w: 900, h: 620 })
  const simRef = useRef({ nodes: [], edges: [], byId: new Map() })
  const viewRef = useRef({ x: 0, y: 0, k: 1 })
  const [, force] = useState(0)
  const rerender = useCallback(() => force((n) => (n + 1) % 1000000), [])

  // ---- fetch ----
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    setLoading(true); setError('')
    const params = new URLSearchParams()
    if (focus) { params.set('focus', focus); params.set('depth', String(depth)) }
    // 分类筛选改为「前端只高亮、不剔除」：不再按 node_type 向后端硬过滤，保留全部节点。
    params.set('limit', focus ? '260' : '180')
    fetch(`${graphApiBase(API_BASE, window.location.hostname)}/characters/knowledge-graph?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
      .then((j) => {
        if (!alive) return
        if (j?.success === false) throw new Error(en ? 'Graph data unavailable. Please retry.' : '图谱数据暂不可用，请重试。')
        const data = j?.data || j || {}
        setRaw({ nodes: data.nodes || [], edges: data.edges || [] })
        setSelected(null)
        setLoading(false)
      })
      .catch((e) => { if (alive) { setError(String(e.message || e)); setLoading(false) } })
    return () => { alive = false; controller.abort() }
  }, [focus, depth, token, requestVersion])

  // ---- container size ----
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => setSize({ w: Math.max(320, el.clientWidth), h: Math.max(420, el.clientHeight) })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ---- build & simulate ----
  useEffect(() => {
    const W = size.w, H = size.h
    const byId = new Map()
    const nodes = raw.nodes.map((n, i) => {
      const ang = (i / Math.max(1, raw.nodes.length)) * Math.PI * 2
      const node = {
        ...n,
        x: W / 2 + Math.cos(ang) * (120 + (i % 7) * 18),
        y: H / 2 + Math.sin(ang) * (120 + (i % 5) * 18),
        vx: 0, vy: 0, r: Math.min(16, 4 + Math.sqrt((n.degree || 1)) * 1.7), fixed: false,
      }
      byId.set(n.id, node)
      return node
    })
    const edges = raw.edges
      .map((e) => ({ ...e, s: byId.get(e.source), t: byId.get(e.target) }))
      .filter((e) => e.s && e.t)
    simRef.current = { nodes, edges, byId }

    // auto-fit view on first layout of this dataset
    viewRef.current = { x: 0, y: 0, k: 1 }

    if (nodes.length === 0) {
      rerender()
      return undefined
    }
    if (nodes.length === 1 && edges.length === 0) {
      nodes[0].x = W / 2
      nodes[0].y = H / 2
      rerender()
      return undefined
    }

    let alpha = 1
    const stepPhysics = () => {
      const { nodes: ns, edges: es } = simRef.current
      const n = ns.length
      if (!n) return false
      // repulsion (O(n^2), fine for <=280 nodes)
      for (let i = 0; i < n; i++) {
        const a = ns[i]
        for (let j = i + 1; j < n; j++) {
          const b = ns[j]
          let dx = a.x - b.x, dy = a.y - b.y
          let d2 = dx * dx + dy * dy
          if (d2 < 0.01) { dx = (Math.random() - 0.5); dy = (Math.random() - 0.5); d2 = dx * dx + dy * dy + 0.01 }
          const dist = Math.sqrt(d2)
          const rep = Math.min(2600 / d2, 40)
          const fx = (dx / dist) * rep, fy = (dy / dist) * rep
          a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy
        }
      }
      // spring along edges
      for (const e of es) {
        const a = e.s, b = e.t
        let dx = b.x - a.x, dy = b.y - a.y
        const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
        const ideal = 78
        const f = (dist - ideal) * 0.018
        const fx = (dx / dist) * f, fy = (dy / dist) * f
        a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy
      }
      // gravity to center + integrate
      const cx = W / 2, cy = H / 2
      for (const p of ns) {
        if (p.fixed) { p.vx = 0; p.vy = 0; continue }
        p.vx += (cx - p.x) * 0.012
        p.vy += (cy - p.y) * 0.012
        p.vx *= 0.86; p.vy *= 0.86
        p.x += p.vx * alpha
        p.y += p.vy * alpha
      }
      alpha *= 0.985
      return alpha > 0.03
    }

    if (prefersReducedMotion()) {
      while (stepPhysics()) { /* settle layout without animated motion */ }
      rerender()
      return undefined
    }

    let raf
    const tick = () => {
      const keepRunning = stepPhysics()
      rerender()
      if (keepRunning) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, size.w, size.h])

  // ---- pointer interactions (pan / zoom / drag node) ----
  const drag = useRef(null)
  const toWorld = (clientX, clientY) => {
    const rect = wrapRef.current.getBoundingClientRect()
    const v = viewRef.current
    return { x: (clientX - rect.left - v.x) / v.k, y: (clientY - rect.top - v.y) / v.k }
  }
  const onPointerDown = (e, node) => {
    e.stopPropagation()
    const p = toWorld(e.clientX, e.clientY)
    drag.current = { node, kind: 'node', dx: node.x - p.x, dy: node.y - p.y }
    node.fixed = true
    setSelected(node)
    try { e.target.setPointerCapture?.(e.pointerId) } catch {}
  }
  const onBgPointerDown = (e) => {
    drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: viewRef.current.x, oy: viewRef.current.y }
  }
  const onPointerMove = (e) => {
    const d = drag.current
    if (!d) return
    if (d.kind === 'node') {
      const p = toWorld(e.clientX, e.clientY)
      d.node.x = p.x + d.dx; d.node.y = p.y + d.dy; d.node.vx = 0; d.node.vy = 0
      rerender()
    } else if (d.kind === 'pan') {
      viewRef.current.x = d.ox + (e.clientX - d.sx)
      viewRef.current.y = d.oy + (e.clientY - d.sy)
      rerender()
    }
  }
  const onPointerUp = () => {
    if (drag.current?.kind === 'node' && drag.current.node) drag.current.node.fixed = false
    drag.current = null
  }
  const onWheel = (e) => {
    e.preventDefault()
    const v = viewRef.current
    const rect = wrapRef.current.getBoundingClientRect()
    const mx = e.clientX - rect.left, my = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
    const k = Math.min(3, Math.max(0.25, v.k * factor))
    v.x = mx - (mx - v.x) * (k / v.k)
    v.y = my - (my - v.y) * (k / v.k)
    v.k = k
    rerender()
  }

  const fitView = useCallback(() => {
    const ns = simRef.current.nodes
    if (!ns.length) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of ns) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y) }
    const pad = 60
    const k = Math.min(2, Math.max(0.3, Math.min((size.w - pad) / (maxX - minX || 1), (size.h - pad) / (maxY - minY || 1))))
    viewRef.current = { k, x: size.w / 2 - ((minX + maxX) / 2) * k, y: size.h / 2 - ((minY + maxY) / 2) * k }
    rerender()
  }, [size.w, size.h, rerender])

  const submitFocus = (val) => { const v = val.trim(); setFocus(v); if (onFocusChange) onFocusChange(v) }

  const { nodes, edges } = simRef.current
  const selId = selected?.id
  const adj = useMemo(() => {
    if (!selId) return null
    const nodeById = new Map((raw.nodes || []).map((n) => [n.id, n]))
    const set = new Set()
    const rels = []
    for (const e of raw.edges) {
      if (e.source === selId || e.target === selId) {
        const otherId = e.source === selId ? e.target : e.source
        const otherType = e.source === selId ? e.targetType : e.sourceType
        set.add(otherId)
        rels.push({ id: e.id, label: (en && e.labelEn) ? e.labelEn : (e.label || e.type), otherName: e.source === selId ? e.targetName : e.sourceName, otherCharacterId: nodeById.get(otherId)?.characterId, otherType, dir: e.source === selId ? 'out' : 'in', chrono: chronoKey(nodeById.get(otherId)), isChar: otherType === 'character' ? 0 : 1 })
      }
    }
    // 时间先后：人物在前（按年代序），其余节点在后
    rels.sort((a, b) => a.isChar - b.isChar || a.chrono - b.chrono || String(a.otherName || '').localeCompare(String(b.otherName || '')))
    return { set, rels }
  }, [selId, raw.edges, raw.nodes, en])

  const selCard = selected ? resolveCard(selected) : null
  const selectedPortraitId = graphPortraitId(selected)
  const v = viewRef.current
  const labelCut = nodes.length > 120 ? 4 : 2
  const nm = (node) => { if (!en) return node.chineseName || node.name; const cc = resolveCard(node); return (cc && cc.en) || node.englishName || node.nameEn || node.name }

  return (
    <div style={{ padding: '16px 16px 0', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <button onClick={onBack} aria-label={en ? 'Back' : '返回'} title={en ? 'Back' : '返回'} style={{
          background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: '#fff',
          width: 40, height: 40, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
        }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <h2 style={{ margin: 0, fontSize: 19, color: '#fff' }}>{en ? 'Relationship Graph' : '关系图谱'}</h2>
        <form onSubmit={(e) => { e.preventDefault(); submitFocus(focusInput) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, flex: 1, minWidth: 180 }}>
          <input value={focusInput} onChange={(e) => setFocusInput(e.target.value)} placeholder={en ? 'Focus on a person (e.g. David)' : '聚焦某人物（如 大卫）'}
            style={{ flex: 1, minWidth: 120, padding: '7px 11px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.08)', color: '#fff', fontSize: 13, outline: 'none' }}  aria-label={en ? 'Focus on a person (e.g. David)' : '聚焦某人物（如 大卫）'}/>
          <button type="submit" style={{ padding: '7px 12px', borderRadius: 8, border: 'none', background: '#007aff', color: '#fff', fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>{en ? 'Focus' : '聚焦'}</button>
          {focus && <button type="button" onClick={() => { setFocusInput(''); submitFocus('') }} style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'transparent', color: 'rgba(255,255,255,0.6)', fontSize: 13, cursor: 'pointer' }}>{en ? 'Clear' : '全部'}</button>}
          {focus && (
            <select value={depth} onChange={(e) => setDepth(Number(e.target.value))} title={en ? 'Expansion hops' : '展开层数'}
              style={{ padding: '7px 8px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(30,30,40,0.9)', color: '#fff', fontSize: 13, cursor: 'pointer' }}>
              <option value={1}>{en ? '1 hop' : '直接关系'}</option>
              <option value={2}>{en ? '2 hops' : '2层'}</option>
              <option value={3}>{en ? '3 hops' : '3层'}</option>
            </select>
          )}
        </form>
      </div>

      {/* Type filter + legend + controls */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {Object.keys(NODE_TYPE_LABEL).map((t) => (
          <button key={t} onClick={() => setTypeFilter(t)} style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: 16, cursor: 'pointer',
            fontSize: 12, border: '1px solid ' + (typeFilter === t ? 'rgba(0,122,255,0.6)' : 'rgba(255,255,255,0.12)'),
            background: typeFilter === t ? 'rgba(0,122,255,0.22)' : 'rgba(255,255,255,0.05)', color: '#fff',
          }}>
            {t !== 'all' && <span style={{ width: 9, height: 9, borderRadius: '50%', background: colorOf(t), display: 'inline-block' }} />}
            {en ? NODE_TYPE_LABEL[t].en : NODE_TYPE_LABEL[t].zh}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button onClick={fitView} style={{ padding: '5px 11px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.8)', fontSize: 12, cursor: 'pointer' }}>{en ? 'Fit' : '适应'}</button>
      </div>

      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.65)', marginBottom: 8 }}>
        {en ? 'Artistic reconstruction · Nonhistorical portraits · Pending human review' : '艺术重建 · 非历史肖像 · 待人工审核'}
      </div>
      {failedPortraits.size > 0 && <div role="status" aria-label={en ? 'Graph artistic portrait status' : '图谱艺术头像状态'} style={{ fontSize: 12, color: '#ffd60a', marginBottom: 8 }}>
        {en ? 'Some artistic portraits are unavailable. Graph data remains visible.' : '部分艺术头像加载失败，图谱数据仍可查看。'}
        <button onClick={() => { setFailedPortraits(new Set()); setPortraitRetryRevision(n => n + 1) }}>{en ? 'Retry portraits' : '重试头像'}</button>
      </div>}
      {/* Canvas */}
      <div ref={wrapRef} style={{ position: 'relative', flex: 1, minHeight: 420, borderRadius: 14, overflow: 'hidden', background: 'radial-gradient(circle at 50% 40%, rgba(40,40,60,0.45), rgba(10,10,18,0.6))', border: '1px solid rgba(255,255,255,0.08)', touchAction: 'none' }}>
        {loading && <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,0.6)', fontSize: 14 }}>{en ? 'Loading graph…' : '加载图谱中…'}</div>}
        {error && !loading && <div role="alert" style={{ position: 'absolute', inset: 0, zIndex: 1, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: 'center', color: '#ff6b6b', fontSize: 13, padding: 20, textAlign: 'center' }}>
          <span>{(en ? 'Failed to load: ' : '加载失败：') + error}</span>
          <button onClick={() => setRequestVersion(n => n + 1)}>{en ? 'Retry' : '重试'}</button>
        </div>}
        {!loading && !error && nodes.length === 0 && <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>{en ? 'No data' : '暂无数据'}</div>}
        {!loading && !error && nodes.length > 0 && edges.length === 0 && (
          <div style={{ position: 'absolute', top: 14, left: '50%', transform: 'translateX(-50%)', maxWidth: 470, pointerEvents: 'none', textAlign: 'center', background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 12, padding: '12px 16px', color: 'rgba(255,255,255,0.82)', fontSize: 13, lineHeight: 1.7 }}>
            {en
              ? 'The graph currently maps relationships between people. This node has no links yet — try focusing on a person (e.g. David, Paul, Moses).'
              : '关系图谱目前主要收录「人物」之间的关系；该节点暂无关系连线。试试聚焦某个人物（如 大卫、保罗、摩西）。'}
          </div>
        )}

        <svg width={size.w} height={size.h} style={{ display: 'block', cursor: drag.current?.kind === 'pan' ? 'grabbing' : 'grab' }}
          onPointerDown={onBgPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} onWheel={onWheel}>
          <g transform={`translate(${v.x},${v.y}) scale(${v.k})`}>
            {edges.map((e) => {
              const hot = selId && (e.source === selId || e.target === selId)
              return <line key={e.id} x1={e.s.x} y1={e.s.y} x2={e.t.x} y2={e.t.y}
                stroke={hot ? 'rgba(0,180,255,0.75)' : 'rgba(255,255,255,0.10)'} strokeWidth={hot ? 1.6 : 0.8} />
            })}
            {nodes.map((node) => {
              const portraitId = graphPortraitId(node)
              const portrait = getArtisticPortrait(portraitId)
              const isSel = node.id === selId
              const typeMiss = typeFilter !== 'all' && node.type !== typeFilter
              const dim = (selId && !isSel && !(adj && adj.set.has(node.id))) || typeMiss
              const showLabel = isSel || (adj && adj.set.has(node.id)) || (node.degree || 0) >= labelCut || node.type !== 'character'
              return (
                <g key={node.id} transform={`translate(${node.x},${node.y})`} style={{ cursor: 'pointer', opacity: dim ? 0.25 : 1 }}
                  onPointerDown={(ev) => onPointerDown(ev, node)}>
                  <circle r={node.r} fill={colorOf(node.type)} stroke={isSel ? '#fff' : 'rgba(0,0,0,0.35)'} strokeWidth={isSel ? 2 : 1} />
                  {portrait && !failedPortraits.has(portrait.url) && <image href={portrait.url} x={-node.r} y={-node.r} width={node.r * 2} height={node.r * 2}
                    preserveAspectRatio="xMidYMid slice" data-portrait-character-id={portraitId} data-review-state="PREVIEW_ONLY"
                    style={{ clipPath: 'circle(50%)', pointerEvents: 'none' }}
                    onError={() => setFailedPortraits(previous => new Set(previous).add(portrait.url))} />}
                  {showLabel && (
                    <text x={node.r + 3} y={4} fontSize={isSel ? 12 : 10} fill={isSel ? '#fff' : 'rgba(255,255,255,0.78)'}
                      style={{ pointerEvents: 'none', userSelect: 'none', paintOrder: 'stroke', stroke: 'rgba(0,0,0,0.55)', strokeWidth: 2.4 }}>{nm(node)}</text>
                  )}
                </g>
              )
            })}
          </g>
        </svg>

        {/* hint */}
        {!loading && !error && nodes.length > 0 && (
          <div style={{ position: 'absolute', left: 10, bottom: 8, fontSize: 11, color: 'rgba(255,255,255,0.4)', pointerEvents: 'none' }}>
            {en ? 'Drag to pan · scroll to zoom · tap a node' : '拖拽平移 · 滚轮缩放 · 点节点查看'} · {nodes.length} {en ? 'nodes' : '节点'} / {edges.length} {en ? 'links' : '关系'}
          </div>
        )}

        {/* selected node panel */}
        {selected && (
          <div style={{ position: 'absolute', top: 10, right: 10, width: 248, maxHeight: 'calc(100% - 20px)', overflow: 'auto',
            background: 'rgba(20,20,30,0.92)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 12, padding: '12px 14px', backdropFilter: 'blur(8px)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div>
                {selectedPortraitId && <CharacterPortrait key={`${selectedPortraitId}:${portraitRetryRevision}`} characterId={selectedPortraitId} name={nm(selected)} context="graph-selected" size={64} compact={false} />}
                {selCard && onOpenChar ? (
                  <div onClick={() => onOpenChar(selCard)} title={en ? 'Open mirror card' : '查看镜鉴卡片'}
                    style={{ fontSize: 16, fontWeight: 700, color: '#9ecbff', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }} {...a11yClickProps(() => onOpenChar(selCard))}>{nm(selected)}</div>
                ) : (
                  <div style={{ fontSize: 16, fontWeight: 700, color: '#fff' }}>{nm(selected)}</div>
                )}
                <div style={{ fontSize: 11, color: colorOf(selected.type), marginTop: 2 }}>
                  {(en ? NODE_TYPE_LABEL[selected.type]?.en : NODE_TYPE_LABEL[selected.type]?.zh) || selected.type}
                  {selected.importanceLevel ? ` · ${selected.importanceLevel}` : ''}
                </div>
              </div>
              <button onClick={() => setSelected(null)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}>×</button>
            </div>
            {selected.summary && <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)', marginTop: 8, lineHeight: 1.5 }}><AutoText>{String(selected.summary).slice(0, 160)}</AutoText></div>}
            {selCard && onOpenChar && (
              <button onClick={() => onOpenChar(selCard)} style={{ marginTop: 10, width: '100%', padding: '7px', borderRadius: 8, border: 'none', background: 'rgba(52,199,89,0.28)', color: '#7ee2a0', fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>{en ? 'Open mirror card →' : '查看镜鉴卡片 →'}</button>
            )}
            <button onClick={() => { setFocusInput(selected.name); submitFocus(selected.name) }} style={{ marginTop: 8, width: '100%', padding: '6px', borderRadius: 8, border: 'none', background: 'rgba(0,122,255,0.25)', color: '#9ecbff', fontSize: 12, cursor: 'pointer' }}>{en ? 'Focus this node' : '以此为中心展开'}</button>
            {adj && adj.rels.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginBottom: 5 }}>{en ? 'Relationships' : '关系'} ({adj.rels.length})</div>
                {adj.rels.slice(0, 40).map((r) => {
                  const rc = r.otherType === 'character' ? resolveCard({ name: r.otherName, characterId: r.otherCharacterId, type: 'character' }) : null
                  return (
                  <div key={r.id} style={{ fontSize: 12, color: 'rgba(255,255,255,0.78)', padding: '3px 0', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                    <span style={{ color: 'rgba(255,255,255,0.45)' }}>{r.dir === 'out' ? '→ ' : '← '}</span>
                    <span style={{ color: '#9ecbff' }}><AutoText>{r.label}</AutoText></span> · {(rc && onOpenChar)
                      ? <span onClick={() => onOpenChar(rc)} style={{ cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 }} {...a11yClickProps(() => onOpenChar(rc))}>{en && rc ? rc.en : r.otherName}</span>
                      : <AutoText>{r.otherName}</AutoText>}
                  </div>
                )})}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
