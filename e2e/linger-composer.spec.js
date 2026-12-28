import { expect, test } from '@playwright/test'

async function checkComposer(page, state) {
  // Compare against the card itself. Everything can fit within the viewport
  // while the last two rows still paint outside the card on a short laptop.
  const geometry = await page.locator('.jdt-conversation').evaluate((card) => {
    const bounds = card.getBoundingClientRect()
    const box = selector => card.querySelector(selector).getBoundingClientRect()
    const avatar = box('.jdt-compose-avatar-view')
    const input = box('textarea')
    const button = box('.jdt-send-row button')
    const help = box('.jdt-input-help')
    const log = box('.jdt-messages')
    return {
      screen: [innerWidth, innerHeight],
      bottomSpace: bounds.bottom - help.bottom,
      sendSpace: bounds.bottom - button.bottom,
      logHeight: log.height,
      avatarWidth: avatar.width,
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
  expect.soft(geometry.logHeight, where + ' history').toBeGreaterThanOrEqual(150)
  expect.soft(geometry.avatarWidth, where + ' avatar').toBe(96)
  expect.soft(geometry.inputGap, where + ' input').toBeGreaterThan(0)
  expect.soft(geometry.sendGap, where + ' send row').toBeGreaterThan(0)
  expect.soft(geometry.hintGap, where + ' keyboard hint').toBeGreaterThan(0)
  if (geometry.screen[0] <= 760) {
    expect.soft(geometry.sendWidth, where + ' full-width submit').toBeCloseTo(geometry.rowWidth, 0)
  }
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
    await expect(page.locator('[data-expressive="ready"] canvas')).toBeVisible({ timeout: 60_000 })
    const mobile = page.viewportSize().width <= 760
    for (const [width, height] of (mobile ? [[320, 640], [390, 844]] : [[1280, 920], [1280, 720], [800, 650]])) {
      await page.setViewportSize({ width, height })
      await checkComposer(page, 'voice')
    }

    await button(english ? 'Enable voice settings' : '开启语音设置').click()
    await expect(page.locator('.jdt-voice-controls')).toBeVisible()
    await checkComposer(page, 'settings')
    await button(english ? 'Hide voice settings' : '收起语音设置').click()
    await button(english ? 'Switch to text' : '切换文字').click()
    await draft.fill(english ? 'Test' : '测试')
    await expect(send).toBeDisabled()
    await page.locator('.jdt-consent input').check()
    await expect(send).toBeEnabled()
    await checkComposer(page, 'text')
    await draft.press('Tab')
    await expect(send).toBeFocused()
    await send.press('Enter')
    await expect(page.locator('.jdt-message.assistant p').first()).toContainText(reply.trim())
    await button(english ? 'Switch to voice' : '切换语音').click()
    await expect(voice).toBeVisible()
    await checkComposer(page, 'long reply')
    const log = page.locator('.jdt-messages')
    await expect.poll(() => log.evaluate(node => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop > 0 && node.scrollHeight > node.clientHeight
    })).toBe(true)
    expect(sent).toEqual([true])
    expect(audio).toEqual([])
  })
}
