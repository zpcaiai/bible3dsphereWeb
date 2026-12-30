import { expect, test } from '@playwright/test'

async function checkComposer(page, state) {
  // Compare against the card itself. Everything can fit within the viewport
  // while the last two rows still paint outside the card on a short laptop.
  const geometry = await page.locator('.jdt-conversation').evaluate((card) => {
    const bounds = card.getBoundingClientRect()
    const box = selector => card.querySelector(selector).getBoundingClientRect()
    const avatar = box('.jdt-compose-avatar-view')
    const model = box('.jdt-compose-avatar-actions select')
    const toggle = box('.jdt-compose-avatar-actions .jdt-3d-toggle')
    const avatarRow = box('.jdt-compose-avatar')
    const input = box('textarea')
    const button = box('.jdt-send-row button')
    const help = box('.jdt-input-help')
    const log = box('.jdt-messages')
    const voiceOverflow = Array.from(card.querySelectorAll('.jdt-compose-voice-help button'), action => {
      const row = action.parentElement.getBoundingClientRect()
      const rect = action.getBoundingClientRect()
      return Math.max(row.left - rect.left, rect.right - row.right,
        action.scrollWidth - action.clientWidth, action.scrollHeight - action.clientHeight)
    })
    return {
      screen: [innerWidth, innerHeight],
      voiceOverflow: Math.max(0, ...voiceOverflow),
      bottomSpace: bounds.bottom - help.bottom,
      sendSpace: bounds.bottom - button.bottom,
      logHeight: log.height,
      avatarWidth: avatar.width,
      controlOverflow: Math.max(avatar.right - model.left, model.right - avatarRow.right,
        model.bottom - toggle.top, toggle.right - avatarRow.right),
      controlAlignment: Math.max(Math.abs(model.left - toggle.left), Math.abs(model.right - toggle.right)),
      avatarTargetHeight: Math.min(model.height, toggle.height),
      inputGap: input.top - avatar.bottom,
      sendGap: button.top - input.bottom,
      hintGap: help.top - button.bottom,
      horizontalOverflow: Math.max(card.scrollWidth - card.clientWidth,
        document.documentElement.scrollWidth - innerWidth),
      sendWidth: button.width,
      rowWidth: box('.jdt-send-row').width,
    }
  })
  const where = state + ' ' + geometry.screen.join('×')
  expect.soft(geometry.bottomSpace, where + ' hint').toBeGreaterThanOrEqual(1)
  expect.soft(geometry.sendSpace, where + ' submit').toBeGreaterThanOrEqual(1)
  expect.soft(geometry.horizontalOverflow, where + ' width').toBeLessThanOrEqual(1)
  expect.soft(geometry.voiceOverflow, where + ' voice permission label').toBeLessThanOrEqual(1)
  expect.soft(geometry.logHeight, where + ' history').toBeGreaterThanOrEqual(150)
  expect.soft(geometry.avatarWidth, where + ' avatar').toBe(96)
  expect.soft(geometry.controlOverflow, where + ' 3D controls').toBeLessThanOrEqual(1)
  expect.soft(geometry.controlAlignment, where + ' 3D alignment').toBeLessThanOrEqual(1)
  expect.soft(geometry.avatarTargetHeight, where + ' 3D tap targets').toBeGreaterThanOrEqual(44)
  expect.soft(geometry.inputGap, where + ' input').toBeGreaterThan(0)
  expect.soft(geometry.sendGap, where + ' send row').toBeGreaterThan(0)
  expect.soft(geometry.hintGap, where + ' keyboard hint').toBeGreaterThan(0)
  if (geometry.screen[0] <= 760) {
    expect.soft(geometry.sendWidth, where + ' full-width submit').toBeCloseTo(geometry.rowWidth, 0)
  }
}

async function checkNarrowResize(page, state) {
  const original = page.viewportSize()
  // The label can wrap again as the window narrows without crossing a breakpoint.
  for (const width of [760, 390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await checkComposer(page, state)
  }
  await page.setViewportSize(original)
}

for (const lang of ['en', 'zh']) {
  test('Ling’er composer contains wrapped controls and scrolls long replies in ' + lang, async ({ page }) => {
    test.setTimeout(120_000)
    const english = lang === 'en'
    const reply = (english ? 'A line in the test conversation.\n' : '用于界面测试的一行消息。\n').repeat(50)
    const sent = []
    const audio = []
    await page.addInitScript(locale => localStorage.setItem('app-lang', locale), lang)
    await page.route('**/api/**', route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/api/auth/me') return route.fulfill({ status: 401, json: { ok: false } })
      if (path === '/api/agent/meta') {
        return route.fulfill({ json: { jdtConfigured: true, jdt: { voiceSelection: true, defaultVoiceGender: null } } })
      }
      if (path === '/api/agent/jdt/guest/chat') {
        sent.push(request.postDataJSON().consent)
        return route.fulfill({
          json: { agent: 'jdt', reply, state: 'DRAFT', sources: [], contentReviewState: 'UNREVIEWED_AI_DRAFT', speechApproved: false },
        })
      }
      if (path.includes('/tts') || path.includes('/speech/') || path.includes('/talking-video')) audio.push(path)
      return route.fulfill({ status: 503, json: { ok: false } })
    })

    await page.goto('/linger', { waitUntil: 'domcontentloaded' })
    const button = name => page.getByRole('button', { name, exact: true })
    const voice = page.getByRole('combobox', { name: english ? 'Reply voice' : '回答声线' })
    const send = page.locator('.jdt-send-row button')
    const draft = page.locator('.jdt-compose-form textarea')
    await expect(voice).toBeVisible()
    await expect(button(english ? 'Hold to talk' : '按住说话')).toBeDisabled()
    await expect(send).toBeDisabled()
    const avatar = page.getByRole('combobox', { name: english ? '3D avatar' : '3D 形象' })
    const portrait = page.locator('.jdt-3d-canvas canvas[data-speaking]')
    await expect(avatar).toHaveValue('portrait')
    await expect(portrait).toBeVisible({ timeout: 25_000 })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const review = await page.locator('.jdt-compose-avatar-view figcaption').evaluate(caption => {
      const text = caption.firstChild
      const suffix = text.data.split(' · ').at(-1)
      const range = document.createRange()
      range.setStart(text, text.length - suffix.length)
      range.setEnd(text, text.length)
      return { text: range.toString(), lines: range.getClientRects().length }
    })
    expect(review).toEqual({ text: english ? 'pending review' : '待审核', lines: 1 })
    await checkComposer(page, 'Ling’er portrait')
    await checkNarrowResize(page, 'Ling’er portrait')
    await button(english ? 'Close 3D preview' : '关闭 3D 预览').click()
    await expect(avatar).toHaveCount(0)
    await expect(portrait).toHaveCount(0)
    await button(english ? 'Enable 3D preview' : '启用 3D 预览').click()
    await expect(avatar).toHaveValue('portrait')
    await avatar.selectOption('expressive')
    await expect(page.locator('[data-expressive="ready"] canvas')).toBeVisible({ timeout: 60_000 })
    const allow = button(english ? 'Allow recording and transcription' : '同意录音转写')
    await expect(allow).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const mobile = page.viewportSize().width <= 760
    // A narrow desktop window reserves scrollbar space that a touch viewport can reclaim.
    // Also cross the layout breakpoint and return without remounting the composer.
    const sizes = mobile ? [[320, 640], [390, 844]] : [
      [1280, 920], [1280, 720], [800, 650], [761, 650], [760, 650], [320, 640], [1280, 720], [800, 650],
    ]
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      await expect(allow).toBeVisible()
      await checkComposer(page, 'voice')
    }

    await button(english ? 'Enable voice settings' : '开启语音设置').click()
    await expect(page.locator('.jdt-voice-controls')).toBeVisible()
    await checkComposer(page, 'settings')
    await checkNarrowResize(page, 'open settings')
    await button(english ? 'Hide voice settings' : '收起语音设置').click()
    await button(english ? 'Switch to text' : '切换文字').click()
    await draft.fill(english ? 'Test' : '测试')
    await expect(send).toBeDisabled()
    await page.locator('.jdt-consent input').check()
    await expect(send).toBeEnabled()
    await checkComposer(page, 'text')
    await checkNarrowResize(page, 'draft')
    await avatar.selectOption('portrait')
    await expect(portrait).toBeVisible({ timeout: 25_000 })
    await expect(draft).toHaveValue(english ? 'Test' : '测试')
    await expect(send).toBeEnabled()
    await draft.press('Tab')
    await expect(send).toBeFocused()
    await send.press('Enter')
    await expect(page.locator('.jdt-message.assistant p').first()).toContainText(reply.trim())
    await button(english ? 'Switch to voice' : '切换语音').click()
    await expect(voice).toBeVisible()
    await checkComposer(page, 'long reply')
    await checkNarrowResize(page, 'long reply')
    const log = page.locator('.jdt-messages')
    await expect.poll(() => log.evaluate(node => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop > 0 && node.scrollHeight > node.clientHeight
    })).toBe(true)
    expect(sent).toEqual([true])
    expect(audio).toEqual([])
  })
}
