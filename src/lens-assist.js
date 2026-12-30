import { searchCharacter } from './character-search.js'

export const LENS_HOME = 'https://www.google.com/'
const MATCH_TYPES = { exact: '完全匹配', partial: '局部匹配', similar: '视觉相似', unknown: '待核实' }

function canonicalSource(value) {
  try {
    const u = new URL(value)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return ''
    // Lens result URLs can contain image-session identifiers; accept the
    // clicked publisher/source page, not Google's result/redirect URL.
    if (u.hostname === 'lens.google.com' || /(^|\.)google\.[a-z.]+$/i.test(u.hostname)) return ''
    if (['localhost','127.0.0.1','[::1]'].includes(u.hostname)) return ''
    return u.href
  } catch { return '' }
}

/** This is an assisted-browser route, not a Lens API or scraper.
 * It does not read images, launch requests, or collect browser credentials.
 * The agent/user may explicitly select and upload an authorized attachment
 * via a supported browser, then return a source-page link and candidate.
 */
export async function searchCharacterLens({
  sourceUrl = '', matchType = 'unknown', candidate = '', features = '', tags = [], verify = true
} = {}) {
  const lines = ['【Google Lens｜免 Key 网页辅助流程】']
  if (!sourceUrl) {
    return lines.concat(
      '状态：等待正常浏览器搜图；本工具尚未联网搜索或上传。',
      '1. 打开 ' + LENS_HOME + ' ，点击搜索框右侧 Google Lens 图标。',
      '2. 仅上传本轮用户明确要求检索的图片，使用浏览器正常文件选择。无需 Google 登录即可使用已验证的公开 Lens 搜图入口。',
      '3. 优先看“完全匹配”，再看视觉相似，点击真实作者/作品发布页。截图或记录候选角色、作品名、实际来源网页 URL、匹配类型。',
      '4. 需要核对时再次调用本工具，传 sourceUrl、matchType、candidate 及可见 features/tags。不要传带会话标识的 Google 搜索页或重定向链接。',
      '若没有可用浏览器、出现登录/验证码/限流或拒绝，停止网页尝试，交给用户操作，或使用原 search_character / SauceNAO。不能把尚未打开的网页当成已搜索。'
    ).join('\n')
  }
  const url = canonicalSource(sourceUrl)
  if (!url) return lines.concat('来源 URL 无效：请传点击后的公开作品页，不接受 Google 中转链接、会话链接或本机地址。').join('\n')
  const match = MATCH_TYPES[matchType] || MATCH_TYPES.unknown
  lines.push('网页检索结果（由调用者记录，尚未由本工具核实）：' + match, url)
  if (matchType === 'similar') lines.push('视觉相似并不代表同一张原图。')
  else lines.push('即使完全匹配，也应核对实际发布者和发布时间；转载页不等于原作。')
  if (verify && (candidate || features || (Array.isArray(tags) && tags.length))) {
    const result = await searchCharacter({ mode: 'character', candidate, features, tags })
    lines.push(result)
  }
  return lines.join('\n')
}
