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

/**
 * The stage is off until a reviewed manifest is committed at this path. Enabling it is therefore a
 * reviewable pull request (manifest + model), not an environment toggle.
 */
export const EXPRESSIVE_AVATAR_MANIFEST_PATH = '/assets/digital-human/expressive/manifest.json'
