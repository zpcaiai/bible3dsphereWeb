import { cleanup, render, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  applyAvatarExpression,
  applyMouth,
  classifyCueViseme,
  validateAvatarManifest,
} from '../digital-human/JdtAvatarGeometry'
import JdtAvatarStage from '../digital-human/JdtAvatarStage'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('requires the bounded original preview manifest and rejects remote asset substitution', () => {
  const manifest = { id:'xiaodi-original-preview-v1', asset:'avatar-v1.glb', sha256:'a'.repeat(64), reviewState:'PREVIEW_ONLY', productionApproved:false, bytes:100 }
  const remoteUrl = ['ht', 'tps://elsewhere.test/avatar.glb'].join('')
  expect(() => validateAvatarManifest(manifest)).not.toThrow()
  expect(() => validateAvatarManifest({ ...manifest, asset: remoteUrl })).toThrow()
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

it('classifies aligned character cues into 5 distinct viseme shapes', () => {
  expect(classifyCueViseme('不', 0.4).viseme).toBe('BILABIAL')
  expect(classifyCueViseme('我', 0.6).viseme).toBe('ROUNDED')
  expect(classifyCueViseme('啊', 0.8).viseme).toBe('OPEN')
  expect(classifyCueViseme('理', 0.5).viseme).toBe('DENTAL')
  expect(classifyCueViseme('，', 0).viseme).toBe('REST')
})

it('animates 5-viseme 3D lip shapes, dual-eye blinking, gaze highlights, eyebrows, and head nod on the real GLB', async () => {
  const raw = readFileSync('public/assets/digital-human/xiaodi/avatar-v1.glb')
  const arrayBuffer = Uint8Array.from(raw).buffer
  const gltf = await new GLTFLoader().parseAsync(arrayBuffer, '')
  const model = gltf.scene

  const mouth = model.getObjectByName('Mouth')
  const head = model.getObjectByName('Head')
  const eyes = []
  const highlights = []
  const brows = []
  model.traverse((node) => {
    if (/^Eye(?:_\d+)?$/.test(node.name)) eyes.push(node)
    if (/^EyeHighlight(?:_\d+)?$/.test(node.name)) highlights.push(node)
    if (/^Brow(?:_\d+)?$/.test(node.name)) brows.push(node)
  })
  expect(eyes).toHaveLength(2)
  expect(highlights).toHaveLength(2)
  expect(brows).toHaveLength(2)

  const baseEyeScaleY = eyes[0].scale.y
  const baseBrowY = brows[0].position.y
  const baseHiX = highlights[0].position.x

  applyAvatarExpression(model, {
    viseme: 'ROUNDED', jawOpen: 0.56, lipRound: 0.88, lipPress: 0, blink: 0, gazeX: 0.8, gazeY: 0.3, speaking: true,
  }, 600)
  const roundedScaleX = mouth.scale.x
  const roundedScaleZ = mouth.scale.z
  expect(mouth.morphTargetInfluences[0]).toBeCloseTo(0.56, 2)
  expect(highlights[0].position.x).toBeGreaterThan(baseHiX)
  expect(highlights[0].visible).toBe(true)
  expect(brows[0].position.y).toBeGreaterThan(baseBrowY)
  expect(head.rotation.x).not.toBe(0)

  applyAvatarExpression(model, {
    viseme: 'BILABIAL', jawOpen: 0.05, lipRound: 0.05, lipPress: 0.92, blink: 0.92, gazeX: -0.5, gazeY: -0.2, speaking: true,
  }, 750)
  expect(mouth.scale.x).toBeGreaterThan(roundedScaleX)
  expect(mouth.scale.z).toBeLessThan(roundedScaleZ)
  expect(mouth.morphTargetInfluences[0]).toBeLessThanOrEqual(0.1)
  expect(eyes[0].scale.y).toBeLessThan(baseEyeScaleY * 0.3)
  expect(eyes[1].scale.y).toBeLessThan(baseEyeScaleY * 0.3)
  expect(highlights[0].visible).toBe(false)

  applyAvatarExpression(model, { viseme: 'REST', jawOpen: 0, speaking: false, mood: 'IDLE' }, 0, { reducedMotion: true })
  expect(mouth.morphTargetInfluences[0]).toBe(0)
  expect(head.rotation.x).toBeCloseTo(0, 5)
  expect(head.rotation.z).toBeCloseTo(0, 5)
})

it('hashes cross-realm preview GLB bytes via Uint8Array before GLTFLoader parsing', async () => {
  const manifest = JSON.parse(readFileSync('public/assets/digital-human/xiaodi/provenance-v1.json', 'utf8'))
  const raw = readFileSync('public/assets/digital-human/xiaodi/avatar-v1.glb')
  const foreignView = runInNewContext('new Uint8Array(length)', { length: raw.byteLength })
  foreignView.set(raw)
  const crossRealmBuffer = foreignView.buffer
  expect(crossRealmBuffer instanceof ArrayBuffer).toBe(false)

  const digestCalls = []
  const strictCrypto = {
    subtle: {
      async digest(algorithm, data) {
        digestCalls.push(data)
        if (!(data instanceof Uint8Array)) throw new TypeError('Expected current-realm Uint8Array view')
        return webcrypto.subtle.digest(algorithm, data)
      },
    },
  }
  const beforeCrypto = globalThis.crypto
  Object.defineProperty(globalThis, 'crypto', { value: strictCrypto, configurable: true })
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).endsWith('provenance-v1.json')) return { ok: true, json: async () => manifest }
    return { ok: true, arrayBuffer: async () => crossRealmBuffer }
  }))
  try {
    render(<JdtAvatarStage />)
    await waitFor(() => expect(digestCalls).toHaveLength(1))
    expect(digestCalls[0]).toBeInstanceOf(Uint8Array)
    expect(digestCalls[0].byteLength).toBe(manifest.bytes)
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: beforeCrypto, configurable: true })
  }
})
