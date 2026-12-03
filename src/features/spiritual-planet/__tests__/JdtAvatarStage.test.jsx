import { expect, it } from 'vitest'
import * as THREE from 'three'
import { applyMouth, validateAvatarManifest } from '../digital-human/JdtAvatarGeometry'

it('requires the bounded original preview manifest and rejects remote asset substitution', () => {
  const manifest = { id:'xiaodi-original-preview-v1', asset:'avatar-v1.glb', sha256:'a'.repeat(64), reviewState:'PREVIEW_ONLY', productionApproved:false, bytes:100 }
  expect(() => validateAvatarManifest(manifest)).not.toThrow()
  expect(() => validateAvatarManifest({ ...manifest, asset:'https://elsewhere.test/avatar.glb' })).toThrow()
  expect(() => validateAvatarManifest({ ...manifest, productionApproved:true })).toThrow()
  expect(() => validateAvatarManifest({ ...manifest, bytes:undefined })).toThrow()
})

it('drives actual Three mesh morph influences with bounded audio energy and resets silence', () => {
  const scene = new THREE.Group()
  const geometry = new THREE.SphereGeometry()
  geometry.morphAttributes.position = [geometry.attributes.position.clone()]
  const mouth = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  mouth.name = 'Mouth'; mouth.morphTargetDictionary = { jawOpen:0 }; scene.add(mouth)
  applyMouth(scene, 0.7); expect(mouth.morphTargetInfluences[0]).toBe(0.7)
  applyMouth(scene, 4); expect(mouth.morphTargetInfluences[0]).toBe(1)
  applyMouth(scene, NaN); expect(mouth.morphTargetInfluences[0]).toBe(0)
  expect(() => applyMouth(new THREE.Group(), 1)).toThrow()
  geometry.dispose(); mouth.material.dispose()
})
