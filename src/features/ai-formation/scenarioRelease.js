export function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function eligibleScenarios(list, publications, contextRequired) {
  if (!list) return []
  if (list.contextRequired !== contextRequired) throw new Error('Learner context changed')
  const identifiers = new Set()
  return list.scenarios.map((item) => {
    const { id, title, trigger, formationTension, contentId, contentVersion, contentSha256 } = item
    const published = publications.get(JSON.stringify([contentId, contentVersion]))
    if (![id, title, trigger, formationTension].every(hasText) || identifiers.has(id) ||
        !published || published.content_sha256 !== contentSha256) {
      throw new Error('Inconsistent scenario release')
    }
    identifiers.add(id)
    return {
      id, title, trigger, formationTension, contentId, contentVersion, contentSha256,
      isPracticeCase: Boolean(item.caseContract), publishedAt: published.published_at,
    }
  })
}
