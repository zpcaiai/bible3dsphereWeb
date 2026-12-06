// Same-audio preparation, not phoneme generation or an asset approval mechanism.
export const PCM_RATE = 16000
export const MAX_SECONDS = 180
export const MAX_MODEL_BYTES = 32 * 1024 * 1024
export const VISEMES = ['PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou']

export function validatePcm(samples) {
  if (!(samples instanceof Float32Array) || !samples.length || samples.length > PCM_RATE * MAX_SECONDS) throw new Error('Invalid avatar audio length')
  for (const sample of samples) if (!Number.isFinite(sample) || Math.abs(sample) > 1.00001) throw new Error('Invalid avatar audio samples')
  return samples
}

export async function toMono16k(audioBuffer, signal) {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  const { duration, numberOfChannels, sampleRate, length } = audioBuffer || {}
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SECONDS || !Number.isInteger(numberOfChannels)
    || numberOfChannels < 1 || numberOfChannels > 8 || !Number.isFinite(sampleRate) || sampleRate < 8000
    || !Number.isInteger(length) || length < 1) throw new Error('Invalid decoded avatar audio')
  for (let channel = 0; channel < numberOfChannels; channel++) {
    const data = audioBuffer.getChannelData(channel)
    for (const sample of data) if (!Number.isFinite(sample)) throw new Error('Invalid decoded avatar audio samples')
  }
  const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext
  if (!Context) throw new Error('Avatar playback requires Web Audio')
  const context = new Context(1, Math.ceil(duration * PCM_RATE), PCM_RATE)
  const source = context.createBufferSource(); source.buffer = audioBuffer; source.connect(context.destination); source.start()
  try {
    const rendered = await context.startRendering()
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    // Copy owned memory: transferred chunks must never detach a shared decoder buffer.
    const output = new Float32Array(rendered.getChannelData(0))
    for (let i = 0; i < output.length; i++) output[i] = Math.max(-1, Math.min(1, output[i]))
    return validatePcm(output)
  } finally { source.disconnect() }
}

function glbVisemes(bytes) {
  const view = new DataView(bytes)
  if (bytes.byteLength < 28 || bytes.byteLength > MAX_MODEL_BYTES || view.getUint32(0, true) !== 0x46546c67
    || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength) throw new Error('Invalid GLB header')
  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== 0x4e4f534a || jsonLength > 2 * 1024 * 1024 || jsonLength % 4
    || 28 + jsonLength > bytes.byteLength) throw new Error('Invalid GLB JSON')
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, jsonLength)).trim())
  const binHeader = 20 + jsonLength
  const binLength = view.getUint32(binHeader, true), binStart = binHeader + 8
  if (view.getUint32(binHeader + 4, true) !== 0x004e4942 || binStart + binLength !== bytes.byteLength
    || doc.asset?.version !== '2.0' || doc.buffers?.length !== 1 || doc.buffers[0].uri
    || !Number.isInteger(doc.buffers[0].byteLength) || doc.buffers[0].byteLength > binLength
    || doc.images?.some((image) => image.uri)) throw new Error('GLB must embed its assets')
  const found = new Set()
  function hasDelta(index, count) {
    const accessor = doc.accessors?.[index], buffer = doc.bufferViews?.[accessor?.bufferView]
    if (!accessor || !buffer || accessor.componentType !== 5126 || accessor.type !== 'VEC3' || accessor.sparse
      || !Number.isInteger(accessor.count) || accessor.count < 1 || accessor.count > 1000000
      || (count !== undefined && accessor.count !== count) || buffer.buffer !== 0) return false
    const offset = (buffer.byteOffset || 0) + (accessor.byteOffset || 0), stride = buffer.byteStride || 12
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(stride) || stride < 12 || stride > 252
      || !Number.isInteger(buffer.byteLength) || buffer.byteLength < 12
      || offset + (accessor.count - 1) * stride + 12 > (buffer.byteOffset || 0) + buffer.byteLength
      || (buffer.byteOffset || 0) + buffer.byteLength > doc.buffers[0].byteLength) return false
    let nonzero = false
    for (let i = 0; i < accessor.count; i++) for (let j = 0; j < 3; j++) {
      const value = view.getFloat32(binStart + offset + i * stride + j * 4, true)
      if (!Number.isFinite(value)) return false
      if (Math.abs(value) > 1e-8) nonzero = true
    }
    return nonzero
  }
  const activeMeshes = new Set(), visited = new Set()
  function visit(index, depth = 0) {
    if (!Number.isInteger(index) || depth > 64 || visited.has(index)) return
    visited.add(index)
    const node = doc.nodes?.[index]; if (!node) return
    if (Number.isInteger(node.mesh)) activeMeshes.add(node.mesh)
    for (const child of node.children || []) visit(child, depth + 1)
  }
  for (const node of doc.scenes?.[doc.scene ?? 0]?.nodes || []) visit(node)
  for (const index of activeMeshes) {
    const mesh = doc.meshes?.[index]; if (!mesh) continue
    const names = mesh.extras?.targetNames
    if (!Array.isArray(names)) continue
    for (const primitive of mesh.primitives || []) for (let i = 0; i < names.length; i++) {
      const base = primitive.attributes?.POSITION
      if (!hasDelta(base)) continue
      if (typeof names[i] !== 'string') continue
      const name = names[i].replace(/^viseme[_:.]/i, '').toLowerCase()
      if (hasDelta(primitive.targets?.[i]?.POSITION, doc.accessors[base].count)) found.add(name)
    }
  }
  if (!VISEMES.every((name) => found.has(name.toLowerCase()))) throw new Error('GLB lacks required nonzero viseme geometry')
  return VISEMES
}

export async function verifyLipSyncGlb(bytes, asset) {
  if (!(bytes instanceof ArrayBuffer) || asset?.reviewState !== 'APPROVED' || asset.visemeBlendshapes !== true
    || !/^[a-f0-9]{64}$/.test(asset.modelSha256)) throw new Error('Avatar asset is not reviewed')
  // Geometry parsing is also bounded before allocating a digest operation.
  const visemes = glbVisemes(bytes)
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), (b) => b.toString(16).padStart(2, '0')).join('')
  if (hash !== asset.modelSha256) throw new Error('Avatar model digest mismatch')
  return { sha256: hash, visemes: [...visemes] }
}

function isGlobalIpv4(host) {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every((part) => /^\d+$/.test(part))) return false
  const [a, b, c, d] = parts.map(Number)
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 192 && b === 88 && c === 99) return false
  if (a === 192 && b === 168) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  return true
}

function isGlobalIpv6(literal) {
  const inner = literal.slice(1, -1)
  if (!inner || inner.includes('%')) return false
  const halves = inner.split('::')
  if (halves.length > 2) return false
  const parsePart = (part) => part ? part.split(':') : []
  const left = parsePart(halves[0]), right = halves.length === 2 ? parsePart(halves[1]) : []
  if (halves.length === 1 && left.length !== 8) return false
  if (halves.length === 2 && left.length + right.length >= 8) return false
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false
  const nums = groups.map((g) => parseInt(g, 16))
  if ((nums[0] & 0xe000) !== 0x2000) return false
  if (nums[0] === 0x2001 && (nums[1] === 0x0000 || nums[1] === 0x0db8 || (nums[1] === 0x0002 && nums[2] === 0x0000))) return false
  if (nums[0] === 0x2002) return false
  return true
}

export function isPublicHttpsAssetUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || value.includes('\\')) return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 32 || code === 127) return false
  }
  let url
  try { url = new URL(value) } catch { return false }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port !== '' && url.port !== '443') || url.hash) return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host.includes('%') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false
  if (host.startsWith('[') && host.endsWith(']')) return isGlobalIpv6(host)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isGlobalIpv4(host)
  const labels = host.split('.')
  if (labels.length < 2 || labels.some((label) => !label)) return false
  const last = labels[labels.length - 1]
  if (/^\d+$/.test(last) || last.startsWith('0x')) return false
  return true
}

export async function loadReviewedModel(asset, signal) {
  if (!isPublicHttpsAssetUrl(asset?.modelUrl)) throw new Error('Avatar requires a public HTTPS asset')
  const url = new URL(asset.modelUrl)
  const response = await fetch(url.href, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' })
  if (!response.ok || !response.body?.getReader) throw new Error('Avatar model unavailable')
  const reader = response.body.getReader(), chunks = []; let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break
      size += value.byteLength
      if (size > MAX_MODEL_BYTES) throw new Error('Avatar model exceeds size limit')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  const all = new Uint8Array(size); let offset = 0
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength }
  return verifyLipSyncGlb(all.buffer, asset)
}
