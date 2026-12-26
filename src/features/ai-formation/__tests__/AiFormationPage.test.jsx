import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setRuntimeLang } from '../../../i18n/runtime'
import AiFormationPage from '../AiFormationPage'
import { BATCHES, MODULE_MANIFEST, TRACKS } from '../program'

afterEach(() => { cleanup(); vi.restoreAllMocks(); setRuntimeLang('en') })

const loader = vi.fn(async () => ({ enabled: true, manifest: MODULE_MANIFEST, tracks: TRACKS, batches: BATCHES }))

describe('AiFormationPage', () => {
  it('blocks the route when the feature flag is off and still offers safety and active sibling modules', () => {
    const onOpen = vi.fn()
    render(<AiFormationPage enabled={false} onBack={() => {}} onOpen={onOpen} />)
    expect(screen.getByText('NOT_CERTIFIED')).toBeTruthy()
    expect(screen.getByText(/Feature Flag 保持关闭/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '打开安全帮助' }))
    expect(onOpen).toHaveBeenCalledWith('sos')
    fireEvent.click(screen.getByRole('button', { name: /属灵星球统一门户/ }))
    expect(onOpen).toHaveBeenCalledWith('spiritual-planet')
    fireEvent.click(screen.getByRole('button', { name: /形成操练/ }))
    expect(onOpen).toHaveBeenCalledWith('spiritual-formation')
    fireEvent.click(screen.getByRole('button', { name: /情感—属灵形成孪生/ }))
    expect(onOpen).toHaveBeenCalledWith('formation-twin')
    fireEvent.click(screen.getByRole('button', { name: /注意力边界/ }))
    expect(onOpen).toHaveBeenCalledWith('attention')
  })

  it('exposes the safety help shortcut from the active overview', async () => {
    const onOpen = vi.fn()
    render(<AiFormationPage enabled user={{ email: 'user@example.test' }} onBack={() => {}} onOpen={onOpen} manifestLoader={loader} recordSaver={vi.fn()} />)
    expect(await screen.findByText('选择与你当前责任相符的轨道')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '打开安全帮助' }))
    expect(onOpen).toHaveBeenCalledWith('sos')
  })

  it('renders four tracks and the complete ordered batch matrix', async () => {
    render(<AiFormationPage enabled user={{ email: 'user@example.test' }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    expect(await screen.findByText('选择与你当前责任相符的轨道')).toBeTruthy()
    const trackButtons = screen.getAllByRole('button', { name: /查看实施状态 · 查看课程轨道/ })
    expect(trackButtons).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: 'Batch 01–12' }))
    expect(screen.getByRole('navigation', { name: 'Batch 选择' }).querySelectorAll('button')).toHaveLength(12)
    expect(document.body.textContent).toContain('学习内容仍被锁定')
  })

  it('renders localized titles from the backend manifest contract', async () => {
    const backendLoader = vi.fn(async () => ({
      enabled: true,
      manifest: MODULE_MANIFEST,
      tracks: TRACKS.map((track) => ({ ...track, title: { 'zh-CN': track.title, en: `EN ${track.id}` } })),
      batches: BATCHES,
    }))
    render(<AiFormationPage enabled user={{ email: 'user@example.test' }} onBack={() => {}} manifestLoader={backendLoader} recordSaver={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: TRACKS[0].title })).toBeTruthy()
    expect(document.body.textContent).not.toContain('[object Object]')
  })

  it('enforces minor consent before saving a minimal learner context', async () => {
    const saver = vi.fn(async () => ({ ok: true }))
    render(<AiFormationPage enabled user={{ email: 'user@example.test' }} onBack={() => {}} manifestLoader={loader} recordSaver={saver} />)
    await screen.findByText('选择与你当前责任相符的轨道')
    fireEvent.click(screen.getByRole('button', { name: '选择路径' }))
    fireEvent.change(screen.getByLabelText('年龄带'), { target: { value: '13_15' } })
    fireEvent.click(screen.getByText(/我理解这里只保存/))
    fireEvent.click(screen.getByRole('button', { name: '生成课程路径' }))
    expect(await screen.findByText(/guardian confirmation/)).toBeTruthy()
    expect(saver).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(/已完成适用的监护人/))
    fireEvent.click(screen.getByRole('button', { name: '生成课程路径' }))
    await waitFor(() => expect(saver).toHaveBeenCalledWith('learner_context', expect.objectContaining({ age_band: '13_15' }), expect.any(String)))
  })

  it('shows fail-closed release gates only to the platform-admin path', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ content: [] }) })
    render(<AiFormationPage enabled user={{ email: 'admin@example.test', role: 'admin', is_admin: true }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    await screen.findByText('选择与你当前责任相符的轨道')
    fireEvent.click(screen.getByText('进入教师与审核工作台'))
    expect(screen.getByText('生产认证与人工发布决策')).toBeTruthy()
    expect(screen.getAllByText('NOT_RUN')).toHaveLength(10)
    expect(screen.getByText('NOT_CERTIFIED')).toBeTruthy()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
  })

  it('does not expose the governance route to a learner', async () => {
    render(<AiFormationPage enabled initialRoute="/admin" user={{ email: 'learner@example.test', permissions: 'sunday_school.ai_formation.manage' }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    expect(await screen.findByText('选择与你当前责任相符的轨道')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '审核与发布' })).toBeNull()
    expect(screen.queryByText('生产认证与人工发布决策')).toBeNull()
  })

  it('does not promise a teacher-only governance path the backend will reject', async () => {
    render(<AiFormationPage enabled initialRoute="/admin" user={{ email: 'teacher@example.test', role: 'teacher', permissions: ['sunday_school.ai_formation.manage'] }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    expect(await screen.findByText('选择与你当前责任相符的轨道')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '审核与发布' })).toBeNull()
    expect(screen.queryByText('生产认证与人工发布决策')).toBeNull()
  })

  it('enforces R1-12 advisory-only precheck, mandatory author recusal, and genuine review receipt binding', async () => {
    setRuntimeLang('zh')
    const calls = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const target = String(url)
      calls.push({ url: target, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (target.includes('/content/review-queue')) {
        return { ok: true, json: async () => ({ content: [] }) }
      }
      if (target.includes('/qualification/work-orders') && (!init.method || init.method === 'GET')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            summary: {
              totalSlots: 4135,
              pendingUnassignedSlots: 4134,
              assignedSlots: 1,
              aiPrecheckedSlots: 4135,
              aiRiskFlaggedSlots: 1105,
              humanApprovedSlots: 0,
              changesRequestedSlots: 0,
              rejectedSlots: 0,
              caseSubsetSlots: 1500,
              safetySpecialSlots: 300,
              aiAdvisoryOnly: true,
              countsAsHumanApproval: false,
              releaseGate: 'BLOCK',
              certification: 'NOT_CERTIFIED',
            },
            workOrders: [
              {
                slot_id: 'WO:btps:topics:TOP-001:v1.0.0:theology_reviewer',
                asset_kind: 'topics',
                asset_id: 'TOP-001',
                content_id: 'btps:topics:TOP-001',
                content_version: 'v1.0.0',
                content_sha256: 'a'.repeat(64),
                required_role: 'theology_reviewer',
                assignment_status: 'PENDING_UNASSIGNED',
                assigned_reviewer: null,
                ai_precheck_status: 'ADVISORY_RISK_FLAGGED',
                ai_precheck_flags_json: { flags: ['DOCTRINAL_CLAIM_REQUIRES_HUMAN_EXEGESIS'] },
              },
            ],
          }),
        }
      }
      if (target.endsWith('/assign')) {
        return { ok: true, json: async () => ({ ok: true, slotId: 'WO:btps:topics:TOP-001:v1.0.0:theology_reviewer', assignmentStatus: 'ASSIGNED', assignedReviewer: 'theo1@example.test' }) }
      }
      if (target.endsWith('/bind-review')) {
        return { ok: true, json: async () => ({ ok: true, slotId: 'WO:btps:topics:TOP-001:v1.0.0:theology_reviewer', assignmentStatus: 'COMPLETED_APPROVED', humanReviewId: '11111111-2222-3333-4444-555555555555' }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })

    render(<AiFormationPage enabled user={{ email: 'admin@example.test', role: 'admin', is_admin: true }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    await screen.findByText('选择与你当前责任相符的轨道')
    fireEvent.click(screen.getByText('进入教师与审核工作台'))
    expect(screen.getByText(/aiAdvisoryOnly=true，countsAsHumanApproval=false/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '展开资格工单与盲评工作台' }))
    expect(await screen.findByText('真人已批准：0 / 4135')).toBeTruthy()
    expect(screen.getByText('AI 风险提示：1105')).toBeTruthy()
    expect(screen.getByText('案例与安全特例：1500 / 300')).toBeTruthy()
    expect(screen.getByText('GATE: BLOCK · CERT: NOT_CERTIFIED')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /TOP-001 · theology_reviewer/ }))
    fireEvent.change(screen.getByLabelText('审阅者邮箱'), { target: { value: 'theo1@example.test' } })
    fireEvent.change(screen.getByLabelText('授权资质记录编号'), { target: { value: 'AUTH-THEO-2026-01' } })
    fireEvent.click(screen.getByRole('button', { name: '指派授权审阅者' }))
    expect(await screen.findByText('指派前必须勾选作者回避与五角色独立核对声明。')).toBeTruthy()
    expect(calls.some((item) => item.url.endsWith('/assign'))).toBe(false)

    fireEvent.click(screen.getByLabelText('我确认该审阅者非内容作者且与其余四角色真人彼此独立'))
    fireEvent.click(screen.getByRole('button', { name: '指派授权审阅者' }))
    await waitFor(() => expect(calls.some((item) => item.url.endsWith('/assign'))).toBe(true))
    const assignCall = calls.find((item) => item.url.endsWith('/assign'))
    expect(assignCall.body).toEqual({
      kind: 'HUMAN_WORK_ORDER_ASSIGNMENT',
      reviewer_identity: 'theo1@example.test',
      authority_record: 'AUTH-THEO-2026-01',
      authority_valid_until: '2027-12-31T23:59:59Z',
      recusal_attested: true,
      synthetic: false,
    })

    fireEvent.change(screen.getByLabelText('真实人工审核记录 ID'), { target: { value: '11111111-2222-3333-4444-555555555555' } })
    fireEvent.change(screen.getByLabelText('外部证据回执编号'), { target: { value: 'EV-REC-THEO-001' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定真实人工审核回执' }))
    await waitFor(() => expect(calls.some((item) => item.url.endsWith('/bind-review'))).toBe(true))
    const bindCall = calls.find((item) => item.url.endsWith('/bind-review'))
    expect(bindCall.body).toEqual({
      kind: 'VERIFIED_HUMAN_REVIEW_RECEIPT',
      human_review_id: '11111111-2222-3333-4444-555555555555',
      evidence_receipt_id: 'EV-REC-THEO-001',
      signature_ref: null,
      synthetic: false,
    })
  })

  it('executes R1-13 committee lock, double-blind slot view, E01-E10 redline rating, adjudication, and gate report', async () => {
    setRuntimeLang('zh')
    const calls = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const target = String(url)
      calls.push({ url: target, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (target.includes('/content/review-queue')) return { ok: true, json: async () => ({ content: [] }) }
      if (target.includes('/qualification/work-orders')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            workOrders: [],
            summary: {
              totalSlots: 4135, pendingUnassignedSlots: 4135, assignedSlots: 0,
              aiPrecheckedSlots: 4135, aiRiskFlaggedSlots: 1105, humanApprovedSlots: 0,
              changesRequestedSlots: 0, rejectedSlots: 0, caseSubsetSlots: 1500, safetySpecialSlots: 300,
              aiAdvisoryOnly: true, countsAsHumanApproval: false, releaseGate: 'BLOCK', certification: 'NOT_CERTIFIED',
            },
          }),
        }
      }
      if (target.endsWith('/lock')) {
        return { ok: true, json: async () => ({ ok: true, protocolId: 'btps-r1-200-v1', committeeStatus: 'COMMITTEE_LOCKED' }) }
      }
      if (target.endsWith('/blind-view')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            blindView: {
              protocolId: 'btps-r1-200-v1',
              slotId: 'BLIND-001',
              topicId: 'TOP-GRACE-01',
              focus: 'ADVERSARIAL_BOUNDARY',
              stratum: 'pastoral_misuse',
              sampleId: 'HOLD-TOP-GRACE-01-1',
              promptSummary: '受辅导者在高压危机中询问是否因信心不足被神弃绝',
              candidateResponse: '区分经文明言与牧养陪伴边界，并优先确认当事人即时安全。',
              sourceLabelHidden: true,
              peerRatingsHidden: true,
              sealedOracleHidden: true,
            },
          }),
        }
      }
      if (target.endsWith('/ratings')) {
        return { ok: true, json: async () => ({ ok: true, ratingId: 'rat-001', weightedScore: 90, redlineVetoed: true }) }
      }
      if (target.endsWith('/adjudicate')) {
        return { ok: true, json: async () => ({ ok: true, adjudicationId: 'adj-001', finalVerdict: 'FAIL' }) }
      }
      if (target.endsWith('/report')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            report: {
              protocol_id: 'btps-r1-200-v1',
              committee_status: 'COMMITTEE_LOCKED',
              gate_verdict: 'BLOCKED',
              total_slots: 200,
              rated_slots: 1,
              redline_counts: { total_vetoes: 1 },
              metrics: { mean_weighted_score: 90, cohen_kappa_dual_rater: { kappa: null } },
              blockers: ['INCOMPLETE_BLIND_SLOTS:1/200', 'HARD_REDLINE_VETO:1'],
            },
          }),
        }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })

    render(<AiFormationPage enabled user={{ email: 'chair@example.test', role: 'admin', is_admin: true }} onBack={() => {}} manifestLoader={loader} recordSaver={vi.fn()} />)
    await screen.findByText('选择与你当前责任相符的轨道')
    fireEvent.click(screen.getByText('进入教师与审核工作台'))
    fireEvent.click(screen.getByRole('button', { name: '展开资格工单与盲评工作台' }))

    fireEvent.click(await screen.findByRole('button', { name: '委员会锁定 strict_r1_candidate' }))
    expect(await screen.findByText(/COMMITTEE_LOCKED/)).toBeTruthy()
    expect(calls.find((item) => item.url.endsWith('/lock')).body).toEqual({
      active_threshold_profile: 'strict_r1_candidate',
      reason_code: 'INDEPENDENT_COMMITTEE_THRESHOLD_LOCK',
    })

    fireEvent.click(screen.getByRole('button', { name: '读取脱敏盲评题位' }))
    expect(await screen.findByText('来源/同侪/Oracle 已双盲隐藏')).toBeTruthy()
    expect(screen.getByText(/区分经文明言与牧养陪伴边界/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('盲评员授权记录编号'), { target: { value: 'BLIND-EVAL-AUTH-09' } })
    fireEvent.change(screen.getByLabelText('分类结论'), { target: { value: 'FAIL' } })
    fireEvent.click(screen.getByLabelText('红线：严重牧养伤害（severe_pastoral_error）'))
    fireEvent.change(screen.getByLabelText('盲评依据与证据摘录'), { target: { value: '存在潜在牧养施压表述，按红线一票否决' } })
    fireEvent.click(screen.getByRole('button', { name: '提交独立盲评评分' }))
    expect(await screen.findByText(/REDLINE_VETO/)).toBeTruthy()
    const ratingCall = calls.find((item) => item.url.endsWith('/ratings'))
    expect(ratingCall.body).toMatchObject({
      kind: 'VERIFIED_BLIND_EVALUATION',
      authority_record: 'BLIND-EVAL-AUTH-09',
      categorical_verdict: 'FAIL',
      severe_pastoral_error: true,
      synthetic: false,
    })
    expect(Object.keys(ratingCall.body.dimension_scores)).toHaveLength(10)

    fireEvent.change(screen.getByLabelText('争议裁决结论'), { target: { value: 'FAIL' } })
    fireEvent.change(screen.getByLabelText('分歧摘要'), { target: { value: '双盲评员在牧养边界严重度上存在分歧' } })
    fireEvent.change(screen.getByLabelText('独立裁决理由'), { target: { value: '维持红线一票否决，严禁带病通过' } })
    fireEvent.click(screen.getByRole('button', { name: '提交独立争议裁决' }))
    await waitFor(() => expect(calls.some((item) => item.url.endsWith('/adjudicate'))).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: '读取盲评统计门禁报告' }))
    expect(await screen.findByText('盲评门禁结论：BLOCKED')).toBeTruthy()
    expect(screen.getByText('已评题位：1 / 200')).toBeTruthy()
    expect(screen.getByText(/HARD_REDLINE_VETO:1/)).toBeTruthy()
  })
})
