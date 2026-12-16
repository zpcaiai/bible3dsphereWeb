#!/usr/bin/env node
// Builds `expressive-avatar/v1` manifest JSON from a GLB and the human review ids, using the same
// validator the browser uses. It cannot approve anything: the review ids are inputs that a person
// obtained from the real reviews, and the release process must verify them independently.
//
//   node scripts/make-expressive-manifest.mjs --model model.glb --url /assets/digital-human/expressive/model.glb \
//     --license-note "..." --rights RIGHTS-... --theology THEO-... --a11y A11Y-... [--body F|M] [--out manifest.json]
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  EXPRESSIVE_AVATAR_SCHEMA, missingMorphTargets, validateExpressiveAvatarManifest,
} from '../src/features/spiritual-planet/digital-human/ExpressiveAvatarManifest.js'

const FORBIDDEN_EXTENSIONS = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_mesh_quantization']

/** Parse only the JSON chunk of a GLB; throws on anything that is not a well-formed GLB 2.0. */
export function readGlbJson(buffer) {
  if (buffer.length < 20 || buffer.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB file')
  if (buffer.readUInt32LE(4) !== 2) throw new Error('unsupported glTF version')
  if (buffer.readUInt32LE(8) !== buffer.length) throw new Error('GLB length header does not match file size')
  const length = buffer.readUInt32LE(12)
  if (buffer.readUInt32LE(16) !== 0x4e4f534a || 20 + length > buffer.length) throw new Error('missing JSON chunk')
  return JSON.parse(buffer.subarray(20, 20 + length).toString('utf8'))
}

export function inspectModel(buffer) {
  const json = readGlbJson(buffer)
  const morphs = new Set()
  for (const mesh of json.meshes || []) for (const name of mesh.extras?.targetNames || []) morphs.add(name)
  const required = json.extensionsRequired || []
  return {
    morphTargets: [...morphs].sort(),
    missing: missingMorphTargets([...morphs]),
    forbiddenExtensions: required.filter((name) => FORBIDDEN_EXTENSIONS.includes(name)),
    skins: (json.skins || []).length,
  }
}

export function buildManifest({ model, url, id, version = '1.0.0', licenseNote, rights, theology, a11y, body = 'F' }) {
  const report = inspectModel(model)
  const problems = []
  if (report.forbiddenExtensions.length) problems.push(`model requires ${report.forbiddenExtensions.join(', ')}, which the site CSP cannot run`)
  if (report.missing.length) problems.push(`model lacks morph targets: ${report.missing.join(', ')}`)
  if (!report.skins) problems.push('model has no skin/armature for TalkingHead')
  const manifest = {
    schema: EXPRESSIVE_AVATAR_SCHEMA, id, version, modelUrl: url,
    modelBytes: model.length, modelSha256: createHash('sha256').update(model).digest('hex'),
    licenseNote, body: body === 'M' ? 'M' : 'F', reviewState: 'APPROVED', productionApproved: true,
    review: { rightsReviewId: rights, theologyReviewId: theology, accessibilityReviewId: a11y },
  }
  const checked = validateExpressiveAvatarManifest(manifest, { origin: undefined })
  if (!checked.ok) problems.push(...checked.errors)
  if (problems.length) return { ok: false, problems, report }
  return { ok: true, manifest, report }
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument near ${argv[i]}`)
    args[argv[i].slice(2)] = argv[i + 1]
  }
  return args
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const a = parseArgs(process.argv.slice(2))
    const result = buildManifest({
      model: readFileSync(a.model), url: a.url, id: a.id || 'linger-expressive', version: a.version,
      licenseNote: a['license-note'], rights: a.rights, theology: a.theology, a11y: a.a11y, body: a.body,
    })
    if (!result.ok) { console.error('REFUSED:\n- ' + result.problems.join('\n- ')); process.exit(2) }
    const text = JSON.stringify(result.manifest, null, 2) + '\n'
    if (a.out) writeFileSync(a.out, text); else process.stdout.write(text)
    console.error(`OK: ${result.manifest.modelBytes} bytes, sha256 ${result.manifest.modelSha256}, ${result.report.morphTargets.length} morph targets`)
  } catch (error) {
    console.error('ERROR: ' + error.message)
    process.exit(1)
  }
}
