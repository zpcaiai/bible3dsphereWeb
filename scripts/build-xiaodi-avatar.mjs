import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

// GLTFExporter uses browser FileReader. Blob.arrayBuffer preserves real bytes in Node.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => { this.result = result; this.onloadend?.() })
      .catch((error) => this.onerror?.(error))
  }
}

const root = new THREE.Group(); root.name = 'XiaodiOriginalPreview'
const skin = new THREE.MeshStandardMaterial({ color: '#edc8ac', roughness: 0.7 })
const coat = new THREE.MeshStandardMaterial({ color: '#458f9a', roughness: 0.65 })
const dark = new THREE.MeshStandardMaterial({ color: '#213a50', roughness: 0.8 })
const light = new THREE.MeshStandardMaterial({ color: '#e0f5ef', roughness: 0.6 })
function ellipsoid(name, scale, position, material, group = root) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), material)
  mesh.name = name; mesh.scale.set(...scale); mesh.position.set(...position); group.add(mesh)
  return mesh
}
ellipsoid('Jacket', [0.49, 0.6, 0.28], [0, 0.45, 0], coat)
ellipsoid('Shirt', [0.2, 0.36, 0.028], [0, 0.67, 0.267], light)
ellipsoid('LeftArm', [0.15, 0.48, 0.16], [-0.47, 0.42, 0], coat).rotation.z = -0.12
ellipsoid('RightArm', [0.15, 0.48, 0.16], [0.47, 0.42, 0], coat).rotation.z = 0.12
ellipsoid('Neck', [0.15, 0.22, 0.14], [0, 1.06, 0], skin)
const head = new THREE.Group(); head.name = 'Head'; head.position.y = 1.5; root.add(head)
ellipsoid('Face', [0.35, 0.44, 0.31], [0, 0, 0], skin, head)
ellipsoid('Hair', [0.363, 0.28, 0.32], [0, 0.25, -0.04], dark, head)
ellipsoid('Fringe', [0.25, 0.1, 0.06], [-0.08, 0.28, 0.245], dark, head).rotation.z = 0.25
for (const x of [-0.13, 0.13]) {
  ellipsoid('Eye', [0.032, 0.045, 0.018], [x, 0.035, 0.294], dark, head)
  ellipsoid('EyeHighlight', [0.008, 0.011, 0.004], [x - 0.008, 0.047, 0.313], light, head)
  ellipsoid('Brow', [0.066, 0.013, 0.012], [x, 0.12, 0.285], dark, head)
  ellipsoid('Ear', [0.06, 0.095, 0.045], [Math.sign(x) * 0.35, 0, 0], skin, head)
}
ellipsoid('Nose', [0.035, 0.06, 0.04], [0, -0.04, 0.303], skin, head)
const mouthGeometry = new THREE.SphereGeometry(1, 24, 16)
mouthGeometry.scale(0.105, 0.014, 0.018)
const opened = mouthGeometry.attributes.position.clone()
for (let i = 0; i < opened.count; i++) opened.setY(i, opened.getY(i) * 6 - 0.025)
mouthGeometry.morphAttributes.position = [opened]
const mouth = new THREE.Mesh(mouthGeometry, new THREE.MeshStandardMaterial({ color: '#733d49' }))
mouth.name = 'Mouth'; mouth.position.set(0, -0.18, 0.287)
mouth.morphTargetDictionary = { jawOpen: 0 }; mouth.morphTargetInfluences = [0]; head.add(mouth)
root.userData = { originalGeometry: true, reviewState: 'PREVIEW_ONLY', phonemeVisemes: false }

const bytes = await new GLTFExporter().parseAsync(root, { binary: true })
const loaded = await new GLTFLoader().parseAsync(bytes, '')
let meshes = 0, vertices = 0
loaded.scene.traverse((node) => { if (node.isMesh) { meshes++; vertices += node.geometry.attributes.position.count } })
const actualMouth = loaded.scene.getObjectByName('Mouth')
assert(meshes >= 15 && vertices > 1000)
assert.equal(actualMouth.morphTargetDictionary.jawOpen, 0)
assert.notDeepEqual(actualMouth.geometry.morphAttributes.position[0].array, new Float32Array(actualMouth.geometry.morphAttributes.position[0].count * 3))
const directory = new URL('../public/assets/digital-human/xiaodi/', import.meta.url)
await mkdir(directory, { recursive: true })
await writeFile(new URL('avatar-v1.glb', directory), Buffer.from(bytes))
const provenance = { id: 'xiaodi-original-preview-v1', asset: 'avatar-v1.glb',
  sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex'), bytes: bytes.byteLength,
  origin: 'Original geometric character authored in scripts/build-xiaodi-avatar.mjs; no external likeness, textures or source assets.',
  reviewState: 'PREVIEW_ONLY', productionApproved: false, mouthDriver: 'AUDIO_ENERGY_JAW_OPEN',
  phonemeVisemes: false, meshes, vertices }
await writeFile(new URL('provenance-v1.json', directory), JSON.stringify(provenance, null, 2) + '\n')
process.stdout.write(JSON.stringify({ executed: true, tests_ran: 3, ...provenance }) + '\n')
