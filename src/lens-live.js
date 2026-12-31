/**
 * Automated, no-key Google Lens via a local headless Chromium/Edge browser.
 *
 * This drives the normal public Google Lens web UI (no private APIs, no
 * scraping endpoints, no cookies exported). It is for hosts like Luce's DSH
 * where the desktop is locked but a headless browser can run locally.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { loadImage } from './character-search.js'

export const LENS_LIVE_URL = 'https://www.google.com/?olud=&hl=zh-CN'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function findBrowserExecutable(env = process.env) {
  const override = env.SEARCH_CHARACTER_BROWSER || env.LENS_BROWSER_PATH
  const candidates = []
  if (override) {
    try { return fs.statSync(override).isFile() ? override : '' } catch { return '' }
  }
  if (process.platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
      '/snap/bin/chromium',
    )
  }
  return candidates.find((candidate) => { try { return fs.statSync(candidate).isFile() } catch { return false } }) || ''
}

function browserProxy(env = process.env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy
  if (!raw) return ''
  try {
    const u = new URL(raw)
    if (!['http:', 'https:'].includes(u.protocol)) return ''
    return `${u.protocol}//${u.host}`
  } catch { return '' }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

async function waitForCdp(port, proc, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastError = ''
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`浏览器提前退出（code ${proc.exitCode}）`)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
      if (res.ok) {
        const targets = await res.json()
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch (error) { lastError = error?.message || String(error) }
    await sleep(300)
  }
  throw new Error(`浏览器调试端口未就绪${lastError ? '：' + lastError : ''}`)
}

class Cdp {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map() }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 10000)
      ws.onopen = () => { clearTimeout(timer); resolve() }
      ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP 连接失败')) }
    })
    const cdp = new Cdp(ws)
    ws.onmessage = (event) => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg.id || !cdp.pending.has(msg.id)) return
      const p = cdp.pending.get(msg.id)
      cdp.pending.delete(msg.id)
      msg.error ? p.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : p.resolve(msg.result)
    }
    ws.onclose = () => {
      for (const p of cdp.pending.values()) p.reject(new Error('CDP 连接已断开'))
      cdp.pending.clear()
    }
    return cdp
  }
  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP ${method} 超时`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      try { this.ws.send(JSON.stringify({ id, method, params })) }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
    })
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本执行失败')
    return result.result?.value
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

const SNAPSHOT_EXPR = `(() => {
  const norm = (s) => String(s || '').replace(/\\r/g, '').replace(/[ \\t]+/g, ' ').replace(/\\n{2,}/g, '\\n').trim();
  const text = document.body ? (document.body.innerText || '') : '';
  const heading = [...document.querySelectorAll('div,span,h1,h2,h3')].find(
    (e) => /^(AI 概览|AI Overview)$/.test((e.innerText || '').trim())
  );
  let ai = '';
  if (heading) {
    let node = heading.closest('section');
    let value = node ? node.innerText : '';
    if (!value || value.length > 2500) {
      node = heading.parentElement;
      for (let i = 0; i < 7 && node; i++) {
        const candidate = node.innerText || '';
        if (candidate.length > 80 && candidate.length < 2200 && candidate.includes('AI 概览')) { value = candidate; break; }
        node = node.parentElement;
      }
    }
    ai = norm(value).replace(/^AI 概览\\s*/, '');
  }
  const items = [...new Set(
    [...document.querySelectorAll('a[href*="/goto?url="]')].map((a) => norm(a.innerText || '')).filter(Boolean)
  )];
  return JSON.stringify({
    title: document.title || '',
    url: location.href,
    text,
    ai,
    items: items.slice(0, 30),
  });
})()`

function pageState(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

async function acceptConsentIfAny(cdp) {
  const url = await cdp.evaluate('location.href')
  if (!/consent\.google\./i.test(url || '')) return false
  const clicked = await cdp.evaluate(`(() => {
    const labels = ['全部接受', '接受全部', '我同意', 'Accept all', 'I agree'];
    const el = [...document.querySelectorAll('button,[role=button],a')].find((e) => labels.includes((e.innerText || '').trim()));
    if (el) { el.click(); return true; }
    return false;
  })()`)
  if (clicked) { await sleep(2500); return true }
  return false
}

export function buildLensReport(captured, { goal = 'character' } = {}) {
  const text = String(captured?.text || '')
  const ai = String(captured?.ai || '').trim()
  const items = Array.isArray(captured?.items) ? captured.items : []
  if (!text || text.length < 80) {
    return ['【Google Lens 自动检索】', '状态：没有读到有效的 Lens 结果页面。', '未确认图片内容；请重试或改用已有 search_character 特征核对。'].join('\n')
  }
  const lines = ['【Google Lens 自动检索｜无头浏览器实搜】', '状态：已实际打开 Google Lens 并读取结果页面（未登录、未用 Key）。']
  if (goal === 'source') {
    lines.push('目标：找原图 / 完全匹配。')
    lines.push('页面文字（节选）：' + text.replace(/\s+/g, ' ').slice(0, 2400))
    if (items.length) {
      lines.push('页面条目：')
      items.slice(0, 15).forEach((x, i) => lines.push(`${i + 1}. ${String(x).replace(/\s+/g, ' ').slice(0, 180)}`))
    }
    lines.push('注意：完全匹配页也只说明网页用了同一张图，仍需核对实际发布者；转载页不等于原作者。')
  } else {
    lines.push('目标：认角色。')
    if (ai) lines.push('AI 概览：' + ai.slice(0, 1600))
    else lines.push('页面没有 AI 概览，结果文字节选：' + text.replace(/\s+/g, ' ').slice(0, 1800))
    if (items.length) {
      lines.push('外观匹配 / 结果条目（页面标题，按 Google Lens 展示顺序）：')
      items.slice(0, 18).forEach((x, i) => lines.push(`${i + 1}. ${String(x).replace(/\s+/g, ' ').slice(0, 180)}`))
    }
    lines.push('提醒：AI 概览是 Google 的识别或猜测，不一定正确；请结合条目里的角色名、作品名和来源交叉核对，不要把相似图当原图。')
  }
  return lines.join('\n')
}

/**
 * Run a live Google Lens search and return a text report. Throws when the
 * browser is unavailable or the public page cannot be read.
 */
export async function searchLensLive({ image, goal = 'character', timeoutMs = 50000 } = {}) {
  if (!image) throw new Error('没有给图片')
  if (!['character', 'source'].includes(goal)) throw new Error('goal 只能是 character 或 source')
  const browser = findBrowserExecutable()
  if (!browser) throw new Error('找不到可用的 Chrome/Edge；可用 SEARCH_CHARACTER_BROWSER 指定路径')
  const loaded = await loadImage(image)
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sc-lens-'))
  const profileDir = path.join(tmpDir, 'profile')
  const uploadPath = path.join(tmpDir, 'upload' + (path.extname(loaded.filename) || '.png'))
  let proc = null
  let cdp = null
  try {
    await fsp.writeFile(uploadPath, loaded.buffer)
    const port = await getFreePort()
    const args = [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
      '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
      '--disable-extensions', '--mute-audio', '--window-size=1280,1600',
      `--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`,
      '--lang=zh-CN',
    ]
    const proxy = browserProxy()
    if (proxy) args.push(`--proxy-server=${proxy}`)
    args.push('about:blank')
    proc = spawn(browser, args, { stdio: 'ignore', windowsHide: true })
    const wsUrl = await waitForCdp(port, proc, 15000)
    cdp = await Cdp.connect(wsUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('DOM.enable')
    const deadline = Date.now() + timeoutMs
    await cdp.send('Page.navigate', { url: LENS_LIVE_URL })
    const waitForInput = async () => {
      while (Date.now() < deadline) {
        if (await acceptConsentIfAny(cdp)) { await cdp.send('Page.navigate', { url: LENS_LIVE_URL }); }
        const found = await cdp.evaluate(`!!document.querySelector('input[name="encoded_image"]')`)
        if (found) return true
        const u = await cdp.evaluate('location.href')
        if (/\/sorry\//i.test(u || '')) throw new Error('Google 返回了人机验证页')
        await sleep(500)
      }
      return false
    }
    if (!(await waitForInput())) throw new Error('打开 Google Lens 上传入口超时')
    const doc = await cdp.send('DOM.getDocument', { depth: -1 })
    const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[name="encoded_image"]' })
    if (!node.nodeId) throw new Error('没找到 Lens 的文件上传控件')
    await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [uploadPath] })
    // Wait for the real results page, then let the streamed overview settle.
    let last = null
    let stable = 0
    let resultReadyAt = 0
    while (Date.now() < deadline) {
      const raw = await cdp.evaluate(SNAPSHOT_EXPR)
      const state = pageState(raw)
      if (state) {
        const url = state.url || ''
        const text = state.text || ''
        if (/\/sorry\//i.test(url)) throw new Error('Google 返回了人机验证页')
        if (/consent\.google\./i.test(url)) { await acceptConsentIfAny(cdp); await cdp.send('Page.navigate', { url: LENS_LIVE_URL }); last = null; stable = 0; continue }
        const onResults = /google\.[^/]+\/search\?/i.test(url) && (/[?&]vsrid=/.test(url) || /[?&]udm=26/.test(url) || /lns_surface=/.test(url))
        const hasResults = /(AI 概览|AI Overview|外观匹配|Visual matches|找不到完全匹配|No exact matches|搜索结果)/.test(text)
        if (onResults && hasResults && !text.includes('已添加图片')) {
          if (!resultReadyAt) resultReadyAt = Date.now()
          if (last && state.text === last.text && state.ai === last.ai) stable += 1
          else stable = 0
          last = state
          const settled = state.ai || stable >= 2 || Date.now() - resultReadyAt > 7000
          if (settled && stable >= 1) break
        }
      }
      await sleep(1100)
    }
    if (!last || !last.text || !/(AI 概览|AI Overview|外观匹配|Visual matches|找不到完全匹配|No exact matches)/.test(last.text)) {
      throw new Error('上传后没有等到 Lens 结果页面')
    }
    if (goal === 'source') {
      const clicked = await cdp.evaluate(`(() => {
        const a = [...document.querySelectorAll('a')].find((e) => /^(完全匹配|Exact matches)$/.test((e.innerText || '').trim()));
        if (a) { a.click(); return true; }
        return false;
      })()`)
      if (clicked) {
        const exactDeadline = Math.min(deadline, Date.now() + 12000)
        let exact = null
        while (Date.now() < exactDeadline) {
          await sleep(1200)
          const state = pageState(await cdp.evaluate(SNAPSHOT_EXPR))
          const exactText = state?.text || ''
          const onExactPage = /(找不到完全匹配|No exact matches|完全匹配图片|Exact matches)/.test(exactText)
            && !/(AI 概览|AI Overview)/.test(exactText)
          if (onExactPage) {
            if (exact && exact.text === state.text) break
            exact = state
          }
        }
        if (exact) last = { ...last, text: exact.text, ai: '', items: exact.items }
      }
    }
    return buildLensReport(last, { goal })
  } finally {
    try { cdp?.close() } catch { /* ignore */ }
    if (proc) {
      try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        else proc.kill('SIGKILL')
      } catch { /* ignore */ }
      await sleep(400)
    }
    for (let i = 0; i < 4; i++) {
      try { await fsp.rm(tmpDir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
}
