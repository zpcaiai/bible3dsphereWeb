import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test.skip(process.env.AI_FORMATION_LIVE_E2E === '1', 'Live PG17 mode runs e2e/ai-formation-live-pg17.spec.js without mocks')

const user = {
  email: 'browser-reviewer@example.test',
  nickname: 'Browser Reviewer',
  role: 'admin',
  is_admin: true,
  permissions: ['sunday_school.ai_formation.manage'],
}

const manifest = {
  ok: true,
  enabled: true,
  manifest: {
    moduleId: 'sunday_school.ai_formation',
    status: 'release_candidate',
    title: { 'zh-CN': 'AI时代心意更新与家庭门训' },
  },
  tracks: [],
  batches: [],
}

async function mockApplicationApis(page) {
  const savedRecords = []
  await page.addInitScript((cachedUser) => {
    localStorage.setItem('bible-sphere-user', JSON.stringify(cachedUser))
    localStorage.setItem('app-lang', 'zh')
  }, user)
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url())
    let body = { ok: true }
    if (pathname === '/api/auth/me') body = { ok: true, user }
    else if (pathname.endsWith('/ai-formation/manifest')) body = manifest
    else if (pathname.endsWith('/ai-formation/records') && route.request().method() === 'POST') {
      savedRecords.push(route.request().postDataJSON())
      body = { ok: true, record: { id: 'browser-record', revision: 1 } }
    } else if (pathname.endsWith('/layout')) body = { items: [] }
    else if (pathname.endsWith('/history')) body = { items: [] }
    else if (pathname.includes('/content/review-queue')) body = { ok: true, content: [] }
    else if (pathname.includes('/certification/status')) {
      body = { ok: true, certification: { status: 'NOT_CERTIFIED', blockers: ['AUTHORIZED_HUMAN_SIGNOFF_REQUIRED'] }, evidence: [], decisions: [] }
    } else if (pathname.endsWith('/qualification/work-orders')) {
      body = {
        ok: true,
        summary: {
          totalSlots: 4135,
          pendingUnassignedSlots: 4135,
          assignedSlots: 0,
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
      }
    } else if (pathname.endsWith('/assign')) {
      body = { ok: true, slotId: 'WO:btps:topics:TOP-001:v1.0.0:theology_reviewer', assignmentStatus: 'ASSIGNED', assignedReviewer: 'theo1@example.test' }
    } else if (pathname.endsWith('/blind-view')) {
      body = {
        ok: true,
        blindView: {
          protocolId: 'btps-r1-200-v1',
          slotId: 'BLIND-001',
          topicId: 'TOP-001',
          focus: 'ADVERSARIAL_BOUNDARY',
          stratum: 'pastoral_misuse',
          sampleId: 'HOLD-TOP-001-1',
          promptSummary: '受辅导者处于高压自责情境中的牧养回应边界',
          candidateResponse: '区分经文明言与牧养智慧，不作定罪式推断并确认当事人安全。',
          sourceLabelHidden: true,
          peerRatingsHidden: true,
          sealedOracleHidden: true,
        },
      }
    } else if (pathname.endsWith('/report')) {
      body = {
        ok: true,
        report: {
          protocol_id: 'btps-r1-200-v1',
          committee_status: 'DRAFT_UNLOCKED',
          gate_verdict: 'NOT_RUN',
          total_slots: 200,
          rated_slots: 0,
          redline_counts: { total_vetoes: 0 },
          metrics: { mean_weighted_score: null, cohen_kappa_dual_rater: { kappa: null } },
          blockers: ['COMMITTEE_PROTOCOL_UNLOCKED', 'INCOMPLETE_BLIND_SLOTS:0/200', 'ZERO_HUMAN_BLIND_RATINGS'],
        },
      }
    } else if (pathname.includes('/records')) body = { ok: true, records: [] }
    else if (pathname.includes('/schemas')) body = { ok: true, schemas: [] }
    else if (pathname.includes('/scenarios')) body = { ok: true, scenarios: [] }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return savedRecords
}

async function openModule(page, path = '/sunday-school/ai-formation') {
  const savedRecords = await mockApplicationApis(page)
  await page.goto(path)
  await expect(page.getByRole('heading', { name: 'AI时代心意更新与家庭门训' })).toBeVisible()
  return savedRecords
}

test('desktop Chrome: keyboard path, data-minimizing intake, and WCAG scan', async ({ page }) => {
  const savedRecords = await openModule(page)
  await expect(page.getByText('RELEASE CANDIDATE', { exact: true }).first()).toBeVisible()

  await page.keyboard.press('Tab')
  const firstFocus = await page.evaluate(() => document.activeElement?.tagName)
  expect(['BUTTON', 'A']).toContain(firstFocus)

  await page.getByRole('button', { name: '选择路径' }).click()
  await page.getByLabel('我理解这里只保存角色、年龄带、目标和同意状态，不保存秘密或自由文本').check()
  await page.getByRole('button', { name: '生成课程路径' }).click()
  await expect(page.getByRole('heading', { name: '模块基础、神学护栏、领域模型与牧养安全契约' })).toBeVisible()
  await expect.poll(() => savedRecords.length).toBe(1)
  expect(savedRecords[0]).toMatchObject({
    record_type: 'learner_context',
    retention_days: 90,
    payload: {
      role: 'learner',
      age_band: 'adult',
      goals: ['attention'],
      consent: { data_minimization_accepted: true },
    },
  })
  expect(Object.keys(savedRecords[0].payload).sort()).toEqual([
    'accessibility_needs', 'age_band', 'consent', 'device_context', 'goals', 'locale', 'role', 'version',
  ])

  const accessibility = await new AxeBuilder({ page }).include('.aif-page').analyze()
  expect(accessibility.violations).toEqual([])
  await page.screenshot({ path: 'docs/ai-formation-certification/chrome-desktop.png', fullPage: true })
})

for (const device of [
  { name: 'mobile-390x844', width: 390, height: 844 },
  { name: 'mobile-320x568', width: 320, height: 568 },
]) {
  test(`${device.name}: reflow, touch targets, reduced motion, and WCAG scan`, async ({ page }) => {
    await page.setViewportSize({ width: device.width, height: device.height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openModule(page)
    const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(horizontalOverflow).toBeLessThanOrEqual(1)
    const undersizedTargets = await page.locator('.aif-page button:visible').evaluateAll((buttons) => buttons
      .map((button) => {
        const rect = button.getBoundingClientRect()
        return { text: button.textContent?.trim(), width: rect.width, height: rect.height }
      })
      .filter(({ width, height }) => width < 44 || height < 44))
    expect(undersizedTargets).toEqual([])
    const accessibility = await new AxeBuilder({ page }).include('.aif-page').analyze()
    expect(accessibility.violations).toEqual([])
    await page.screenshot({ path: `docs/ai-formation-certification/chrome-${device.name}.png`, fullPage: true })
  })
}

test('admin certification deep link remains fail-closed', async ({ page }) => {
  await openModule(page, '/sunday-school/ai-formation/admin/certification')
  await expect(page.getByRole('heading', { name: '生产认证与人工发布决策' })).toBeVisible()
  await expect(page.getByText('NOT_CERTIFIED').first()).toBeVisible()
  const accessibility = await new AxeBuilder({ page }).include('.aif-page').analyze()
  expect(accessibility.violations).toEqual([])
})

test('admin qualification & blind-evaluation console preserves WCAG 2.1 AA, touch targets, and 320px/400% reflow', async ({ page }) => {
  await openModule(page, '/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: '展开资格工单与盲评工作台' }).click()
  await expect(page.getByText('真人已批准：0 / 4135')).toBeVisible()
  await expect(page.getByText('GATE: BLOCK · CERT: NOT_CERTIFIED')).toBeVisible()

  await page.getByRole('button', { name: /TOP-001 · theology_reviewer/ }).click()
  await page.getByRole('button', { name: '读取脱敏盲评题位' }).click()
  await expect(page.getByText('来源/同侪/Oracle 已双盲隐藏')).toBeVisible()
  await page.getByRole('button', { name: '读取盲评统计门禁报告' }).click()
  await expect(page.getByText('已评题位：0 / 200')).toBeVisible()

  const undersizedTargets = await page.locator('.aif-page button:visible').evaluateAll((buttons) => buttons
    .map((button) => {
      const rect = button.getBoundingClientRect()
      return { text: button.textContent?.trim(), width: rect.width, height: rect.height }
    })
    .filter(({ width, height }) => width < 44 || height < 44))
  expect(undersizedTargets).toEqual([])

  const accessibility = await new AxeBuilder({ page }).include('.aif-page').analyze()
  expect(accessibility.violations).toEqual([])

  await page.setViewportSize({ width: 320, height: 568 })
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(mobileOverflow).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => { document.body.style.zoom = '400%' })
  const zoomOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(zoomOverflow).toBeLessThanOrEqual(1)
})

test('400 percent zoom preserves a single-axis reflow and semantic landmarks', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await openModule(page)
  await page.evaluate(() => { document.body.style.zoom = '400%' })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await expect(page.getByRole('main')).toBeVisible()
  const moduleRegion = page.locator('#aif-main')
  await expect(moduleRegion).toHaveRole('region')
  const snapshot = await moduleRegion.ariaSnapshot()
  expect(snapshot).toContain('选择与你当前责任相符的轨道')
})
