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

export async function loadReviewedModel(asset, signal) {
  const url = new URL(asset?.modelUrl)
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Avatar requires a public HTTPS asset')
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
