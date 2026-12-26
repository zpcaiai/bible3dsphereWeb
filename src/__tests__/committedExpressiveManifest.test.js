import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { validateExpressiveAvatarManifest } from '../features/spiritual-planet/digital-human/ExpressiveAvatarManifest'
import { inspectModel } from '../../scripts/make-expressive-manifest.mjs'

const MANIFEST = 'public/assets/digital-human/expressive/manifest.json'

// Rollback is deleting the manifest, so its absence is a valid state; when present it must be exact.
it('a committed expressive manifest is production-valid and matches the committed model byte for byte', () => {
  if (!existsSync(MANIFEST)) return expect(existsSync(MANIFEST)).toBe(false)
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  expect(validateExpressiveAvatarManifest(manifest, { allowDevOnly: false, origin: 'https://holiness.uk' })).toMatchObject({ ok: true, devOnly: false })
  expect(manifest.modelUrl.startsWith('/assets/digital-human/expressive/')).toBe(true)
  const model = readFileSync(`public${manifest.modelUrl}`)
  expect(model.length).toBe(manifest.modelBytes)
  expect(createHash('sha256').update(model).digest('hex')).toBe(manifest.modelSha256)
  const report = inspectModel(model)
  expect(report.missing).toEqual([])
  expect(report.forbiddenExtensions).toEqual([])
  expect(report.skins).toBeGreaterThan(0)
})
