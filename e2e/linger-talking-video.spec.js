import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'

function buildSilentWavBytes(durationMs = 800, sampleRate = 8000) {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000)
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

test.describe('Ling’er turn-based talking video', () => {
  test('plays synced talking video for signed-in reply, caches in sessionStorage, and deletes user data', async ({ page }) => {
    await runLifecycle(page, false)
  })

  test('continues reading once when the optional player fails to load', async ({ page }) => {
    await runLifecycle(page, true)
  })

  test('a deletion in another tab stops the first upload with a simulated video service', async ({ page }) => {
    await runLifecycle(page, false, true)
  })

  async function runLifecycle(page, failPlayer, revoked = false) {
    test.setTimeout(120_000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    let talkingVideoPosts = 0
    let consentHeader
    let multipart
    let deleteCalls = 0
    const clipPath = '/api/v1/digital-human/talking-video/clips?clip=0123456789abcdef0123456789abcdef.mp4'
    let releaseRender
    const pendingRender = new Promise((resolve) => { releaseRender = resolve })
    const revision = '7'.repeat(32)
    let releaseDownload
    const pendingDownload = new Promise((resolve) => { releaseDownload = resolve })
    let downloads = 0
    let opened = 0
    let currentChecks = 0
    let uploadRevision
    let playerRequests = 0
    let releasePlayer
    const pendingPlayer = new Promise((resolve) => { releasePlayer = resolve })
    await page.route(/\/JdtTalkingVideoPlayer-[\w-]+\.js(?:\?.*)?$/, async (route) => {
      playerRequests += 1
      await pendingPlayer
      if (failPlayer) return route.abort('failed')
      return route.continue()
    })

    await page.addInitScript(() => {
      // Observe play() on real detached Audio elements, retaining native playback.
      const play = HTMLMediaElement.prototype.play
      window.audioStartFrames = []
      HTMLMediaElement.prototype.play = function (...args) {
        if (this instanceof HTMLAudioElement && this.src.startsWith('blob:')) {
          const frame = document.querySelector('[data-talking-video] video')
          window.audioStartFrames.push(frame ? {
            ready: frame.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
            width: frame.videoWidth, height: frame.videoHeight,
          } : null)
        }
        return Reflect.apply(play, this, args)
      }
      localStorage.setItem('app-lang', 'zh')
      localStorage.setItem('bible-sphere-user', JSON.stringify({
        id: 'u-e2e-1',
        email: 'e2e@example.com',
        username: 'E2E',
        lastLoginAt: new Date().toISOString(),
      }))
    })

    // Hide heavy 3D GLB so this test focuses deterministically on the talking-video lifecycle.
    const context = page.context()
    await context.route('**/assets/digital-human/expressive/manifest.json', (r) =>
      r.fulfill({ status: 404, contentType: 'text/plain', body: 'hidden' }))
    await context.route('**/api/auth/me', (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 'u-e2e-1', email: 'e2e@example.com' } }) }))
    await context.route('**/api/agent/meta', (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jdtConfigured: true, jdt: { voiceSelection: false } }) }))
    await page.route('**/api/agent/chat', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          agent: 'jdt',
          reply: '愿恩惠与平安常与你同在。',
          state: 'DRAFT',
          sources: [],
          contentReviewState: 'UNREVIEWED_AI_DRAFT',
          speechApproved: false,
        }),
      }))
    await page.route('**/api/tts', (r) =>
      r.fulfill({ status: 200, contentType: 'audio/wav', body: buildSilentWavBytes(2200) }))

    await page.goto('/linger', { waitUntil: 'domcontentloaded' })

    // Generate a genuine browser-decodable WebM clip in-page so <video> truly decodes & plays it.
    const webmBase64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 64
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#334155'
      ctx.fillRect(0, 0, 64, 64)
      const stream = canvas.captureStream(10)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
      const chunks = []
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
      const done = new Promise((resolve) => { recorder.onstop = resolve })
      recorder.start()
      await new Promise((r) => setTimeout(r, 350))
      ctx.fillStyle = '#475569'
      ctx.fillRect(0, 0, 64, 64)
      await new Promise((r) => setTimeout(r, 350))
      recorder.stop()
      await done
      const blob = new Blob(chunks, { type: 'video/webm' })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
      return btoa(binary)
    })
    const webmBuffer = Buffer.from(webmBase64, 'base64')

    const sha256 = createHash('sha256').update(webmBuffer).digest('hex')
    await page.route(`**${clipPath}`, async (r) => {
      downloads += 1
      expect(r.request().method()).toBe('GET')
      expect(r.request().headers()['x-linger-media-revision']).toBeUndefined()
      expect(r.request().headers()['x-linger-video-consent']).toBeUndefined()
      await pendingDownload
      return r.fulfill({ status: 200, contentType: 'video/webm', body: webmBuffer })
    })
    await context.route('**/api/v1/digital-human/talking-video/avatars/me', (r) => {
      if (r.request().method() === 'POST') {
        opened += 1
        expect(r.request().frame().page()).toBe(page)
        expect(r.request().headers()['x-linger-video-consent']).toBe('audio-portrait-v1')
        expect(r.request().headers()['x-linger-media-revision']).toBeUndefined()
        expect(r.request().postDataBuffer()).toBeNull()
        return r.fulfill({ status: 200, json: { revision } })
      }
      if (r.request().method() === 'GET') {
        currentChecks += 1
        expect(r.request().headers()['x-linger-video-consent']).toBe('audio-portrait-v1')
        expect(r.request().headers()['x-linger-media-revision']).toBe(revision)
        expect(r.request().postDataBuffer()).toBeNull()
        return deleteCalls > 0
          ? r.fulfill({ status: 409, json: { error: 'MEDIA_REVISION_EXPIRED' } })
          : r.fulfill({ status: 200, json: { current: true, revision } })
      }
      if (r.request().method() === 'DELETE') {
        expect(r.request().frame().page() === page).toBe(!revoked)
        deleteCalls += 1
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, deleted: true }) })
      }
      return r.continue()
    })
    await context.route('**/api/v1/digital-human/talking-video', async (r) => {
      if (r.request().method() === 'GET') {
        return r.fulfill({ status: 200, json: { schema: 'linger-video/v1', configured: true } })
      }
      if (r.request().method() === 'POST') {
        talkingVideoPosts += 1
        consentHeader = r.request().headers()['x-linger-video-consent']
        uploadRevision = r.request().headers()['x-linger-media-revision']
        multipart = r.request().postDataBuffer()?.toString('latin1')
        await pendingRender
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ videoUrl: clipPath, mimeType: 'video/webm', durationSec: 0.7, provider: 'ditto', sha256 }),
        })
      }
      return r.continue()
    })

    await page.getByRole('checkbox').first().check()
    const input = page.getByLabel('发给灵儿的消息')
    await input.fill('你好')
    await input.evaluate((el) => el.closest('form').requestSubmit())

    await expect(page.getByRole('button', { name: /朗读/ })).toHaveCount(2)
    const readBtn = page.getByRole('button', { name: /朗读/ }).last()
    await readBtn.click()
    await expect(page.getByRole('button', { name: /停止朗读/ }).last()).toBeVisible()
    await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
    expect(talkingVideoPosts).toBe(0)
    expect(opened).toBe(0)
    expect(downloads).toBe(0)
    const audioStarts = () => page.evaluate(() => window.audioStartFrames)
    expect(await audioStarts()).toEqual([null])
    const settings = page.getByRole('button', { name: '设置语音、记忆与工具' })
    await settings.click()
    const optIn = page.getByRole('checkbox', { name: /灵儿头像和朗读音频/ })
    await expect(optIn).not.toBeChecked()
    await optIn.check()
    await expect.poll(() => opened).toBe(1)
    expect(currentChecks).toBe(0)
    expect(talkingVideoPosts).toBe(0)
    expect(downloads).toBe(0)
    await settings.click()
    if (revoked) {
      const other = await context.newPage()
      other.on('pageerror', (error) => errors.push(error.message))
      try {
        await other.goto('/linger', { waitUntil: 'domcontentloaded' })
        await other.getByRole('button', { name: '设置语音、记忆与工具' }).click()
        other.once('dialog', (dialog) => dialog.accept())
        await other.getByRole('button', { name: '删除我的口型视频数据' }).click()
        await expect(other.getByText('已删除你的口型视频数据。')).toBeVisible()
        expect(deleteCalls).toBe(1)
        expect(currentChecks).toBe(0)
        expect(talkingVideoPosts).toBe(0)
      } finally {
        await other.close()
        await page.bringToFront()
      }
    }
    await readBtn.click()

    const video = page.getByLabel('灵儿说话视频')
    const skip = page.getByRole('button', { name: '直接朗读' })
    if (revoked) {
      try {
        await expect.poll(() => [currentChecks, talkingVideoPosts]).toEqual([1, 0])
        await expect.poll(audioStarts).toEqual([null, null])
        await expect(skip).toHaveCount(0)
        await expect(video).toBeHidden()
        await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
        await settings.click()
        await expect(optIn).not.toBeChecked()
        await expect(page.getByText('口型视频授权已失效，已切回普通朗读。需要时请重新勾选。')).toBeVisible()
        await settings.click()
        await readBtn.click()
        await expect.poll(audioStarts).toEqual([null, null, null])
        await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
        expect(await audioStarts()).toEqual([null, null, null])
        expect(opened).toBe(1)
        expect(deleteCalls).toBe(1)
        expect(currentChecks).toBe(1)
        expect(talkingVideoPosts).toBe(0)
        expect(downloads).toBe(0)
        expect(playerRequests).toBe(0)
        expect(errors).toEqual([])
      } finally {
        releaseRender()
        releaseDownload()
        releasePlayer()
      }
      return
    }
    try {
      await expect(skip).toBeVisible()
      await expect.poll(() => talkingVideoPosts).toBe(1)
      await expect(video).toBeHidden()
      await settings.click()
      await expect(page.getByText('正在生成语音', { exact: true })).toBeVisible()
    } finally {
      releaseRender()
    }
    try {
      await expect.poll(() => downloads).toBe(1)
      await expect(video).toBeHidden()
      await expect(skip).toBeVisible()
      await expect(page.getByText('正在生成语音', { exact: true })).toBeVisible()
    } finally {
      releaseDownload()
    }
    try {
      await expect.poll(() => playerRequests).toBe(1)
      await expect(skip).toBeVisible()
      await expect(video).toBeHidden()
      await expect(page.getByText('正在生成语音', { exact: true })).toBeVisible()
      expect(await audioStarts()).toEqual([null])
    } finally {
      releasePlayer()
    }
    if (failPlayer) {
      await expect.poll(audioStarts).toEqual([null, null])
      await expect(skip).toHaveCount(0)
      await expect(video).toBeHidden()
      await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
      expect(await audioStarts()).toEqual([null, null])
      await expect(optIn).not.toBeChecked()
      await expect(optIn).toBeDisabled()
      await expect(page.getByText('口型播放器加载失败，已停止视频上传。刷新页面后可重试。')).toBeVisible()
      await settings.click()
      await readBtn.click()
      await expect.poll(audioStarts).toEqual([null, null, null])
      await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
      await settings.click()
      await expect(optIn).not.toBeChecked()
      await expect(optIn).toBeDisabled()
      expect(await audioStarts()).toEqual([null, null, null])
      expect(playerRequests).toBe(1)
      expect(errors).toEqual([])
      expect(opened).toBe(1)
      expect(currentChecks).toBe(1)
      expect(talkingVideoPosts).toBe(1)
      expect(downloads).toBe(1)
      return
    }
    await expect(video).toBeVisible({ timeout: 15_000 })
    await expect(video).toHaveAttribute('src', /^blob:/)
    expect(currentChecks).toBe(1)
    await expect.poll(() => video.evaluate((el) => el.videoWidth)).toBe(64)
    expect(opened).toBe(1)
    expect(uploadRevision).toBe(revision)
    expect(downloads).toBe(1)
    await expect(skip).toHaveCount(0)
    await expect.poll(audioStarts).toEqual([null, { ready: true, width: 64, height: 64 }])
    expect(talkingVideoPosts).toBe(1)
    expect(consentHeader).toBe('audio-portrait-v1')
    expect(multipart).toContain('name="audio"')
    expect(multipart).toContain('name="portrait"')
    expect(multipart).not.toMatch(/name="(text|voiceId|portraitUrl|ownerId)"/)

    // Wait for natural completion -> returns cleanly to portrait/3D preview
    await expect(video).toBeHidden({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /停止朗读/ })).toHaveCount(0, { timeout: 15_000 })
    // Closing signed-in voice settings is a stop action. Only close after playback.
    await settings.click()

    // Verify opaque sessionStorage persistence without raw reply text
    const stored = await page.evaluate(() => sessionStorage.getItem('sp:linger:talking-video:v1'))
    expect(stored).toBeTruthy()
    expect(stored).toContain(clipPath)
    expect(stored).not.toContain('愿恩惠与平安')
    expect(stored).not.toContain(revision)
    expect(stored).not.toContain('blob:')

    // Delete talking-video data from voice settings panel
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: '设置语音、记忆与工具' }).click()
    await page.getByRole('button', { name: '删除我的口型视频数据' }).click()
    await expect(page.getByText('已删除你的口型视频数据。')).toBeVisible()
    await expect(optIn).not.toBeChecked()
    expect(deleteCalls).toBe(1)
    expect(await page.evaluate(() => sessionStorage.getItem('sp:linger:talking-video:v1'))).toBeNull()
    expect(opened).toBe(1)
    await optIn.check()
    await expect(page.getByText('已删除你的口型视频数据。')).toHaveCount(0)
    await expect.poll(() => opened).toBe(2)
    expect(deleteCalls).toBe(1)
    expect(talkingVideoPosts).toBe(1)
    expect(currentChecks).toBe(1)
    expect(downloads).toBe(1)
    expect(await audioStarts()).toEqual([null, { ready: true, width: 64, height: 64 }])
    expect(errors).toEqual([])
  }
})
