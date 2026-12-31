import { searchCharacter } from './character-search.js'
import { searchLensLive } from './lens-live.js'

export const LENS_HOME = 'https://www.google.com/'
const MATCH_TYPES = { exact: '完全匹配', partial: '局部匹配', similar: '视觉相似', unknown: '待核实' }
const GOALS = new Set(['character', 'source'])
const STATES = new Set(['pending', 'observed', 'no_match', 'unavailable'])

function canonicalSource(value) {
  try {
    const u = new URL(value)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return ''
    // Accept a public publisher/reference page, not a search session.
    if (u.hostname === 'lens.google.com' || /(^|\.)google\.[a-z.]+$/i.test(u.hostname)) return ''
    if (['localhost','127.0.0.1','[::1]'].includes(u.hostname)) return ''
    return u.href
  } catch { return '' }
}
function clean(value, max = 400) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
}

/** Browser-assisted, no Google API or scraper. Calling agent uses its
 * supported browser to view actual results and supplies observations here.
 * No image paths, browser credentials, or session URLs are accepted. */
export async function searchCharacterLens({
  image = '', goal = 'character', browserStatus = 'pending', sourceUrl = '', referenceUrl = '',
  matchType = 'unknown', characterName = '', work = '', candidate = '', features = '',
  tags = [], verify
} = {}) {
  if (image) {
    try { return await searchLensLive({ image, goal }) }
    catch (error) {
      return [
        '【Google Lens 自动检索】',
        '状态：自动检索失败：' + clean(error?.message || String(error), 300),
        '没有读到真实结果，不能据此确认角色或来源。可检查服务器浏览器/网络，或改用已有 search_character 做特征核对。',
      ].join('\n')
    }
  }
  const lines = ['【Google Lens｜免 Key 网页辅助】']
  if (!GOALS.has(goal) || !STATES.has(browserStatus)) return lines.concat('参数无效：请指定检索目标和真实网页状态。').join('\n')
  const isLegacy = browserStatus === 'pending' && Boolean(sourceUrl)
  const autoVerify = verify ?? (isLegacy || goal === 'source')
  if (browserStatus === 'no_match' || browserStatus === 'unavailable') {
    return lines.concat(
      browserStatus === 'no_match' ? '状态：已查看网页，未得到可靠角色/来源线索（由调用者记录）。' : '状态：浏览器不可用或网站拒绝访问，未完成 Lens 检索（由调用者记录）。',
      '不要重试绕过网站限制；答复用户当前未确认，可用现有 search_character 的特征核对作为备选。'
    ).join('\n')
  }
  if (!isLegacy && browserStatus === 'pending') {
    return lines.concat(
      '状态：等待正常浏览器搜图；本工具尚未联网搜索或上传。',
      '目标：' + (goal === 'character' ? '认出角色，不要求原图。' : '查找原图来源。'),
      '调用者下一步（如果已有经授权的可操作浏览器）：打开 ' + LENS_HOME + ' ，点击搜索框右侧 Google Lens 图标。',
      '仅上传用户明确要求检索的图；截图、多角色时先裁出指定目标，只留角色像素，不带文字答案、聊天界面或其他人的信息。无需 Google 登录。',
      goal === 'character'
        ? '优先看 Lens 的 AI 概览和视觉相似结果，记下角色名、所属作品和可见固定特征；用公开官方角色页或可靠角色资料页交叉核对。两者一致即可结束，不必找原图。'
        : '优先查看完全匹配、局部匹配，再对照真实发布者与发布时间；相似图不等于原图。',
      '再次调用本工具：browserStatus=observed，填 characterName、work、features、referenceUrl（公开角色资料页）；若确实找到图源才填 sourceUrl 和 matchType。不要填 Google 搜索/会话/中转 URL，也不要把角色资料页写成原图来源。',
      '若浏览器不可用、出现验证或访问拒绝，使用 browserStatus=unavailable；若无可靠结果用 no_match。可回退到 search_character，但不要声称已完成 Lens 搜图。'
    ).join('\n')
  }
  const url = sourceUrl ? canonicalSource(sourceUrl) : ''
  const ref = referenceUrl ? canonicalSource(referenceUrl) : ''
  if ((sourceUrl && !url) || (referenceUrl && !ref)) return lines.concat('来源 URL 无效：请传点击后的公开作品页/角色资料页，不接受 Google 中转链接、会话链接或本机地址。').join('\n')
  const name = clean(characterName, 120)
  const title = clean(work, 120)
  const traits = clean(features, 500)
  if (!url && !name && !candidate) return lines.concat('已查看网页，但未提供角色名或来源证据，不能视为识别完成。').join('\n')
  if (name || candidate) lines.push('Lens 角色候选（由调用者记录，尚未由本工具核实）：' + (name || clean(candidate, 120)))
  if (title) lines.push('所属作品：' + title)
  if (traits) lines.push('可见特征：' + traits)
  if (ref) lines.push('公开角色参考（并非原图片出处）：' + ref)
  if (url) {
    const match = MATCH_TYPES[matchType] || MATCH_TYPES.unknown
    lines.push('网页检索结果（由调用者记录，尚未由本工具核实）：' + match, url)
    if (matchType === 'similar') lines.push('视觉相似并不代表同一张原图。')
    else lines.push('即使完全匹配，也应核对实际发布者和发布时间；转载页不等于原作。')
  } else {
    lines.push('原图出处：未确认；不能据此声称找到原图。')
  }
  if (name || candidate) lines.push(ref ? '若调用者已打开参考页且角色外观、名称一致，可按用户只需认角色的目标结束。' : '无公开参考时仅作为候选；建议核对官方立绘或可靠角色资料。')
  if (autoVerify && (candidate || features || (Array.isArray(tags) && tags.length))) {
    const result = await searchCharacter({ mode: 'character', candidate, features, tags })
    lines.push(result)
  }
  return lines.join('\n')
}
