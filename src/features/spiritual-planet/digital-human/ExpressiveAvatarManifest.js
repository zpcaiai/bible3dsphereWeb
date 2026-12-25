// Contract for an optional, fully rigged (ARKit + Oculus) expressive avatar. The stage stays OFF
// unless a manifest is configured AND carries human review evidence. A manifest can never approve
// itself: the three review ids are checked for presence, not for truth, and must be verified by the
// release process that publishes the manifest.
export const EXPRESSIVE_AVATAR_SCHEMA = 'expressive-avatar/v1'
export const MAX_EXPRESSIVE_MODEL_BYTES = 40 * 1024 * 1024

const ID = /^[a-z0-9][a-z0-9._-]{2,63}$/
const SHA256 = /^[a-f0-9]{64}$/
const PLACEHOLDER = /^(todo|tbd|pending|none|n\/a|unknown|test|fake|placeholder)$/i
// Morph targets TalkingHead and HeadAudio drive; a model missing any of these cannot speak or emote.
// Canonical ARKit names (not the `_L/_R` variants). `viseme_sil` is never driven, so it is not required.
export const REQUIRED_VISEMES = Object.freeze(['viseme_aa', 'viseme_E', 'viseme_I', 'viseme_O', 'viseme_U', 'viseme_PP',
  'viseme_SS', 'viseme_TH', 'viseme_DD', 'viseme_FF', 'viseme_kk', 'viseme_nn', 'viseme_RR', 'viseme_CH'])
export const REQUIRED_ARKIT = Object.freeze(['jawOpen', 'mouthSmileLeft', 'mouthSmileRight', 'eyeBlinkLeft', 'eyeBlinkRight',
  'browInnerUp', 'browDownLeft', 'browDownRight', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft', 'eyeLookDownLeft'])

function reviewId(value) {
  return typeof value === 'string' && value.trim().length >= 4 && value.length <= 128 && !PLACEHOLDER.test(value.trim())
}

function safeUrl(value, { origin }) {
  if (typeof value !== 'string' || value.length > 2048) return false
  if (value.startsWith('/') && !value.startsWith('//')) return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || (origin && url.origin === origin)
  } catch { return false }
}

/**
 * @returns {{ ok: true, manifest: object } | { ok: false, errors: string[] }}
 */
export function validateExpressiveAvatarManifest(manifest, { allowDevOnly = false, origin = globalThis.location?.origin } = {}) {
  const errors = []
  const m = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null
  if (!m) return { ok: false, errors: ['manifest must be an object'] }
  if (m.schema !== EXPRESSIVE_AVATAR_SCHEMA) errors.push('unsupported schema')
  if (typeof m.id !== 'string' || !ID.test(m.id)) errors.push('invalid id')
  if (typeof m.version !== 'string' || !m.version.trim() || m.version.length > 40) errors.push('invalid version')
  if (!safeUrl(m.modelUrl, { origin })) errors.push('modelUrl must be https or same-origin')
  if (!Number.isInteger(m.modelBytes) || m.modelBytes < 1 || m.modelBytes > MAX_EXPRESSIVE_MODEL_BYTES) errors.push('modelBytes out of range')
  if (typeof m.modelSha256 !== 'string' || !SHA256.test(m.modelSha256)) errors.push('modelSha256 must be 64 lowercase hex')
  const hasAnyMobileField = m.mobileModelUrl !== undefined || m.mobileModelBytes !== undefined || m.mobileModelSha256 !== undefined
  if (hasAnyMobileField) {
    if (!safeUrl(m.mobileModelUrl, { origin })) errors.push('mobileModelUrl must be https or same-origin')
    if (!Number.isInteger(m.mobileModelBytes) || m.mobileModelBytes < 1 || m.mobileModelBytes > MAX_EXPRESSIVE_MODEL_BYTES) {
      errors.push('mobileModelBytes out of range')
    }
    if (typeof m.mobileModelSha256 !== 'string' || !SHA256.test(m.mobileModelSha256)) {
      errors.push('mobileModelSha256 must be 64 lowercase hex')
    }
  }
  if (typeof m.licenseNote !== 'string' || m.licenseNote.trim().length < 8) errors.push('licenseNote required')
  const dev = allowDevOnly && m.reviewState === 'DEV_ONLY'
  if (!dev) {
    if (m.reviewState !== 'APPROVED') errors.push('reviewState must be APPROVED')
    if (m.productionApproved !== true) errors.push('productionApproved must be true')
    const review = m.review && typeof m.review === 'object' ? m.review : {}
    for (const key of ['rightsReviewId', 'theologyReviewId', 'accessibilityReviewId']) {
      if (!reviewId(review[key])) errors.push(`${key} required`)
    }
  } else if (m.productionApproved === true) {
    errors.push('a DEV_ONLY manifest cannot be production approved')
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest: m, devOnly: dev }
}

/** Morph targets the loaded model is missing; empty means usable. */
export function missingMorphTargets(names) {
  const have = new Set(names)
  return [...REQUIRED_VISEMES, ...REQUIRED_ARKIT].filter((name) => !have.has(name))
}

const CONSTRAINED_EFFECTIVE_TYPES = new Set(['slow-2g', '2g'])
const MOBILE_PREFER_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g'])

/**
 * Selects which reviewed GLB asset to download for the current device and network conditions.
 * - When the manifest provides an optional `mobileModelUrl`, mobile viewports and constrained
 *   connections (`saveData` or `slow-2g`/`2g`/`3g`) download the lightweight mobile variant.
 * - When no `mobileModelUrl` is configured and the browser signals `saveData === true` or a `2g`
 *   link, returns `null` so the stage skips downloading the ~18 MB full rig and keeps the `< 200 KB`
 *   standard portrait stage active.
 */
export function selectExpressiveModelVariant(
  manifest,
  { isMobileViewport = false, saveData = false, effectiveType = '' } = {},
) {
  if (!manifest || typeof manifest !== 'object') return null
  const normalizedType = String(effectiveType || '').trim().toLowerCase()
  const hasMobileVariant = typeof manifest.mobileModelUrl === 'string'
    && Number.isInteger(manifest.mobileModelBytes)
    && typeof manifest.mobileModelSha256 === 'string'
  if (hasMobileVariant && (isMobileViewport || saveData || MOBILE_PREFER_EFFECTIVE_TYPES.has(normalizedType))) {
    return {
      url: manifest.mobileModelUrl,
      bytes: manifest.mobileModelBytes,
      sha256: manifest.mobileModelSha256,
      tier: 'mobile',
    }
  }
  if (saveData === true || CONSTRAINED_EFFECTIVE_TYPES.has(normalizedType)) {
    return null
  }
  return {
    url: manifest.modelUrl,
    bytes: manifest.modelBytes,
    sha256: manifest.modelSha256,
    tier: 'default',
  }
}

/**
 * The stage is off until a reviewed manifest is committed at this path. Enabling it is therefore a
 * reviewable pull request (manifest + model), not an environment toggle.
 */
export const EXPRESSIVE_AVATAR_MANIFEST_PATH = '/assets/digital-human/expressive/manifest.json'

export const MODEL_DOWNLOAD_IDLE_TIMEOUT_MS = 20000

/**
 * Read a fetch Response body to a Uint8Array, aborting only when no bytes arrive for `idleMs`.
 * A 17 MB model on a slow phone connection can legitimately take longer than any fixed total
 * budget, so the download is bounded by stalls, not by wall-clock time. `onProgress(received,
 * expected)` reports progress. Rejects on a size mismatch with `expectedBytes`, on overflow past it,
 * on abort, or on a stall. Falls back to arrayBuffer() when the body is not streamable.
 */
export async function readBytesWithIdleTimeout(response, { expectedBytes, idleMs = MODEL_DOWNLOAD_IDLE_TIMEOUT_MS, signal, onProgress } = {}) {
  if (!Number.isInteger(expectedBytes) || expectedBytes <= 0) throw new Error('expectedBytes required')
  const reader = response?.body?.getReader?.()
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer())
    if (whole.byteLength !== expectedBytes) throw new Error('Asset length mismatch')
    onProgress?.(whole.byteLength, expectedBytes)
    return whole
  }
  const out = new Uint8Array(expectedBytes)
  let received = 0
  let idleTimer = null
  let rejectStall = null
  const stall = new Promise((_, reject) => { rejectStall = reject })
  const arm = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => rejectStall(new Error('Asset download stalled')), idleMs)
  }
  const onAbort = () => rejectStall(new DOMException('Cancelled', 'AbortError'))
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  signal?.addEventListener('abort', onAbort, { once: true })
  arm()
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stall])
      if (done) break
      if (received + value.byteLength > expectedBytes) throw new Error('Asset length mismatch')
      out.set(value, received)
      received += value.byteLength
      onProgress?.(received, expectedBytes)
      arm()
    }
  } catch (error) {
    try { await reader.cancel() } catch { /* stream already closed */ }
    throw error
  } finally {
    clearTimeout(idleTimer)
    signal?.removeEventListener('abort', onAbort)
  }
  if (received !== expectedBytes) throw new Error('Asset length mismatch')
  return out
}
