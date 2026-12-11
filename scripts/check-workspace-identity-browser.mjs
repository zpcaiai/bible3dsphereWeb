import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [root, head, mode] = process.argv.slice(2)
assert.ok(['baseline', 'candidate'].includes(mode))
const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd: root, encoding: 'utf8' }).trim()
const assertSource = () => {
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '')
}
assertSource()
const require = createRequire(join(root, 'package.json'))
const { chromium } = require('@playwright/test')
const { createServer, optimizeDeps, resolveConfig } = await import(pathToFileURL(join(root, 'node_modules/vite/dist/node/index.js')).href)
const entry = 'virtual:xiaodi-identity-fixture'
const cacheDir = mkdtempSync(join(tmpdir(), 'xiaodi-workspace-identity-'))
const options = {
  root, configFile: join(root, 'vite.config.js'), cacheDir,
  optimizeDeps: { noDiscovery: true, entries: [], include: ['react', 'react-dom/client', 'react/jsx-runtime', 'livekit-client'] },
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'xiaodi-identity-fixture',
    resolveId(id) { if (id === entry) return '\0' + entry },
    load(id) {
      if (id !== '\0' + entry) return
      return `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import Workspace from '/src/features/spiritual-planet/digital-human/DigitalHumanWorkspace.jsx';
        import {setRuntimeLang} from '/src/i18n/runtime.js';
        setRuntimeLang('zh');
        const root = createRoot(document.getElementById('app'));
        document.getElementById('close-fixture').onclick = () => root.unmount();
        root.render(React.createElement(Workspace,{initialCharacterId:'david',showOperations:false}));
      `
    },
    configureServer(server) {
      server.middlewares.use('/workspace-fixture', (_request, response) => {
        response.setHeader('Content-Type', 'text/html')
        response.end('<!doctype html><button id="close-fixture">Close fixture</button><div id="app"></div><script type="module" src="/@id/__x00__'+entry+'"></script>')
      })
    },
  }],
}

const david = {
  id:'david',canonicalName:'大卫',englishName:'David',catalogTier:'deep-alpha',
  avatar:{ modelUrl:null,portraitUrl:null,version:'1',framing:'bust',reviewState:'APPROVED' },
  voice:{ provider:'azure',voiceId:null,language:'zh-CN',reviewState:'THEOLOGY_REVIEW' },
  recommendedQuestions:['你为什么没有杀扫罗？'],disclosure:'教育性艺术重建',runtimeReady:false,
}
const paul = { ...david, id: 'paul', canonicalName: '保罗', englishName: 'Paul' }
const identityPath = '/v1/digital-human/identity/resolve'
const matchesIdentity = request => new URL(request.url()).pathname.endsWith(identityPath)

async function journey(browser, origin, action) {
  const page = await browser.newPage()
  let release
  let startedRequest
  const started = new Promise(resolve => { startedRequest = resolve })
  const requests = []
  page.setDefaultTimeout(12000)
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname.endsWith(identityPath)) {
        const payload = route.request().postDataJSON()
        requests.push(payload.surface)
        if (requests.length === 1) {
          await new Promise(resolve => {
            release = resolve
            startedRequest()
          })
          const characterId = action === 'select' ? 'david' : 'paul'
          await route.fulfill({json:{status:'RESOLVED',characterId}}).catch(() => {})
          return
        }
        return route.fulfill({json:{status:'AMBIGUOUS',candidates:[{characterId:'paul',stableLabel:'保罗（使徒）'}]}})
      }
      if (url.pathname.endsWith('/v1/digital-human/catalog')) return route.fulfill({json:{characters:[david,paul]}})
      if (url.pathname.endsWith('/v1/digital-human/runtime')) return route.fulfill({json:{liveKitEnabled:false,liveSpeakEnabled:false}})
      if (url.pathname.startsWith('/api/')) return route.fulfill({json:{}})
      return route.continue()
    })
    await page.goto(origin+'/workspace-fixture', {waitUntil:'domcontentloaded',timeout:25000})
    const search = page.getByRole('textbox',{name:'搜索圣经人物'})
    const identify = page.getByRole('button',{name:'识别',exact:true})
    const composer = page.getByRole('textbox',{name:'向当前圣经人物提问'})
    await search.fill(action === 'select' ? '保罗' : '第一次查询')
    await composer.fill('保留的草稿')
    const sent = page.waitForRequest(matchesIdentity)
    await identify.click()
    await sent
    await started
    if (mode === 'baseline') {
      await search.fill('新的搜索词')
      const completed = page.waitForResponse(matchesIdentity)
      release()
      assert.equal((await completed).status(), 200)
      await page.getByRole('region',{name:'保罗数字人'}).waitFor()
      assert.equal(await composer.inputValue(), '')
      assert.deepEqual(requests, ['第一次查询'])
      return {action, requests, staleResponseStatus:200, switchedCharacter:true, lostDraft:true}
    }

    const cancelled = page.waitForEvent('requestfailed', matchesIdentity)
    if (action === 'edit') await search.fill('新的搜索词')
    else if (action === 'clear') await page.getByRole('button',{name:'清空本次会话'}).click()
    else if (action === 'replace') await identify.click()
    else if (action === 'select') await page.getByRole('button',{name:/保罗.*Paul/}).click()
    else await page.getByRole('button',{name:'Close fixture'}).click()
    const stopped = await cancelled
    assert.equal(stopped.failure()?.errorText,'net::ERR_ABORTED')
    release()
    if (action === 'edit') {
      assert.equal(await composer.inputValue(),'保留的草稿')
      assert.equal(await page.getByRole('region',{name:'大卫数字人'}).count(),1)
      await identify.click()
    }
    if (action === 'edit' || action === 'replace') {
      const choice = page.getByRole('button',{name:'保罗（使徒）'})
      await choice.click()
      await page.getByRole('region',{name:'保罗数字人'}).waitFor()
      assert.equal(requests.length,2)
    }
    if (action === 'clear') assert.equal(await composer.inputValue(),'')
    if (action === 'select') await page.getByRole('region',{name:'保罗数字人'}).waitFor()
    if (action === 'unmount') assert.equal(await search.count(),0)
    return {action, requests, aborted:stopped.failure()?.errorText, pass:true}
  } finally {
    release?.()
    await page.close()
  }
}

const report = {head,mode,nodePid:process.pid,cases:[]}
let vite, server, browser
try {
  await optimizeDeps(await resolveConfig(options,'serve'),false)
  vite = await createServer(options)
  await new Promise((resolve,reject) => {
    vite.httpServer.once('error',reject)
    vite.httpServer.listen(0,'127.0.0.1',resolve)
  })
  const origin = 'http://127.0.0.1:'+vite.httpServer.address().port
  server = await chromium.launchServer({channel:'chrome',headless:true})
  report.chromePid = server.process().pid
  browser = await chromium.connect(server.wsEndpoint())
  const actions = mode === 'baseline' ? ['edit'] : ['edit','replace','clear','select','unmount']
  for (const action of actions) report.cases.push(await journey(browser,origin,action))
} finally {
  if (browser) await browser.close()
  if (server) await server.close()
  if (vite) await vite.close()
  rmSync(cacheDir,{recursive:true,force:true})
  assertSource()
  if (report.chromePid) {
    assert.throws(() => process.kill(report.chromePid,0), {code:'ESRCH'})
    report.chromeExited = true
  }
  console.log(JSON.stringify(report))
}
