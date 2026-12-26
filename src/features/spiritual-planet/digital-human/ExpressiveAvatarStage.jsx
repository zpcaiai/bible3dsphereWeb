import { useEffect, useRef, useState } from 'react'
import {
  MODEL_DOWNLOAD_IDLE_TIMEOUT_MS,
  missingMorphTargets,
  readBytesWithIdleTimeout,
  selectExpressiveModelVariant,
  validateExpressiveAvatarManifest,
} from './ExpressiveAvatarManifest'
import { applyVisemes, hasActiveViseme, planEmotionCue, visemesFromFrame } from './expressiveAvatarDriver'

// Budget for the manifest check and, separately, for parsing/initialising the model. The model
// download itself is bounded by stalls (no bytes for MODEL_DOWNLOAD_IDLE_TIMEOUT_MS), not by this.
const LOAD_TIMEOUT_MS = 45000

async function verifiedBytes(url, { bytes, sha256 }, signal, onProgress) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Asset unavailable')
  const data = await readBytesWithIdleTimeout(response, { expectedBytes: bytes, idleMs: MODEL_DOWNLOAD_IDLE_TIMEOUT_MS, signal, onProgress })
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) => b.toString(16).padStart(2, '0')).join('')
  if (digest !== sha256) throw new Error('Asset digest mismatch')
  return data
}

/**
 * Optional fully rigged avatar (TalkingHead + motion-engine). Renders `fallback` until the manifest,
 * review evidence, asset digest and required morph targets all check out, and again on any failure.
 * Lip-sync comes from HeadAudio's raw viseme values in `expressionRef`; the reply emotion cue drives
 * the held face and the head/hand gestures. Models must be uncompressed GLB (the site CSP does not
 * allow WebAssembly, which Draco and Meshopt need).
 */
export default function ExpressiveAvatarStage({ manifestUrl, expressionRef, fallback, lang = 'zh', allowDevOnly = false }) {
  const container = useRef(null)
  const [state, setState] = useState('CHECKING') // CHECKING and ABSENT render exactly the fallback
  const [tier, setTier] = useState('default')
  const [attempt, setAttempt] = useState(0)
  const [progress, setProgress] = useState(0) // 0-100 while the model downloads
  const english = lang === 'en'

  useEffect(() => {
    const controller = new AbortController()
    const host = container.current
    let head = null
    let engine = null
    let finished = false
    let absent = false
    setState('CHECKING')

    const cleanup = () => {
      try { engine?.dispose() } catch { /* already gone */ }
      try { head?.dispose() } catch { /* already gone */ }
      engine = null
      head = null
      if (host) host.replaceChildren()
    }
    const fail = () => {
      if (finished || controller.signal.aborted) return
      finished = true
      controller.abort()
      cleanup()
      setState(absent ? 'ABSENT' : 'ERROR')
    }
    let timer = setTimeout(fail, LOAD_TIMEOUT_MS)

    async function load() {
      const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)
      if (!secure) throw new Error('HTTPS required')
      const response = await fetch(manifestUrl, { signal: controller.signal, cache: 'no-cache' })
      // No committed manifest (404, or the SPA fallback page) simply means the feature is off.
      if (!response.ok || !/json/i.test(response.headers.get('content-type') || '')) { absent = true; throw new Error('No manifest') }
      const checked = validateExpressiveAvatarManifest(await response.json(), { allowDevOnly })
      if (!checked.ok) throw new Error(`Manifest rejected: ${checked.errors.join('; ')}`)
      const { manifest } = checked
      const connection = globalThis.navigator?.connection
      const variant = selectExpressiveModelVariant(manifest, {
        isMobileViewport: Boolean(globalThis.matchMedia?.('(max-width: 768px)')?.matches),
        saveData: connection?.saveData === true,
        effectiveType: connection?.effectiveType || '',
      })
      if (!variant) {
        absent = true
        setTier('save-data')
        throw new Error('Skipped on save-data connection')
      }
      setTier(variant.tier)
      setState('LOADING') // only now is anything user-visible
      setProgress(0)
      clearTimeout(timer) // the download is bounded by stalls instead (see verifiedBytes)
      let lastPct = -1
      const bytes = await verifiedBytes(variant.url, { bytes: variant.bytes, sha256: variant.sha256 }, controller.signal, (received, expected) => {
        // 10% steps: the status line is a live region, so finer updates would flood screen readers.
        const pct = Math.floor((10 * received) / expected) * 10
        if (pct !== lastPct && !controller.signal.aborted) { lastPct = pct; setProgress(pct) }
      })
      if (controller.signal.aborted) return
      timer = setTimeout(fail, LOAD_TIMEOUT_MS) // fresh budget for parsing and initialising the model
      const [{ TalkingHead }, { MotionEngine }] = await Promise.all([
        import('../../../vendor/talkinghead/talkinghead.mjs'),
        import('../../../vendor/motion-engine/index.js'),
      ])
      if (controller.signal.aborted) return
      const reduced = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
      head = new TalkingHead(host, {
        cameraView: 'head', cameraRotateEnable: false, showProgressBar: false, modelFPS: 30,
        // Reduced motion: flatten TalkingHead's idle body sway toward the reference pose (gestures are already off).
        modelMovementFactor: reduced ? 0 : 1,
        dracoEnabled: false, lipsyncModules: [], avatarMood: 'neutral',
      })
      await head.showAvatar({ url: variant.url, buffer: bytes.slice().buffer, body: manifest.body === 'M' ? 'M' : 'F', avatarMood: 'neutral', lipsyncLang: 'en' })
      if (controller.signal.aborted) { cleanup(); return }
      const missing = missingMorphTargets(Object.keys(head.mtAvatar || {}))
      if (missing.length) throw new Error(`Model lacks morph targets: ${missing.slice(0, 6).join(', ')}`)
      // TalkingHead's standing poses tuck the chin; level them (motion-engine's documented fix).
      try {
        head.poseTemplates.side.props['Head.rotation'].x = -0.05
        head.poseTemplates.hip.props['Head.rotation'].x = 0.1
      } catch { /* pose names differ in this model */ }

      let lastEmotion = 'NONE'
      // Set before MotionEngine so the engine wraps it and keeps it running.
      head.opt.update = () => {
        const expr = expressionRef?.current
        const visemes = hasActiveViseme(expr?.visemes) ? expr.visemes : visemesFromFrame(expr)
        const peak = applyVisemes(head.mtAvatar, visemes, { jaw: expr?.speaking ? expr.jawOpen : 0 })
        const emotion = expr?.emotion || 'NONE'
        for (const action of planEmotionCue(lastEmotion, emotion, { reducedMotion: reduced })) {
          if (action.channel === 'face') engine.face.play(action.name)
          else void engine.body.play(action.name)
        }
        lastEmotion = emotion
        host.dataset.peak = String(Math.round(peak * 100))
        host.dataset.speaking = expr?.speaking ? 'true' : 'false'
        host.dataset.emotion = emotion
      }
      engine = new MotionEngine(head, {})
      if (finished || controller.signal.aborted) { cleanup(); return }
      finished = true
      host.dataset.expressive = 'ready'
      setState('READY')
    }
    load().catch((error) => {
      // An absent manifest is the normal "feature off" case; anything else is a misconfiguration worth a log line.
      if (!absent && !controller.signal.aborted) console.warn('[expressive-avatar]', error?.message || error)
      fail()
    }).finally(() => clearTimeout(timer))

    return () => {
      finished = true
      clearTimeout(timer)
      controller.abort()
      cleanup()
    }
  }, [manifestUrl, expressionRef, allowDevOnly, attempt])

  // The fallback stays the first child at every step so it is never remounted (and the 3D preview
  // never reloads) when this stage turns out to be off or finishes loading.
  return (
    <>
      {state !== 'READY' && fallback}
      <figure className="jdt-3d-stage" data-expressive-avatar={state} data-expressive-tier={tier} hidden={state === 'CHECKING' || state === 'ABSENT'}>
      <div
        ref={container}
        className="jdt-3d-canvas"
        role="img"
        aria-label={english ? 'Ling’er expressive 3D avatar' : '灵儿 3D 表情数字人'}
        // Not `hidden`: the renderer needs real dimensions while the model loads.
        style={state === 'READY'
          ? { aspectRatio: '1', width: '100%', maxWidth: 320, marginInline: 'auto', overflow: 'hidden', borderRadius: 16 }
          : { position: 'absolute', left: -10000, top: 0, width: 320, height: 320, overflow: 'hidden', pointerEvents: 'none' }}
      />
      {state === 'LOADING' && <p role="status">{english
        ? `Loading expressive avatar…${progress > 0 && progress < 100 ? ` ${progress}%` : ''}`
        : `正在加载表情数字人…${progress > 0 && progress < 100 ? ` ${progress}%` : ''}`}</p>}
      {state === 'ERROR' && <p role="status">{english ? 'Expressive avatar unavailable. Using the standard preview.' : '表情数字人暂不可用，已使用标准预览。'}</p>}
      {state === 'ERROR' && (
        <button type="button" className="jdt-quiet" onClick={() => setAttempt((value) => value + 1)}>
          {english ? 'Retry' : '重试'}
        </button>
      )}
      </figure>
    </>
  )
}
