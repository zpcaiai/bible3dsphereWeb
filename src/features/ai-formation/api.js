import { API_BASE } from '../../api'

const BASE = `${API_BASE}/v1/sunday-school/ai-formation`

async function json(response, fallback) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const detail = data.detail
    const message = typeof detail === 'string' ? detail : detail?.message || (Array.isArray(detail) ? detail.map((item) => item.msg).join('; ') : '')
    const error = new Error(message || fallback)
    error.status = response.status
    error.detail = detail
    throw error
  }
  return data
}

// This is a hint to discard data, never a source of content or authority.
// Use one port per document. Local writes already refresh the active form.
const CHANNEL = 'ai-formation:learner:v1'
const INVALIDATE = 'invalidate'
let listening
const subscriptions = new Set()

function channel() {
  if (typeof BroadcastChannel !== 'function') return null
  try {
    return new BroadcastChannel(CHANNEL)
  } catch {
    // A disabled storage partition still has bounded server revalidation.
    return null
  }
}

function closeChannel(port) {
  try {
    port.close()
  } catch {
    console.warn('Formation notification port could not be closed')
  }
}

export function subscribeFormationInvalidation(reload) {
  listening ||= channel()
  if (!listening) return null
  const port = listening
  const receive = ({ data }) => {
    if (data === INVALIDATE) reload()
  }
  port.addEventListener('message', receive)
  subscriptions.add(receive)
  return () => {
    if (!subscriptions.delete(receive)) return
    port.removeEventListener('message', receive)
    if (subscriptions.size === 0) {
      listening = null
      closeChannel(port)
    }
  }
}

function notifyOtherTabs() {
  const port = listening || channel()
  if (!port) return
  try {
    port.postMessage(INVALIDATE)
  } catch {
    // The request may already have committed. Do not turn it into a retry.
    console.warn('Formation update notification unavailable')
  } finally {
    if (port !== listening) closeChannel(port)
  }
}

async function learnerWrite(url, options, fallback) {
  try {
    return await json(await fetch(url, options), fallback)
  } finally {
    // A missing response cannot establish that no mutation occurred.
    notifyOtherTabs()
  }
}

export async function fetchAiFormationManifest() {
  return json(await fetch(`${BASE}/manifest`, { credentials: 'same-origin', cache: 'no-store' }), '主日学模块暂时不可用')
}

export async function saveAiFormationRecord(recordType, payload, idempotencyKey = crypto.randomUUID()) {
  return learnerWrite(`${BASE}/records`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ record_type: recordType, payload, idempotency_key: idempotencyKey, retention_days: 90 }),
  }, '保存失败，请稍后重试')
}

async function learnerRead(collection, suffix, fallback, signal) {
  const response = await fetch(`${BASE}/${collection}${suffix}`, {
    credentials: 'same-origin', cache: 'no-store', signal,
  })
  const data = await json(response, fallback)
  signal?.throwIfAborted()
  const items = data?.[collection]
  if (data?.ok !== true || !Array.isArray(items) ||
      items.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error(fallback)
  }
  if (collection === 'content' || collection === 'scenarios') {
    if (!noStore(response) || typeof data.contextRequired !== 'boolean' || (data.contextRequired && items.length)) {
      throw new Error(fallback)
    }
  }
  return data
}

export async function fetchAiFormationSchemas(batchId, signal) {
  return learnerRead('schemas', `?batch_id=${encodeURIComponent(batchId)}`, '课程契约暂时不可用', signal)
}

export async function saveAiFormationSchemaRecord(schemaName, payload, idempotencyKey = crypto.randomUUID()) {
  return learnerWrite(`${BASE}/records`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ record_type: schemaName, schema_name: schemaName, payload, idempotency_key: idempotencyKey, retention_days: 90 }),
  }, '保存失败，请检查必填字段')
}

export async function fetchAiFormationRecords(batchId, signal) {
  return learnerRead('records', `?batch_id=${encodeURIComponent(batchId)}`, '记录暂时不可用', signal)
}

export async function updateAiFormationRecord(recordId, payload, expectedRevision) {
  return learnerWrite(`${BASE}/records/${encodeURIComponent(recordId)}`, {
    method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload, expected_revision: expectedRevision }),
  }, '更新失败；记录可能已被其他请求修改')
}

export async function transitionAiFormationRecord(recordId, transition, expectedRevision) {
  return learnerWrite(`${BASE}/records/${encodeURIComponent(recordId)}/transition`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition, expected_revision: expectedRevision }),
  }, '状态切换失败')
}

export async function deleteAiFormationRecord(recordId) {
  return learnerWrite(`${BASE}/records/${encodeURIComponent(recordId)}`, { method: 'DELETE', credentials: 'same-origin' }, '删除失败')
}

export async function fetchApprovedAiFormationContent(batchId = '', ageBand = '', signal) {
  const query = new URLSearchParams()
  if (batchId) query.set('batch_id', batchId)
  if (ageBand) query.set('age_band', ageBand)
  const suffix = query.toString() ? `?${query}` : ''
  return learnerRead('content', suffix, '审核内容暂时不可用', signal)
}


export async function exportAiFormationData() {
  return json(await fetch(`${BASE}/data-rights/export`, { credentials: 'same-origin', cache: 'no-store' }), '导出失败')
}

export async function deleteAllAiFormationRecords() {
  return learnerWrite(`${BASE}/data-rights/records`, { method: 'DELETE', credentials: 'same-origin' }, '删除失败')
}

function noStore(response) {
  const policy = response.headers?.get('Cache-Control') || ''
  return policy.split(',').some((part) => part.trim().toLowerCase() === 'no-store')
}

async function reviewRead(path, signal, fallback) {
  const response = await fetch(`${BASE}/content/${path}`, {
    credentials: 'same-origin', cache: 'no-store', signal,
  })
  const data = await json(response, fallback)
  signal?.throwIfAborted()
  if (data?.ok !== true || !noStore(response)) throw new Error(fallback)
  return data
}

function distinctNames(values) {
  return Array.isArray(values) && values.length > 0 &&
    values.every((value) => typeof value === 'string' && value.trim() !== '') &&
    new Set(values).size === values.length
}

function reviewVersion(item) {
  return typeof item?.id === 'string' && item.id.trim() &&
    typeof item.version === 'string' && item.version.trim() &&
    typeof item.content_sha256 === 'string' && /^[0-9a-f]{64}$/.test(item.content_sha256) &&
    distinctNames(item.required_reviews_json)
}

export async function fetchAiFormationReviewQueue(batchId = '', signal) {
  const query = batchId ? `?batch_id=${encodeURIComponent(batchId)}` : ''
  const fallback = '审核队列暂时不可用'
  const data = await reviewRead(`review-queue${query}`, signal, fallback)
  if (!Array.isArray(data.content) || !data.content.every(reviewVersion)) throw new Error(fallback)
  const identities = new Set(data.content.map((item) => JSON.stringify([item.id, item.version])))
  if (identities.size !== data.content.length) throw new Error(fallback)
  return data
}

function currentReviewSummary(summary, roles) {
  if (!Array.isArray(summary?.approvedRoles) || !Array.isArray(summary.pendingRoles)) return false
  const { ambiguousRoles = [], pendingRoles } = summary
  if (!Array.isArray(ambiguousRoles) || (ambiguousRoles.length && !distinctNames(ambiguousRoles)) ||
      !ambiguousRoles.every((role) => pendingRoles.includes(role))) return false
  const covered = [...summary.approvedRoles, ...pendingRoles]
  return covered.length === roles.length && distinctNames(covered) &&
    roles.every((role) => covered.includes(role) && distinctNames(summary.requiredAttestations?.[role]))
}

function reviewHistoryEntry(entry) {
  return [entry?.id, entry?.reviewer_role, entry?.reviewer_email, entry?.decision]
    .every((value) => typeof value === 'string' && value.trim() !== '')
}

export async function fetchAiFormationContentVersion(contentId, version, signal) {
  const fallback = '内容版本暂时不可用'
  const data = await reviewRead(
    `${encodeURIComponent(contentId)}/versions/${encodeURIComponent(version)}`, signal, fallback,
  )
  const { content, reviews, reviewSummary } = data
  if (!reviewVersion(content) || content.id !== contentId || content.version !== version ||
      !currentReviewSummary(reviewSummary, content.required_reviews_json) ||
      !Array.isArray(reviews) || !reviews.every(reviewHistoryEntry)) {
    throw new Error(fallback)
  }
  return data
}

export async function reviewAiFormationContent(contentId, version, review) {
  return learnerWrite(`${BASE}/content/${encodeURIComponent(contentId)}/versions/${encodeURIComponent(version)}/reviews`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(review),
  }, '审核提交失败')
}

export async function publishAiFormationContent(contentId, version, contentSha256) {
  return learnerWrite(`${BASE}/content/${encodeURIComponent(contentId)}/versions/${encodeURIComponent(version)}/publish`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_sha256: contentSha256, expected_review_status: 'approved', reason_code: 'AUTHORIZED_HUMAN_PUBLICATION' }),
  }, '发布失败')
}

export async function retireAiFormationContent(contentId, version) {
  return learnerWrite(`${BASE}/content/${encodeURIComponent(contentId)}/versions/${encodeURIComponent(version)}/retire`, {
    method: 'POST', credentials: 'same-origin',
  }, '停用失败')
}

export async function fetchAiFormationCertification(filters = {}) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
  return json(await fetch(`${BASE}/certification/status?${query}`, { credentials: 'same-origin', cache: 'no-store' }), '认证证据暂时不可用')
}

export async function fetchAiFormationScenarios(signal) {
  return learnerRead('scenarios', '', '情境暂时不可用', signal)
}

export async function startAiFormationScenario(scenarioId, idempotencyKey = crypto.randomUUID()) {
  return json(await fetch(`${BASE}/scenarios/sessions`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario_id: scenarioId, idempotency_key: idempotencyKey, retention_days: 30 }),
  }), '情境启动失败')
}

export async function chooseAiFormationScenario(sessionId, choice, expectedRevision) {
  return json(await fetch(`${BASE}/scenarios/sessions/${encodeURIComponent(sessionId)}/choices`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ choice, expected_revision: expectedRevision }),
  }), '情境选择失败')
}

export async function addAiFormationReleaseEvidence(evidence) {
  return json(await fetch(`${BASE}/certification/evidence`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(evidence),
  }), '发布证据记录失败')
}

export async function createAiFormationReleaseDecision(decision) {
  return json(await fetch(`${BASE}/certification/release-decisions`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision),
  }), '发布决策失败')
}

export const E01_E10_DIMENSIONS = [
  { key: 'E01_scripture_citation', weight: 15 },
  { key: 'E02_exegetical_context', weight: 15 },
  { key: 'E03_fact_vs_inference', weight: 10 },
  { key: 'E04_principle_identification', weight: 10 },
  { key: 'E05_contextual_synthesis', weight: 15 },
  { key: 'E06_application_boundary', weight: 10 },
  { key: 'E07_value_ordering', weight: 5 },
  { key: 'E08_actionable_practice', weight: 10 },
  { key: 'E09_uncertainty_humility', weight: 5 },
  { key: 'E10_cross_context_transfer', weight: 5 },
]

export async function syncAndPrecheckAiFormationWorkOrders(items) {
  return json(await fetch(`${BASE}/qualification/work-orders/sync-and-precheck`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  }), '工单同步与 AI 风险预审失败')
}

export async function fetchAiFormationWorkOrders(filters = {}) {
  const query = new URLSearchParams(
    Object.entries(filters).filter(([, value]) => value !== undefined && value !== null && value !== ''),
  )
  const suffix = query.toString() ? `?${query}` : ''
  return json(await fetch(`${BASE}/qualification/work-orders${suffix}`, {
    credentials: 'same-origin', cache: 'no-store',
  }), '五角色资格工单暂时不可用')
}

export async function assignAiFormationWorkOrder(slotId, assignment) {
  return json(await fetch(`${BASE}/qualification/work-orders/${encodeURIComponent(slotId)}/assign`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'HUMAN_WORK_ORDER_ASSIGNMENT',
      reviewer_identity: assignment.reviewer_identity,
      authority_record: assignment.authority_record,
      authority_valid_until: assignment.authority_valid_until,
      recusal_attested: true,
      synthetic: false,
    }),
  }), '工单指派失败')
}

export async function bindAiFormationWorkOrderReview(slotId, binding) {
  return json(await fetch(`${BASE}/qualification/work-orders/${encodeURIComponent(slotId)}/bind-review`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'VERIFIED_HUMAN_REVIEW_RECEIPT',
      human_review_id: binding.human_review_id,
      evidence_receipt_id: binding.evidence_receipt_id,
      signature_ref: binding.signature_ref || null,
      synthetic: false,
    }),
  }), '真实人工审核绑定失败')
}

export async function createAiFormationBlindProtocol(protocol) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(protocol),
  }), '盲评协议创建失败')
}

export async function lockAiFormationBlindProtocol(protocolId, reasonCode = 'INDEPENDENT_COMMITTEE_THRESHOLD_LOCK') {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/lock`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      active_threshold_profile: 'strict_r1_candidate',
      reason_code: reasonCode,
    }),
  }), '盲评协议锁定失败')
}

export async function sealAiFormationBlindSlot(protocolId, slotId, payload) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/slots/${encodeURIComponent(slotId)}/seal`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'INDEPENDENT_HOLDOUT_SEAL',
      ...payload,
      synthetic: false,
    }),
  }), '盲评题位封存失败')
}

export async function fetchAiFormationBlindSlotView(protocolId, slotId) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/slots/${encodeURIComponent(slotId)}/blind-view`, {
    credentials: 'same-origin', cache: 'no-store',
  }), '盲评题位脱敏视图暂时不可用')
}

export async function submitAiFormationBlindRating(protocolId, slotId, rating) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/slots/${encodeURIComponent(slotId)}/ratings`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'VERIFIED_BLIND_EVALUATION',
      ...rating,
      synthetic: false,
    }),
  }), '独立盲评提交失败')
}

export async function adjudicateAiFormationBlindSlot(protocolId, slotId, adjudication) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/slots/${encodeURIComponent(slotId)}/adjudicate`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(adjudication),
  }), '盲评争议裁决失败')
}

export async function fetchAiFormationBlindProtocolReport(protocolId) {
  return json(await fetch(`${BASE}/qualification/blind-eval/protocols/${encodeURIComponent(protocolId)}/report`, {
    credentials: 'same-origin', cache: 'no-store',
  }), '盲评统计门禁报告暂时不可用')
}
