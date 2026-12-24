import { expect, it, vi } from 'vitest'
import {
  EXPRESSIVE_AVATAR_MANIFEST_PATH, MAX_EXPRESSIVE_MODEL_BYTES, REQUIRED_ARKIT, REQUIRED_VISEMES,
  missingMorphTargets, readBytesWithIdleTimeout, validateExpressiveAvatarManifest,
} from '../digital-human/ExpressiveAvatarManifest'

const good = () => ({
  schema: 'expressive-avatar/v1', id: 'linger-expressive', version: '1.0.0',
  modelUrl: '/assets/digital-human/linger/model.glb', modelBytes: 5_000_000, modelSha256: 'a'.repeat(64),
  licenseNote: 'Commissioned; rights file RF-2026-14', reviewState: 'APPROVED', productionApproved: true,
  review: { rightsReviewId: 'RIGHTS-2026-0142', theologyReviewId: 'THEO-2026-0031', accessibilityReviewId: 'A11Y-2026-0077' },
})
const opts = { origin: 'https://holiness.uk' }

it('accepts a fully reviewed manifest', () => {
  expect(validateExpressiveAvatarManifest(good(), opts)).toMatchObject({ ok: true, devOnly: false })
  expect(validateExpressiveAvatarManifest({ ...good(), modelUrl: 'https://cdn.holiness.uk/a.glb' }, opts).ok).toBe(true)
})

it('rejects anything not explicitly approved with all three human review ids', () => {
  for (const patch of [
    { reviewState: 'PREVIEW_ONLY' }, { reviewState: 'DEV_ONLY' }, { productionApproved: false }, { productionApproved: 'true' },
    { review: undefined }, { review: { ...good().review, rightsReviewId: '' } },
    { review: { ...good().review, theologyReviewId: 'TODO' } }, { review: { ...good().review, accessibilityReviewId: 'pending' } },
    { review: { ...good().review, rightsReviewId: 'abc' } }, { schema: 'expressive-avatar/v2' }, { id: 'X' },
    { modelSha256: 'A'.repeat(64) }, { modelSha256: 'a'.repeat(63) }, { modelBytes: 0 }, { modelBytes: MAX_EXPRESSIVE_MODEL_BYTES + 1 },
    { modelBytes: 1.5 }, { licenseNote: '' },
  ]) expect(validateExpressiveAvatarManifest({ ...good(), ...patch }, opts).ok, JSON.stringify(patch)).toBe(false)
  for (const bad of [null, undefined, [], 'x', 3]) expect(validateExpressiveAvatarManifest(bad, opts).ok).toBe(false)
})

it('rejects unsafe model locations', () => {
  for (const modelUrl of ['http://evil.test/a.glb', '//evil.test/a.glb', 'javascript:alert(1)', 'data:model/gltf-binary;base64,AA', 'file:///etc/passwd', '', 5]) {
    expect(validateExpressiveAvatarManifest({ ...good(), modelUrl }, opts).ok, String(modelUrl)).toBe(false)
  }
})

it('allows a DEV_ONLY manifest only when explicitly enabled and never as production approved', () => {
  const dev = { ...good(), reviewState: 'DEV_ONLY', productionApproved: false, review: undefined }
  expect(validateExpressiveAvatarManifest(dev, opts).ok).toBe(false)
  expect(validateExpressiveAvatarManifest(dev, { ...opts, allowDevOnly: true })).toMatchObject({ ok: true, devOnly: true })
  expect(validateExpressiveAvatarManifest({ ...dev, productionApproved: true }, { ...opts, allowDevOnly: true }).ok).toBe(false)
})

it('reports missing morph targets and uses a fixed committed manifest path', () => {
  expect(missingMorphTargets([...REQUIRED_VISEMES, ...REQUIRED_ARKIT, 'extra'])).toEqual([])
  expect(missingMorphTargets(REQUIRED_VISEMES)).toEqual(REQUIRED_ARKIT)
  expect(EXPRESSIVE_AVATAR_MANIFEST_PATH).toBe('/assets/digital-human/expressive/manifest.json')
})

function streamResponse(chunks, { stallAfter = Infinity } = {}) {
  let i = 0
  return {
    body: {
      getReader: () => ({
        read: () => {
          if (i >= stallAfter) return new Promise(() => {}) // never resolves: a stalled connection
          if (i >= chunks.length) return Promise.resolve({ done: true })
          return Promise.resolve({ done: false, value: chunks[i++] })
        },
        cancel: vi.fn(async () => {}),
      }),
    },
  }
}

it('streams model bytes with progress and rejects size mismatches', async () => {
  const progress = []
  const bytes = await readBytesWithIdleTimeout(streamResponse([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]), {
    expectedBytes: 5, onProgress: (r, e) => progress.push([r, e]),
  })
  expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5])
  expect(progress).toEqual([[2, 5], [5, 5]])
  await expect(readBytesWithIdleTimeout(streamResponse([new Uint8Array([1, 2])]), { expectedBytes: 5 })).rejects.toThrow('length mismatch')
  await expect(readBytesWithIdleTimeout(streamResponse([new Uint8Array(6)]), { expectedBytes: 5 })).rejects.toThrow('length mismatch')
  await expect(readBytesWithIdleTimeout(streamResponse([]), {})).rejects.toThrow('expectedBytes required')
})

it('bounds the download by stalls, not total time, and honours abort', async () => {
  await expect(readBytesWithIdleTimeout(streamResponse([new Uint8Array(2), new Uint8Array(2)], { stallAfter: 1 }), {
    expectedBytes: 4, idleMs: 30,
  })).rejects.toThrow('stalled')
  const controller = new AbortController()
  const pending = readBytesWithIdleTimeout(streamResponse([new Uint8Array(2)], { stallAfter: 1 }), {
    expectedBytes: 4, idleMs: 10_000, signal: controller.signal,
  })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
})

it('falls back to arrayBuffer when the body is not streamable', async () => {
  const bytes = await readBytesWithIdleTimeout({ arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer }, { expectedBytes: 3 })
  expect(Array.from(bytes)).toEqual([9, 8, 7])
})
