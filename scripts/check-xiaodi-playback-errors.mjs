import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer, optimizeDeps, resolveConfig } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const recordingMode = process.argv[2] === '--recording'
const load1 = loadavg()[0]
assert.ok(load1 <= 32, `Chrome runner load1 ${load1} exceeds 32`)
const checkout = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const sources = ['JdtChat.jsx', 'JdtVoiceSession.js', 'JdtCapabilitiesPanel.jsx'].map(name =>
  `src/features/spiritual-planet/digital-human/${name}`)
const report = {
  checkout, nodePid: process.pid, load1, mode: recordingMode ? 'recording' : 'playback-errors', scenarios: [], pass: false,
  sources: Object.fromEntries(sources.map(file =>
    [file, createHash('sha256').update(readFileSync(join(root, file))).digest('hex')])),
}
const cacheDir = mkdtempSync(join(tmpdir(), 'xiaodi-playback-errors-'))
const fixturePath = '/__xiaodi-playback-errors'
const moduleId = 'virtual:xiaodi-playback-errors'
const resolvedModuleId = '\0' + moduleId
const options = {
  root, configFile: join(root, 'vite.config.js'), cacheDir,
  optimizeDeps: {
    noDiscovery: true, entries: [],
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'xiaodi-playback-errors-fixture',
    configureServer(server) {
      server.middlewares.use(fixturePath, async (_request, response, next) => {
        try {
          const html = await server.transformIndexHtml(fixturePath,
            `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Ling’er playback regression</title>
            <main id="root"></main><script type="module" src="/@id/__x00__${moduleId}"></script></html>`)
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.end(html)
        } catch (error) {
          next(error)
        }
      })
    },
    resolveId(id) {
      if (id === moduleId) return resolvedModuleId
    },
    load(id) {
      if (id !== resolvedModuleId) return
      return `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import JdtChat from '/src/features/spiritual-planet/digital-human/JdtChat.jsx';
        createRoot(document.getElementById('root')).render(
          React.createElement(JdtChat, { user: { email: 'xiaodi-playback@example.test' } })
        );`
    },
  }],
}

const scenarios = [
  {lang:'zh', consent:'我同意将本次对话发送给 AI 服务，并知晓上述边界。', configure:'设置语音、记忆与工具',
    panel:'语音、记忆与工具', prepare:'为新回答准备朗读（逐条核对确认）', input:'发给灵儿的消息', send:'发送 ↑',
    approve:'我已核对本条回答，同意发送给语音服务私下朗读。', read:'朗读本条回答', cancel:'取消语音', retry:'重试这条消息',
    mic:'同意麦克风录音并上传转写，识别后核对文字再发送。', start:'开始录音／监听打断', finish:'结束录音', locale:'zh-CN'},
  {lang:'en', consent:'I agree to send this conversation to the AI service and understand these boundaries.', configure:'Configure voice, memory and tools',
    panel:'Voice, memory and tools', prepare:'Prepare new answers for private playback (review each answer)', input:'Message to Ling’er', send:'Send ↑',
    approve:'I reviewed this answer; send it to the voice provider for private playback.', read:'Read this answer', cancel:'Cancel voice', retry:'Retry this message',
    mic:'Allow microphone recording and upload for transcription; review the text before sending.',
    start:'Start recording / listen to interrupt', finish:'Finish recording', locale:'en-US'},
]

function processExists(pid) {
  try { process.kill(pid, 0); return true } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}

async function exercise(browser, origin, scenario) {
  const chat = [], speech = []
  const row = {language:scenario.lang}
  report.scenarios.push(row)
  const speechToken = 'a'.repeat(43)
  const reply = (text) => ({agent:'jdt', reply:text, state:'DRAFT', contentReviewState:'UNREVIEWED_AI_DRAFT', speechApproved:false})
  const context = await browser.newContext({serviceWorkers:'block'})
  try {
    await context.addInitScript(lang => localStorage.setItem('app-lang', lang), scenario.lang)
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const ok = json => route.fulfill({json})
      if (url.pathname === '/api/agent/meta') return ok({jdtConfigured:true})
      if (url.pathname === '/api/agent/jdt/runtime') return ok({voice:{configured:true}})
      if (url.pathname === '/api/agent/jdt/memory') return ok({enabled:false, items:[]})
      if (url.pathname === '/api/agent/jdt/speech') {
        speech.push(request.postDataJSON())
        return route.fulfill({status:502,json:{detail:'Playback service unavailable'}})
      }
      if (url.pathname !== '/api/agent/chat') return route.abort('blockedbyclient')
      chat.push(request.postDataJSON())
      if (chat.length === 1) return ok({...reply('Earlier reply'), speechCandidate:{available:true,token:speechToken}})
      if (chat.length === 2) return route.fulfill({status:503,json:{detail:'Conversation service unavailable'}})
      return ok(reply('Text reply recovered'))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.goto(origin + fixturePath, { waitUntil: 'domcontentloaded' })
    await page.getByLabel(scenario.consent, {exact:true}).check()
    await page.getByRole('button', {name:scenario.configure,exact:true}).click()
    await page.getByText(scenario.panel, {exact:true}).click()
    await page.getByLabel(scenario.prepare, {exact:true}).check()
    const field = page.getByRole('textbox', {name:scenario.input,exact:true})
    const submit = page.getByRole('button', {name:scenario.send,exact:true})
    await field.fill('Earlier question')
    await submit.click()
    await page.getByText('Earlier reply', {exact:true}).waitFor()
    await page.getByLabel(scenario.approve, {exact:true}).check()
    await field.fill('Question to retry')
    await submit.click()
    const chatAlert = page.getByRole('alert').filter({hasText:'Conversation service unavailable'})
    const speechAlert = page.getByRole('alert').filter({hasText:'Playback service unavailable'})
    await chatAlert.waitFor()
    await field.fill('Draft to keep')
    await page.getByRole('button', {name:scenario.read,exact:true}).click()
    await speechAlert.waitFor()
    const retry = chatAlert.getByRole('button', {name:scenario.retry,exact:true})
    assert.equal(await retry.isVisible(), true)
    assert.equal(await speechAlert.getByRole('button').count(), 0)
    assert.equal(await field.inputValue(), 'Draft to keep')
    row.separateErrors = true
    await page.getByRole('button', {name:scenario.cancel,exact:true}).click()
    assert.equal(await speechAlert.count(), 0)
    assert.equal(await retry.isVisible(), true)
    assert.equal(chat.length, 2)
    await retry.click()
    await page.getByText('Text reply recovered', {exact:true}).waitFor()
    assert.deepEqual(chat[2], chat[1])
    assert.equal(await field.inputValue(), 'Draft to keep')
    assert.equal(await page.getByText('Question to retry', {exact:true}).count(), 1)
    assert.equal(chat[0].prepareSpeech, true)
    assert.deepEqual(speech, [{token:speechToken,text:'Earlier reply',privatePlaybackConfirmed:true,withTiming:true}])
    row.chatRequests = chat.length
    row.speechRequests = speech.length
    row.pass = true
  } catch (error) {
    row.failure = error.message
  } finally {
    await context.close()
  }
}

function silentMicrophoneSample() {
  const rate = 48000
  const sampleBytes = 2
  const dataBytes = rate * sampleBytes * 5
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * sampleBytes, 28)
  wav.writeUInt16LE(sampleBytes, 32)
  wav.writeUInt16LE(sampleBytes * 8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataBytes, 40)
  const file = join(cacheDir, 'silent-mic.wav')
  writeFileSync(file, wav)
  return file
}

async function exerciseRecording(browser, origin, scenario, playbackFirst) {
  const row = { language: scenario.lang, playbackFirst, chatRequests: 0, speechRequests: 0, uploads: 0 }
  report.scenarios.push(row)
  const context = await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block' })
  let releaseSpeech, releaseTranscript
  const speechPending = new Promise(resolve => { releaseSpeech = resolve })
  const transcriptPending = new Promise(resolve => { releaseTranscript = resolve })
  try {
    await context.addInitScript(lang => {
      localStorage.setItem('app-lang', lang)
      window.captureTracks = []
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await getUserMedia(constraints)
        window.captureTracks.push(...stream.getAudioTracks())
        return stream
      }
    }, scenario.lang)
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const ok = json => route.fulfill({ json })
      switch (url.pathname) {
        case '/api/agent/meta': return ok({ jdtConfigured: true })
        case '/api/agent/jdt/runtime': return ok({ voice: { configured: true } })
        case '/api/agent/jdt/memory': return ok({ enabled: false, items: [] })
        case '/api/agent/chat':
          row.chatRequests++
          return ok({ agent: 'jdt', reply: 'Earlier reply', state: 'DRAFT', contentReviewState: 'UNREVIEWED_AI_DRAFT',
            speechApproved: false, speechCandidate: { available: true, token: 'a'.repeat(43) } })
        case '/api/agent/jdt/speech':
          row.speechRequests++
          if (playbackFirst) await speechPending
          return route.fulfill({ status: 502, json: { detail: 'Playback service unavailable' } })
        case '/api/speech/transcribe': {
          row.uploads++
          const upload = new Request(request.url(), {
            method: 'POST', body: request.postDataBuffer(),
            headers: { 'content-type': request.headers()['content-type'] },
          })
          const form = await upload.formData()
          const file = form.get('file')
          row.locale = form.get('language')
          if (file instanceof Blob) {
            row.bytes = file.size
            row.header = Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString('hex')
          }
          await transcriptPending
          return ok({ transcript: 'Recording retained' })
        }
        default: return route.abort('blockedbyclient')
      }
    })

    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.goto(origin + fixturePath, { waitUntil: 'domcontentloaded' })
    await page.getByLabel(scenario.consent, { exact: true }).check()
    await page.getByRole('button', { name: scenario.configure, exact: true }).click()
    await page.getByText(scenario.panel, { exact: true }).click()
    await page.getByLabel(scenario.prepare, { exact: true }).check()
    await page.getByLabel(scenario.mic, { exact: true }).check()
    const field = page.getByRole('textbox', { name: scenario.input, exact: true })
    await field.fill('Earlier question')
    await page.getByRole('button', { name: scenario.send, exact: true }).click()
    await page.getByText('Earlier reply', { exact: true }).waitFor()
    await page.getByLabel(scenario.approve, { exact: true }).check()
    const read = page.getByRole('button', { name: scenario.read, exact: true })
    const speechError = page.getByRole('alert').filter({ hasText: 'Playback service unavailable' })
    if (playbackFirst) {
      const speaking = page.waitForRequest(request => new URL(request.url()).pathname === '/api/agent/jdt/speech')
      await Promise.all([speaking, read.click()])
    }
    await page.getByRole('button', { name: scenario.start, exact: true }).click()
    const finish = page.getByRole('button', { name: scenario.finish, exact: true })
    await finish.waitFor()
    const audioTime = delay(500)
    if (playbackFirst) {
      releaseSpeech()
      await speechError.waitFor()
      assert.equal(await finish.isVisible(), true)
      row.stopAfterPlaybackError = true
    } else {
      assert.equal(await read.isDisabled(), true)
      row.playbackBlockedDuringCapture = true
    }

    await audioTime
    const uploading = page.waitForRequest(request => new URL(request.url()).pathname === '/api/speech/transcribe')
    await Promise.all([uploading, finish.click()])
    if (!playbackFirst) {
      assert.equal(await read.isDisabled(), true)
      assert.equal(row.speechRequests, 0)
      row.playbackBlockedDuringUpload = true
    }
    releaseTranscript()
    await page.waitForFunction(() => document.querySelector('.jdt-controls textarea')?.value === 'Recording retained')
    row.trackStates = await page.evaluate(() => window.captureTracks.map(track => track.readyState))
    assert.deepEqual(row.trackStates, ['ended'])
    assert.equal(row.locale, scenario.locale)
    assert.ok(row.bytes > 4, 'MediaRecorder upload has no WebM body')
    assert.equal(row.header, '1a45dfa3')
    if (!playbackFirst) {
      assert.equal(await read.isEnabled(), true)
      await read.click()
      await speechError.waitFor()
    }
    assert.equal(row.uploads, 1)
    assert.equal(row.speechRequests, 1)
    assert.equal(row.chatRequests, 1)
    assert.equal(await field.inputValue(), 'Recording retained')
    row.draftRetained = true
    row.pass = true
  } catch (error) {
    row.failure = error.message
  } finally {
    releaseSpeech()
    releaseTranscript()
    await context.close()
  }
}

let vite, chrome, browser
try {
  await optimizeDeps(await resolveConfig(options,'serve'),false)
  vite = await createServer(options)
  await new Promise((resolve, reject) => {
    vite.httpServer.once('error', reject)
    vite.httpServer.listen(0, '127.0.0.1', resolve)
  })
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  const args = recordingMode ? [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--use-file-for-fake-audio-capture=' + silentMicrophoneSample(),
  ] : []
  chrome = await chromium.launchServer({ channel: 'chrome', headless: true, args })
  report.chromePid = chrome.process().pid
  browser = await chromium.connect(chrome.wsEndpoint())
  report.chromeVersion = browser.version()
  for (const scenario of scenarios) {
    if (recordingMode) {
      await exerciseRecording(browser, origin, scenario, false)
      await exerciseRecording(browser, origin, scenario, true)
    } else {
      await exercise(browser, origin, scenario)
    }
  }
} finally {
  if (browser) await browser.close()
  if (chrome) {
    await chrome.close()
    for (let attempt=0; processExists(report.chromePid) && attempt<30; attempt++) await delay(50)
    report.chromeAbsent = !processExists(report.chromePid)
  }
  if (vite) await vite.close()
  rmSync(cacheDir, { recursive: true, force: true })
  const expectedScenarios = scenarios.length * (recordingMode ? 2 : 1)
  report.pass = report.scenarios.length === expectedScenarios && report.scenarios.every(row => row.pass) && report.chromeAbsent
  if (!report.pass) process.exitCode = 1
  process.stdout.write(JSON.stringify(report) + '\n')
}
