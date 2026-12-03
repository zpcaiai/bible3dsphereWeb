import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { webcrypto, createHash } from 'node:crypto'
import { VISEMES, validatePcm, verifyLipSyncGlb, toMono16k } from '../digital-human/JdtLipSyncMedia'

// Geometry-format fixture only, not an approved production avatar or vendor proof.
export function geometryFixture({ zero = false, names = VISEMES } = {}) {
  const bin = new Float32Array((names.length + 1) * 9)
  bin.set([-.5, 0, 0, .5, 0, 0, 0, .5, 0])
  for (let i = 0; i < names.length; i++) bin[(i + 1) * 9] = zero ? 0 : (i + 1) / 100
  const json = { asset: { version: '2.0' }, buffers: [{ byteLength: bin.byteLength }], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    bufferViews: Array.from({ length: names.length + 1 }, (_, i) => ({ buffer: 0, byteOffset: i * 36, byteLength: 36 })),
    accessors: Array.from({ length: names.length + 1 }, (_, i) => ({ bufferView: i, componentType: 5126, type: 'VEC3', count: 3 })),
    meshes: [{ extras: { targetNames: names }, primitives: [{ attributes: { POSITION: 0 }, targets: names.map((_, i) => ({ POSITION: i + 1 })) }] }] }
  const encoded = new TextEncoder().encode(JSON.stringify(json)), length = Math.ceil(encoded.length / 4) * 4
  const bytes = new ArrayBuffer(28 + length + bin.byteLength), view = new DataView(bytes)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.byteLength, true)
  view.setUint32(12, length, true); view.setUint32(16, 0x4e4f534a, true)
  new Uint8Array(bytes, 20, length).fill(32); new Uint8Array(bytes, 20, encoded.length).set(encoded)
  view.setUint32(20 + length, bin.byteLength, true); view.setUint32(24 + length, 0x004e4942, true)
  new Uint8Array(bytes, 28 + length).set(new Uint8Array(bin.buffer))
  return bytes
}

const asset = (bytes) => ({ reviewState: 'APPROVED', visemeBlendshapes: true, modelSha256: createHash('sha256').update(new Uint8Array(bytes)).digest('hex') })

describe('Xiaodi same-audio media validation', () => {
  it('accepts real finite PCM and rejects invalid/oversized samples', () => {
    const pcm = new Float32Array([0, .25, -.25]); expect(validatePcm(pcm)).toBe(pcm)
    for (const value of [[], new Float32Array(), new Float32Array([NaN]), new Float32Array([2]), new Float32Array(16000 * 181)]) expect(() => validatePcm(value)).toThrow()
  })
  it('rejects a cancelled or invalid decode before native conversion', async () => {
    const controller = new AbortController(); controller.abort()
    await expect(toMono16k({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(toMono16k({ duration: Infinity })).rejects.toThrow()
  })
  it('checks actual GLB binary deltas, all required visemes and SHA', async () => {
    const before = globalThis.crypto; Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    try {
      const bytes = geometryFixture(); expect((await verifyLipSyncGlb(bytes, asset(bytes))).visemes).toEqual(VISEMES)
      await expect(verifyLipSyncGlb(bytes, { ...asset(bytes), modelSha256: '0'.repeat(64) })).rejects.toThrow(/digest/)
      await expect(verifyLipSyncGlb(bytes, { ...asset(bytes), reviewState: 'PREVIEW_ONLY' })).rejects.toThrow(/reviewed/)
      for (const bad of [geometryFixture({ zero: true }), geometryFixture({ names: ['jawOpen'] })]) await expect(verifyLipSyncGlb(bad, asset(bad))).rejects.toThrow(/geometry/)
      const original = readFileSync('public/assets/digital-human/xiaodi/avatar-v1.glb')
      const preview = new ArrayBuffer(original.byteLength); new Uint8Array(preview).set(original)
      await expect(verifyLipSyncGlb(preview, asset(preview))).rejects.toThrow(/geometry/)
    } finally { Object.defineProperty(globalThis, 'crypto', { value: before, configurable: true }) }
  })
})
