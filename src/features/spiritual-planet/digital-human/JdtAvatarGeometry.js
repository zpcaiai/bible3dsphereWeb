export function validateAvatarManifest(manifest) {
  if (manifest.id !== 'xiaodi-original-preview-v1' || manifest.asset !== 'avatar-v1.glb'
    || !/^[a-f0-9]{64}$/.test(manifest.sha256) || manifest.reviewState !== 'PREVIEW_ONLY'
    || manifest.productionApproved !== false || !Number.isInteger(manifest.bytes)
    || manifest.bytes < 1 || manifest.bytes > 2 * 1024 * 1024) throw new Error('人物资产校验失败')
}

export function applyMouth(scene, energy) {
  const mouth = scene.getObjectByName('Mouth')
  if (!mouth || mouth.morphTargetDictionary?.jawOpen === undefined) throw new Error('人物缺少嘴部变形')
  mouth.morphTargetInfluences[mouth.morphTargetDictionary.jawOpen] = Math.max(0, Math.min(1, Number.isFinite(energy) ? energy : 0))
}
