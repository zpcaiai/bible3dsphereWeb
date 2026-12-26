import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

// The exporter reads its own binary Blob in the browser.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => {
      this.result = result
      this.onloadend?.()
    }).catch((error) => this.onerror?.(error))
  }
}

const assets = new URL('../public/assets/digital-human/', import.meta.url)
const reference = await readFile(new URL('xiaodi/linger.webp', assets))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
assert.equal(sha256(reference), 'af8766578542b2930743392da70b780fd3c3f7fb5f98ef090076e5e8aec87b5f')

const size = 384
const unit = 1.86 / size
const columns = 96
const aboveMouth = 43
const belowMouth = 58
const mouthCenterX = 163
const mouthCenterY = 236
// Measured against the square crop, including its visible blossom background.
const mouthHalfWidth = 28

const mix = (a, b, t) => a + (b - a) * t
const smooth = (a, b, n) => THREE.MathUtils.smoothstep(n, a, b)
const bump = (x, y, cx, cy, rx, ry) => Math.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2))
const eyeCenters = [[135, 160], [202, 165]]
const browCenters = [[133, 142], [199, 147]]

function relief(x, y) {
  const headDepth = 63 * bump(x, y, 164, 168, 92, 120)
  const torsoDepth = 30 * bump(x, y, 205, 341, 135, 74)
  const features = (
    19 * bump(x, y, 171, 200, 16, 13)
    + 12 * bump(x, y, 172, 184, 10, 25)
    + 7 * bump(x, y, 126, 192, 23, 18)
    + 8 * bump(x, y, 212, 198, 24, 18)
    - 6 * bump(x, y, 135, 160, 22, 11)
    - 6 * bump(x, y, 202, 165, 22, 11)
    + 5 * bump(x, y, 163, 236, 29, 14)
    + 5 * bump(x, y, 158, 278, 29, 20)
  )
  return mix(headDepth + features, torsoDepth, smooth(276, 327, y))
}

function mouthLine(x) {
  const u = THREE.MathUtils.clamp((x - mouthCenterX) / mouthHalfWidth, -1, 1)
  return mouthCenterY - u * 2.5 + (1 - u * u) * 3
}

const morphs = ['jawOpen', 'lipRound', 'lipPress', 'dental', 'blink', 'browLift', 'gazeX', 'gazeY', 'headNod', 'headTilt']
const positions = []
const uv = []
const faces = []
const targets = Object.fromEntries(morphs.map((name) => [name, []]))
const pivot = new THREE.Vector3(-0.02, 0.015, 0.16)
const axisX = new THREE.Vector3(1, 0, 0)
const axisZ = new THREE.Vector3(0, 0, 1)

function jointDelta(position, axis, angle, weight) {
  return position.clone().sub(pivot).applyAxisAngle(axis, angle)
    .add(pivot).sub(position).multiplyScalar(weight)
}

function addVertex(x, y, z, lower, animated) {
  const position = new THREE.Vector3((x - size / 2) * unit, (size / 2 - y) * unit, z * unit)
  const index = positions.length / 3
  positions.push(...position)
  uv.push(x / size, 1 - y / size)

  const side = lower ? -1 : 1
  const dx = x - mouthCenterX
  const dy = y - mouthLine(x)
  const lipWeight = 1 - smooth(14, mouthHalfWidth, Math.abs(dx))
  const lipFalloff = 1 - smooth(0, lower ? 43 : 18, Math.abs(dy))
  const lip = animated ? lipWeight * lipFalloff : 0
  const chin = animated && lower ? bump(x, y, 159, 274, 44, 22) : 0
  const blink = eyeCenters.reduce((offset, [cx, cy]) => {
    const openness = 1 - smooth(12, 25, Math.abs(x - cx))
    const lid = 1 - smooth(3, 17, Math.abs(y - cy))
    return offset + (y - cy) * openness * lid * 0.88
  }, 0)
  const brow = browCenters.reduce((offset, [cx, cy]) => offset + 4 * bump(x, y, cx, cy, 23, 6), 0)
  const gaze = animated ? eyeCenters.reduce((weight, [cx, cy]) => weight + bump(x, y, cx, cy, 10, 4.5), 0) : 0
  const head = 1 - smooth(270, 322, y)
  targets.jawOpen.push(0, (side * lip * (lower ? 9.5 : 2.7) - chin * 2.5) * unit, 0)
  targets.lipRound.push(-dx * 0.32 * lip * unit, side * 1.4 * lip * unit, lip * 4.2 * unit)
  targets.lipPress.push(dx * 0.12 * lip * unit, 0, lip * 0.6 * unit)
  targets.dental.push(dx * 0.19 * lip * unit, side * lip * 0.45 * unit, 0)
  targets.blink.push(0, animated ? blink * unit : 0, animated ? -Math.abs(blink) * unit * 0.23 : 0)
  targets.browLift.push(0, animated ? brow * unit : 0, 0)
  targets.gazeX.push(gaze * 2.1 * unit, 0, 0)
  targets.gazeY.push(0, gaze * 1.8 * unit, 0)
  targets.headNod.push(...jointDelta(position, axisX, 0.075, head))
  targets.headTilt.push(...jointDelta(position, axisZ, 0.045, head))
  return index
}

const rowCount = aboveMouth + belowMouth + 2
for (let row = 0; row < rowCount; row++) {
  const lower = row > aboveMouth
  const normal = lower ? (row - aboveMouth - 1) / belowMouth : row / aboveMouth
  for (let column = 0; column <= columns; column++) {
    const x = size * column / columns
    const y = lower ? mix(mouthLine(x), size, normal) : mix(0, mouthLine(x), normal)
    addVertex(x, y, relief(x, y), lower, true)
  }
}

const stride = columns + 1
for (let row = 0; row < rowCount - 1; row++) {
  for (let column = 0; column < columns; column++) {
    const a = row * stride + column
    const b = a + stride
    // Both lips share source pixels in repose. An actual opening separates
    // them when the morph moves the lower vertices away from the upper lip.
    if (row === aboveMouth
      && Math.abs(positions[a * 3] / unit + size / 2 - mouthCenterX) < mouthHalfWidth
      && Math.abs(positions[(a + 1) * 3] / unit + size / 2 - mouthCenterX) < mouthHalfWidth) continue
    faces.push(a, b, a + 1, a + 1, b, b + 1)
  }
}

// Wrap the rim into a rounded rear shell. The front texture is only mapped to
// the sculpted portrait. The rear uses a neutral shadow material.
const boundary = []
for (let column = columns; column >= 0; column--) boundary.push(column)
for (let row = 1; row < rowCount; row++) boundary.push(row * stride)
for (let column = 1; column <= columns; column++) boundary.push((rowCount - 1) * stride + column)
for (let row = rowCount - 2; row > 0; row--) boundary.push(row * stride + columns)
const frontCount = faces.length
const backUpper = addVertex(192, 112, -56, false, false)
const backLower = addVertex(192, 291, -29, true, false)
for (let i = 0; i < boundary.length; i++) {
  const a = boundary[i]
  const b = boundary[(i + 1) % boundary.length]
  const hub = (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2 > 0 ? backUpper : backLower
  faces.push(b, a, hub)
  const next = boundary[(i + 2) % boundary.length]
  const nextHub = (positions[b * 3 + 1] + positions[next * 3 + 1]) / 2 > 0 ? backUpper : backLower
  if (hub !== nextHub) faces.push(nextHub, b, hub)
}

const geometry = new THREE.BufferGeometry()
geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
geometry.setIndex(faces)
geometry.addGroup(0, frontCount, 0)
geometry.addGroup(frontCount, faces.length - frontCount, 1)
geometry.computeVertexNormals()
geometry.morphTargetsRelative = true
geometry.morphAttributes.position = morphs.map((name) => {
  const attribute = new THREE.Float32BufferAttribute(targets[name], 3)
  attribute.name = name
  return attribute
})
const materials = [
  new THREE.MeshStandardMaterial({ name: 'DavidPortrait', roughness: 0.91 }),
  new THREE.MeshStandardMaterial({ name: 'BustRear', color: '#2b1b15', roughness: 1 }),
]
const root = new THREE.Group()
root.name = 'XiaodiPortraitPreview'
const bust = new THREE.Mesh(geometry, materials)
bust.name = 'PortraitBust'
root.add(bust)

const cavity = new THREE.SphereGeometry(1, 24, 16)
cavity.scale((mouthHalfWidth - 3) * unit, 12 * unit, 3 * unit)
cavity.translate((mouthCenterX - size / 2) * unit, (size / 2 - mouthCenterY + 4) * unit, (relief(mouthCenterX, mouthCenterY) - 10) * unit)
cavity.morphTargetsRelative = true
cavity.morphAttributes.position = [
  ['headNod', axisX, 0.075],
  ['headTilt', axisZ, 0.045],
].map(([name, axis, angle]) => {
  const offsets = []
  const position = new THREE.Vector3()
  for (let i = 0; i < cavity.attributes.position.count; i++) {
    position.fromBufferAttribute(cavity.attributes.position, i)
    offsets.push(...jointDelta(position, axis, angle, 1))
  }
  const attribute = new THREE.Float32BufferAttribute(offsets, 3)
  attribute.name = name
  return attribute
})
const mouth = new THREE.Mesh(cavity, new THREE.MeshBasicMaterial({ color: '#351c18' }))
mouth.name = 'OralCavity'
root.add(mouth)

const exported = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: false })
const bytes = Buffer.from(exported)
const loaded = await new GLTFLoader().parseAsync(exported, '')
const front = []
loaded.scene.traverse((node) => {
  if (node.material?.name === 'DavidPortrait') front.push(node)
})
assert.equal(front.length, 1, 'one visible sculpted surface')
const authored = front[0]
const shape = authored.geometry.getAttribute('position')
authored.geometry.computeBoundingBox()
assert(shape.count > 8500 && authored.geometry.boundingBox.getSize(new THREE.Vector3()).z > 0.5)
assert.deepEqual(Object.keys(authored.morphTargetDictionary), morphs)
for (const target of authored.geometry.morphAttributes.position) {
  assert(target.array.some((value) => Math.abs(value) > 0.005))
}
assert(loaded.scene.getObjectByName('OralCavity')?.isMesh)
assert(bytes.length <= 2 * 1024 * 1024)
const manifest = {
  id: 'jdt-linger-portrait-preview-v1',
  asset: 'linger-preview.glb',
  bytes: bytes.length,
  sha256: sha256(bytes),
  sourcePortrait: 'linger.webp',
  sourcePortraitSha256: sha256(reference),
  sourcePortraitBytes: reference.length,
  reviewState: 'PREVIEW_ONLY',
  productionApproved: false,
  origin: 'Portrait relief and facial preview morphs fitted to the user-provided Ling’er avatar.',
}
await writeFile(new URL('xiaodi/linger-preview.glb', assets), bytes)
await writeFile(new URL('xiaodi/linger-preview.json', assets), JSON.stringify(manifest, null, 2) + '\n')
process.stdout.write(JSON.stringify({ vertices: shape.count, morphs, ...manifest }) + '\n')
