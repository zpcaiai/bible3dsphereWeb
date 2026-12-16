import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { bindPortraitExpression, validatePortraitManifest } from './JdtAvatarGeometry'
import { JDT_PORTRAIT_URL } from './jdtPortrait'

const ASSETS = '/assets/digital-human/xiaodi/'
const PREVIEW_LOAD_TIMEOUT_MS = 15000

async function verifiedAsset(url, { bytes, sha256 }, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Asset unavailable')
  const data = new Uint8Array(await response.arrayBuffer())
  if (data.byteLength !== bytes) throw new Error('Asset length mismatch')
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) => b.toString(16).padStart(2, '0')).join('')
  if (digest !== sha256) throw new Error('Asset digest mismatch')
  return data
}

export default function JdtAvatarStage({ mouthRef, expressionRef, fallback, lang = 'zh' }) {
  const container = useRef(null)
  const [state, setState] = useState('LOADING')
  const [attempt, setAttempt] = useState(0)
  const english = lang === 'en'
  useEffect(() => {
    const controller = new AbortController()
    let renderer, scene, frame, observer, model, lost, restored, portrait, portraitBitmap
    let contextLost = false
    const host = container.current
    setState('LOADING')
    const failLoad = () => {
      if (controller.signal.aborted) return
      controller.abort()
      disposeModel()
      setState('ERROR')
    }
    const timer = setTimeout(failLoad, PREVIEW_LOAD_TIMEOUT_MS)
    async function load() {
      const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)
      if (!secure) throw new Error('HTTPS required')
      const manifestResponse = await fetch(`${ASSETS}linger-preview.json`, { signal: controller.signal, cache: 'no-store' })
      if (!manifestResponse.ok) throw new Error('Manifest unavailable')
      const manifest = await manifestResponse.json()
      if (controller.signal.aborted) return
      validatePortraitManifest(manifest)
      const [meshBytes, imageBytes] = await Promise.all([
        verifiedAsset(`${ASSETS}${manifest.asset}`, manifest, controller.signal),
        verifiedAsset(JDT_PORTRAIT_URL, {
          bytes: manifest.sourcePortraitBytes, sha256: manifest.sourcePortraitSha256,
        }, controller.signal),
      ])
      if (controller.signal.aborted) return
      const gltf = await new GLTFLoader().parseAsync(meshBytes.slice().buffer, '')
      model = gltf.scene
      if (controller.signal.aborted) { disposeModel(); return }
      const rig = bindPortraitExpression(model)
      portraitBitmap = await createImageBitmap(new Blob([imageBytes], { type: 'image/webp' }), { imageOrientation: 'flipY' })
      if (controller.signal.aborted) { portraitBitmap.close(); portraitBitmap = null; return }
      portrait = new THREE.Texture(portraitBitmap)
      portrait.colorSpace = THREE.SRGBColorSpace
      portrait.needsUpdate = true
      // The photograph already contains the face and scene lighting. Preserve
      // those colors on the moving mesh and light only the surrounding geometry.
      rig.material.color.set(0x000000)
      rig.material.emissive.set(0xffffff)
      rig.material.emissiveMap = portrait
      rig.material.toneMapped = false
      rig.update()
      scene = new THREE.Scene()
      scene.background = new THREE.Color('#222121')
      const camera = new THREE.OrthographicCamera(-0.93, 0.93, 0.93, -0.93, 0.1, 10)
      camera.position.set(0, 0, 3)
      scene.add(new THREE.AmbientLight('#ffffff', 2.72))
      const light = new THREE.DirectionalLight('#fff3e6', 0.34)
      light.position.set(-2, 3, 4)
      scene.add(light)
      scene.add(model)
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5))
      renderer.domElement.setAttribute('aria-label', english ? 'Ling’er 3D preview' : '灵儿 3D 预览')
      renderer.domElement.setAttribute('role', 'img')
      host.appendChild(renderer.domElement)
      const resize = () => {
        const edge = Math.min(host.clientWidth || 260, 320)
        renderer.setSize(edge, edge)
      }
      resize(); observer = new ResizeObserver(resize); observer.observe(host)
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      const animate = (time) => {
        if (controller.signal.aborted || contextLost) return
        const energy = mouthRef?.current || 0
        const currentExpr = expressionRef?.current
        const merged = currentExpr
          ? { ...currentExpr, jawOpen: Math.max(currentExpr.jawOpen || 0, energy) }
          : { jawOpen: energy, speaking: energy > 0.04 }
        const applied = rig.update(merged, time, { reducedMotion: reduced })
        renderer.render(scene, camera)
        renderer.domElement.dataset.mouth = String(Math.round(applied.jawOpen * 100))
        renderer.domElement.dataset.headNod = String(Math.round(applied.headNod * 1000))
        renderer.domElement.dataset.viseme = applied.viseme
        renderer.domElement.dataset.speaking = applied.speaking ? 'true' : 'false'
        renderer.domElement.dataset.emotion = applied.emotion
        renderer.domElement.dataset.blink = String(Math.round(applied.blink * 100))
        frame = requestAnimationFrame(animate)
      }
      lost = (event) => {
        event.preventDefault()
        contextLost = true
        cancelAnimationFrame(frame)
        setState('ERROR')
      }
      restored = () => {
        if (controller.signal.aborted || !contextLost) return
        contextLost = false
        setState('READY')
        frame = requestAnimationFrame(animate)
      }
      // Three.js has already registered its own restore handler on this canvas.
      renderer.domElement.addEventListener('webglcontextlost', lost)
      renderer.domElement.addEventListener('webglcontextrestored', restored)
      frame = requestAnimationFrame(animate)
      setState('READY')
    }
    function disposeModel() {
      const previous = model
      model = null
      previous?.traverse((node) => {
        node.geometry?.dispose()
        const materials = Array.isArray(node.material) ? node.material : [node.material]
        materials.forEach((material) => material?.dispose())
      })
    }
    load().catch(failLoad).finally(() => clearTimeout(timer))
    return () => {
      clearTimeout(timer); controller.abort(); cancelAnimationFrame(frame); observer?.disconnect()
      renderer?.domElement.removeEventListener('webglcontextlost', lost)
      renderer?.domElement.removeEventListener('webglcontextrestored', restored)
      disposeModel(); portrait?.dispose(); portraitBitmap?.close()
      renderer?.dispose(); renderer?.domElement.remove()
    }
  }, [mouthRef, expressionRef, english, attempt])
  return <figure className="jdt-3d-stage">
    <div ref={container} className="jdt-3d-canvas" hidden={state !== 'READY'} style={{ aspectRatio: '1', width: '100%', maxWidth: 320, marginInline: 'auto', overflow: 'hidden', borderRadius: 16 }} />
    {state !== 'READY' && fallback}
    {state !== 'READY' && <p role="status">{state === 'ERROR'
      ? (english ? '3D unavailable. Text and voice remain available.' : '3D 暂不可用，仍可使用文字与语音。')
      : (english ? 'Loading 3D…' : '正在加载 3D…')}</p>}
    {state === 'ERROR' && <button type="button" className="jdt-quiet" onClick={() => setAttempt((value) => value + 1)}>
      {english ? 'Retry 3D preview' : '重新加载 3D'}
    </button>}
    <figcaption>{english ? 'Photo-based preview · pending review' : '照片建模预览 · 待审核'}</figcaption>
  </figure>
}
