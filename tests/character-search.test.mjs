import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBroadTiers,
  buildTiers,
  extractFeatureTags,
  parseSauceHtml,
} from '../src/character-search.js'

test('中文固定特征映射为 Booru 标签，换装项保留为软特征', () => {
  const tags = extractFeatureTags('银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾、圣诞帽、绿色红色蝴蝶结铃铛')
  assert.deepEqual(new Set(tags), new Set([
    'white_hair', 'blue_eyes', 'long_hair', 'dragon_horns', 'bat_wings', 'dragon_tail',
    'bell', 'santa_hat', 'christmas', 'bow', 'blue_wings',
  ]))
  // 上位标签和颜色重复项会被收敛，不能反过来压过硬特征。
  for (const generic of ['horns', 'wings', 'tail', 'black_horns']) assert.equal(tags.includes(generic), false)
})

test('恶魔角/恶魔翼不会被误扩成 demon_girl，黑色恶魔特征能对上 Hina', () => {
  const tags = extractFeatureTags('白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环')
  assert.deepEqual(new Set(tags), new Set([
    'white_hair', 'violet_eyes', 'long_hair', 'demon_horns', 'demon_wings', 'halo', 'black_wings',
  ]))
  assert.equal(tags.includes('demon_girl'), false)
  assert.equal(tags.includes('black_horns'), false)
})

test('“角色”里的角不会被当成角；显式英文标签也能归一化', () => {
  const Chinese = extractFeatureTags('这个角色是白发蓝眼')
  assert.ok(Chinese.includes('white_hair'))
  assert.ok(Chinese.includes('blue_eyes'))
  assert.equal(Chinese.includes('horns'), false)

  const explicit = extractFeatureTags('', ['Dragon Horns', 'white hair', 'blue-eyes'])
  assert.deepEqual(new Set(explicit), new Set(['dragon_horns', 'white_hair', 'blue_eyes']))
})

test('查询分层：先全部固定特征，再硬特征+发色瞳色，最后只留硬特征', () => {
  const tags = extractFeatureTags('银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾、圣诞帽、绿色红色蝴蝶结铃铛')
  const tiers = buildTiers(tags)
  assert.deepEqual(tiers.map((tier) => tier.name), ['全部固定特征', '硬特征+发色瞳色', '硬特征'])
  assert.deepEqual(tiers[2].tags, ['dragon_horns', 'bat_wings', 'dragon_tail'])
  // 软特征（圣诞帽/蝴蝶结）不参与主查询；蓝色翅翼属于细节，放在第一层。
  assert.equal(tiers[0].tags.includes('santa_hat'), false)
  assert.equal(tiers[0].tags.includes('bow'), false)
  assert.equal(tiers[0].tags.includes('blue_wings'), true)
  const broad = buildBroadTiers(tags)
  assert.deepEqual(broad[0].tags, ['dragon_horns', 'bat_wings'])
})

test('Hina 的宽松组合是 demon_horns + demon_wings，而不是被黑色带偏', () => {
  const tags = extractFeatureTags('白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环')
  const broad = buildBroadTiers(tags)
  assert.deepEqual(broad[0].tags, ['demon_horns', 'demon_wings'])
})

test('SauceNAO HTML 解析：分数、标题、内容与来源链接', () => {
  const html = [
    '<div class="result hidden"><table class="resulttable"><tr><td>',
    '<div class="resultsimilarityinfo">41.2%</div>',
    '</td></tr></table><div class="resulttitle"><strong>Wrong low match</strong></div>',
    '<div class="resultcontentcolumn">Low similarity result</div></div>',
    '<div class="result"><table class="resulttable"><tr><td>',
    '<div class="resultsimilarityinfo">83.5%</div>',
    '</td></tr></table>',
    '<div class="resulttitle"><strong>Pixiv artwork</strong><br /><small>by someone</small></div>',
    '<div class="resultcontentcolumn">Artist: someone<br />Pixiv ID: 123 <a href="https://www.pixiv.net/artworks/123">Pixiv</a></div>',
    '<div class="resultmiscinfo"><a href="https://lens.google.com/uploadbyurl?url=x">Google Lens</a></div>',
    '</div>',
  ].join('')
  const parsed = parseSauceHtml(html)
  assert.equal(parsed.top, 83.5)
  assert.equal(parsed.results.length, 2)
  assert.equal(parsed.results[0].score, 83.5)
  assert.equal(parsed.results[0].title, 'Pixiv artwork by someone')
  assert.match(parsed.results[0].content, /Pixiv ID: 123/)
  assert.deepEqual(parsed.results[0].links, ['https://www.pixiv.net/artworks/123'])
  assert.equal(parsed.results[1].score, 41.2)
  assert.equal(parsed.results[1].title, 'Wrong low match')
})
