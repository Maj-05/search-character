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
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { loadImage } from './character-search.js'

export const LENS_LIVE_URL = process.env.LENS_LIVE_URL || 'https://www.google.com/?olud=&hl=zh-CN'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0 Safari/537.36'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let gotoDebugBodies = 0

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
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = [] }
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
      if (!msg.id) { cdp.events.push(msg); return }
      if (!cdp.pending.has(msg.id)) return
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
  const items = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/goto?url="]')) {
    const text = norm(a.innerText || '');
    const href = a.href || '';
    if (text && !seen.has(text + '\\n' + href)) { seen.add(text + '\\n' + href); items.push({ text, href }); }
  }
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
      lines.push(captured?.itemsKind === 'visual'
        ? '未找到完全匹配；以下是外观匹配条目（不是原图来源；真实链接可直接打开）：'
        : '来源条目（真实链接可直接打开）：')
      items.slice(0, 15).forEach((x, i) => {
        const label = typeof x === 'string' ? x : x?.text || ''
        const link = typeof x === 'object' ? x?.url || '' : ''
        lines.push(`${i + 1}. ${String(label).replace(/\s+/g, ' ').slice(0, 180)}`)
        if (link) lines.push(`   ${link}`)
      })
    }
    lines.push('注意：完全匹配页也只说明网页用了同一张图，仍需核对实际发布者；转载页不等于原作者。')
  } else {
    lines.push('目标：认角色。')
    if (ai) lines.push('AI 概览：' + ai.slice(0, 1600))
    else lines.push('页面没有 AI 概览，结果文字节选：' + text.replace(/\s+/g, ' ').slice(0, 1800))
    if (items.length) {
      lines.push('外观匹配 / 结果条目（页面标题，按 Google Lens 展示顺序）：')
      items.slice(0, 18).forEach((x, i) => lines.push(`${i + 1}. ${String(typeof x === 'string' ? x : x?.text || '').replace(/\s+/g, ' ').slice(0, 180)}`))
    }
    lines.push('提醒：AI 概览是 Google 的识别或猜测，不一定正确；请结合条目里的角色名、作品名和来源交叉核对，不要把相似图当原图。')
  }
  return lines.join('\n')
}

function gotoViaProxy(urlStr, proxyStr, cookieHeader = '', timeoutMs = 7000) {
  return new Promise((resolve) => {
    let done = false
    const finish = (value) => { if (!done) { done = true; resolve(value) } }
    try {
      const u = new URL(urlStr)
      const p = new URL(proxyStr)
      const req = http.request({
        hostname: p.hostname, port: Number(p.port) || 80, method: 'CONNECT',
        path: `${u.hostname}:443`, headers: { Host: `${u.hostname}:443` }, timeout: timeoutMs,
      })
      req.on('connect', (res, socket) => {
        if (res.statusCode !== 200) { socket.destroy(); finish(''); return }
        const tlsSocket = tls.connect({ socket, servername: u.hostname }, () => {
          const cookie = cookieHeader ? `Cookie: ${cookieHeader}\r\n` : ''
          tlsSocket.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUser-Agent: ${USER_AGENT}\r\nAccept: text/html,application/xhtml+xml,*/*;q=0.8\r\nReferer: https://www.google.com/\r\n${cookie}Connection: close\r\n\r\n`)
        })
        let buf = ''
        let debugScheduled = false
        tlsSocket.on('data', (chunk) => {
          buf += chunk.toString('latin1')
          if (buf.length > 20000) { tlsSocket.destroy(); finish(''); return }
          const split = buf.indexOf('\r\n\r\n')
          if (split < 0) return
          const head = buf.slice(0, split)
          const status = /^HTTP\/\d(?:\.\d)?\s+(\d+)/.exec(head)
          const location = /\r\nlocation:\s*([^\r\n]+)/i.exec(head)
          if (status && Number(status[1]) >= 300 && Number(status[1]) < 400 && location) {
            let loc = location[1].trim()
            try { loc = new URL(loc, urlStr).href } catch { loc = '' }
            if (process.env.LENS_DEBUG) console.error('[lens-live] goto', status[1], '=>', String(loc).slice(0, 150))
            finish(loc); tlsSocket.destroy()
          } else if (status && Number(status[1]) >= 200) {
            if (process.env.LENS_DEBUG && !debugScheduled) {
              debugScheduled = true
              console.error('[lens-live] goto', status[1], '(no redirect)', (/\r\ntitle:\s*([^\r\n]+)/i.exec(head) || [])[1] || '')
              if (gotoDebugBodies < 3) {
                gotoDebugBodies += 1
                setTimeout(() => {
                  console.error('[lens-live] body', buf.slice(split + 4, split + 4 + 1200).replace(/\s+/g, ' '))
                  finish(''); tlsSocket.destroy()
                }, 900)
              } else {
                finish(''); tlsSocket.destroy()
              }
            } else if (!debugScheduled) {
              finish(''); tlsSocket.destroy()
            }
          }
        })
        tlsSocket.on('error', () => finish(''))
        tlsSocket.on('timeout', () => { tlsSocket.destroy(); finish('') })
      })
      req.on('error', () => finish(''))
      req.on('timeout', () => { req.destroy(); finish('') })
      req.end()
    } catch { finish('') }
  })
}

async function resolveOneGoto(href, cookieHeader = '') {
  const isGoogle = (u) => /(^|\.)google\.[a-z.]+$/i.test(u.hostname) || /(^|\.)gstatic\.com$/i.test(u.hostname)
  const proxy = browserProxy()
  let current = href
  let final = ''
  for (let hop = 0; hop < 4; hop++) {
    let next = ''
    if (proxy) next = await gotoViaProxy(current, proxy, cookieHeader)
    if (!next && !proxy) {
      try {
        const res = await fetch(current, {
          redirect: 'manual', signal: AbortSignal.timeout(6000),
          headers: { 'User-Agent': USER_AGENT },
        })
        const loc = res.headers.get('location') || ''
        if (loc) next = new URL(loc, current).href
      } catch { /* ignore */ }
    }
    if (!next) break
    let u
    try { u = new URL(next, current) } catch { break }
    if (!['http:', 'https:'].includes(u.protocol)) break
    if (isGoogle(u)) { current = u.href; continue }
    final = u.href
    break
  }
  if (!final) return ''
  try {
    const u = new URL(final)
    if (!['http:', 'https:'].includes(u.protocol) || isGoogle(u)) return ''
    return u.href
  } catch { return '' }
}

async function resolveViaNewTab(cdp, href, timeoutMs = 8000) {
  let targetId = ''
  try {
    const created = await cdp.send('Target.createTarget', { url: href })
    targetId = created.targetId
    if (!targetId) return ''
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await sleep(350)
      const tabs = await cdp.send('Target.getTargets')
      const info = (tabs.targetInfos || []).find((t) => t.targetId === targetId)
      if (!info) return ''
      const url = info.url || ''
      if (process.env.LENS_DEBUG) console.error('[lens-live] tab', href.slice(-14), '=>', url.slice(0, 130))
      if (!url || /^about:blank/.test(url) || /\/goto\?url=/.test(url)) continue
      if (/^chrome-error:/.test(url)) return ''
      try {
        const u = new URL(url)
        if (!['http:', 'https:'].includes(u.protocol)) return ''
        if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname) || /(^|\.)gstatic\.com$/i.test(u.hostname)) continue
        return u.href
      } catch { continue }
    }
    return ''
  } catch { return '' } finally {
    if (targetId) { try { await cdp.send('Target.closeTarget', { targetId }) } catch { /* ignore */ } }
  }
}

/**
 * Resolve Google's /goto redirect links to their real public destinations.
 * Prefers a plain redirect request (via the same proxy), without exporting
 * browser cookies; falls back to a direct redirect check when no proxy is set.
 */
export async function resolveResultLinks(items, cdp = null) {
  const targets = items.filter((x) => x && typeof x === 'object' && /\/goto\?url=/.test(x.href || '')).slice(0, 12)
  if (!targets.length) return items
  let cookieHeader = ''
  if (cdp) {
    try {
      await cdp.send('Network.enable')
      const all = await cdp.send('Network.getAllCookies')
      cookieHeader = (all.cookies || [])
        .filter((c) => /(^|\.)google\.com$/i.test(c.domain || ''))
        .map((c) => `${c.name}=${c.value}`).join('; ')
    } catch { /* cookie header is optional; public goto links still work */ }
  }
  const resolved = new Map()
  const queue = [...targets]
  const workers = Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const x = queue.shift()
      let real = await resolveOneGoto(x.href, cookieHeader)
      if (!real && cdp) real = await resolveViaNewTab(cdp, x.href)
      if (real) resolved.set(x.href, real)
      await sleep(150)
    }
  })
  await Promise.all(workers)
  if (process.env.LENS_DEBUG) {
    console.error('[lens-live] links targets', targets.length, 'resolved', resolved.size)
    for (const x of targets) console.error('[lens-live] link', resolved.has(x.href) ? 'OK' : '--', x.href.slice(0, 220))
  }
  return items.map((x) => (x && typeof x === 'object' && resolved.has(x.href)) ? { ...x, url: resolved.get(x.href) } : x)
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
      '--headless=new', '--disable-gpu', '--no-first-run',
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
      const visualState = last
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
        if (exact) {
          const exactHasResults = !/(找不到完全匹配|No exact matches)/.test(exact.text || '')
          const exactItems = (exact.items || []).filter((x) => x && typeof x === 'object' && /\/goto\?url=/.test(x.href || ''))
          if (exactHasResults && exactItems.length) last = { ...exact, ai: '', items: exactItems, itemsKind: 'exact' }
          else last = { ...exact, ai: '', items: visualState.items || [], itemsKind: 'visual' }
        }
      } else last = { ...last, ai: '', items: visualState.items || [], itemsKind: 'visual' }
    }
    if (goal === 'source') last = { ...last, items: await resolveResultLinks(last.items || [], cdp) }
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
