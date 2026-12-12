import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { applyAvatarExpression, validateAvatarManifest } from './JdtAvatarGeometry'

const ASSETS = '/assets/digital-human/xiaodi/'

export default function JdtAvatarStage({ mouthRef, expressionRef, lang = 'zh' }) {
  const container = useRef(null)
  const [state, setState] = useState('LOADING')
  const english = lang === 'en'
  useEffect(() => {
    const controller = new AbortController()
    let renderer, scene, frame, observer, model, lost
    let alive = true
    const host = container.current
    async function load() {
      const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)
      if (!secure) throw new Error('HTTPS required')
      const manifestResponse = await fetch(`${ASSETS}provenance-v1.json`, { signal: controller.signal, cache: 'no-store' })
      if (!manifestResponse.ok) throw new Error('Manifest unavailable')
      const manifest = await manifestResponse.json(); validateAvatarManifest(manifest)
      const assetResponse = await fetch(`${ASSETS}${manifest.asset}`, { signal: controller.signal })
      if (!assetResponse.ok) throw new Error('Asset unavailable')
      const bytes = await assetResponse.arrayBuffer()
      if (bytes.byteLength !== manifest.bytes) throw new Error('Asset length mismatch')
      const byteView = new Uint8Array(bytes)
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', byteView)), (b) => b.toString(16).padStart(2, '0')).join('')
      if (digest !== manifest.sha256) throw new Error('Asset digest mismatch')
      const gltf = await new GLTFLoader().parseAsync(byteView.slice().buffer, '')
      model = gltf.scene
      if (!alive) { disposeModel(); return }
      applyAvatarExpression(model, { jawOpen: 0 }, 0)
      scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20)
      camera.position.set(0, 1.1, 4.6); camera.lookAt(0, 1.05, 0)
      scene.add(new THREE.HemisphereLight('#e5fff3', '#233a64', 2.5))
      const light = new THREE.DirectionalLight('#fff1dc', 3); light.position.set(2, 4, 4); scene.add(light)
      scene.add(model)
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5))
      renderer.domElement.setAttribute('aria-label', english ? 'Xiaodi 3D preview' : '小迪 3D 预览')
      renderer.domElement.setAttribute('role', 'img')
      lost = (event) => { event.preventDefault(); if (alive) setState('ERROR'); cancelAnimationFrame(frame) }
      renderer.domElement.addEventListener('webglcontextlost', lost)
      host.appendChild(renderer.domElement)
      const resize = () => {
        const width = host.clientWidth || 260, height = host.clientHeight || 320
        renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix()
      }
      resize(); observer = new ResizeObserver(resize); observer.observe(host)
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      const animate = (time) => {
        if (!alive) return
        const energy = mouthRef?.current || 0
        const currentExpr = expressionRef?.current
        const merged = currentExpr
          ? { ...currentExpr, jawOpen: Math.max(currentExpr.jawOpen || 0, energy) }
          : { jawOpen: energy, speaking: energy > 0.04 }
        const applied = applyAvatarExpression(model, merged, time, { reducedMotion: reduced })
        model.rotation.y = reduced ? 0 : Math.sin(time / 3000) * 0.07
        renderer.render(scene, camera)
        renderer.domElement.dataset.mouth = String(Math.round(applied.jawOpen * 100))
        renderer.domElement.dataset.viseme = applied.viseme
        renderer.domElement.dataset.speaking = applied.speaking ? 'true' : 'false'
        renderer.domElement.dataset.blink = String(Math.round(applied.blink * 100))
        frame = requestAnimationFrame(animate)
      }
      frame = requestAnimationFrame(animate); setState('READY')
    }
    function disposeModel() {
      model?.traverse((node) => {
        node.geometry?.dispose()
        const materials = Array.isArray(node.material) ? node.material : [node.material]
        materials.forEach((material) => material?.dispose())
      })
    }
    load().catch(() => { if (alive && !controller.signal.aborted) setState('ERROR') })
    return () => {
      alive = false; controller.abort(); cancelAnimationFrame(frame); observer?.disconnect()
      renderer?.domElement.removeEventListener('webglcontextlost', lost)
      disposeModel(); renderer?.dispose(); renderer?.domElement.remove()
    }
  }, [mouthRef, expressionRef, english])
  return <figure className="jdt-3d-stage">
    <div ref={container} className="jdt-3d-canvas" style={{ height: 320, width: '100%' }} />
    {state !== 'READY' && <p role="status">{state === 'ERROR'
      ? (english ? '3D unavailable. Text and voice remain available.' : '3D 暂不可用，仍可使用文字与语音。')
      : (english ? 'Loading 3D…' : '正在加载 3D…')}</p>}
    <figcaption>{english ? 'Original 3D preview · 5-viseme lip-sync & expressions · pending asset review' : '原创 3D 预览 · 五音素口型与微表情同步 · 资产待审核'}</figcaption>
  </figure>
}
