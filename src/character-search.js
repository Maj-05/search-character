/**
 * Dedicated anime character / illustration lookup.
 *
 * Two complementary channels, both bounded to image / tag databases:
 *  1. SauceNAO general reverse image search (HTML endpoint, no API key needed).
 *  2. Safebooru tag database (Danbooru-style English tags) for feature-based
 *     candidate discovery and per-character feature verification.
 *
 * The old reverse_image_search (soutubot) is for doujin/book sources only and is
 * deliberately not used here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const SAFE_API = 'https://safebooru.org/index.php'
const SAFE_AUTOCOMPLETE = 'https://safebooru.org/autocomplete.php'
const SAUCE_URL = 'https://saucenao.com/search.php'
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const WORKSPACE = path.join(DSH_HOME, 'fish-soul', 'workspace')
const ATTACHMENT_ROOT = path.join(DSH_HOME, 'attachments', 'v1', 'objects')
const requestScope = new AsyncLocalStorage()
const DEFAULT_BUDGET_MS = 20000
const DEEP_BUDGET_MS = 30000

function scopeSignal(timeoutMs) {
  const deadline = requestScope.getStore()?.signal
  const timeout = AbortSignal.timeout(timeoutMs)
  return deadline ? AbortSignal.any([deadline, timeout]) : timeout
}
function assertActive() { requestScope.getStore()?.signal.throwIfAborted() }

// Cache metadata and hashes, never uploaded image bytes; bound memory and age.
class TtlCache {
  constructor(max, ttl) { this.max = max; this.ttl = ttl; this.entries = new Map() }
  get(key) {
    const entry = this.entries.get(key)
    if (!entry || entry.expires <= Date.now()) { this.entries.delete(key); return undefined }
    this.entries.delete(key); this.entries.set(key, entry)
    const stats = requestScope.getStore()?.stats
    if (stats) stats.cacheHits++
    return entry.value
  }
  set(key, value) {
    this.entries.delete(key)
    this.entries.set(key, { value, expires: Date.now() + this.ttl })
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value)
  }
}
const sauceCache = new TtlCache(128, 10 * 60 * 1000)

// ── tiny network helpers ───────────────────────────────────────────────────

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  assertActive()
  const ctx = requestScope.getStore()
  const host = new URL(url).hostname
  if (ctx?.blockedHosts.has(host)) throw new Error('服务限流或拒绝，已停止该通道')
  const signal = scopeSignal(timeoutMs)
  if (ctx?.stats) ctx.stats.requests++
  try {
    const res = await fetch(url, {
      ...options,
      signal,
      headers: { 'User-Agent': UA, ...(options.headers || {}) },
    })
    if ([403, 429].includes(res.status)) ctx?.blockedHosts.add(host)
    return res
  } catch (error) {
    if (signal.aborted) throw new Error('请求超时或已取消')
    throw error
  }
}

async function fetchText(url, options = {}, timeoutMs = 8000) {
  const res = await fetchWithTimeout(url, options, timeoutMs)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.text()
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) break
      out[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

// ── image loading ──────────────────────────────────────────────────────────

function stripQuotes(value) {
  return String(value ?? '').trim().replace(/^["']|["']$/g, '')
}

function sniffMime(buffer) {
  if (!buffer || buffer.length < 12) return ''
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png'
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (buffer.toString('ascii', 0, 4) === 'GIF8') return 'image/gif'
  return ''
}

function extensionForMime(mime) {
  if (mime === 'image/png') return '.png'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  return '.jpg'
}

function resolveLocalImage(raw) {
  let value = stripQuotes(raw)
  if (!value) return ''
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value) } catch { /* keep original */ }
  }
  const candidates = []
  if (path.isAbsolute(value)) {
    candidates.push(value)
  } else {
    candidates.push(path.resolve(process.cwd(), value), path.join(WORKSPACE, value))
  }
  // A bare 64-char attachment hash.
  if (/^[a-f0-9]{64}$/i.test(value)) {
    candidates.unshift(path.join(ATTACHMENT_ROOT, value.slice(0, 2), value))
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch { /* try next */ }
  }
  return ''
}

export async function loadImage(input) {
  const raw = stripQuotes(input)
  if (!raw) throw new Error('没有给图片')

  if (/^data:/i.test(raw)) {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(raw)
    if (!match) throw new Error('data URL 格式不对')
    const mime = (match[1] || 'image/jpeg').toLowerCase()
    const buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'binary')
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('图片为空或超过 15MB')
    const actualMime = sniffMime(buffer) || mime
    if (!/^image\//.test(actualMime)) throw new Error('data URL 不是图片')
    return { buffer, mime: actualMime, filename: 'image' + extensionForMime(actualMime), source: 'data URL' }
  }

  if (/^https?:\/\//i.test(raw)) {
    const res = await fetchWithTimeout(raw, { headers: { Accept: 'image/*,*/*;q=0.8' } }, 8000)
    if (!res.ok) throw new Error(`下载图片失败：HTTP ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('图片为空或超过 15MB')
    const mime = sniffMime(buffer) || (res.headers.get('content-type') || '').split(';')[0].trim()
    if (!/^image\//.test(mime)) throw new Error('链接返回的不是图片')
    return { buffer, mime, filename: 'image' + extensionForMime(mime), source: 'URL' }
  }

  const local = resolveLocalImage(raw)
  if (!local) throw new Error('找不到本地图片文件（聊天图片请传附件规范化副本的完整路径）')
  const buffer = await fs.promises.readFile(local)
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('图片为空或超过 15MB')
  const mime = sniffMime(buffer) || 'image/jpeg'
  return { buffer, mime, filename: path.basename(local), source: local }
}

// ── SauceNAO ───────────────────────────────────────────────────────────────

function decodeHtml(value) {
  return String(value)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseSauceHtml(html) {
  const blocks = String(html).split(/(?=<div class="result(?:\s|"))/i)
  const results = []
  for (const block of blocks) {
    if (!/^<div class="result(?:\s|")/i.test(block)) continue
    if (/id="result-hidden-notification"/i.test(block)) continue
    if (!/resulttable/i.test(block)) continue
    const sim = block.match(/class="resultsimilarityinfo"[^>]*>\s*([\d.]+)\s*%/i)
    if (!sim) continue
    const score = Number(sim[1])
    const titleMatch = block.match(/<div class="resulttitle"[^>]*>([\s\S]*?)<\/div>/i)
    const title = titleMatch ? decodeHtml(titleMatch[1]) : ''
    const columns = [...block.matchAll(/<div class="resultcontentcolumn"[^>]*>([\s\S]*?)<\/div>/gi)]
      .map((m) => decodeHtml(m[1]))
      .filter(Boolean)
    const content = columns.join(' / ')
    const linkPool = columns.length
      ? [...block.matchAll(/<div class="resultcontentcolumn"[^>]*>([\s\S]*?)<\/div>/gi)]
          .flatMap((m) => [...m[1].matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((x) => x[1]))
      : []
    const rawLinks = linkPool.length
      ? linkPool
      : [...block.matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((m) => m[1])
    const links = [...new Set(
      rawLinks
        .map((url) => url.replace(/&amp;/g, '&'))
        .filter((url) => !/saucenao\.com|lens\.google|iqdb\.org|tineye\.com|trace\.moe|ascii2d\.net|yandex\.com\/images|static\/siteicons/i.test(url)),
    )]
    results.push({ score, title, content, links: links.slice(0, 2) })
  }
  results.sort((a, b) => b.score - a.score)
  return { results, top: results[0]?.score ?? 0 }
}

export function parseSauceJson(payload) {
  const results = (Array.isArray(payload?.results) ? payload.results : []).map(({ header, data }) => {
    const d = data || {}
    const links = (Array.isArray(d.ext_urls) ? d.ext_urls : []).filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url))
    const parts = [d.title, d.source, d.characters, d.creator, d.member_name, d.author_name].flat().filter(Boolean)
    return { score: Number(header?.similarity) || 0, title: String(d.title || d.source || header?.index_name || ''), content: parts.join(' / '), links: [...new Set(links)].slice(0, 5) }
  }).sort((a, b) => b.score - a.score)
  return { results, top: results[0]?.score ?? 0 }
}

// An artwork page is a useful source lead, not proof of a particular character.
export function strongSourceLead(sauce) {
  return Boolean(sauce?.ok && sauce.results?.some((r) => r.score >= 90 && r.links?.some((link) => {
    try {
      const u = new URL(link)
      return (u.hostname === 'www.pixiv.net' || u.hostname === 'pixiv.net') && /\/artworks\/\d+\/?$/.test(u.pathname)
    } catch { return false }
  })))
}

export async function searchSauceNao({ image, numres = 5 } = {}) {
  let loaded
  try { loaded = await loadImage(image) }
  catch (error) { return { ok: false, error: error?.message || String(error) } }
  const maxResults = Math.min(10, Math.max(1, Math.floor(Number(numres) || 5)))
  const apiKey = process.env.SAUCENAO_API_KEY?.trim()
  const hash = createHash('sha256').update(loaded.buffer).digest('hex')
  const key = [hash, maxResults, apiKey ? 'json:' + createHash('sha256').update(apiKey).digest('hex') : 'html'].join('|')
  const cached = sauceCache.get(key)
  if (cached) return cached
  const form = new FormData()
  form.append('file', new Blob([loaded.buffer], { type: loaded.mime }), loaded.filename)
  form.append('db', '999')
  form.append('numres', String(maxResults))
  if (apiKey) {
    form.append('api_key', apiKey)
    form.append('output_type', '2')
  }
  try {
    const body = await fetchText(SAUCE_URL, { method: 'POST', body: form }, 10000)
    let result
    if (apiKey) {
      let payload
      try { payload = JSON.parse(body) } catch { return { ok: false, error: 'SauceNAO API 返回异常格式' } }
      if (Number(payload?.header?.status) < 0) return { ok: false, error: 'SauceNAO API 拒绝请求或额度不足' }
      if (!Array.isArray(payload?.results)) return { ok: false, error: 'SauceNAO API 缺少结果字段' }
      result = { ok: true, ...parseSauceJson(payload) }
    } else {
      if (!/Sauce Found\?/i.test(body) && !/class="resulttable"/i.test(body)) {
        return { ok: false, error: /cloudflare|challenge/i.test(body) ? 'SauceNAO 触发了人机验证' : 'SauceNAO 返回了异常页面' }
      }
      result = { ok: true, ...parseSauceHtml(body) }
    }
    sauceCache.set(key, result)
    return result
  } catch (error) {
    return { ok: false, error: error?.message || String(error) }
  }
}

function renderSauce(sauce) {
  const lines = ['【图搜｜SauceNAO 通用反查】']
  if (!sauce) {
    lines.push('未执行图搜（未传图片或角色专用模式）。')
    return lines
  }
  if (!sauce.ok) {
    lines.push(`没跑通：${sauce.error}`)
    return lines
  }
  const top = Number(sauce.top || 0)
  if (top >= 60) lines.push(`最高匹配 ${top.toFixed(1)}%（图源线索，需核对原作；非角色置信度）`)
  else if (top >= 50) lines.push(`最高匹配 ${top.toFixed(1)}%（近似命中，需核对标题/人物/画风）`)
  else lines.push(`最高匹配 ${top.toFixed(1)}%（低于 50%，按误配忽略；无可靠图搜命中）`)

  const shown = sauce.results.filter((r) => r.score >= 50).slice(0, 4)
  for (const [index, r] of shown.entries()) {
    const label = r.score >= 60 ? '' : '近似｜'
    const title = r.title || '（无标题）'
    lines.push(`${index + 1}. ${label}${r.score.toFixed(1)}%｜${title}`)
    if (r.content) lines.push(`   ${r.content.length > 240 ? r.content.slice(0, 237) + '…' : r.content}`)
    if (r.links?.length) lines.push(`   链接：${r.links.join('  ')}`)
  }
  if (shown.length === 0) {
    const low = sauce.results.filter((r) => r.score < 50).slice(0, 2)
    if (low.length) lines.push(`低分误配（只作参考，不能当出处）：${low.map((r) => `${r.score.toFixed(1)}% ${r.title || '无标题'}`).join('；')}`)
  }
  return lines
}

// ── Safebooru tag database ─────────────────────────────────────────────────

const tagInfoCache = new TtlCache(2048, 24 * 60 * 60 * 1000)
const postCache = new TtlCache(256, 30 * 60 * 1000)

function decodeXml(value) {
  return String(value)
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

async function safeTagInfo(rawTag) {
  const tag = String(rawTag ?? '').trim().toLowerCase()
  if (!tag) return { exists: false, name: '' }
  assertActive()
  const cached = tagInfoCache.get(tag)
  if (cached !== undefined) return cached
  let xml
  for (let attempt = 0; ; attempt++) {
    try {
      xml = await fetchText(`${SAFE_API}?page=dapi&s=tag&q=index&name=${encodeURIComponent(tag)}`, {}, 5000)
      break
    } catch (error) {
      const message = error?.message || ''
      if (/HTTP 404/.test(message)) {
        // Safebooru also answers 404 when the tag endpoint is briefly throttled.
        // A repeated HTTP error is unavailable, not proof of a missing tag.
        if (attempt >= 2) throw error
      } else if (attempt >= 1 || !/^HTTP 5\d\d$/.test(message)) {
        // 403/429 already opened the per-request circuit breaker; do not retry.
        throw error
      }
      assertActive()
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
  const el = xml.match(/<tag\b[^>]*>/i)
  if (!el) {
    const miss = { exists: false, name: tag }
    tagInfoCache.set(tag, miss)
    return miss
  }
  const attrs = {}
  for (const m of el[0].matchAll(/(\w+)="([^"]*)"/g)) attrs[m[1]] = decodeXml(m[2])
  const info = {
    exists: true,
    name: attrs.name || tag,
    type: Number(attrs.type || 0),
    count: Number(attrs.count || 0) || 0,
  }
  tagInfoCache.set(tag, info)
  return info
}

async function safeAutocomplete(query) {
  const text = await fetchText(`${SAFE_AUTOCOMPLETE}?q=${encodeURIComponent(query)}`, {}, 5000)
  try {
    const arr = JSON.parse(text)
    return Array.isArray(arr) ? arr.map((item) => ({ label: String(item.label || ''), value: String(item.value || '') })) : []
  } catch {
    return []
  }
}

async function safePosts(rawTags, limit = 100) {
  const tags = [...new Set((Array.isArray(rawTags) ? rawTags : [rawTags])
    .map((t) => String(t ?? '').trim().toLowerCase().replace(/\s+/g, '_'))
    .filter(Boolean))]
  if (!tags.length) return []
  assertActive()
  const key = [...tags].sort().join('+') + '|' + limit
  const cached = postCache.get(key)
  if (cached !== undefined) return cached
  const url = `${SAFE_API}?page=dapi&s=post&q=index&json=1&limit=${Math.min(100, Math.max(1, limit))}`
    + `&tags=${tags.map(encodeURIComponent).join('+')}`
  let text
  for (let attempt = 0; ; attempt++) {
    try {
      text = await fetchText(url, {}, 7000)
      break
    } catch (error) {
      const message = error?.message || ''
      // A transient 404 from a throttled post index used to surface as
      // "样本 0 张 / HTTP 404"; retry before failing the whole candidate.
      if (/HTTP 404/.test(message) && attempt < 2) {
        assertActive()
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
        continue
      }
      if (/^HTTP 5\d\d$/.test(message) && attempt < 1) {
        assertActive()
        await new Promise((resolve) => setTimeout(resolve, 250))
        continue
      }
      throw error
    }
  }
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('<')) throw new Error('Safebooru 返回了验证页或错误页')
  let data
  try { data = JSON.parse(trimmed) } catch { throw new Error('Safebooru 返回格式异常') }
  // Only retain tag metadata; no thumbnails, file URLs or unrelated post fields.
  const posts = Array.isArray(data) ? data.slice(0, Math.min(100, Math.max(1, limit)))
    .filter(post => typeof post?.tags === 'string').map(post => ({ tags: post.tags })) : []
  postCache.set(key, posts)
  return posts
}

// ── feature text → Booru tags ──────────────────────────────────────────────

// The patterns intentionally accept both Chinese descriptions and common English tags.
// Multiple patterns may match one phrase; duplicates are removed afterwards.
const TAG_RULES = [
  // hair colour
  { re: /银白|银发|白发|白毛|雪白.{0,2}发|白色.{0,2}发|white\s*hair|silver\s*hair/i, tags: ['white_hair'] },
  { re: /灰发|灰白.{0,2}发|grey\s*hair|gray\s*hair/i, tags: ['grey_hair'] },
  { re: /金发|金色.{0,2}发|blonde\s*hair|blond\s*hair/i, tags: ['blonde_hair'] },
  { re: /棕发|棕色.{0,2}发|褐色.{0,2}发|茶发|brown\s*hair/i, tags: ['brown_hair'] },
  { re: /黑发(?!夹|饰|卡|带|绳|圈|箍|簪)|黑色.{0,2}发|black\s*hair/i, tags: ['black_hair'] },
  { re: /红发(?!夹|饰|卡|带|绳|圈|箍|簪)|红色.{0,2}发|red\s*hair/i, tags: ['red_hair'] },
  { re: /粉发|粉色.{0,2}发|pink\s*hair/i, tags: ['pink_hair'] },
  { re: /紫发|紫色.{0,2}发|purple\s*hair/i, tags: ['purple_hair'] },
  { re: /蓝发(?!夹|饰|卡|带|绳|圈|箍|簪)|蓝色.{0,2}发|blue\s*hair/i, tags: ['blue_hair'] },
  { re: /绿发|绿色.{0,2}发|green\s*hair/i, tags: ['green_hair'] },
  { re: /橙发|橙色.{0,2}发|orange\s*hair/i, tags: ['orange_hair'] },
  { re: /挑染|发色挑染|streaked\s*hair/i, tags: ['streaked_hair'] },
  { re: /渐变发|渐变色头发|发色渐变|gradient\s*hair/i, tags: ['gradient_hair'] },
  { re: /双色发|多色发|多彩发|multicolored\s*hair/i, tags: ['multicolored_hair'] },
  // eyes
  { re: /蓝(?:眼|瞳|眸)|蓝色.{0,2}(?:眼睛|眼|瞳)|蓝眸|blue\s*eyes?/i, tags: ['blue_eyes'] },
  { re: /青(?:蓝)?(?:眼|瞳|眸)|aqua\s*eyes?/i, tags: ['aqua_eyes'] },
  { re: /红(?:眼|瞳|眸)|赤瞳|红色.{0,2}(?:眼睛|眼|瞳)|red\s*eyes?/i, tags: ['red_eyes'] },
  { re: /粉(?:眼|瞳|眸)|粉色.{0,2}(?:眼睛|眼|瞳)|pink\s*eyes?/i, tags: ['pink_eyes'] },
  { re: /紫(?:眼|瞳|眸)|紫色.{0,2}(?:眼睛|眼|瞳)|violet\s*eyes?|purple\s*eyes?/i, tags: ['violet_eyes'] },
  { re: /黄(?:眼|瞳|眸)|金(?:眼|瞳)|金色.{0,2}(?:眼睛|眼|瞳)|yellow\s*eyes?|gold(?:en)?\s*eyes?/i, tags: ['yellow_eyes'] },
  { re: /绿(?:眼|瞳|眸)|绿色.{0,2}(?:眼睛|眼|瞳)|green\s*eyes?/i, tags: ['green_eyes'] },
  { re: /蓝.{0,2}黄|黄.{0,2}蓝/, tags: ['blue_eyes', 'yellow_eyes'] },
  { re: /异色瞳|异色眼|heterochromia/i, tags: ['heterochromia'] },
  { re: /竖瞳|竖形瞳孔|slit\s*pupils?/i, tags: ['slit_pupils'] },
  { re: /渐变瞳|gradient\s*eyes?/i, tags: ['gradient_eyes'] },
  // hair structure
  { re: /长发|长直发|披肩发|及腰|long\s*hair/i, tags: ['long_hair'] },
  { re: /短发|齐肩|波波头|short\s*hair/i, tags: ['short_hair'] },
  { re: /双马尾|twintails?|twin\s*tails?/i, tags: ['twintails'] },
  { re: /双麻花辫|双麻花|twin\s*braids?/i, tags: ['twin_braids'] },
  { re: /麻花辫|辫子|braids?/i, tags: ['braids'] },
  { re: /单马尾|马尾|ponytail|pony\s*tail/i, tags: ['ponytail'] },
  { re: /呆毛|ahoge/i, tags: ['ahoge'] },
  { re: /螺旋卷发|钻头卷发|钻头发型|drill\s*hair/i, tags: ['drill_hair'] },
  { re: /卷发|波浪发|大波浪|curly\s*hair|wavy\s*hair/i, tags: ['curly_hair'] },
  { re: /直发|straight\s*hair/i, tags: ['straight_hair'] },
  { re: /姬发式|公主切|hime\s*cut/i, tags: ['hime_cut'] },
  { re: /齐刘海|blunt\s*bangs/i, tags: ['blunt_bangs'] },
  // horns / wings / tail / ears / species
  { re: /龙角|竜角|龙之角|dragon\s*horns?/i, tags: ['dragon_horns'] },
  { re: /黑角|黑色.{0,2}角|black\s*horns?/i, tags: ['black_horns'] },
  { re: /恶魔角|魅魔角|demon\s*horns?/i, tags: ['demon_horns'] },
  { re: /角(?!色)|horns?/i, tags: ['horns'] },
  { re: /蝠翼|蝙蝠翼|蝙蝠翅膀|bat\s*wings?/i, tags: ['bat_wings'] },
  { re: /龙翼|竜翼|龙翅膀|dragon\s*wings?/i, tags: ['dragon_wings'] },
  { re: /恶魔翼|demon\s*wings?/i, tags: ['demon_wings'] },
  { re: /天使翼|angel\s*wings?/i, tags: ['angel_wings'] },
  { re: /翅膀|翼|wings?/i, tags: ['wings'] },
  { re: /龙尾|竜尾|龙之尾|dragon\s*tail/i, tags: ['dragon_tail'] },
  { re: /尾巴|龙尾|竜尾|恶魔尾|魅魔尾|猫尾|狐尾|狼尾|\btail\b/i, tags: ['tail'] },
  { re: /兽耳|animal\s*ears?/i, tags: ['animal_ears'] },
  { re: /马耳|horse\s*ears?/i, tags: ['horse_ears'] },
  { re: /猫耳|猫耳朵|cat\s*ears?/i, tags: ['cat_ears'] },
  { re: /狐耳|狐狸耳|fox\s*ears?/i, tags: ['fox_ears'] },
  { re: /狼耳|wolf\s*ears?/i, tags: ['wolf_ears'] },
  { re: /兔耳|rabbit\s*ears?/i, tags: ['rabbit_ears'] },
  { re: /狗耳|dog\s*ears?/i, tags: ['dog_ears'] },
  { re: /尖耳|尖耳朵|精灵耳|长耳|pointy\s*ears?|elf\s*ears?/i, tags: ['pointy_ears'] },
  { re: /光环|天使环|halo/i, tags: ['halo'] },
  { re: /龙娘|龙女|小龙娘|dragon\s*girl/i, tags: ['dragon_girl'] },
  { re: /魅魔(?!角|翼|尾)|succubus/i, tags: ['succubus'] },
  { re: /恶魔(?!角|翼|尾巴|尾|翅膀)|demon\s*girl/i, tags: ['demon_girl'] },
  { re: /天使(?!翼|翅膀|环)|angel/i, tags: ['angel'] },
  { re: /精灵(?!耳)|elf/i, tags: ['elf'] },
  { re: /吸血鬼|vampire/i, tags: ['vampire'] },
  { re: /人鱼|mermaid/i, tags: ['mermaid'] },
  // fixed accessories (not ordinary clothing)
  { re: /王冠|皇冠|crown|tiara/i, tags: ['crown'] },
  { re: /发卡|发饰|头饰|发夹|hair\s*ornament|hairpin/i, tags: ['hair_ornament'] },
  { re: /花饰|花束|花形头饰|hair\s*flower/i, tags: ['hair_flower'] },
  { re: /眼罩|eyepatch/i, tags: ['eyepatch'] },
  { re: /泪痣|mole\s*under\s*eye/i, tags: ['mole_under_eye'] },
  { re: /纹身|tattoo/i, tags: ['tattoo'] },
  { re: /伤疤|疤痕|scar/i, tags: ['scar'] },
  { re: /面具|mask/i, tags: ['mask'] },
  { re: /眼镜|glasses/i, tags: ['glasses'] },
  { re: /耳环|耳坠|耳饰|earrings?/i, tags: ['earrings'] },
  { re: /吊牌|铭牌|name\s*tag/i, tags: ['name_tag'] },
  { re: /铃铛|bell/i, tags: ['bell'] },
  { re: /项圈|collar/i, tags: ['collar'] },
  { re: /颈环|choker/i, tags: ['choker'] },
  // clothing / scene / expression: kept as soft tags for reference, not primary queries
  { re: /圣诞帽|santa\s*hat/i, tags: ['santa_hat'] },
  { re: /圣诞装|圣诞服|圣诞老人|santa\s*costume/i, tags: ['santa_costume'] },
  { re: /圣诞|christmas/i, tags: ['christmas'] },
  { re: /红丝带|红色丝带|红缎带|red\s*ribbon/i, tags: ['red_ribbon'] },
  { re: /丝带|缎带|ribbon/i, tags: ['ribbon'] },
  { re: /蝴蝶结|bow/i, tags: ['bow'] },
  { re: /哥特萝莉|哥特|gothic\s*lolita/i, tags: ['gothic_lolita'] },
  { re: /和服|kimono/i, tags: ['kimono'] },
  { re: /泳装|泳衣|swimsuit/i, tags: ['swimsuit'] },
  { re: /女仆|maid/i, tags: ['maid'] },
  { re: /校服|school\s*uniform/i, tags: ['school_uniform'] },
  { re: /盔甲|铠甲|armor/i, tags: ['armor'] },
  { re: /南瓜灯|pumpkin|jack-o.*lantern/i, tags: ['pumpkin'] },
  { re: /礼物|礼盒|gift|present/i, tags: ['gift'] },
  { re: /圣诞树|christmas\s*tree/i, tags: ['christmas_tree'] },
  { re: /脸红|blush/i, tags: ['blush'] },
  { re: /微笑|smile/i, tags: ['smile'] },
  { re: /坐姿|跪坐|坐着|sitting|seiza/i, tags: ['sitting'] },
]

const WING_COLOR_RULES = [
  { re: /黑.{0,4}(?:翼|翅膀)|黑色.{0,4}翼|black\s*wings?/i, tags: ['black_wings'] },
  { re: /白.{0,4}(?:翼|翅膀)|白色.{0,4}翼|white\s*wings?/i, tags: ['white_wings'] },
  { re: /蓝.{0,4}(?:翼|翅膀)|青.{0,4}(?:翼|翅膀)|blue\s*wings?/i, tags: ['blue_wings'] },
  { re: /红.{0,4}(?:翼|翅膀)|红色.{0,4}翼|red\s*wings?/i, tags: ['red_wings'] },
  { re: /紫.{0,4}(?:翼|翅膀)|紫色.{0,4}翼|purple\s*wings?/i, tags: ['purple_wings'] },
]

const HARD_TAGS = new Set([
  'dragon_horns', 'black_horns', 'demon_horns', 'horns',
  'bat_wings', 'dragon_wings', 'demon_wings', 'angel_wings', 'wings',
  'dragon_tail', 'tail', 'animal_ears', 'horse_ears', 'cat_ears', 'fox_ears', 'wolf_ears',
  'rabbit_ears', 'dog_ears', 'pointy_ears', 'halo', 'heterochromia',
  'dragon_girl', 'demon_girl', 'succubus', 'angel', 'elf', 'vampire', 'mermaid',
])
const PRIMARY_TAGS = new Set([
  'white_hair', 'silver_hair', 'grey_hair', 'blonde_hair', 'brown_hair', 'black_hair', 'multicolored_hair', 'slit_pupils',
  'red_hair', 'pink_hair', 'purple_hair', 'blue_hair', 'green_hair', 'orange_hair', 'aqua_hair', 'gradient_hair',
  'blue_eyes', 'aqua_eyes', 'red_eyes', 'pink_eyes', 'purple_eyes', 'violet_eyes', 'yellow_eyes', 'green_eyes',
  'orange_eyes', 'brown_eyes', 'grey_eyes', 'black_eyes', 'gradient_eyes',
])
const DETAIL_TAGS = new Set([
  'long_hair', 'short_hair', 'twintails', 'ponytail', 'twin_braids', 'braids', 'ahoge', 'streaked_hair',
  'curly_hair', 'drill_hair', 'straight_hair', 'hime_cut', 'blunt_bangs', 'crown', 'hair_ornament', 'hair_flower',
  'eyepatch', 'mole_under_eye', 'tattoo', 'scar', 'mask', 'glasses', 'earrings', 'collar', 'choker',
  'name_tag', 'bell', 'blue_wings', 'black_wings', 'white_wings', 'red_wings', 'purple_wings',
])
const SOFT_TAGS = new Set([
  'santa_hat', 'santa_costume', 'christmas', 'christmas_tree', 'ribbon', 'red_ribbon', 'bow', 'gift',
  'pumpkin', 'blush', 'smile', 'open_mouth', 'sitting', 'seiza', 'looking_at_viewer', 'bare_shoulders',
  'swimsuit', 'kimono', 'maid', 'school_uniform', 'uniform', 'armor', 'gothic_lolita',
])
const GENERIC_STOP = new Set([
  '1girl', '1boy', 'solo', 'multiple_girls', 'multiple_boys', 'highres', 'absurdres', 'commentary',
  'commentary_request', 'translated', 'english_text', 'watermark', 'signature', 'border', 'simple_background',
  'white_background', 'transparent_background', 'blurry', 'lowres', 'bad_id', 'bad_pixiv_id', 'artist_name',
  'web_address', 'patreon_username', 'twitter_username', 'pixiv_id', 'dated', 'traditional_media', 'sketch',
  'monochrome', 'greyscale', 'comic', 'speech_bubble', 'text', 'no_humans', 'male_focus', 'female_focus',
  'breasts', 'large_breasts', 'huge_breasts', 'small_breasts', 'flat_chest', 'cleavage', 'navel', 'thighs',
  'ass', 'pantyhose', 'thighhighs', 'nipples', 'topless', 'nude', 'underwear', 'lingerie', 'panties',
  'blush', 'smile', 'open_mouth', 'closed_mouth', 'looking_at_viewer', 'looking_away', 'eyes', 'hair',
  'long_hair', 'short_hair', 'bangs', 'blue_sky', 'outdoors', 'indoors', 'day', 'night', 'chair', 'bed',
  'on_bed', 'on_back', 'lying', 'sitting', 'standing', 'seiza', 'kneeling', 'red_eyes', 'blue_eyes',
  'blonde_hair', 'brown_hair', 'black_hair', 'white_hair', 'red_hair', 'pink_hair', 'purple_hair',
  'blue_hair', 'green_hair', 'ribbon', 'bow', 'smile', 'teeth', 'blush', 'sweat', 'tears', 'happy',
  'sad', 'angry', 'surprised', 'serious', 'expressionless', 'parted_lips', 'hands', 'hand', 'fingers',
  'arms', 'arm', 'legs', 'leg', 'feet', 'foot', 'barefoot', 'shoes', 'boots', 'gloves', 'dress', 'skirt',
  'shirt', 'jacket', 'hairband', 'headband', 'hat', 'necklace', 'bracelet', 'choker', 'santa_costume',
  'santa_hat', 'christmas', 'gift', 'pumpkin', 'heart', 'star', 'sparkle', 'logo', 'emblem',
  'dragon', 'hat', 'fangs', 'long_sleeves', 'official_art', 'mob_cap', 'holding', 'weapon', 'pants',
  'sky', 'maid_headdress', 'claws', 'closed_eyes', 'braid', 'cosplay', 'holding_weapon', 'fang',
  'food', 'translation_request', 'copyright_name', 'alternate_costume', 'hood', '2girls', 'multiple_boys',
  'white_background', 'grey_background', 'yellow_background', 'pink_background', 'blue_background',
  'red_background', 'black_background', 'gradient_background', 'upper_body', 'full_body', 'cowboy_shot',
])

// Safebooru searches purple_eyes as an alias of violet_eyes, but verification
// reads raw post tags; accept either spelling when counting a candidate.
const TAG_ALIASES = {
  purple_eyes: ['violet_eyes'],
  violet_eyes: ['purple_eyes'],
  black_horns: ['horns'],
  demon_horns: ['horns'],
  dragon_horns: ['horns'],
  bat_wings: ['wings'],
  dragon_wings: ['wings'],
  demon_wings: ['wings'],
  angel_wings: ['wings'],
  black_wings: ['wings'],
  white_wings: ['wings'],
  blue_wings: ['wings'],
  red_wings: ['wings'],
  purple_wings: ['wings'],
}

function normalizeTag(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '_').replace(/-/g, '_')
}

export function extractFeatureTags(features, explicitTags) {
  const text = String(features ?? '').trim()
  const tags = []
  if (text) {
    for (const rule of TAG_RULES) {
      if (rule.re.test(text)) tags.push(...rule.tags)
    }
    for (const rule of WING_COLOR_RULES) {
      if (rule.re.test(text)) tags.push(...rule.tags)
    }
    // Allow callers to pass bare English Booru tags in the feature text.
    for (const token of text.split(/[\s,，、;；/|]+/)) {
      const clean = stripQuotes(token).replace(/[,，。.;；]+$/g, '')
      if (/^[a-zA-Z][a-zA-Z0-9_()]*[_()][a-zA-Z0-9_()]*$/.test(clean)) {
        tags.push(normalizeTag(clean.replace(/[()]/g, (ch) => ch)))
      }
    }
  }
  const explicit = Array.isArray(explicitTags) ? explicitTags : (explicitTags ? [explicitTags] : [])
  for (const tag of explicit) {
    const cleaned = normalizeTag(tag)
    if (cleaned) tags.push(cleaned)
  }
  return pruneRedundant([...new Set(tags)])
}

// Optional ambiguous observations must never become AND filters or hard misses.
export function splitFeatureEvidence(features, tags, uncertainTags) {
  const fixed = []
  const uncertain = []
  const uncertainMarker = /(?:疑似|可能|不确定|看不清|大概|或许|像是|不太确定|maybe|possibly|uncertain|\?)/i
  const mixedEye = /(?:蓝紫|紫蓝|蓝灰|灰蓝|紫灰|灰紫)(?:色)?(?:眼睛|眼|瞳孔|瞳|眸)/
  const clauses = String(features ?? '').split(/[，,、；;。\n]+/).map(s => s.trim()).filter(Boolean)
  for (const clause of clauses) {
    const observed = extractFeatureTags(clause, [])
    if (uncertainMarker.test(clause) || mixedEye.test(clause)) uncertain.push(...observed)
    else fixed.push(...observed)
  }
  fixed.push(...extractFeatureTags('', tags))
  uncertain.push(...extractFeatureTags('', uncertainTags))
  // Purple and violet are interchangeable in the source tag vocabulary.
  const canonical = t => t === 'purple_eyes' ? 'violet_eyes' : t
  const low = new Set(uncertain.map(canonical))
  return {
    fixed: pruneRedundant([...new Set(fixed)].filter(t => !low.has(canonical(t)))),
    uncertain: pruneRedundant([...new Set(uncertain)]),
  }
}

function pruneRedundant(tags) {
  let out = [...tags]
  const specific = {
    horns: ['dragon_horns', 'black_horns', 'demon_horns'],
    wings: ['bat_wings', 'dragon_wings', 'demon_wings', 'angel_wings', 'blue_wings', 'black_wings', 'white_wings', 'red_wings', 'purple_wings'],
    tail: ['dragon_tail'],
  }
  for (const [generic, list] of Object.entries(specific)) {
    if (out.includes(generic) && list.some((t) => out.includes(t))) out = out.filter((t) => t !== generic)
  }
  if (out.includes('drill_hair')) out = out.filter(t => t !== 'curly_hair')
  if (out.includes('twin_braids')) out = out.filter((t) => t !== 'braids' && t !== 'braid')
  if (out.includes('violet_eyes')) out = out.filter((t) => t !== 'purple_eyes')
  if (out.includes('twintails')) out = out.filter((t) => t !== 'ponytail')
  if (out.includes('black_horns') && (out.includes('demon_horns') || out.includes('dragon_horns'))) {
    out = out.filter((t) => t !== 'black_horns')
  }
  return out
}

function weightOf(tag) {
  if (HARD_TAGS.has(tag)) return 3
  if (PRIMARY_TAGS.has(tag)) return 2
  if (DETAIL_TAGS.has(tag)) return 1.5
  if (SOFT_TAGS.has(tag)) return 0
  return 1.5
}

export function buildTiers(tags) {
  const hard = tags.filter((t) => HARD_TAGS.has(t))
  const primary = tags.filter((t) => PRIMARY_TAGS.has(t))
  const nonSoft = tags.filter((t) => !SOFT_TAGS.has(t))
  const tiers = []
  const add = (name, list) => {
    const unique = [...new Set(list)]
    if (!unique.length) return
    const key = [...unique].sort().join('+')
    if (tiers.some((tier) => [...tier.tags].sort().join('+') === key)) return
    tiers.push({ name, tags: unique })
  }
  add('全部固定特征', nonSoft)
  add('硬特征+发色瞳色', [...hard, ...primary])
  add('硬特征', hard)
  if (!tiers.length) add('含换装/场景特征', tags)
  return tiers
}

// When the strict tag combinations return nothing, try two distinctive hard
// features at a time (horn + wing, horn + tail, ...) instead of giving up.
export function buildBroadTiers(tags) {
  const hard = tags.filter((t) => HARD_TAGS.has(t))
  if (!hard.length) return []
  const pick = (order) => order.find((t) => hard.includes(t)) || ''
  const horn = pick(['dragon_horns', 'demon_horns', 'horns', 'black_horns'])
  const wing = pick(['dragon_wings', 'demon_wings', 'bat_wings', 'angel_wings', 'wings'])
  const tail = pick(['dragon_tail', 'tail'])
  const ear = pick(['horse_ears', 'animal_ears', 'cat_ears', 'fox_ears', 'wolf_ears', 'rabbit_ears', 'dog_ears', 'pointy_ears'])
  const halo = hard.includes('halo') ? 'halo' : ''
  const pairs = []
  const addPair = (a, b) => {
    if (!a || !b || a === b) return
    const tags = [a, b]
    if (pairs.some((p) => p.tags.join('+') === tags.join('+'))) return
    pairs.push({ name: '宽松硬特征组合', tags })
  }
  addPair(horn, wing)
  addPair(horn, tail)
  addPair(wing, tail)
  addPair(horn, halo)
  addPair(wing, halo)
  addPair(horn, ear)
  addPair(wing, ear)
  if (!pairs.length && hard.length >= 2) pairs.push({ name: '宽松硬特征', tags: hard.slice(0, 2) })
  return pairs.slice(0, 4)
}

// A normal human character may have no horns, ears or other hard traits.
// Use existing tag counts (no additional requests) to relax an over-specific
// combination before it degenerates into an extremely broad one-tag query.
export function buildAdaptiveTiers(tags, counts = {}) {
  const fixed = tags.filter(t => !SOFT_TAGS.has(t))
  if (fixed.length < 3 || fixed.filter(t => HARD_TAGS.has(t)).length > 1) return []
  const ranked = [...fixed].sort((a,b) => {
    const rarity = t => Math.log10(Math.max(1, Number(counts[t]) || 100000)) - weightOf(t) * 0.4
    return rarity(a) - rarity(b) || fixed.indexOf(a) - fixed.indexOf(b)
  }).slice(0, 4)
  const groups = ranked.length === 4
    ? [[0,1,2],[0,1,3],[0,2,3],[1,2,3]]
    : [[0,1],[0,2],[1,2]]
  return groups.slice(0, 4).map(group => ({
    name: '稀有固定特征组合', tags: group.map(i => ranked[i]),
  }))
}

function hasPostTag(post, tag) {
  return String(post?.tags || '').split(/\s+/).includes(tag)
}
function isGroupPost(post) {
  return String(post?.tags || '').split(/\s+/).some(tag =>
    /^(?:multiple_(?:girls|boys)|(?:[2-9]|[1-9]\d+)(?:girls|boys))$/.test(tag))
}
function soloPosts(posts) {
  return posts.filter(post => hasPostTag(post, 'solo') && !isGroupPost(post))
}

function aggregateTags(posts) {
  const freq = new Map()
  for (const post of posts) {
    for (const tag of String(post?.tags || '').split(/\s+/).filter(Boolean)) {
      freq.set(tag, (freq.get(tag) || 0) + 1)
    }
  }
  return freq
}

async function discoverTagCandidates(posts, resolvedSet, deep = false) {
  const freq = aggregateTags(posts)
  const possible = [...freq.entries()]
    .filter(([tag, count]) => !resolvedSet.has(tag) && !GENERIC_STOP.has(tag) && !HARD_TAGS.has(tag) && !PRIMARY_TAGS.has(tag) && !DETAIL_TAGS.has(tag) && !SOFT_TAGS.has(tag) && count >= 1)
    .map(([tag, count]) => ({ tag, count, priority: count + (tag.includes('_(') ? 4 : 0) }))
    .sort((a, b) => b.priority - a.priority || b.count - a.count)
    .slice(0, 30)
  const classify = async (items) => mapLimit(items, 4, async (item) => {
    try {
      const info = await safeTagInfo(item.tag)
      return { ...item, info }
    } catch {
      return { ...item, info: { exists: false, type: 0 } }
    }
  })
  // Reserve part of the first batch for qualified names (name_(work)).
  // Frequent ordinary tags can otherwise crowd all likely character names out.
  // Every candidate still needs a real character-type lookup.
  const initial = [...new Map([...possible.filter(x => x.tag.includes('_(')).slice(0, 6), ...possible].map(x => [x.tag, x])).values()].slice(0, 12)
  const initialTags = new Set(initial.map(x => x.tag))
  const remainder = possible.filter(x => !initialTags.has(x.tag))
  const typed = await classify(initial)
  const strong = typed.filter((i) => i.info?.exists && i.info.type === 4)
  // Count distinct discovery samples, not summed tag frequencies: a post may
  // contain multiple characters. Only stop early when the first confirmed
  // characters cover almost all of a sufficiently large discovery sample.
  const known = new Set(strong.map(i => i.tag))
  const covered = posts.filter(post => String(post?.tags || '').split(/\s+/).some(t => known.has(t))).length
  const sufficient = !deep && posts.length >= 10 && strong.length >= 2 && covered / posts.length >= 0.9
  const skippedTail = sufficient && strong.length < 4 && remainder.length > 0
  if ((deep || (strong.length < 4 && !sufficient)) && !requestScope.getStore()?.signal.aborted) typed.push(...await classify(remainder))
  typed.sort((a,b) => b.priority - a.priority || b.count - a.count)
  const characters = typed.filter((i) => i.info?.exists && i.info.type === 4)
  const copyrights = typed.filter((i) => i.info?.exists && i.info.type === 3)
  return { characters, copyrights, skippedTail, covered }
}

async function resolveCandidate(rawCandidate) {
  const raw = String(rawCandidate ?? '').trim()
  if (!raw) return { tag: '', note: '' }
  const direct = normalizeTag(raw)
  try {
    const info = await safeTagInfo(direct)
    if (info.exists && info.type === 4) return { tag: info.name, note: `精确匹配 ${raw}` }
  } catch { /* try autocomplete */ }
  let suggestions = []
  try { suggestions = await safeAutocomplete(raw) } catch { /* ignore */ }
  // Only auto-resolve suggestions that start at a tag boundary, e.g. "hina"
  // -> "hina_(blue_archive)", never "hina" -> "hinanawi_tenshi".
  const strong = suggestions.filter((s) => s.value === direct || s.value.startsWith(direct + '_(') || s.value.startsWith(direct + '_'))
  for (const suggestion of strong.slice(0, 4)) {
    try {
      const info = await safeTagInfo(suggestion.value)
      if (info.exists && info.type === 4) {
        return { tag: info.name, note: `按候选名自动匹配：${suggestion.label}`, suggestions: suggestions.slice(0, 5) }
      }
    } catch { /* try next */ }
  }
  return { tag: '', note: '', error: `候选名没匹配到确定的角色标签（${raw}）`, suggestions: suggestions.slice(0, 5) }
}

async function verifyCandidate(tag, resolved, sampleLimit = 30) {
  const allPosts = await safePosts([tag], sampleLimit)
  const singles = soloPosts(allPosts)
  // Features on a neighboring character must not inflate a candidate score.
  const useSolo = singles.length >= 10 && allPosts.some(isGroupPost)
  const posts = useSolo ? singles : allPosts
  if (!posts.length) {
    return { tag, n: 0, coverage: 0, pct: {}, misses: [], partials: [], softStats: [], error: '标签存在但没取到作品样本' }
  }
  const counts = new Map(resolved.map((t) => [t, 0]))
  for (const post of posts) {
    const set = new Set(String(post?.tags || '').split(/\s+/).filter(Boolean).map(decodeXml))
    for (const tagName of resolved) {
      if (set.has(tagName)) {
        counts.set(tagName, (counts.get(tagName) || 0) + 1)
      } else if ((TAG_ALIASES[tagName] || []).some((alias) => set.has(alias))) {
        // A generic "horns" or "wings" label is weaker than the specific type.
        const generic = ['horns', 'wings'].some((alias) => (TAG_ALIASES[tagName] || []).includes(alias) && set.has(alias))
        counts.set(tagName, (counts.get(tagName) || 0) + (generic ? 0.35 : 1))
      }
    }
  }
  const n = posts.length
  const pct = {}
  let totalWeight = 0
  let hitWeight = 0
  const misses = []
  const partials = []
  const softStats = []
  for (const tagName of resolved) {
    const ratio = (counts.get(tagName) || 0) / n
    pct[tagName] = ratio
    const weight = weightOf(tagName)
    if (weight <= 0) {
      softStats.push({ tag: tagName, pct: ratio })
      continue
    }
    totalWeight += weight
    hitWeight += weight * ratio
    if (ratio < 0.15) misses.push({ tag: tagName, pct: ratio })
    else if (ratio < 0.5) partials.push({ tag: tagName, pct: ratio })
  }
  return {
    tag,
    n,
    soloOnly: useSolo,
    coverage: totalWeight > 0 ? hitWeight / totalWeight : 0,
    pct,
    misses,
    partials,
    softStats,
  }
}

function pctText(ratio) {
  return `${Math.round((ratio || 0) * 100)}%`
}

function renderCandidate(candidate, index, source) {
  const lines = []
  const label = index === 0 ? '首选候选' : `候选 ${index + 1}`
  const coverage = pctText(candidate.coverage)
  const src = source === 'requested' ? '指定候选' : `标签库出现 ${candidate.count ?? '?'} 次`
  lines.push(`- ${label}：\`${decodeXml(candidate.tag)}\`（${src}｜特征覆盖率 ${coverage}，样本 ${candidate.n} 张角色图）`)
  if (candidate.soloOnly) lines.push('  样本：优先采用单人作品，减少同框角色特征串扰。')
  const items = Object.entries(candidate.pct || {})
    .filter(([tag]) => !SOFT_TAGS.has(tag))
    .sort((a, b) => (weightOf(b[0]) - weightOf(a[0])) || (b[1] - a[1]))
    .slice(0, 12)
    .map(([tag, ratio]) => `${tag} ${pctText(ratio)}`)
  if (items.length) lines.push(`  逐项核对：${items.join(' · ')}`)
  if (candidate.misses?.length) {
    const hardMisses = candidate.misses.filter((m) => HARD_TAGS.has(m.tag) || PRIMARY_TAGS.has(m.tag))
    if (hardMisses.length) lines.push(`  ⚠ 对不上：${hardMisses.map((m) => `${m.tag} ${pctText(m.pct)}`).join('、')}（硬特征/发色瞳色不一致，谨慎）`)
    else lines.push(`  对不上：${candidate.misses.map((m) => `${m.tag} ${pctText(m.pct)}`).join('、')}`)
  }
  if (candidate.partials?.length) lines.push(`  只部分命中：${candidate.partials.map((m) => `${m.tag} ${pctText(m.pct)}`).join('、')}`)
  const soft = (candidate.softStats || []).filter((s) => s.pct > 0.02).slice(0, 4)
  if (soft.length) lines.push(`  换装/场景类（不作排除）：${soft.map((s) => `${s.tag} ${pctText(s.pct)}`).join('、')}`)
  if (candidate.error) lines.push(`  核对失败：${candidate.error}`)
  return lines
}

// ── main entry ─────────────────────────────────────────────────────────────

export async function searchCharacter(options = {}) {
  const mode = ['auto', 'source', 'character', 'deep'].includes(options.mode) ? options.mode : 'auto'
  const controller = new AbortController()
  const defaultDuration = mode === 'deep' ? DEEP_BUDGET_MS : DEFAULT_BUDGET_MS
  const duration = Number.isFinite(options.budgetMs) ? Math.max(10, Math.min(defaultDuration, options.budgetMs)) : defaultDuration
  const timer = setTimeout(() => controller.abort(new Error('全局检索时间到')), duration)
  const started = Date.now()
  const stats = { requests: 0, cacheHits: 0 }
  try {
    const result = await requestScope.run({ signal: controller.signal, controller, blockedHosts: new Set(), stats }, () => runSearchCharacter({ ...options, mode }))
    return options.stats === true ? result + `\n【检索统计】外部请求 ${stats.requests} 次（含重试），缓存命中 ${stats.cacheHits} 次，耗时 ${Date.now() - started} ms；标签样本只读取元数据，不下载样本图片。` : result
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

async function runSearchCharacter({
  image = '',
  features = '',
  tags = [],
  uncertainTags = [],
  candidate = '',
  numres = 5,
  mode = 'auto',
} = {}) {
  const featureEvidence = splitFeatureEvidence(features, tags, uncertainTags)
  const extracted = featureEvidence.fixed
  const rawTags = extracted.length > 24 ? [...extracted].sort((a, b) => weightOf(b) - weightOf(a)).slice(0, 24) : extracted
  const lines = []
  lines.push('【二次元角色识别｜SauceNAO 图搜 + Safebooru 标签核对】')
  if (featureEvidence.uncertain.length && mode !== 'source') lines.push(`【不确定特征】${featureEvidence.uncertain.join(', ')}（仅提示，不参与筛选、覆盖率或冲突）`)
  if (rawTags.length < extracted.length) lines.push('特征过多，优先保留 24 个高权重标签。')

  // Stage 1: reverse image search and tag validation run concurrently.
  // In source-only mode do not make unrelated tag calls. In auto mode,
  // strong source evidence may return immediately; a deep or character
  // request never skips the requested character verification.
  const sauceTask = image && mode !== 'character' ? searchSauceNao({ image, numres }) : Promise.resolve(null)
  if (mode === 'source') {
    const sauce = await sauceTask
    return [...lines, ...renderSauce(sauce), '【判断】仅查询原图来源线索，未核对角色身份。'].join('\n')
  }
  const validationTask = (async () => {
    if (!rawTags.length) return { valid: [], invalid: [], unavailable: [], counts: {} }
    const checked = await mapLimit(rawTags, 4, async (tag) => {
      try {
        const info = await safeTagInfo(tag)
        return { tag, exists: Boolean(info.exists), count: info.count }
      } catch (error) {
        return { tag, exists: false, error: error?.message || String(error) }
      }
    })
    return {
      valid: checked.filter((x) => x.exists).map((x) => x.tag),
      invalid: checked.filter((x) => !x.exists && !x.error).map((x) => x.tag),
      unavailable: checked.filter((x) => x.error).map((x) => x.tag),
      counts: Object.fromEntries(checked.filter(x => x.exists).map(x => [x.tag,x.count])),
    }
  })()
  const sauce = await sauceTask
  lines.push(...renderSauce(sauce))
  if (mode === 'auto' && !candidate && rawTags.length === 0 && strongSourceLead(sauce)) {
    return [...lines, '【判断】找到高相似 Pixiv 作品来源线索；可优先打开原作品核对，未证明完全相同或角色身份。要求认角色时传 features 或 mode=deep。'].join('\n')
  }
  const validation = await validationTask
  if (validation.unavailable.length) lines.push(`⚠ 未能核验标签：${validation.unavailable.join(', ')}（网络错误或时间预算，非标签不存在）`)

  // Stage 2: resolve optional candidate + feature tags.
  const requested = requestScope.getStore()?.signal.aborted ? { tag: '', error: '时间预算已用完，候选未核对' } : await resolveCandidate(candidate)
  if (candidate && requested.error) {
    lines.push(`【指定候选】${requested.error}`)
    if (requested.suggestions?.length) {
      lines.push(`可能的名字：${requested.suggestions.map((s) => s.label).join('；')}（可把对应英文 tag 传给 candidate）`)
    }
  } else if (requested.tag) {
    lines.push(`【指定候选】\`${decodeXml(requested.tag)}\`（${requested.note}）`)
  }

  const valid = validation.valid
  if (rawTags.length === 0) {
    lines.push('【特征标签】没给出固定特征标签。先看图抓：角/耳/翼/尾/光环/异色瞳/发型挑染/固定配饰，忽略圣诞帽、丝带这类可换装元素，再用中文写进 features（或直接传 tags）。')
  } else {
    lines.push(`【特征标签】${valid.join(', ') || '（无有效标签）'}`)
    if (validation.invalid.length) lines.push(`⚠ 标签库未收录，已忽略：${validation.invalid.join(', ')}`)
  }

  // Stage 3: discover character candidates via progressively relaxed tag queries.
  let selected = null
  let queryNotes = []
  let selectedFromBroad = false
  if (valid.length && !requestScope.getStore()?.signal.aborted) {
    const tried = []
    const seenQueries = new Set()
    const runTiers = async (tiers) => {
      let sparse = null
      for (const tier of tiers) {
        const scope = requestScope.getStore()
        if (scope?.signal.aborted || scope?.blockedHosts.has(new URL(SAFE_API).hostname)) break
        const key = [...tier.tags].sort().join('+')
        if (seenQueries.has(key)) continue
        seenQueries.add(key)
        let result
        try {
          result = { ...tier, posts: await safePosts(tier.tags, mode === 'deep' ? 100 : 50) }
        } catch (error) {
          result = { ...tier, posts: [], error: error?.message || String(error) }
        }
        tried.push(result)
        if (result.posts.length >= 3) return result
        if (!sparse && result.posts.length) sparse = result
      }
      return sparse
    }
    const baseTiers = buildTiers(valid).slice(0, 3)
    const adaptive = buildAdaptiveTiers(valid, validation.counts)
    // Preserve the precise existing tiers, but postpone a one-tag fallback.
    // Query deduplication in runTiers also covers adaptive combinations.
    const precise = adaptive.length ? baseTiers.filter(t => t.tags.length > 1) : baseTiers
    const broadSingle = adaptive.length ? baseTiers.filter(t => t.tags.length === 1) : []
    selected = await runTiers([...precise, ...adaptive, ...broadSingle])
    if (!selected && !requestScope.getStore()?.signal.aborted) {
      selected = await runTiers(buildBroadTiers(valid))
      if (selected) selectedFromBroad = true
    }
    if (!selected) {
      const firstError = tried.find(r => r.error)?.error
      const scope = requestScope.getStore()
      const incomplete = !!firstError || scope?.signal.aborted || scope?.blockedHosts.has(new URL(SAFE_API).hostname)
      queryNotes = [`【标签库反查】${incomplete ? '部分检索未完成' : '已查询的组合无命中'}：${tried.map(t => t.tags.join('+')).join(' / ') || '无已完成的查询'}${firstError ? `（${firstError}）` : ''}。`]
    }
  }

  let discoveredCharacters = []
  let discoveredCopyrights = []
  if (selected) {
    queryNotes.push(`【标签库反查】${selectedFromBroad ? '严格组合没命中，放宽为 ' : ''}${selected.name}（${selected.tags.join(' + ')}）命中 ${selected.posts.length} 张样本`)
    let discoveryPosts = selected.posts
    // Image searches normally concern a single cropped character. A group
    // illustration can satisfy a combination using several different people.
    // Prefer independent single-person references in that situation.
    if (selected.posts.length >= 10 && selected.posts.filter(isGroupPost).length > selected.posts.length / 2) {
      let singles = soloPosts(selected.posts)
      if (singles.length < 10 && !requestScope.getStore()?.signal.aborted) {
        try {
          const focused = soloPosts(await safePosts([...selected.tags, 'solo'], mode === 'deep' ? 100 : 50))
          if (focused.length > singles.length) singles = focused
        } catch { /* retain genuine original evidence */ }
      }
      if (singles.length >= 3) {
        discoveryPosts = singles
        queryNotes.push(`【单人优先】原检索样本以多人合照为主，改用 ${singles.length} 张同特征单人作品发现候选，避免把不同人的特征拼在一起。`)
      }
    }
    const discovered = await discoverTagCandidates(discoveryPosts, new Set(valid), mode === 'deep')
    discoveredCharacters = discovered.characters.slice(0, 6)
    discoveredCopyrights = discovered.copyrights.slice(0, 4)
    if (discovered.skippedTail) queryNotes.push(`【候选发现】已确认角色标签覆盖 ${discovered.covered}/${discoveryPosts.length} 张检索样本，跳过低频尾部标签；不是穷尽候选，必要时用 deep 深查。`)
  }
  lines.push(...queryNotes)
  if (discoveredCopyrights.length) {
    lines.push(`作品线索：${discoveredCopyrights.map((c) => `${c.tag}（${c.count}）`).join('、')}`)
  }

  // Stage 4: verify candidate(s) against the extracted fixed features.
  const verifyList = []
  const seen = new Set()
  const pushCandidate = (tag, count, source) => {
    if (!tag || seen.has(tag)) return
    seen.add(tag)
    verifyList.push({ tag, count, source })
  }
  if (requested.tag) pushCandidate(requested.tag, 0, 'requested')
  for (const c of discoveredCharacters) pushCandidate(c.tag, c.count, 'discovered')
  const targetVerify = verifyList.slice(0, mode === 'deep' ? 6 : 5)

  let verifications = []
  if (valid.length) {
    const verify = async (item, limit) => {
      try {
        const result = await verifyCandidate(item.tag, valid, limit)
        return { ...item, ...result }
      } catch (error) {
        return { ...item, tag: item.tag, n: 0, coverage: 0, pct: {}, error: error?.message || String(error) }
      }
    }
    verifications = await mapLimit(targetVerify, 3, (item) => verify(item, 30))
    // Increase samples only for the strongest close candidates in deep mode.
    if (mode === 'deep' && !requestScope.getStore()?.signal.aborted) {
      const ranked = verifications.filter((item) => item.n >= 20).sort((a, b) => b.coverage - a.coverage).slice(0, 2)
      const expanded = await mapLimit(ranked, 2, (item) => verify(item, 100))
      const replacements = new Map(expanded.filter((item) => item.n > 0).map((item) => [item.tag, item]))
      verifications = verifications.map((item) => replacements.get(item.tag) || item)
    }
    // Evidence decides the order: a requested name with poor feature coverage
    // must not hide a much better tag-database candidate.
    verifications.sort((a, b) => (b.coverage || 0) - (a.coverage || 0) || (b.count || 0) - (a.count || 0))
  } else if (targetVerify.length) {
    lines.push('未给特征标签，无法做逐项核对；只能确认候选标签存在。')
  }

  if (verifications.length) {
    lines.push('【候选核对｜按输入特征在该角色作品里的占比】')
    for (const [index, item] of verifications.entries()) {
      lines.push(...renderCandidate(item, index, item.source))
    }
  } else if (selected && discoveredCharacters.length === 0) {
    lines.push('【候选核对】样本里没解析出角色标签，无法给出候选。')
  } else if (!selected && !requested.tag) {
    lines.push('【候选核对】没有可核对的候选。')
  }

  // Stage 5: compact decision guidance.
  const top = verifications[0]
  const second = verifications.find((item, index) => index > 0 && item.n > 0)
  const evidence = []
  if (requestScope.getStore()?.signal.aborted) evidence.push('已达全局检索时间预算；以下为已完成的证据，不代表查遍所有来源')
  if (sauce?.ok && sauce.top >= 60) evidence.push('SauceNAO 有强命中，先看上面的标题/来源')
  if (requested.tag && top && top.tag !== requested.tag && top.n > 0 && top.coverage >= 0.45) {
    evidence.push(`指定候选 \`${decodeXml(requested.tag)}\` 特征对不上，更支持标签库候选 \`${decodeXml(top.tag)}\`（覆盖率 ${pctText(top.coverage)}）`)
  }
  if (top && top.n > 0) {
    if (top.coverage >= 0.7 && top.n >= 10 && valid.filter((t) => weightOf(t) >= 2).length >= 3 && !top.misses.some((m) => HARD_TAGS.has(m.tag)) && (!second || top.coverage - second.coverage >= 0.12)) evidence.push(`首选 \`${decodeXml(top.tag)}\` 的特征覆盖率 ${pctText(top.coverage)}，可作为高置信候选；仍建议用官方立绘/百科确认`)
    else if (top.coverage >= 0.45) evidence.push(`\`${decodeXml(top.tag)}\` 特征覆盖率 ${pctText(top.coverage)}，只能算待定候选；样本过少、特征不充分、硬特征冲突或候选比分接近时，不应拍板。`)
    else evidence.push(`最高覆盖率仅 ${pctText(top.coverage)}，证据不足，不要落名字；补准角/翼/尾/配饰特征或换更清楚的图再查`)
  } else if (!sauce?.ok || sauce.top < 50) {
    evidence.push('图搜没有可靠命中，标签库也没给出可核对候选：不要硬套名字；可以补充更具体的固定特征再查，或改用百科/官方图人工核对')
  }
  if (evidence.length) {
    lines.push('【判断】' + evidence.join('；'))
  }
  lines.push('提示：搜本/同人志用 reverse_image_search；动漫截图用 search_anime。')
  return lines.join('\n')
}
