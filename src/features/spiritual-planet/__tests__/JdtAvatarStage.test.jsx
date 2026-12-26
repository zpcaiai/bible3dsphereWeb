import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  applyAvatarExpression,
  applyMouth,
  bindPortraitExpression,
  classifyCueViseme,
  validateAvatarManifest,
  validatePortraitManifest,
} from '../digital-human/JdtAvatarGeometry'
import JdtAvatarStage from '../digital-human/JdtAvatarStage'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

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

it('binds the source portrait and ten deformable mesh targets, and releases the mouth at rest', async () => {
  const manifest = JSON.parse(readFileSync('public/assets/digital-human/xiaodi/linger-preview.json', 'utf8'))
  expect(() => validatePortraitManifest(manifest)).not.toThrow()
  expect(() => validatePortraitManifest({ ...manifest, sourcePortrait: 'alternate.webp' })).toThrow()
  expect(() => validatePortraitManifest({ ...manifest, sourcePortraitSha256: 'b'.repeat(64) })).toThrow()
  const raw = readFileSync('public/assets/digital-human/xiaodi/linger-preview.glb')
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(raw).buffer, '')
  const rig = bindPortraitExpression(scene)
  let front
  scene.traverse((node) => { if (node.material === rig.material) front = node })
  const cavity = scene.getObjectByName('OralCavity')
  front.geometry.computeBoundingBox()
  expect(front.geometry.boundingBox.max.z - front.geometry.boundingBox.min.z).toBeGreaterThan(0.5)
  const weight = (name) => front.morphTargetInfluences[front.morphTargetDictionary[name]]
  const snapshots = [
    { viseme: 'OPEN', jawOpen: 0.8 },
    { viseme: 'ROUNDED', jawOpen: 0.45, lipRound: 0.9 },
    { viseme: 'BILABIAL', jawOpen: 0.8, lipPress: 0.9 },
    { viseme: 'DENTAL', jawOpen: 0.24 },
    { viseme: 'REST' },
  ].map((frame) => {
    rig.update(frame, 600)
    return ['jawOpen', 'lipRound', 'lipPress', 'dental'].map(weight)
  })
  expect(new Set(snapshots.map(JSON.stringify)).size).toBe(5)
  expect(snapshots[2][0]).toBeLessThan(0.05)
  expect(snapshots[4]).toEqual([0, 0, 0, 0])
  expect(cavity.visible).toBe(false)
  rig.update({ jawOpen: 0.65, blink: 0.85, gazeX: 0.4, gazeY: -0.4 }, 600)
  expect(cavity.visible).toBe(true)
  expect(weight('blink')).toBe(0.85)
  expect(weight('gazeX')).toBeGreaterThan(0)
  expect(weight('gazeY')).toBeLessThan(0)
  expect(weight('browLift')).toBeGreaterThan(0)
  expect(weight('headNod')).toBeGreaterThan(0)
  rig.update({ jawOpen: 0.65, blink: 0.85 }, 600, { reducedMotion: true })
  expect(weight('blink')).toBe(0)
  expect(weight('headNod')).toBe(0)
  expect(weight('jawOpen')).toBe(0.65)

  // A face vertex turns while the photo rim stays at its original location.
  const position = front.geometry.getAttribute('position')
  const faceIndex = (position.array.findIndex((value, index) => index % 3 === 2 && value > 0.37) - 2) / 3
  expect(faceIndex).toBeGreaterThan(0)
  rig.update({}, 0, { reducedMotion: true })
  const rim = front.getVertexPosition(0, new THREE.Vector3())
  const neutralFace = front.getVertexPosition(faceIndex, new THREE.Vector3())
  const uv = front.geometry.getAttribute('uv')
  const blossoms = []
  for (let index = 0; index < uv.count; index++) {
    const u = uv.getX(index), v = uv.getY(index)
    if (v > 0.40 && v < 0.66 && ((u > 0.12 && u < 0.15) || (u > 0.82 && u < 0.87))) {
      blossoms.push([index, front.getVertexPosition(index, new THREE.Vector3())])
    }
  }
  expect(blossoms.length).toBeGreaterThan(50)
  const turnPeak = Math.PI * 1500
  rig.update({ jawOpen: 0.65 }, turnPeak)
  expect(front.getVertexPosition(0, new THREE.Vector3())).toEqual(rim)
  expect(blossoms.every(([index, neutral]) => front.getVertexPosition(index, new THREE.Vector3()).equals(neutral))).toBe(true)
  expect(front.getVertexPosition(faceIndex, new THREE.Vector3()).x).toBeGreaterThan(neutralFace.x + 0.008)
  expect(cavity.rotation.y).toBeCloseTo(0.035)
  expect(weight('jawOpen')).toBe(0.65)
  rig.update({}, turnPeak, { reducedMotion: true })
  expect(front.getVertexPosition(faceIndex, new THREE.Vector3())).toEqual(neutralFace)
  expect(cavity.rotation.y).toBe(0)
})

it('eases speech nods independently of the jaw and settles smoothly after playback', async () => {
  const raw = readFileSync('public/assets/digital-human/xiaodi/linger-preview.glb')
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(raw).buffer, '')
  const rig = bindPortraitExpression(scene)
  let surface
  scene.traverse((node) => { if (node.material === rig.material) surface = node })
  const nod = () => surface.morphTargetInfluences[surface.morphTargetDictionary.headNod]
  rig.update({}, 0, { reducedMotion: true })
  let previous = nod()
  for (let frame = 1; frame <= 10; frame++) {
    const jawOpen = frame % 2 ? 0.9 : 0.05
    expect(rig.update({ jawOpen, speaking: true }, frame * 40).jawOpen).toBe(jawOpen)
    expect(Math.abs(nod() - previous)).toBeLessThan(0.12)
    previous = nod()
  }
  for (let frame = 11; frame <= 30; frame++) {
    rig.update({ jawOpen: 0.9, speaking: true }, frame * 40)
  }
  const speakingNod = nod()
  expect(speakingNod).toBeGreaterThan(0.4)
  rig.update({}, 1240)
  expect(nod()).toBeLessThan(speakingNod)
  expect(nod()).toBeGreaterThan(speakingNod - 0.08)
  for (let frame = 32; frame <= 65; frame++) rig.update({}, frame * 40)
  expect(Math.abs(nod())).toBeLessThan(0.15)
  expect(rig.update({ jawOpen: 0.9 }, 2640, { reducedMotion: true }).jawOpen).toBe(0.9)
  expect(nod()).toBe(0)
})

it('hashes cross-realm mesh and portrait bytes via Uint8Array before decoding', async () => {
  const manifest = JSON.parse(readFileSync('public/assets/digital-human/xiaodi/linger-preview.json', 'utf8'))
  function foreignBuffer(path) {
    const raw = readFileSync(path)
    const view = runInNewContext('new Uint8Array(length)', { length: raw.byteLength })
    view.set(raw)
    expect(view.buffer instanceof ArrayBuffer).toBe(false)
    return view.buffer
  }
  const mesh = foreignBuffer('public/assets/digital-human/xiaodi/linger-preview.glb')
  const photo = foreignBuffer('public/assets/digital-human/xiaodi/linger.webp')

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
    if (String(url).endsWith('linger-preview.json')) return { ok: true, json: async () => manifest }
    return { ok: true, arrayBuffer: async () => String(url).endsWith('.glb') ? mesh : photo }
  }))
  try {
    render(<JdtAvatarStage />)
    await waitFor(() => expect(digestCalls).toHaveLength(2))
    expect(digestCalls.every((bytes) => bytes instanceof Uint8Array)).toBe(true)
    expect(digestCalls.map((bytes) => bytes.byteLength).sort()).toEqual([manifest.bytes, manifest.sourcePortraitBytes].sort())
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: beforeCrypto, configurable: true })
  }
})

it.each([
  ['linger-preview.json', 'en'],
  ['linger-preview.glb', 'zh'],
  ['linger.webp', 'zh'],
])('bounds a stalled 3D preview asset and retries on demand (%s)', async (asset, lang) => {
  const manifest = JSON.parse(readFileSync('public/assets/digital-human/xiaodi/linger-preview.json', 'utf8'))
  const mesh = Uint8Array.from(readFileSync('public/assets/digital-human/xiaodi/linger-preview.glb')).buffer
  const portrait = Uint8Array.from(readFileSync('public/assets/digital-human/xiaodi/linger.webp')).buffer
  const manifestResponse = { ok: true, json: async () => manifest }
  const assetResponse = (path) => path.endsWith('linger-preview.json') ? manifestResponse : {
    ok: true, arrayBuffer: async () => path.endsWith('.glb') ? mesh : portrait,
  }
  let finishOld
  let attempts = 0
  const request = vi.fn((path) => {
    if (String(path).endsWith('linger-preview.json')) attempts++
    if (attempts > 1) return new Promise(() => {})
    if (String(path).endsWith(asset)) {
      return new Promise((resolve) => { finishOld = () => resolve(assetResponse(path)) })
    }
    return Promise.resolve(assetResponse(path))
  })
  const decode = vi.fn()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('createImageBitmap', decode)
  vi.useFakeTimers()

  const fallback = 'David portrait fallback'
  render(<JdtAvatarStage lang={lang} fallback={<div>{fallback}</div>} />)
  await act(() => vi.advanceTimersByTimeAsync(14999))
  expect(finishOld).toBeTypeOf('function')
  expect(screen.getByText(fallback)).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(lang === 'en' ? 'Loading 3D…' : '正在加载 3D…')
  const previousSignal = request.mock.calls[0][1].signal
  expect(previousSignal.aborted).toBe(false)

  await act(() => vi.advanceTimersByTimeAsync(1))
  expect.soft(previousSignal.aborted).toBe(true)
  expect.soft(screen.getByRole('status').textContent).toBe(lang === 'en'
    ? '3D unavailable. Text and voice remain available.'
    : '3D 暂不可用，仍可使用文字与语音。')
  expect(screen.getByText(fallback)).toBeTruthy()
  const retry = screen.getByRole('button', { name: lang === 'en' ? 'Retry 3D preview' : '重新加载 3D' })
  fireEvent.click(retry)
  expect(attempts).toBe(2)
  const newSignal = request.mock.calls.at(-1)[1].signal
  expect(newSignal).not.toBe(previousSignal)
  expect(newSignal.aborted).toBe(false)
  const callsBeforeOldResponse = request.mock.calls.length
  await act(async () => { finishOld() })
  expect(request).toHaveBeenCalledTimes(callsBeforeOldResponse)
  expect(decode).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe(lang === 'en' ? 'Loading 3D…' : '正在加载 3D…')
})

it('layers a reply emotion onto the live rig without taking over the mouth', async () => {
  const raw = readFileSync('public/assets/digital-human/xiaodi/linger-preview.glb')
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(raw).buffer, '')
  const rig = bindPortraitExpression(scene)
  let front
  scene.traverse((node) => { if (node.material === rig.material) front = node })
  const weight = (name) => front.morphTargetInfluences[front.morphTargetDictionary[name]]
  const frame = { viseme: 'OPEN', jawOpen: 0.5, speaking: true, mood: 'SPEAKING' }
  rig.update(frame, 1000)
  const baseBrow = weight('browLift'), baseTilt = weight('headTilt'), baseJaw = weight('jawOpen')
  rig.update({ ...frame, emotion: 'SURPRISED' }, 1000)
  expect(weight('browLift')).toBeGreaterThan(baseBrow + 0.25)
  expect(weight('jawOpen')).toBe(baseJaw)
  rig.update({ ...frame, emotion: 'CONCERNED' }, 1000)
  expect(weight('headTilt')).toBeGreaterThan(baseTilt + 0.3)
  rig.update({ ...frame, emotion: 'bogus' }, 1000)
  expect(weight('browLift')).toBe(baseBrow)
  rig.update({ ...frame, emotion: 'SURPRISED' }, 1000, { reducedMotion: true })
  expect(weight('headTilt')).toBe(0)
  expect(weight('browLift')).toBeLessThan(0.4)
})

it('holds an emotion through speech gaps and releases it shortly after speech ends', async () => {
  const raw = readFileSync('public/assets/digital-human/xiaodi/linger-preview.glb')
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(raw).buffer, '')
  const rig = bindPortraitExpression(scene)
  let front
  scene.traverse((node) => { if (node.material === rig.material) front = node })
  const weight = (name) => front.morphTargetInfluences[front.morphTargetDictionary[name]]
  expect(rig.update({ viseme: 'REST', mood: 'IDLE', emotion: 'SURPRISED' }, 0).emotion).toBe('NONE') // never before speech
  rig.update({ viseme: 'OPEN', jawOpen: 0.5, speaking: true, mood: 'SPEAKING', emotion: 'SURPRISED' }, 1000)
  const speakingBrow = weight('browLift')
  expect(rig.update({ viseme: 'REST', mood: 'IDLE', emotion: 'SURPRISED' }, 1300).emotion).toBe('SURPRISED') // pause
  expect(weight('browLift')).toBeGreaterThan(0.25)
  expect(speakingBrow).toBeGreaterThan(0.3)
  expect(rig.update({ viseme: 'REST', mood: 'IDLE', emotion: 'SURPRISED' }, 1800).emotion).toBe('NONE') // released
  expect(weight('browLift')).toBe(0)
})
