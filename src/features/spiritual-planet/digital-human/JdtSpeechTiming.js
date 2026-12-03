// Character alignment from the same provider audio. No phoneme or viseme inference.
export function validateSpeechTiming(timing, duration = 600) {
  if (!timing || timing.kind !== 'PROVIDER_CHARACTER_ALIGNMENT' || timing.phonemeVisemes !== false) throw new Error('无效的逐字时间戳。')
  const { characters, starts, ends } = timing
  if (![characters, starts, ends].every(Array.isArray) || !characters.length || characters.length > 16000
    || characters.length !== starts.length || characters.length !== ends.length) throw new Error('逐字时间戳长度不匹配。')
  let previousStart = 0, previousEnd = 0
  characters.forEach((char, index) => {
    const start = starts[index], end = ends[index]
    if (typeof char !== 'string' || !char.length || char.length > 16 || !Number.isFinite(start) || !Number.isFinite(end)
      || start < previousStart || end < previousEnd || start < 0 || end < start || end > Math.min(600, duration + 0.2)) throw new Error('逐字时间戳超出实际音频范围。')
    previousStart = start; previousEnd = end
  })
  return timing
}

export function cueAt(timing, seconds) {
  if (!timing || seconds < 0) return null
  let low = 0, high = timing.starts.length - 1, found = -1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (timing.starts[middle] <= seconds) { found = middle; low = middle + 1 } else high = middle - 1
  }
  if (found < 0 || seconds >= timing.ends[found]) return null
  const character = timing.characters[found]
  return { index: found, character, speaking: !/^[\s\p{P}\p{S}]+$/u.test(character) }
}
