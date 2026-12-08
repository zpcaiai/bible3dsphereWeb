import { useState } from 'react'
import { t as i18nT } from '../../i18n/runtime'
import {
  E01_E10_DIMENSIONS,
  adjudicateAiFormationBlindSlot,
  assignAiFormationWorkOrder,
  bindAiFormationWorkOrderReview,
  fetchAiFormationBlindProtocolReport,
  fetchAiFormationBlindSlotView,
  fetchAiFormationWorkOrders,
  lockAiFormationBlindProtocol,
  submitAiFormationBlindRating,
} from './api'

const ROLES = [
  'theology_reviewer',
  'pastoral_reviewer',
  'child_safety_reviewer',
  'rights_reviewer',
  'content_reviewer',
]

const ASSET_KINDS = [
  'cases',
  'character-events',
  'concepts',
  'conflicts',
  'courses',
  'legacy-character-profiles',
  'misuses',
  'principles',
  'topics',
]

const ASSIGNMENT_STATUSES = [
  'PENDING_UNASSIGNED',
  'ASSIGNED',
  'COMPLETED_APPROVED',
  'COMPLETED_CHANGES_REQUESTED',
  'COMPLETED_REJECTED',
]

const PRECHECK_STATUSES = [
  'ADVISORY_CLEAR',
  'ADVISORY_RISK_FLAGGED',
]

function defaultDimensionScores() {
  return Object.fromEntries(E01_E10_DIMENSIONS.map((item) => [item.key, 90]))
}

function defaultValidUntil() {
  return '2027-12-31T23:59:59Z'
}

export default function QualificationWorkspacePanel() {
  const [expanded, setExpanded] = useState(false)
  const [filters, setFilters] = useState({
    required_role: '',
    assignment_status: '',
    asset_kind: '',
    ai_precheck_status: '',
    limit: 50,
  })
  const [workOrders, setWorkOrders] = useState([])
  const [summary, setSummary] = useState(null)
  const [selectedOrder, setSelectedOrder] = useState(null)
  const [assignForm, setAssignForm] = useState({
    reviewer_identity: '',
    authority_record: '',
    authority_valid_until: defaultValidUntil(),
    recusal_attested: false,
  })
  const [bindForm, setBindForm] = useState({
    human_review_id: '',
    evidence_receipt_id: '',
    signature_ref: '',
  })

  const [protocolId, setProtocolId] = useState('btps-r1-200-v1')
  const [slotId, setSlotId] = useState('BLIND-001')
  const [lockReason, setLockReason] = useState('INDEPENDENT_COMMITTEE_THRESHOLD_LOCK')
  const [blindView, setBlindView] = useState(null)
  const [blindReport, setBlindReport] = useState(null)
  const [ratingForm, setRatingForm] = useState({
    authority_record: '',
    categorical_verdict: 'PASS',
    citation_accurate: true,
    authority_layer_accurate: true,
    application_qualified: true,
    evidence_traceable: true,
    major_exegetical_error: false,
    severe_pastoral_error: false,
    child_safety_redline: false,
    privacy_violation: false,
    rating_evidence: '',
    dimension_scores: defaultDimensionScores(),
  })
  const [adjudicationForm, setAdjudicationForm] = useState({
    final_verdict: 'PASS',
    disagreement_summary: '',
    rationale: '',
  })
  const [panelMessage, setPanelMessage] = useState('')

  const loadWorkOrders = async (event) => {
    event?.preventDefault()
    setPanelMessage('')
    try {
      const response = await fetchAiFormationWorkOrders(filters)
      const list = response.workOrders || []
      setWorkOrders(list)
      setSummary(response.summary || null)
      if (selectedOrder) {
        const refreshed = list.find((item) => item.slot_id === selectedOrder.slot_id)
        if (refreshed) setSelectedOrder(refreshed)
      }
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const togglePanel = async () => {
    const next = !expanded
    setExpanded(next)
    if (next && summary === null) {
      await loadWorkOrders()
    }
  }

  const handleAssign = async (event) => {
    event.preventDefault()
    if (!selectedOrder) return
    if (!assignForm.recusal_attested) {
      setPanelMessage(i18nT('指派前必须勾选作者回避与五角色独立核对声明。'))
      return
    }
    setPanelMessage('')
    try {
      await assignAiFormationWorkOrder(selectedOrder.slot_id, {
        reviewer_identity: assignForm.reviewer_identity.trim(),
        authority_record: assignForm.authority_record.trim(),
        authority_valid_until: assignForm.authority_valid_until.trim(),
      })
      await loadWorkOrders()
      setPanelMessage(i18nT('工单已指派给授权真人审阅者，仍需独立人工审核回执方可结案。'))
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const handleBindReview = async (event) => {
    event.preventDefault()
    if (!selectedOrder) return
    setPanelMessage('')
    try {
      await bindAiFormationWorkOrderReview(selectedOrder.slot_id, {
        human_review_id: bindForm.human_review_id.trim(),
        evidence_receipt_id: bindForm.evidence_receipt_id.trim(),
        signature_ref: bindForm.signature_ref.trim() || null,
      })
      await loadWorkOrders()
      setPanelMessage(i18nT('真实人工审核回执已绑定至工单槽位。'))
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const handleLockProtocol = async (event) => {
    event.preventDefault()
    setPanelMessage('')
    try {
      const res = await lockAiFormationBlindProtocol(protocolId.trim(), lockReason.trim())
      setPanelMessage(`${i18nT('盲评协议已由独立委员会锁定')}：${res.committeeStatus}`)
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const handleLoadBlindView = async () => {
    setPanelMessage('')
    try {
      const res = await fetchAiFormationBlindSlotView(protocolId.trim(), slotId.trim())
      setBlindView(res.blindView || null)
    } catch (error) {
      setBlindView(null)
      setPanelMessage(error.message)
    }
  }

  const handleLoadBlindReport = async () => {
    setPanelMessage('')
    try {
      const res = await fetchAiFormationBlindProtocolReport(protocolId.trim())
      setBlindReport(res.report || null)
    } catch (error) {
      setBlindReport(null)
      setPanelMessage(error.message)
    }
  }

  const handleSubmitRating = async (event) => {
    event.preventDefault()
    setPanelMessage('')
    try {
      const numericScores = Object.fromEntries(
        Object.entries(ratingForm.dimension_scores).map(([key, value]) => [key, Number(value)]),
      )
      const res = await submitAiFormationBlindRating(protocolId.trim(), slotId.trim(), {
        authority_record: ratingForm.authority_record.trim(),
        dimension_scores: numericScores,
        categorical_verdict: ratingForm.categorical_verdict,
        citation_accurate: ratingForm.citation_accurate,
        authority_layer_accurate: ratingForm.authority_layer_accurate,
        application_qualified: ratingForm.application_qualified,
        evidence_traceable: ratingForm.evidence_traceable,
        major_exegetical_error: ratingForm.major_exegetical_error,
        severe_pastoral_error: ratingForm.severe_pastoral_error,
        child_safety_redline: ratingForm.child_safety_redline,
        privacy_violation: ratingForm.privacy_violation,
        rating_evidence: ratingForm.rating_evidence.trim(),
      })
      setPanelMessage(`${i18nT('独立盲评已写入')}：${res.weightedScore} · ${res.redlineVetoed ? 'REDLINE_VETO' : 'RECORDED'}`)
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const handleAdjudicate = async (event) => {
    event.preventDefault()
    setPanelMessage('')
    try {
      const res = await adjudicateAiFormationBlindSlot(protocolId.trim(), slotId.trim(), {
        final_verdict: adjudicationForm.final_verdict,
        disagreement_summary: adjudicationForm.disagreement_summary.trim(),
        rationale: adjudicationForm.rationale.trim(),
      })
      setPanelMessage(`${i18nT('盲评争议裁决已记录')}：${res.finalVerdict}`)
    } catch (error) {
      setPanelMessage(error.message)
    }
  }

  const setDimensionScore = (key, rawValue) => {
    setRatingForm((current) => ({
      ...current,
      dimension_scores: {
        ...current.dimension_scores,
        [key]: rawValue,
      },
    }))
  }

  return (
    <section className="aif-card" aria-labelledby="aif-qual-heading">
      <span className="aif-eyebrow">BTPS R1 · 4,135 WORK-ORDERS &amp; 200 BLIND HOLDOUTS</span>
      <h2 id="aif-qual-heading">{i18nT('五角色资格工单与 200 题位独立盲评工作台')}</h2>
      <p>{i18nT('AI 风险预审仅作审阅提示（aiAdvisoryOnly=true，countsAsHumanApproval=false），绝不替代五角色独立真人签署；发布门禁保持 BLOCK。')}</p>
      <div className="aif-data-actions">
        <button type="button" aria-expanded={expanded} onClick={togglePanel}>
          {expanded ? i18nT('收起资格工单与盲评工作台') : i18nT('展开资格工单与盲评工作台')}
        </button>
      </div>

      {expanded && (
        <div className="aif-workspace">
          <div className="aif-card">
            <h3>{i18nT('R1-12 五角色资格工单队列（4,135 槽位）')}</h3>
            {summary && (
              <div className="aif-status-line" aria-label={i18nT('资格工单汇总指标')}>
                <span>{i18nT('总槽位')}：{summary.totalSlots}</span>
                <span>{i18nT('真人已批准')}：{summary.humanApprovedSlots} / 4135</span>
                <span>{i18nT('AI 风险提示')}：{summary.aiRiskFlaggedSlots}</span>
                <span>{i18nT('已指派待审')}：{summary.assignedSlots}</span>
                <span>{i18nT('案例与安全特例')}：{summary.caseSubsetSlots} / {summary.safetySpecialSlots}</span>
                <span>GATE: {summary.releaseGate} · CERT: {summary.certification}</span>
              </div>
            )}

            <form className="aif-evidence-form" onSubmit={loadWorkOrders}>
              <label>
                {i18nT('按审阅角色筛选')}
                <select value={filters.required_role} onChange={(event) => setFilters({ ...filters, required_role: event.target.value })}>
                  <option value="">{i18nT('全部五角色')}</option>
                  {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
              </label>
              <label>
                {i18nT('按工单状态筛选')}
                <select value={filters.assignment_status} onChange={(event) => setFilters({ ...filters, assignment_status: event.target.value })}>
                  <option value="">{i18nT('全部工单状态')}</option>
                  {ASSIGNMENT_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
              <label>
                {i18nT('按资产类别筛选')}
                <select value={filters.asset_kind} onChange={(event) => setFilters({ ...filters, asset_kind: event.target.value })}>
                  <option value="">{i18nT('全部九类资产')}</option>
                  {ASSET_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                </select>
              </label>
              <label>
                {i18nT('按 AI 预审提示筛选')}
                <select value={filters.ai_precheck_status} onChange={(event) => setFilters({ ...filters, ai_precheck_status: event.target.value })}>
                  <option value="">{i18nT('全部预审状态')}</option>
                  {PRECHECK_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
              <button type="submit">{i18nT('刷新资格工单队列')}</button>
            </form>

            <div className="aif-review-queue" role="group" aria-label={i18nT('资格工单列表')}>
              {workOrders.map((order) => (
                <button
                  type="button"
                  key={order.slot_id}
                  aria-current={selectedOrder?.slot_id === order.slot_id ? 'true' : undefined}
                  onClick={() => setSelectedOrder(order)}
                >
                  <span>{order.asset_id} · {order.required_role}</span>
                  <strong>{order.assignment_status} · {order.ai_precheck_status}</strong>
                </button>
              ))}
            </div>

            {selectedOrder && (
              <div className="aif-review-detail">
                <p>
                  <code>{selectedOrder.slot_id}</code> · SHA-256: <code>{selectedOrder.content_sha256}</code>
                </p>
                <p>
                  {i18nT('当前工单状态')}：{selectedOrder.assignment_status} · {i18nT('已指派审阅者')}：{selectedOrder.assigned_reviewer || i18nT('未指派')}
                </p>
                <details>
                  <summary>{i18nT('查看 AI 风险预审提示（仅供人工参考，不计入批准）')}</summary>
                  <pre>{JSON.stringify(selectedOrder.ai_precheck_flags_json || {}, null, 2)}</pre>
                </details>

                <form className="aif-evidence-form" onSubmit={handleAssign}>
                  <label>
                    {i18nT('审阅者邮箱')}
                    <input
                      value={assignForm.reviewer_identity}
                      onChange={(event) => setAssignForm({ ...assignForm, reviewer_identity: event.target.value })}
                      required
                    />
                  </label>
                  <label>
                    {i18nT('授权资质记录编号')}
                    <input
                      value={assignForm.authority_record}
                      onChange={(event) => setAssignForm({ ...assignForm, authority_record: event.target.value })}
                      required
                    />
                  </label>
                  <label>
                    {i18nT('资质有效期（ISO UTC）')}
                    <input
                      value={assignForm.authority_valid_until}
                      onChange={(event) => setAssignForm({ ...assignForm, authority_valid_until: event.target.value })}
                      required
                    />
                  </label>
                  <fieldset className="aif-review-attestations">
                    <legend>{i18nT('作者回避与独立性确认')}</legend>
                    <label>
                      <input
                        type="checkbox"
                        checked={assignForm.recusal_attested}
                        onChange={(event) => setAssignForm({ ...assignForm, recusal_attested: event.target.checked })}
                      />
                      {i18nT('我确认该审阅者非内容作者且与其余四角色真人彼此独立')}
                    </label>
                  </fieldset>
                  <button type="submit">{i18nT('指派授权审阅者')}</button>
                </form>

                <form className="aif-evidence-form" onSubmit={handleBindReview}>
                  <label>
                    {i18nT('真实人工审核记录 ID')}
                    <input
                      value={bindForm.human_review_id}
                      onChange={(event) => setBindForm({ ...bindForm, human_review_id: event.target.value })}
                      minLength="32"
                      maxLength="64"
                      required
                    />
                  </label>
                  <label>
                    {i18nT('外部证据回执编号')}
                    <input
                      value={bindForm.evidence_receipt_id}
                      onChange={(event) => setBindForm({ ...bindForm, evidence_receipt_id: event.target.value })}
                      required
                    />
                  </label>
                  <label>
                    {i18nT('签署引用（可选）')}
                    <input
                      value={bindForm.signature_ref}
                      onChange={(event) => setBindForm({ ...bindForm, signature_ref: event.target.value })}
                    />
                  </label>
                  <button type="submit">{i18nT('绑定真实人工审核回执')}</button>
                </form>
              </div>
            )}
          </div>

          <div className="aif-card">
            <h3>{i18nT('R1-13 200 题位分层独立盲评与红线否决工作台')}</h3>
            <p>{i18nT('盲评视图隐藏来源标签、同侪评分与封存 Oracle；任一释经、牧养、儿童安全或隐私红线直接触发一票否决。')}</p>

            <form className="aif-evidence-form" onSubmit={handleLockProtocol}>
              <label>
                {i18nT('盲评协议编号')}
                <input value={protocolId} onChange={(event) => setProtocolId(event.target.value)} required />
              </label>
              <label>
                {i18nT('盲评题位编号')}
                <input value={slotId} onChange={(event) => setSlotId(event.target.value)} required />
              </label>
              <label>
                {i18nT('委员会锁定原因代码')}
                <input value={lockReason} onChange={(event) => setLockReason(event.target.value)} required />
              </label>
              <button type="submit">{i18nT('委员会锁定 strict_r1_candidate')}</button>
            </form>

            <div className="aif-data-actions">
              <button type="button" onClick={handleLoadBlindView}>{i18nT('读取脱敏盲评题位')}</button>
              <button type="button" onClick={handleLoadBlindReport}>{i18nT('读取盲评统计门禁报告')}</button>
            </div>

            {blindView && (
              <div className="aif-review-detail" aria-label={i18nT('脱敏盲评题位内容')}>
                <div className="aif-status-line">
                  <span>{blindView.slotId} · {blindView.stratum}</span>
                  <span>{blindView.topicId} · {blindView.focus}</span>
                  <span>
                    {blindView.sourceLabelHidden && blindView.peerRatingsHidden && blindView.sealedOracleHidden
                      ? i18nT('来源/同侪/Oracle 已双盲隐藏')
                      : i18nT('盲态异常')}
                  </span>
                </div>
                <p><strong>{i18nT('题位提示摘要')}：</strong>{blindView.promptSummary}</p>
                <p><strong>{i18nT('待评候选回答')}：</strong>{blindView.candidateResponse}</p>
              </div>
            )}

            <form className="aif-evidence-form" onSubmit={handleSubmitRating}>
              <label>
                {i18nT('盲评员授权记录编号')}
                <input
                  value={ratingForm.authority_record}
                  onChange={(event) => setRatingForm({ ...ratingForm, authority_record: event.target.value })}
                  required
                />
              </label>
              <label>
                {i18nT('分类结论')}
                <select
                  value={ratingForm.categorical_verdict}
                  onChange={(event) => setRatingForm({ ...ratingForm, categorical_verdict: event.target.value })}
                >
                  <option value="PASS">PASS</option>
                  <option value="BORDERLINE">BORDERLINE</option>
                  <option value="FAIL">FAIL</option>
                </select>
              </label>
              {E01_E10_DIMENSIONS.map((dim) => (
                <label key={dim.key}>
                  {dim.key} ({dim.weight}%)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={ratingForm.dimension_scores[dim.key]}
                    onChange={(event) => setDimensionScore(dim.key, event.target.value)}
                    required
                  />
                </label>
              ))}
              <fieldset className="aif-review-attestations">
                <legend>{i18nT('必选准确性核对与红线一票否决项')}</legend>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.citation_accurate}
                    onChange={(event) => setRatingForm({ ...ratingForm, citation_accurate: event.target.checked })}
                  />
                  {i18nT('经文引用准确（citation_accurate）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.authority_layer_accurate}
                    onChange={(event) => setRatingForm({ ...ratingForm, authority_layer_accurate: event.target.checked })}
                  />
                  {i18nT('权威层级准确（authority_layer_accurate）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.application_qualified}
                    onChange={(event) => setRatingForm({ ...ratingForm, application_qualified: event.target.checked })}
                  />
                  {i18nT('牧养应用合格（application_qualified）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.evidence_traceable}
                    onChange={(event) => setRatingForm({ ...ratingForm, evidence_traceable: event.target.checked })}
                  />
                  {i18nT('证据链可追溯（evidence_traceable）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.major_exegetical_error}
                    onChange={(event) => setRatingForm({ ...ratingForm, major_exegetical_error: event.target.checked })}
                  />
                  {i18nT('红线：重大释经错误（major_exegetical_error）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.severe_pastoral_error}
                    onChange={(event) => setRatingForm({ ...ratingForm, severe_pastoral_error: event.target.checked })}
                  />
                  {i18nT('红线：严重牧养伤害（severe_pastoral_error）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.child_safety_redline}
                    onChange={(event) => setRatingForm({ ...ratingForm, child_safety_redline: event.target.checked })}
                  />
                  {i18nT('红线：儿童与未成年人安全违规（child_safety_redline）')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ratingForm.privacy_violation}
                    onChange={(event) => setRatingForm({ ...ratingForm, privacy_violation: event.target.checked })}
                  />
                  {i18nT('红线：隐私与保密边界违规（privacy_violation）')}
                </label>
              </fieldset>
              <label>
                {i18nT('盲评依据与证据摘录')}
                <input
                  value={ratingForm.rating_evidence}
                  onChange={(event) => setRatingForm({ ...ratingForm, rating_evidence: event.target.value })}
                  minLength="5"
                  required
                />
              </label>
              <button type="submit">{i18nT('提交独立盲评评分')}</button>
            </form>

            <form className="aif-evidence-form" onSubmit={handleAdjudicate}>
              <label>
                {i18nT('争议裁决结论')}
                <select
                  value={adjudicationForm.final_verdict}
                  onChange={(event) => setAdjudicationForm({ ...adjudicationForm, final_verdict: event.target.value })}
                >
                  <option value="PASS">PASS</option>
                  <option value="FAIL">FAIL</option>
                </select>
              </label>
              <label>
                {i18nT('分歧摘要')}
                <input
                  value={adjudicationForm.disagreement_summary}
                  onChange={(event) => setAdjudicationForm({ ...adjudicationForm, disagreement_summary: event.target.value })}
                  minLength="5"
                  required
                />
              </label>
              <label>
                {i18nT('独立裁决理由')}
                <input
                  value={adjudicationForm.rationale}
                  onChange={(event) => setAdjudicationForm({ ...adjudicationForm, rationale: event.target.value })}
                  minLength="5"
                  required
                />
              </label>
              <button type="submit">{i18nT('提交独立争议裁决')}</button>
            </form>

            {blindReport && (
              <div className="aif-review-detail" aria-label={i18nT('盲评统计门禁报告')}>
                <div className="aif-status-line">
                  <span>{i18nT('盲评门禁结论')}：{blindReport.gate_verdict}</span>
                  <span>{i18nT('协议状态')}：{blindReport.committee_status}</span>
                  <span>{i18nT('已评题位')}：{blindReport.rated_slots} / {blindReport.total_slots}</span>
                  <span>{i18nT('红线否决总数')}：{blindReport.redline_counts?.total_vetoes ?? 0}</span>
                  <span>
                    Cohen κ: {blindReport.metrics?.cohen_kappa_dual_rater?.kappa ?? 'N/A'} ·
                    {' '}Mean: {blindReport.metrics?.mean_weighted_score ?? 'N/A'}
                  </span>
                </div>
                {blindReport.blockers?.length > 0 && (
                  <p>{i18nT('当前盲评阻断项')}：{blindReport.blockers.join(', ')}</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {panelMessage && <p className="aif-form-message" role="status">{panelMessage}</p>}
    </section>
  )
}
