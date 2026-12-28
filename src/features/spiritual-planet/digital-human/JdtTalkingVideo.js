// Fail-closed frontend client and bounded LRU cache for turn-based photo lip-sync video.
// Expects an authenticated backend endpoint that invokes a Chinese-capable audio-driven
// video generator (e.g. MuseTalk/Ditto/EchoMimic on GPU or a managed provider API).
// No provider keys or secrets belong in browser source.

export const DEFAULT_TALKING_VIDEO_ENDPOINT = '/api/v1/digital-human/talking-video'
export const DEFAULT_TALKING_VIDEO_TIMEOUT_MS = 15000
const ALLOWED_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime'])
const MAX_DURATION_SEC = 180

/** Allows same-origin relative paths, https URLs, or blob URLs without embedded credentials. */
export function isValidVideoUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw || raw.length > 4096) return false
  if (raw.startsWith('/')) return !raw.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(raw)
  if (raw.startsWith('blob:')) {
    try {
      const parsed = new URL(raw)
      return parsed.protocol === 'blob:'
    } catch {
      return false
    }
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return true
  } catch {
    return false
  }
}

/** Strict validation of backend talking-video response payloads. */
export function validateTalkingVideoResponse(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'INVALID', error: 'Response must be an object' }
  }
  if (!isValidVideoUrl(payload.videoUrl)) {
    return { ok: false, reason: 'INVALID', error: 'Invalid videoUrl' }
  }
  const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.toLowerCase().trim() : 'video/mp4'
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return { ok: false, reason: 'INVALID', error: 'Unsupported video mimeType' }
  }
  const durationSec = payload.durationSec == null ? null : Number(payload.durationSec)
  if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_DURATION_SEC)) {
    return { ok: false, reason: 'INVALID', error: 'Invalid durationSec' }
  }
  const sha256 = typeof payload.sha256 === 'string' && /^[a-f0-9]{64}$/.test(payload.sha256)
    ? payload.sha256
    : null
  const provider = typeof payload.provider === 'string' && payload.provider.trim()
    ? payload.provider.trim().slice(0, 64)
    : null
  return {
    ok: true,
    videoUrl: payload.videoUrl.trim(),
    mimeType,
    durationSec,
    sha256,
    provider,
    cacheHit: payload.cacheHit === true,
  }
}

function fnv1aHex(input) {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Deterministic, bounded cache key that avoids storing raw reply text directly.
 * Scoped by ownerId and portraitSha256 so different users/portraits never collide.
 */
export function talkingVideoCacheKey({ text = '', voiceId = '', lang = 'zh', portraitUrl = '', portraitSha256 = '', ownerId = '' } = {}) {
  const normalized = [
    String(ownerId || '').trim(),
    String(portraitSha256 || '').trim().toLowerCase(),
    String(lang || 'zh').trim().toLowerCase(),
    String(voiceId || '').trim(),
    String(portraitUrl || '').trim(),
    String(text || '').trim().replace(/\s+/g, ' '),
  ].join('\u001f')
  return `tv:${normalized.length}:${fnv1aHex(normalized)}:${fnv1aHex(normalized.split('').reverse().join(''))}`
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/
const PRIVATE_CLIP = /^\/api\/v1\/digital-human\/talking-video\/clips(?:\?clip=|\/)[a-f0-9]{32}\.mp4$/
const MAX_CLIP_BYTES = 4 * 1024 * 1024
export const TALKING_VIDEO_CONSENT = 'audio-portrait-v1'
// The grant is unique to an opt-in, account and portrait. Its revision is never persisted.
const mediaRevisions = new WeakMap()

function isGatewayEndpoint(endpoint) {
  if (!isValidVideoUrl(endpoint)) return false
  const url = new URL(endpoint, globalThis.location.origin)
  return url.origin === globalThis.location.origin &&
    url.pathname.replace(/\/+$/, '') === DEFAULT_TALKING_VIDEO_ENDPOINT && !url.search && !url.hash
}

async function digestBlob(blob) {
  if (!globalThis.crypto?.subtle?.digest) return ''
  const bytes = typeof blob.arrayBuffer === 'function'
    ? await blob.arrayBuffer()
    : await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(blob)
    })
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function audioCacheKey(audio, scope) {
  if (!globalThis.crypto?.subtle?.digest) return null
  // Frame metadata separately so no part of the waveform can be interpreted as scope.
  const hash = await digestBlob(new Blob([JSON.stringify(scope), '\u0000', audio]))
  return hash ? `tv:audio-v2:${hash}` : null
}

/** Load a same-origin portrait image blob and compute its SHA-256 hex digest once. */
export async function loadPortraitAsset(portraitUrl, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!isValidVideoUrl(portraitUrl) || !portraitUrl.startsWith('/') || typeof fetchImpl !== 'function') return null
  if (signal?.aborted) return null
  const response = await fetchImpl(portraitUrl, { signal, cache: 'force-cache', redirect: 'error' })
  if (!response?.ok || typeof response.blob !== 'function') return null
  const blob = await response.blob()
  if (!blob || !blob.size) return null
  const sha256 = await digestBlob(blob)
  return { blob, sha256 }
}

export const DEFAULT_TALKING_VIDEO_STORAGE_KEY = 'sp:linger:talking-video:v1'
export const DEFAULT_TALKING_VIDEO_TTL_MS = 45 * 60 * 1000

/**
 * Bounded LRU cache for generated talking videos. Revokes evicted/cleared blob URLs.
 * When `storage` (e.g. `sessionStorage`) is supplied, persists non-blob validated entries across
 * page reloads and route switches with a bounded TTL (`ttlMs`), storing only opaque `tv:...` keys.
 */
export function createTalkingVideoCache({
  maxEntries = 24,
  storage = null,
  storageKey = DEFAULT_TALKING_VIDEO_STORAGE_KEY,
  ttlMs = DEFAULT_TALKING_VIDEO_TTL_MS,
  now = () => Date.now(),
  revokeObjectUrl = (u) => globalThis.URL?.revokeObjectURL?.(u),
} = {}) {
  const limit = Math.max(1, Math.floor(maxEntries))
  const maxAgeMs = Math.max(1000, Number(ttlMs) || DEFAULT_TALKING_VIDEO_TTL_MS)
  const entries = new Map() // key -> { entry, savedAt }

  const revokeIfBlob = (entry) => {
    if (entry?.videoUrl?.startsWith('blob:')) {
      try { revokeObjectUrl(entry.videoUrl) } catch { /* ignore */ }
    }
  }

  const isPersistable = (entry) => Boolean(entry?.videoUrl && !entry.videoUrl.startsWith('blob:'))

  const persist = () => {
    if (!storage || typeof storage.setItem !== 'function') return
    const currentNow = now()
    const rows = []
    for (const [key, record] of entries.entries()) {
      if (!isPersistable(record.entry)) continue
      if (currentNow - record.savedAt >= maxAgeMs) continue
      rows.push([key, record.savedAt, record.entry])
    }
    try {
      if (rows.length === 0) {
        storage.removeItem?.(storageKey)
      } else {
        storage.setItem(storageKey, JSON.stringify(rows))
      }
    } catch {
      /* quota or private-mode storage error */
    }
  }

  if (storage && typeof storage.getItem === 'function') {
    try {
      const raw = storage.getItem(storageKey)
      if (raw) {
        const parsed = JSON.parse(raw)
        const currentNow = now()
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!Array.isArray(item) || item.length !== 3) continue
            const [key, savedAt, payload] = item
            if (typeof key !== 'string' || !key.startsWith('tv:')) continue
            if (!Number.isFinite(savedAt) || currentNow - savedAt >= maxAgeMs) continue
            if (payload?.videoUrl?.startsWith?.('blob:')) continue
            const validated = validateTalkingVideoResponse(payload)
            if (!validated.ok) continue
            entries.set(key, { entry: validated, savedAt })
          }
          while (entries.size > limit) {
            const oldestKey = entries.keys().next().value
            entries.delete(oldestKey)
          }
        }
      }
    } catch {
      /* ignore corrupt storage payload */
    }
  }

  return {
    get(key) {
      if (!entries.has(key)) return null
      const record = entries.get(key)
      if (now() - record.savedAt >= maxAgeMs) {
        entries.delete(key)
        revokeIfBlob(record.entry)
        persist()
        return null
      }
      entries.delete(key)
      entries.set(key, record)
      persist()
      return record.entry
    },
    set(key, entry) {
      if (!key || !entry || !isValidVideoUrl(entry.videoUrl)) return false
      if (entries.has(key)) {
        const previous = entries.get(key)
        entries.delete(key)
        if (previous.entry.videoUrl !== entry.videoUrl) revokeIfBlob(previous.entry)
      }
      entries.set(key, { entry, savedAt: now() })
      while (entries.size > limit) {
        const oldestKey = entries.keys().next().value
        const oldest = entries.get(oldestKey)
        entries.delete(oldestKey)
        revokeIfBlob(oldest.entry)
      }
      persist()
      return true
    },
    delete(key) {
      if (!entries.has(key)) return false
      const record = entries.get(key)
      entries.delete(key)
      revokeIfBlob(record.entry)
      persist()
      return true
    },
    revokeBlobs() {
      for (const [key, record] of [...entries.entries()]) {
        if (record.entry?.videoUrl?.startsWith('blob:')) {
          entries.delete(key)
          revokeIfBlob(record.entry)
        }
      }
    },
    clear() {
      for (const record of entries.values()) revokeIfBlob(record.entry)
      entries.clear()
      try { storage?.removeItem?.(storageKey) } catch { /* ignore */ }
    },
    get size() {
      return entries.size
    },
  }
}

/**
 * HTMLMediaElement-compatible playback clock for audio sources without an <audio> element
 * (e.g. Web Audio BufferSource in JdtVoiceSession or browser SpeechSynthesisUtterance).
 */
export function createSyntheticMediaClock({ getTimeSec = null } = {}) {
  const listeners = new Map()
  let startedAtMs = null
  let accumulatedSec = 0
  let paused = true
  let ended = false

  const emit = (type) => {
    for (const fn of [...(listeners.get(type) || [])]) {
      try { fn() } catch { /* listener error must not break playback */ }
    }
  }

  return {
    get currentTime() {
      if (typeof getTimeSec === 'function') {
        const t = Number(getTimeSec())
        return Number.isFinite(t) && t >= 0 ? t : 0
      }
      if (paused || startedAtMs === null) return accumulatedSec
      return accumulatedSec + Math.max(0, (performance.now() - startedAtMs) / 1000)
    },
    get paused() {
      return paused
    },
    get ended() {
      return ended
    },
    addEventListener(type, fn) {
      if (typeof fn !== 'function') return
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    notifyPlay() {
      if (ended) return
      if (paused) {
        startedAtMs = performance.now()
        paused = false
      }
      emit('play')
    },
    notifyPause() {
      if (ended || paused) return
      if (startedAtMs !== null) {
        accumulatedSec += Math.max(0, (performance.now() - startedAtMs) / 1000)
        startedAtMs = null
      }
      paused = true
      emit('pause')
    },
    notifyEnded() {
      if (ended) return
      if (!paused && startedAtMs !== null) {
        accumulatedSec += Math.max(0, (performance.now() - startedAtMs) / 1000)
        startedAtMs = null
      }
      paused = true
      ended = true
      emit('ended')
    },
  }
}

async function toFormDataBlob(candidate, fallbackType = 'application/octet-stream') {
  if (!candidate) return null
  if (typeof Blob === 'function' && candidate instanceof Blob) return candidate
  if (typeof Blob === 'function' && typeof candidate.arrayBuffer === 'function') {
    const bytes = await candidate.arrayBuffer()
    return new Blob([bytes], { type: candidate.type || fallbackType })
  }
  return candidate
}

function failedResponse(status) {
  if ([404, 501, 503].includes(status)) return { ok: false, reason: 'UNAVAILABLE', status }
  if ([401, 403].includes(status)) return { ok: false, reason: 'SIGN_IN_REQUIRED', status }
  if (status === 409) return { ok: false, reason: 'EXPIRED', status }
  if (status === 429) return { ok: false, reason: 'QUOTA', status }
  return { ok: false, reason: 'ERROR', status }
}

async function playableClip(entry, headers, signal, fetchImpl) {
  if (headers['X-Linger-Video-Consent'] !== TALKING_VIDEO_CONSENT) return entry
  if (!PRIVATE_CLIP.test(entry.videoUrl)) return { ok: false, reason: 'INVALID' }
  // Both login methods wait for the actual bytes before a short reading can begin.
  const response = await fetchImpl(entry.videoUrl, {
    method: 'GET',
    headers: headers.Authorization ? { Authorization: headers.Authorization } : {},
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) return failedResponse(response.status)
  const blob = await response.blob()
  if (!blob.size || blob.size > MAX_CLIP_BYTES || blob.type !== entry.mimeType ||
      (entry.sha256 && await digestBlob(blob) !== entry.sha256)) {
    return { ok: false, reason: 'INVALID' }
  }
  signal.throwIfAborted()
  return { ...entry, videoUrl: URL.createObjectURL(blob), revoke: true }
}

async function openMediaRevision(grant, endpoint, headers, signal, fetchImpl) {
  const previous = mediaRevisions.get(grant)
  if (previous && !previous.ok) return previous
  // Only an explicit opt-in may open a generation. Re-use is a bodyless,
  // read-only check so a page left open after deletion sends neither file.
  const requestHeaders = { ...headers }
  if (previous) requestHeaders['X-Linger-Media-Revision'] = previous.revision
  const response = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/avatars/me`, {
    method: previous ? 'GET' : 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: requestHeaders, signal,
  })
  if (!response.ok) {
    const failure = failedResponse(response.status)
    if (previous && response.status === 409) mediaRevisions.set(grant, failure)
    return failure
  }
  const data = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (typeof data?.revision !== 'string' || !/^[a-f0-9]{32}$/.test(data.revision) ||
      (previous && data.current !== true)) {
    return { ok: false, reason: 'INVALID' }
  }
  if (previous) {
    if (previous.revision !== data.revision) mediaRevisions.set(grant, failedResponse(409))
    // A concurrent turn may have expired this grant while the check was in flight.
    return mediaRevisions.get(grant)
  }
  const result = { ok: true, revision: data.revision }
  mediaRevisions.set(grant, result)
  return result
}

/** Bind consent before a turn can read a cached clip or upload any media. */
export async function prepareTalkingVideoGrant({ mediaGrant, headers, signal }) {
  if (!mediaGrant || typeof mediaGrant !== 'object' || !signal ||
      headers?.['X-Linger-Video-Consent'] !== TALKING_VIDEO_CONSENT) {
    return { ok: false, reason: 'INVALID' }
  }
  if (signal.aborted) return { ok: false, reason: 'ABORTED' }
  let release
  const cancelled = new Promise((resolve) => {
    release = () => resolve({ ok: false, reason: 'ABORTED' })
    signal.addEventListener('abort', release, { once: true })
  })
  try {
    const result = await Promise.race([
      openMediaRevision(mediaGrant, DEFAULT_TALKING_VIDEO_ENDPOINT, headers, signal, globalThis.fetch),
      cancelled,
    ])
    return result.ok ? { ok: true } : result
  } catch {
    return { ok: false, reason: signal.aborted ? 'ABORTED' : 'UNAVAILABLE' }
  } finally {
    signal.removeEventListener('abort', release)
  }
}

/**
 * Request a turn-based talking video from the backend endpoint.
 * Fails closed to { ok: false, reason } so callers always fall back cleanly to the portrait or 3D preview.
 * The owner is derived server-side from the session; `cacheScope` only partitions the local cache and is
 * never sent. `headers` carries the session's Authorization header when bearer auth is in use.
 */
export async function requestTalkingVideo({
  audioBlob = null,
  portraitBlob = null,
  portraitSha256 = '',
  cacheScope = '',
  mediaGrant = {},
  headers: authHeaders = {},
  text = '',
  lang = 'zh',
  portraitUrl = '',
  voiceId = '',
  signal,
  timeoutMs = DEFAULT_TALKING_VIDEO_TIMEOUT_MS,
  endpoint = DEFAULT_TALKING_VIDEO_ENDPOINT,
  cache = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (signal?.aborted) return { ok: false, reason: 'ABORTED' }
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'UNAVAILABLE' }
  if (!isGatewayEndpoint(endpoint)) return { ok: false, reason: 'INVALID' }
  const privateMedia = authHeaders['X-Linger-Video-Consent'] === TALKING_VIDEO_CONSENT
  if (privateMedia && (!audioBlob?.size || !mediaGrant || typeof mediaGrant !== 'object')) {
    return { ok: false, reason: 'INVALID' }
  }
  if (privateMedia && mediaRevisions.get(mediaGrant)?.reason === 'EXPIRED') return failedResponse(409)

  const scope = String(cacheScope || '').trim()
  const rawSha = String(portraitSha256 || '').trim().toLowerCase()
  const safePortraitSha = SHA256_HEX_RE.test(rawSha) ? rawSha : ''

  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const normalizedAudio = await toFormDataBlob(audioBlob, 'audio/wav')
    const key = audioBlob
      ? (cache ? await audioCacheKey(normalizedAudio, [scope, safePortraitSha, portraitUrl, voiceId, lang, endpoint]) : null)
      : talkingVideoCacheKey({ text, voiceId, lang, portraitUrl, portraitSha256: safePortraitSha, ownerId: scope })
    controller.signal.throwIfAborted()
    const cached = key && cache?.get(key)
    if (cached) {
      const clip = await playableClip(cached, authHeaders, controller.signal, fetchImpl)
      if (controller.signal.aborted && clip.revoke) URL.revokeObjectURL(clip.videoUrl)
      controller.signal.throwIfAborted()
      if (!clip.ok) {
        cache.delete(key)
        return clip
      }
      return { ...clip, cacheHit: true, cacheKey: key }
    }
    let body
    let headers = { ...authHeaders }
    const normalizedPortrait = audioBlob && portraitBlob ? await toFormDataBlob(portraitBlob, 'image/webp') : null
    controller.signal.throwIfAborted()
    if (privateMedia) {
      const generation = await openMediaRevision(mediaGrant, endpoint, authHeaders, controller.signal, fetchImpl)
      controller.signal.throwIfAborted()
      if (!generation.ok) return generation
      headers['X-Linger-Media-Revision'] = generation.revision
    }
    if (audioBlob) {
      const form = new FormData()
      form.append('audio', normalizedAudio, 'reply.wav')
      form.append('lang', String(lang || 'zh'))
      if (safePortraitSha) form.append('portraitSha256', safePortraitSha)
      if (normalizedPortrait) form.append('portrait', normalizedPortrait, 'portrait.webp')
      body = form
    } else {
      headers = { ...headers, 'Content-Type': 'application/json' }
      body = JSON.stringify({
        text,
        lang,
        portraitUrl,
        voiceId,
        ...(safePortraitSha ? { portraitSha256: safePortraitSha } : {}),
      })
    }

    controller.signal.throwIfAborted()
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers,
      body,
      signal: controller.signal,
    })

    controller.signal.throwIfAborted()
    if (privateMedia && response.status === 409) mediaRevisions.set(mediaGrant, failedResponse(409))
    if (!response.ok) return failedResponse(response.status)

    const data = await response.json().catch(() => null)
    controller.signal.throwIfAborted()
    const validated = validateTalkingVideoResponse(data)
    if (!validated.ok) return validated
    const clip = await playableClip(validated, authHeaders, controller.signal, fetchImpl)
    if (!clip.ok) return clip
    if (controller.signal.aborted && clip.revoke) URL.revokeObjectURL(clip.videoUrl)
    controller.signal.throwIfAborted()
    if (key) cache?.set(key, validated)
    return { ...clip, cacheKey: key }
  } catch (error) {
    if (timedOut) return { ok: false, reason: 'TIMEOUT' }
    if (signal?.aborted || error?.name === 'AbortError') return { ok: false, reason: 'ABORTED' }
    return { ok: false, reason: 'ERROR' }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

export const MIN_TALKING_VIDEO_TIMEOUT_MS = 15000
export const MAX_TALKING_VIDEO_TIMEOUT_MS = 90000
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/g

/** Rough spoken duration: ~4.5 CJK characters or ~2.5 Latin words per second. */
export function estimateSpeechSeconds(text = '') {
  const value = String(text || '')
  const cjk = (value.match(CJK_CHAR_RE) || []).length
  const words = value.replace(CJK_CHAR_RE, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
  return cjk / 4.5 + words / 2.5
}

/**
 * Generation time grows with the reply length, so a fixed 15 s cut-off silently dropped video for long
 * replies. Allow a fixed start-up budget plus ~3x the spoken duration, bounded to 15-90 s.
 */
export function talkingVideoTimeoutMs(text = '') {
  const seconds = estimateSpeechSeconds(text)
  const budget = 15000 + Math.round(seconds * 3000)
  return Math.min(MAX_TALKING_VIDEO_TIMEOUT_MS, Math.max(MIN_TALKING_VIDEO_TIMEOUT_MS, budget))
}

/**
 * Delete the signed-in user's cached portrait bundle on the GPU worker. The server deletes only the
 * caller's own data (owner derived from the session); there is no owner id in the request.
 */
export async function deleteMyTalkingVideoData({
  endpoint = DEFAULT_TALKING_VIDEO_ENDPOINT,
  headers = {},
  signal,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function' || !isGatewayEndpoint(endpoint)) return { ok: false, reason: 'UNAVAILABLE' }
  try {
    const response = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/avatars/me`, {
      method: 'DELETE',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { ...headers },
      signal,
    })
    if (response.ok) {
      const receipt = await response.json()
      if (signal?.aborted) return { ok: false, reason: 'ABORTED' }
      if (receipt?.ok !== true || typeof receipt.deleted !== 'boolean') return { ok: false, reason: 'INVALID' }
      return receipt.deleted ? { ok: true } : { ok: true, empty: true }
    }
    if (response.status === 404 || response.status === 501 || response.status === 503) return { ok: false, reason: 'UNAVAILABLE' }
    if (response.status === 401 || response.status === 403) return { ok: false, reason: 'SIGN_IN_REQUIRED' }
    return { ok: false, reason: 'ERROR', status: response.status }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') return { ok: false, reason: 'ABORTED' }
    return { ok: false, reason: 'ERROR' }
  }
}
