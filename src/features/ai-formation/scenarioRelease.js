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

const CHOICES = new Set(['observe', 'pause', 'seek_help', 'repair', 'skip', 'complete'])

// PostgreSQL can distinguish two releases within one JavaScript millisecond.
function instant(value) {
  const match = typeof value === 'string' &&
    value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/)
  if (!match) throw new Error('Missing release instant')
  const time = Date.parse(match[1] + match[3]) * 1000 + Number((match[2] || '').padEnd(6, '0'))
  if (!Number.isSafeInteger(time)) throw new Error('Invalid release instant')
  return time
}

export function assertBinding(session, item) {
  const payload = session?.payload_json
  const source = payload?.practice_case_source
  if (typeof session?.id !== 'string' || !session.id ||
      payload?.scenario_id !== item.id || payload.scenario_version !== item.contentVersion ||
      Boolean(source) !== item.isPracticeCase ||
      (source && (source.content_id !== item.contentId || source.content_sha256 !== item.contentSha256))) {
    throw new Error('Stale scenario session')
  }
}

export function openSession({ session, scenario, choices }, item, records) {
  assertBinding(session, item)
  if (scenario?.id !== item.id || scenario.contentId !== item.contentId ||
      scenario.contentVersion !== item.contentVersion || scenario.contentSha256 !== item.contentSha256 ||
      session.status !== 'active' || session.revision !== 1 || instant(session.created_at) < instant(item.publishedAt)) {
    throw new Error('Inconsistent scenario start')
  }
  if (!Array.isArray(choices) || choices.some((choice) =>
    !CHOICES.has(choice?.id) || typeof choice.label !== 'string' || !choice.label.trim())) {
    throw new Error('Invalid scenario choices')
  }
  const ids = new Set(choices.map((choice) => choice.id))
  if (!ids.has('skip') || ids.size !== choices.length) throw new Error('Unsafe scenario choices')
  return {
    scenarioId: item.id, id: session.id, revision: session.revision, accepted: new WeakSet([records]),
    choices: choices.map(({ id, label }) => ({ id, label })),
  }
}
