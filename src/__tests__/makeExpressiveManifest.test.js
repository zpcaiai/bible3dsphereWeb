import { expect, it } from 'vitest'
import { buildManifest, inspectModel, readGlbJson } from '../../scripts/make-expressive-manifest.mjs'
import { REQUIRED_ARKIT, REQUIRED_VISEMES } from '../features/spiritual-planet/digital-human/ExpressiveAvatarManifest'

function glb(json) {
  const body = Buffer.from(JSON.stringify(json))
  const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(20 + padded.length, 8)
  header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16)
  return Buffer.concat([header, padded])
}
const goodJson = () => ({ asset: { version: '2.0' }, skins: [{}], meshes: [{ extras: { targetNames: [...REQUIRED_VISEMES, ...REQUIRED_ARKIT] } }] })
const input = (model, over = {}) => ({
  model, url: '/assets/digital-human/expressive/model.glb', id: 'linger-expressive', licenseNote: 'Commissioned, rights file RF-14',
  rights: 'RIGHTS-2026-0142', theology: 'THEO-2026-0031', a11y: 'A11Y-2026-0077', ...over,
})

it('builds a valid approved manifest from a conforming model, with real size and digest', () => {
  const model = glb(goodJson())
  const result = buildManifest(input(model))
  expect(result.ok).toBe(true)
  expect(result.manifest).toMatchObject({ schema: 'expressive-avatar/v1', modelBytes: model.length, reviewState: 'APPROVED', productionApproved: true })
  expect(result.manifest.modelSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(result.manifest.review).toEqual({ rightsReviewId: 'RIGHTS-2026-0142', theologyReviewId: 'THEO-2026-0031', accessibilityReviewId: 'A11Y-2026-0077' })
})

it('refuses missing or placeholder review ids', () => {
  const model = glb(goodJson())
  for (const over of [{ rights: '' }, { theology: 'TODO' }, { a11y: 'pending' }, { rights: undefined }]) {
    expect(buildManifest(input(model, over)).ok, JSON.stringify(over)).toBe(false)
  }
})

it('refuses models the stage cannot run', () => {
  const missing = goodJson(); missing.meshes[0].extras.targetNames = REQUIRED_VISEMES
  expect(buildManifest(input(glb(missing)))).toMatchObject({ ok: false })
  expect(buildManifest(input(glb(missing))).problems.join(' ')).toMatch(/lacks morph targets: .*jawOpen/)
  const draco = { ...goodJson(), extensionsRequired: ['KHR_draco_mesh_compression'] }
  expect(buildManifest(input(glb(draco))).problems.join(' ')).toMatch(/CSP/)
  const quantized = { ...goodJson(), extensionsRequired: ['KHR_mesh_quantization'] }
  expect(buildManifest(input(glb(quantized))).ok).toBe(false)
  const noSkin = goodJson(); delete noSkin.skins
  expect(buildManifest(input(glb(noSkin))).problems.join(' ')).toMatch(/skin/)
})

it('rejects files that are not well-formed GLB 2.0', () => {
  expect(() => readGlbJson(Buffer.from('hello world, definitely not glb'))).toThrow(/not a GLB/)
  const model = glb(goodJson())
  expect(() => readGlbJson(model.subarray(0, model.length - 4))).toThrow(/length header/)
  const wrongVersion = Buffer.from(model); wrongVersion.writeUInt32LE(1, 4)
  expect(() => readGlbJson(wrongVersion)).toThrow(/version/)
  expect(inspectModel(model).missing).toEqual([])
})
