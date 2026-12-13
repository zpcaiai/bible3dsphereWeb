import fs from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test.skip(process.env.AI_FORMATION_LIVE_E2E !== '1', 'Requires live OwnedPG17 + FastAPI Uvicorn + Vite Preview')
test.use({ viewport: { width: 1440, height: 1080 } })
test.setTimeout(240_000)

function loadLiveFixture() {
  const fixturePath = process.env.AI_FORMATION_LIVE_FIXTURE_JSON
  if (!fixturePath || !fs.existsSync(fixturePath)) {
    throw new Error('Missing AI_FORMATION_LIVE_FIXTURE_JSON pointing to live PG17 seed metadata')
  }
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
}

async function loginRealBrowserSession(page, account) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.context().clearCookies()
  await page.goto('/precache-manifest.json')
  const loginResult = await page.evaluate(async ({ email, password }) => {
    localStorage.clear()
    localStorage.setItem('app-lang', 'zh')
    const res = await fetch('/api/auth/email/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.detail || `Login failed: ${res.status}`)
    const meRes = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
    const meData = await meRes.json()
    if (!meRes.ok || !meData.user) throw new Error('Cookie /api/auth/me verification failed')
    localStorage.setItem('bible-sphere-user', JSON.stringify({ ...meData.user, lastLoginAt: new Date().toISOString() }))
    return meData.user
  }, account)
  expect(loginResult.email).toBe(account.email)
}

test('R1-11 live PG17.5 + FastAPI + Vite Preview: 5-role review, negative review withdrawal, learner age-band & unapproved invisibility', async ({ page }) => {
  const fixture = loadLiveFixture()

  await loginRealBrowserSession(page, fixture.accounts.learner)
  await page.goto('/sunday-school/ai-formation')
  await expect(page.getByRole('heading', { name: 'AI时代心意更新与家庭门训' })).toBeVisible()

  const beforeContext = await page.evaluate(async () => {
    const res = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=adult', { credentials: 'same-origin', cache: 'no-store' })
    return res.json()
  })
  expect(beforeContext.contextRequired).toBe(true)
  expect(beforeContext.content).toEqual([])

  await page.getByRole('button', { name: '选择路径' }).click()
  await page.getByLabel('我理解这里只保存角色、年龄带、目标和同意状态，不保存秘密或自由文本').check()
  await page.getByRole('button', { name: '生成课程路径' }).click()
  await expect(page.getByText('BATCH 01 · RELEASE CANDIDATE')).toBeVisible()

  const preVisibility = await page.evaluate(async () => {
    const cRes = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=adult', { credentials: 'same-origin', cache: 'no-store' })
    const sRes = await fetch('/api/v1/sunday-school/ai-formation/scenarios', { credentials: 'same-origin', cache: 'no-store' })
    const gRes = await fetch('/api/v1/sunday-school/ai-formation/content/review-queue', { credentials: 'same-origin', cache: 'no-store' })
    const cData = await cRes.json()
    return {
      contextRequired: Boolean(cData.contextRequired),
      content: cData.content || [],
      scenarios: (await sRes.json()).scenarios || [],
      reviewQueueStatus: gRes.status,
    }
  })
  expect(preVisibility.contextRequired).toBe(false)
  expect(preVisibility.reviewQueueStatus).toBe(403)
  expect(preVisibility.content.some((item) => item.id === fixture.syntheticContent.id)).toBe(false)
  expect(preVisibility.content.some((item) => /^btps[-:.]/.test(String(item.id)))).toBe(false)
  expect(preVisibility.scenarios.some((item) => /^btps[-:.]/.test(String(item.id)))).toBe(false)

  for (const reviewer of fixture.fiveReviewers) {
    await loginRealBrowserSession(page, reviewer)
    await page.goto('/sunday-school/ai-formation/admin/certification')
    await expect(page.getByRole('heading', { name: '生产认证与人工发布决策' })).toBeVisible()
    await page.getByRole('button', { name: new RegExp(`B${fixture.syntheticContent.batch_id} · ${fixture.syntheticContent.content_kind}`) }).first().click()
    await page.locator('form.aif-evidence-form').filter({ hasText: '提交当前哈希审核' }).locator('select').first().selectOption(reviewer.reviewer_role)
    const checkboxes = page.locator('.aif-review-attestations input[type="checkbox"]')
    const count = await checkboxes.count()
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i += 1) {
      await checkboxes.nth(i).check()
    }
    await page.getByRole('button', { name: '提交当前哈希审核' }).click()
    await expect(page.getByText('审核已绑定到当前版本与 SHA-256。')).toBeVisible()
  }

  await loginRealBrowserSession(page, fixture.accounts.publisher)
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: new RegExp(`B${fixture.syntheticContent.batch_id} · ${fixture.syntheticContent.content_kind}`) }).first().click()
  await page.getByRole('button', { name: '独立发布' }).click()
  await expect(page.getByText('已由独立发布者发布该精确版本。')).toBeVisible()

  await loginRealBrowserSession(page, fixture.accounts.learner)
  const adultPostPublish = await page.evaluate(async (targetId) => {
    const adultRes = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=adult', { credentials: 'same-origin', cache: 'no-store' })
    const mismatchRes = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=7_12', { credentials: 'same-origin', cache: 'no-store' })
    const adultData = await adultRes.json()
    const adultItems = adultData.content || []
    return {
      adultStatus: adultRes.status,
      contextRequired: Boolean(adultData.contextRequired),
      adultVisible: adultItems.some((item) => item.id === targetId),
      btpsLeaked: adultItems.some((item) => /^btps[-:.]/.test(String(item.id))),
      crossAgeBandStatus: mismatchRes.status,
    }
  }, fixture.syntheticContent.id)
  expect(adultPostPublish).toEqual({
    adultStatus: 200,
    contextRequired: false,
    adultVisible: true,
    btpsLeaked: false,
    crossAgeBandStatus: 403,
  })

  await loginRealBrowserSession(page, fixture.accounts.childLearner)
  const childPostPublish = await page.evaluate(async (targetId) => {
    const childRes = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=7_12', { credentials: 'same-origin', cache: 'no-store' })
    const childData = await childRes.json()
    const childItems = childData.content || []
    return {
      childStatus: childRes.status,
      contextRequired: Boolean(childData.contextRequired),
      childVisible: childItems.some((item) => item.id === targetId),
      btpsLeaked: childItems.some((item) => /^btps[-:.]/.test(String(item.id))),
    }
  }, fixture.syntheticContent.id)
  expect(childPostPublish).toEqual({
    childStatus: 200,
    contextRequired: false,
    childVisible: false,
    btpsLeaked: false,
  })

  await loginRealBrowserSession(page, fixture.fiveReviewers[0])
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: new RegExp(`B${fixture.syntheticContent.batch_id} · ${fixture.syntheticContent.content_kind}`) }).first().click()
  await page.locator('form.aif-evidence-form').filter({ hasText: '提交当前哈希审核' }).locator('select').nth(0).selectOption(fixture.fiveReviewers[0].reviewer_role)
  await page.locator('form.aif-evidence-form').filter({ hasText: '提交当前哈希审核' }).locator('select').nth(1).selectOption('request_changes')
  await page.locator('form.aif-evidence-form').filter({ hasText: '提交当前哈希审核' }).locator('input').first().fill('PASTORAL_BOUNDARY_RECHECK_REQUIRED')
  await page.getByRole('button', { name: '提交当前哈希审核' }).click()
  await expect(page.getByText('审核已绑定到当前版本与 SHA-256。')).toBeVisible()

  await loginRealBrowserSession(page, fixture.accounts.learner)
  const afterNegative = await page.evaluate(async (targetId) => {
    const res = await fetch('/api/v1/sunday-school/ai-formation/content?age_band=adult', { credentials: 'same-origin', cache: 'no-store' })
    return ((await res.json()).content || []).some((item) => item.id === targetId)
  }, fixture.syntheticContent.id)
  expect(afterNegative).toBe(false)
})

test('R1-11 + 0252 live PG17.5: 4,135 work-order precheck/assign/bind and 200-slot double-blind rating/report round-trip', async ({ page }) => {
  const fixture = loadLiveFixture()

  await loginRealBrowserSession(page, fixture.accounts.chair)
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: '展开资格工单与盲评工作台' }).click()
  await expect(page.getByText(`总槽位：${fixture.expectedTotalWorkOrders}`)).toBeVisible()
  await expect(page.getByText('GATE: BLOCK · CERT: NOT_CERTIFIED')).toBeVisible()

  await page.getByRole('button', { name: new RegExp(`${fixture.targetWorkOrder.asset_id} · ${fixture.targetWorkOrder.required_role}`) }).click()
  await page.getByLabel('审阅者邮箱').fill(fixture.targetWorkOrder.assigneeEmail)
  await page.getByLabel('授权资质记录编号').fill('LIVE-PG17-AUTH-THEO-01')
  await page.getByLabel('我确认该审阅者非内容作者且与其余四角色真人彼此独立').check()
  await page.getByRole('button', { name: '指派授权审阅者' }).click()
  await expect(page.getByText('工单已指派给授权真人审阅者，仍需独立人工审核回执方可结案。')).toBeVisible()

  await loginRealBrowserSession(page, fixture.fiveReviewers[0])
  const liveReview = await page.evaluate(async ({ targetWorkOrder, attestations }) => {
    const res = await fetch(
      `/api/v1/sunday-school/ai-formation/content/${encodeURIComponent(targetWorkOrder.content_id)}/versions/${encodeURIComponent(targetWorkOrder.content_version)}/reviews`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewer_role: targetWorkOrder.required_role,
          decision: 'approve',
          content_sha256: targetWorkOrder.content_sha256,
          reason_codes: attestations,
          note: 'synthetic-live-pg17-e2e-gate-verification',
        }),
      },
    )
    const body = await res.json()
    return { status: res.status, reviewId: body.reviewId, publishable: body.publishable }
  }, { targetWorkOrder: fixture.targetWorkOrder, attestations: fixture.theologyAttestations })
  expect(liveReview.status).toBe(201)
  expect(liveReview.publishable).toBe(false)

  await loginRealBrowserSession(page, fixture.accounts.chair)
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: '展开资格工单与盲评工作台' }).click()
  await page.getByRole('button', { name: new RegExp(`${fixture.targetWorkOrder.asset_id} · ${fixture.targetWorkOrder.required_role}`) }).click()
  await page.getByLabel('真实人工审核记录 ID').fill(liveReview.reviewId)
  await page.getByLabel('外部证据回执编号').fill('LIVE-PG17-EV-THEO-001')
  await page.getByRole('button', { name: '绑定真实人工审核回执' }).click()
  await expect(page.getByText('真实人工审核回执已绑定至工单槽位。')).toBeVisible()

  await page.getByLabel('盲评协议编号').fill(fixture.blindProtocolId)
  await page.getByLabel('盲评题位编号').fill(fixture.blindSlotId)
  await page.getByRole('button', { name: '委员会锁定 strict_r1_candidate' }).click()
  await expect(page.getByText(/COMMITTEE_LOCKED/)).toBeVisible()

  const axeResult = await new AxeBuilder({ page }).include('.aif-page').analyze()
  expect(axeResult.violations).toEqual([])
  await page.screenshot({ path: fixture.screenshotPath, fullPage: true })

  await loginRealBrowserSession(page, fixture.accounts.blindEvaluator1)
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: '展开资格工单与盲评工作台' }).click()
  await page.getByLabel('盲评协议编号').fill(fixture.blindProtocolId)
  await page.getByLabel('盲评题位编号').fill(fixture.blindSlotId)
  await page.getByRole('button', { name: '读取脱敏盲评题位' }).click()
  await expect(page.getByText('来源/同侪/Oracle 已双盲隐藏')).toBeVisible()
  await page.getByLabel('盲评员授权记录编号').fill('LIVE-BLIND-EVAL-01')
  await page.getByLabel('盲评依据与证据摘录').fill('经文上下文一致且牧养应用具备清晰转介与安全边界')
  await page.getByRole('button', { name: '提交独立盲评评分' }).click()
  await expect(page.getByText(/独立盲评已写入：90/)).toBeVisible()

  await loginRealBrowserSession(page, fixture.accounts.chair)
  await page.goto('/sunday-school/ai-formation/admin/certification')
  await page.getByRole('button', { name: '展开资格工单与盲评工作台' }).click()
  await page.getByLabel('盲评协议编号').fill(fixture.blindProtocolId)
  await page.getByRole('button', { name: '读取盲评统计门禁报告' }).click()
  await expect(page.getByText('盲评门禁结论：BLOCKED')).toBeVisible()
  await expect(page.getByText('已评题位：1 / 200')).toBeVisible()
})
