import { cleanup, render, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { applyMouth, validateAvatarManifest } from '../digital-human/JdtAvatarGeometry'
import JdtAvatarStage from '../digital-human/JdtAvatarStage'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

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
