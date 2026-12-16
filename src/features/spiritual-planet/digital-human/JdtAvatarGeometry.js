import { NEUTRAL_ANIMATION_FRAME, VISEME_SHAPES, extractVisemeTimeline } from './LocalPortraitVisemeAdapter'
import { emotionPose } from './ReplyEmotion'

export function validateAvatarManifest(manifest) {
  if (manifest.id !== 'xiaodi-original-preview-v1' || manifest.asset !== 'avatar-v1.glb'
    || !/^[a-f0-9]{64}$/.test(manifest.sha256) || manifest.reviewState !== 'PREVIEW_ONLY'
    || manifest.productionApproved !== false || !Number.isInteger(manifest.bytes)
    || manifest.bytes < 1 || manifest.bytes > 2 * 1024 * 1024) throw new Error('人物资产校验失败')
}

function clamp(value, min, max) {
  const num = Number.isFinite(value) ? value : 0
  return Math.max(min, Math.min(max, num))
}

function rememberBaseTransform(node) {
  if (!node.userData) node.userData = {}
  if (!node.userData.__jdtBase) {
    node.userData.__jdtBase = {
      px: node.position.x,
      py: node.position.y,
      pz: node.position.z,
      sx: node.scale.x,
      sy: node.scale.y,
      sz: node.scale.z,
      rx: node.rotation.x,
      ry: node.rotation.y,
      rz: node.rotation.z,
    }
  }
  return node.userData.__jdtBase
}

export function computeIdleBlink(timeMs = 0) {
  const t = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0)
  const cycle = t % 5400
  for (const center of [1900, 5120, 5300]) {
    const delta = Math.abs(cycle - center)
    if (delta <= 85) {
      return Number((1 - delta / 85).toFixed(3))
    }
  }
  return 0
}

export function classifyCueViseme(character, energy = 0) {
  const level = clamp(energy, 0, 1)
  const raw = String(character || '').trim()
  if (!raw) {
    if (level < 0.05) {
      return { ...NEUTRAL_ANIMATION_FRAME }
    }
    const viseme = level >= 0.52
      ? VISEME_SHAPES.OPEN
      : (level >= 0.28 ? VISEME_SHAPES.ROUNDED : VISEME_SHAPES.DENTAL)
    return {
      viseme,
      jawOpen: level,
      lipRound: viseme === VISEME_SHAPES.ROUNDED ? 0.72 : 0.16,
      lipPress: 0,
      blink: 0,
      gazeX: 0,
      gazeY: 0,
      speaking: true,
    }
  }
  const entry = extractVisemeTimeline(raw)[0]
  if (!entry || entry.viseme === VISEME_SHAPES.REST) {
    return {
      viseme: level >= 0.22 ? VISEME_SHAPES.DENTAL : VISEME_SHAPES.REST,
      jawOpen: Number((level * 0.45).toFixed(3)),
      lipRound: 0,
      lipPress: 0,
      blink: 0,
      gazeX: 0,
      gazeY: 0,
      speaking: level >= 0.06,
    }
  }
  const blendedJaw = entry.viseme === VISEME_SHAPES.BILABIAL
    ? Math.min(0.12, level * 0.25 + entry.jawOpen)
    : clamp(entry.jawOpen * 0.55 + level * 0.65, 0.12, 1)
  return {
    viseme: entry.viseme,
    jawOpen: Number(blendedJaw.toFixed(3)),
    lipRound: entry.lipRound,
    lipPress: entry.lipPress,
    blink: 0,
    gazeX: 0,
    gazeY: 0,
    speaking: true,
  }
}

export function applyMouth(scene, energy) {
  const mouth = scene.getObjectByName('Mouth')
  if (!mouth || mouth.morphTargetDictionary?.jawOpen === undefined) throw new Error('人物缺少嘴部变形')
  mouth.morphTargetInfluences[mouth.morphTargetDictionary.jawOpen] = clamp(energy, 0, 1)
}

function resolveExpression(state, timeMs, reducedMotion) {
  const rawJaw = Number.isFinite(state?.jawOpen) ? state.jawOpen : (Number.isFinite(state?.energy) ? state.energy : 0)
  const jawOpen = clamp(rawJaw, 0, 1)
  const lipRound = clamp(state?.lipRound, 0, 1)
  const lipPress = clamp(state?.lipPress, 0, 1)
  const speaking = Boolean(state?.speaking) || jawOpen > 0.04 || lipPress > 0.2
  const mood = state?.mood || (speaking ? 'SPEAKING' : 'IDLE')
  const viseme = state?.viseme || (
    !speaking
      ? VISEME_SHAPES.REST
      : (lipPress >= 0.5
        ? VISEME_SHAPES.BILABIAL
        : (lipRound >= 0.55 ? VISEME_SHAPES.ROUNDED : (jawOpen >= 0.52 ? VISEME_SHAPES.OPEN : VISEME_SHAPES.DENTAL)))
  )

  const t = Number.isFinite(timeMs) ? timeMs : 0
  const blink = reducedMotion
    ? 0
    : clamp(Number.isFinite(state?.blink) && state.blink > 0 ? state.blink : computeIdleBlink(t), 0, 1)
  const gazeX = reducedMotion
    ? 0
    : clamp(
      Number.isFinite(state?.gazeX) && (speaking || state.gazeX !== 0)
        ? state.gazeX
        : Math.sin(t / 1900) * 0.35,
      -1,
      1,
    )
  const gazeY = reducedMotion
    ? 0
    : clamp(
      Number.isFinite(state?.gazeY) && (speaking || state.gazeY !== 0)
        ? state.gazeY
        : (mood === 'THINKING' ? 0.28 : Math.cos(t / 2300) * 0.18),
      -0.6,
      0.6,
    )

  return { viseme, jawOpen, lipRound, lipPress, blink, gazeX, gazeY, speaking, mood, t }
}

export function applyAvatarExpression(scene, state = {}, timeMs = 0, { reducedMotion = false } = {}) {
  const { viseme, jawOpen, lipRound, lipPress, blink, gazeX, gazeY, speaking, mood, t } =
    resolveExpression(state, timeMs, reducedMotion)

  applyMouth(scene, viseme === VISEME_SHAPES.BILABIAL ? Math.min(0.1, jawOpen * 0.3) : jawOpen)
  const mouth = scene.getObjectByName('Mouth')
  const mouthBase = rememberBaseTransform(mouth)
  if (viseme === VISEME_SHAPES.BILABIAL) {
    mouth.scale.set(
      mouthBase.sx * (1.14 - lipPress * 0.06),
      mouthBase.sy * Math.max(0.36, 1 - lipPress * 0.58),
      mouthBase.sz * 0.94,
    )
    mouth.position.z = mouthBase.pz
  } else if (viseme === VISEME_SHAPES.ROUNDED) {
    mouth.scale.set(
      mouthBase.sx * Math.max(0.56, 1 - lipRound * 0.42),
      mouthBase.sy * (1.1 + jawOpen * 0.38),
      mouthBase.sz * (1.2 + lipRound * 0.36),
    )
    mouth.position.z = mouthBase.pz + lipRound * 0.008
  } else if (viseme === VISEME_SHAPES.OPEN) {
    mouth.scale.set(
      mouthBase.sx * 1.06,
      mouthBase.sy * (1.18 + jawOpen * 0.46),
      mouthBase.sz * 1.08,
    )
    mouth.position.z = mouthBase.pz + jawOpen * 0.004
  } else if (viseme === VISEME_SHAPES.DENTAL) {
    mouth.scale.set(
      mouthBase.sx * 1.15,
      mouthBase.sy * (0.95 + jawOpen * 0.24),
      mouthBase.sz * 0.98,
    )
    mouth.position.z = mouthBase.pz
  } else {
    const gentleSmile = mood === 'LISTENING' ? 1.05 : 1.01
    mouth.scale.set(mouthBase.sx * gentleSmile, mouthBase.sy, mouthBase.sz)
    mouth.position.z = mouthBase.pz
  }

  const eyes = []
  const highlights = []
  const brows = []
  let head = null
  let jacket = null
  scene.traverse((node) => {
    if (/^Eye(?:_\d+)?$/.test(node.name)) eyes.push(node)
    else if (/^EyeHighlight(?:_\d+)?$/.test(node.name)) highlights.push(node)
    else if (/^Brow(?:_\d+)?$/.test(node.name)) brows.push(node)
    else if (node.name === 'Head') head = node
    else if (node.name === 'Jacket') jacket = node
  })

  eyes.forEach((eye, idx) => {
    const base = rememberBaseTransform(eye)
    const asymBlink = clamp(blink * (idx === 0 ? 1 : 0.96), 0, 1)
    const smileSquint = speaking ? jawOpen * 0.07 : (mood === 'LISTENING' ? 0.05 : 0)
    eye.scale.set(
      base.sx * (1 + asymBlink * 0.06),
      base.sy * Math.max(0.08, 1 - asymBlink * 0.92 - smileSquint),
      base.sz,
    )
  })

  highlights.forEach((hi) => {
    const base = rememberBaseTransform(hi)
    hi.position.x = base.px + gazeX * 0.0075
    hi.position.y = base.py + gazeY * 0.0055
    hi.visible = blink < 0.72
  })

  brows.forEach((brow) => {
    const base = rememberBaseTransform(brow)
    const side = base.px < 0 ? -1 : 1
    let lift = 0
    let arch = 0
    if (speaking) {
      lift = jawOpen * 0.015 + (viseme === VISEME_SHAPES.OPEN || viseme === VISEME_SHAPES.ROUNDED ? 0.005 : 0.002)
      arch = -side * (0.04 + jawOpen * 0.08)
    } else if (mood === 'LISTENING') {
      lift = 0.01
      arch = -side * 0.05
    } else if (mood === 'THINKING') {
      lift = side < 0 ? 0.011 : 0.003
      arch = side < 0 ? 0.09 : -0.04
    }
    brow.position.y = base.py + (reducedMotion ? lift * 0.35 : lift)
    brow.rotation.z = base.rz + (reducedMotion ? 0 : arch)
  })

  if (head) {
    const base = rememberBaseTransform(head)
    if (reducedMotion) {
      head.position.y = base.py
      head.rotation.set(base.rx, base.ry, base.rz)
    } else {
      const breath = Math.sin(t / 1650)
      const speechNod = speaking ? jawOpen * 0.075 + Math.sin(t / 340) * 0.022 : 0
      const listenLean = mood === 'LISTENING' ? 0.032 : (mood === 'THINKING' ? -0.026 : 0)
      const tiltZ = speaking
        ? gazeX * 0.036 + Math.sin(t / 880) * 0.024
        : (mood === 'THINKING' ? 0.05 : Math.sin(t / 2800) * 0.012)
      head.position.y = base.py + breath * 0.008
      head.rotation.x = base.rx + speechNod + listenLean
      head.rotation.y = base.ry + gazeX * 0.085 + Math.sin(t / 2600) * 0.04
      head.rotation.z = base.rz + tiltZ
    }
  }

  if (jacket) {
    const base = rememberBaseTransform(jacket)
    if (reducedMotion) {
      jacket.scale.set(base.sx, base.sy, base.sz)
    } else {
      const breath = (Math.sin(t / 1650) + 1) * 0.5
      jacket.scale.set(
        base.sx * (1 + breath * 0.012),
        base.sy * (1 + breath * 0.006),
        base.sz * (1 + breath * 0.018),
      )
    }
  }

  return { viseme, jawOpen, blink, gazeX, gazeY, speaking, mood }
}

export function validatePortraitManifest(manifest) {
  if (manifest?.id !== 'jdt-linger-portrait-preview-v1' || manifest.asset !== 'linger-preview.glb'
    || manifest.sourcePortrait !== 'linger.webp' || !/^[a-f0-9]{64}$/.test(manifest.sha256)
    || manifest.sourcePortraitBytes !== 36256
    || manifest.sourcePortraitSha256 !== 'af8766578542b2930743392da70b780fd3c3f7fb5f98ef090076e5e8aec87b5f'
    || manifest.reviewState !== 'PREVIEW_ONLY' || manifest.productionApproved !== false
    || !Number.isInteger(manifest.bytes) || manifest.bytes < 1 || manifest.bytes > 2 * 1024 * 1024) {
    throw new Error('人物肖像资产校验失败')
  }
}

function anchorPortraitMotion(mesh, turnFace) {
  const { geometry, morphTargetDictionary, morphTargetInfluences } = mesh
  const position = geometry.getAttribute('position')
  const uv = geometry.getAttribute('uv')
  // glTF primitives can share accessors. Give each mesh its own deltas.
  const morphs = geometry.morphAttributes.position.map((target) => target.clone())
  geometry.morphAttributes.position = morphs
  const turn = turnFace ? position.clone() : null
  for (let index = 0; index < position.count; index++) {
    const u = uv.getX(index)
    const v = uv.getY(index)
    const distanceFromEdge = Math.min(u, 1 - u, v, 1 - v)
    const edgeBlend = clamp((distanceFromEdge - 0.035) / 0.165, 0, 1)
    // Fit the head in Ling’er’s square reference crop. Feather the pose and
    // facial morphs so their displacement stays inside the portrait silhouette.
    const headDistance = Math.hypot((u - 0.445) / 0.295, (v - 0.65) / 0.425)
    const blend = Math.min(edgeBlend, clamp((1 - headDistance) / 0.2, 0, 1))
    const motion = blend * blend * (3 - 2 * blend)
    for (const target of morphs) {
      target.setXYZ(index, target.getX(index) * motion, target.getY(index) * motion, target.getZ(index) * motion)
    }
    // First-order yaw displacement at the portrait's small turn angles.
    turn?.setXYZ(index, position.getZ(index) * motion, 0, -position.getX(index) * motion)
  }
  if (turn) {
    morphTargetDictionary.headTurn = morphs.length
    morphs.push(turn)
    morphTargetInfluences.push(0)
  }
}

const EMOTION_HOLD_MS = 700

export function bindPortraitExpression(scene) {
  const parts = []
  let material
  let cavity
  scene.traverse((node) => {
    if (!node.isMesh) return
    if (node.material.name === 'DavidPortrait') material = node.material
    if (node.name === 'OralCavity') cavity = node
    if (node.morphTargetDictionary) parts.push(node)
  })
  const required = ['jawOpen', 'lipRound', 'lipPress', 'dental', 'blink', 'browLift', 'gazeX', 'gazeY', 'headNod', 'headTilt']
  const surface = parts.find((node) => node.material === material)
  if (!material || !cavity || required.some((name) => surface?.morphTargetDictionary[name] === undefined)) {
    throw new Error('人物肖像缺少表情变形')
  }
  if (surface.morphTargetDictionary.headTurn === undefined) {
    for (const node of parts) anchorPortraitMotion(node, node === surface)
  }

  let headNod = 0
  let lastPoseTime
  // Speech has gaps between phonemes; hold the emphasis briefly so brows do not flicker.
  let heldEmotion
  let heldEmotionAt = -Infinity
  function update(state = {}, timeMs = 0, { reducedMotion = false } = {}) {
    const expression = resolveExpression(state, timeMs, reducedMotion)
    const { viseme, lipRound, lipPress, blink, gazeX, gazeY, speaking, mood, t } = expression
    const yaw = reducedMotion ? 0 : Math.sin(t / 3000) * 0.035
    const jawOpen = viseme === VISEME_SHAPES.BILABIAL ? Math.min(0.04, expression.jawOpen * 0.15) : expression.jawOpen
    if (speaking && state?.emotion) { heldEmotion = state.emotion; heldEmotionAt = t }
    const emotion = t - heldEmotionAt < EMOTION_HOLD_MS ? heldEmotion : undefined
    const pose = emotionPose(emotion)
    const browLift = clamp((speaking ? 0.1 + jawOpen * 0.34 : (mood === 'LISTENING' || mood === 'THINKING' ? 0.24 : 0)) + pose.browLift, 0, 1)
    // The jaw follows every sound. Ease the head toward the broader speech
    // rhythm, and cap elapsed time so a background tab cannot cause a jump.
    const elapsed = lastPoseTime === undefined ? 1000 / 60 : clamp(t - lastPoseTime, 0, 64)
    lastPoseTime = t
    const targetNod = speaking ? jawOpen * 0.58 * pose.nodGain : Math.sin(t / 1700) * 0.12
    const easeTime = targetNod > headNod ? 220 : 320
    headNod = reducedMotion ? 0 : headNod + (targetNod - headNod) * -Math.expm1(-elapsed / easeTime)
    const weights = {
      jawOpen,
      lipRound: viseme === VISEME_SHAPES.ROUNDED ? Math.max(0.42, lipRound) : 0,
      lipPress: viseme === VISEME_SHAPES.BILABIAL ? Math.max(0.5, lipPress) : 0,
      dental: viseme === VISEME_SHAPES.DENTAL ? 0.75 : 0,
      blink,
      browLift: reducedMotion ? browLift * 0.35 : browLift,
      gazeX: gazeX * (1 - blink),
      gazeY: gazeY * (1 - blink),
      headTurn: Math.sin(yaw),
      headNod,
      headTilt: reducedMotion ? 0 : (mood === 'THINKING' ? 0.6 : clamp(Math.sin(t / 3000) * 0.19 + pose.headTilt, -1, 1)),
    }
    for (const node of parts) {
      for (const [name, index] of Object.entries(node.morphTargetDictionary)) {
        node.morphTargetInfluences[index] = weights[name]
      }
    }
    // The closed lips occlude the interior. Hide it in repose to prevent the
    // interior silhouette from overlapping the face at an oblique angle.
    cavity.rotation.y = yaw
    cavity.visible = jawOpen > 0.08 && viseme !== VISEME_SHAPES.BILABIAL
    return { ...expression, jawOpen, headNod, emotion: emotion ?? 'NONE' }
  }

  return { material, update }
}
