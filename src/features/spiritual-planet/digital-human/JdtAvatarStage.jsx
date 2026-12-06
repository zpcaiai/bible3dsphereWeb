import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { applyMouth, validateAvatarManifest } from './JdtAvatarGeometry'

const ASSETS = '/assets/digital-human/xiaodi/'

export default function JdtAvatarStage({ mouthRef, lang = 'zh' }) {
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
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), (b) => b.toString(16).padStart(2, '0')).join('')
      if (digest !== manifest.sha256) throw new Error('Asset digest mismatch')
      const gltf = await new GLTFLoader().parseAsync(bytes, '')
      model = gltf.scene
      if (!alive) { disposeModel(); return }
      applyMouth(model, 0)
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
        applyMouth(model, energy)
        model.rotation.y = reduced ? 0 : Math.sin(time / 3000) * 0.07
        renderer.render(scene, camera)
        renderer.domElement.dataset.mouth = String(Math.round(energy * 100))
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
  }, [mouthRef, english])
  return <figure className="jdt-3d-stage">
    <div ref={container} className="jdt-3d-canvas" style={{ height: 320, width: '100%' }} />
    {state !== 'READY' && <p role="status">{state === 'ERROR'
      ? (english ? '3D unavailable. Text and voice remain available.' : '3D 暂不可用，仍可使用文字与语音。')
      : (english ? 'Loading 3D…' : '正在加载 3D…')}</p>}
    <figcaption>{english ? 'Original 3D preview · audio-driven jaw · pending asset review' : '原创 3D 预览 · 音频驱动张嘴 · 资产待审核'}</figcaption>
  </figure>
}
