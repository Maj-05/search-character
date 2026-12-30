import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBroadTiers,
  buildTiers,
  extractFeatureTags,
  parseSauceHtml,
  parseSauceJson,
  strongSourceLead,
  searchCharacter,
  weightOf,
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


test('区分 Pixiv 高分来源线索与镜像，不把中分当作原图', () => {
  const payload = { results: [
    { header: { similarity: '96.5' }, data: { title: 'Sample', ext_urls: ['https://www.pixiv.net/artworks/123'], member_name: 'artist' } },
    { header: { similarity: '99' }, data: { ext_urls: ['https://example.org/mirror'] } },
  ] }
  const parsed = parseSauceJson(payload)
  assert.equal(parsed.top, 99)
  assert.equal(strongSourceLead({ ok: true, ...parsed }), true)
  assert.equal(strongSourceLead({ ok: true, results: [parsed.results[0]] }), false)
  assert.equal(strongSourceLead({ ok: true, results: [{score: 89, links: ['https://www.pixiv.net/artworks/123']}] }), false)
})

test('auto 高相似来源提前返回，重复图不再上传；source 不查标签', async (t) => {
  const prior = process.env.SAUCENAO_API_KEY
  delete process.env.SAUCENAO_API_KEY
  t.after(() => { if (prior !== undefined) process.env.SAUCENAO_API_KEY = prior })
  const calls = []
  const html = '<div class="result"><table class="resulttable"></table><div class="resultsimilarityinfo">95.1%</div><div class="resulttitle">Test artwork</div><div class="resultcontentcolumn"><a href="https://www.pixiv.net/artworks/123">Pixiv</a></div></div>'
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url))
    assert.match(String(url), /saucenao/)
    return new Response(html)
  })
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
  const one = await searchCharacter({ image })
  assert.match(one, /高相似 Pixiv/)
  const two = await searchCharacter({ image, features: '白发蓝眼', mode: 'source' })
  assert.match(two, /仅查询原图来源线索/)
  assert.equal(calls.length, 1)
})

test('429 标签失败不重试，标记未核验而非不存在', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('', { status: 429 }) })
  const out = await searchCharacter({ tags: ['unique_timeout_test_tag'], mode: 'character' })
  assert.equal(calls, 1)
  assert.match(out, /未能核验标签：unique_timeout_test_tag/)
})

test('角色模式跳过图搜并有限并发核对五名，严格标签优先', async (t) => {
  const candidates = ['candidate_a_(work)', 'candidate_b_(work)', 'candidate_c_(work)', 'candidate_d_(work)', 'candidate_e_(work)']
  let active = 0, peak = 0, verified = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    assert.equal(u.hostname, 'safebooru.org')
    if (u.searchParams.get('s') === 'tag') {
      const tag = u.searchParams.get('name')
      const type = candidates.includes(tag) ? 4 : 0
      return new Response('<tags><tag name="' + tag + '" type="' + type + '" count="100"/></tags>')
    }
    const tags = u.searchParams.get('tags')
    if (!candidates.includes(tags)) return new Response(JSON.stringify(candidates.map((tag, i) => ({ id: i + 1, tags: tag + ' black_hair red_eyes cat_ears' }))))
    verified++
    active++; peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 8))
    active--
    const features = tags === candidates[4] ? 'black_hair red_eyes cat_ears' : 'black_hair'
    return new Response(JSON.stringify(Array.from({ length: 20 }, () => ({ tags: tags + ' ' + features }))))
  })
  const out = await searchCharacter({ image: 'not-needed', tags: ['black_hair','red_eyes','cat_ears'], mode: 'character' })
  assert.equal(verified, 5)
  assert.equal(peak, 3)
  assert.match(out, /首选候选：`candidate_e_\(work\)`/)
})


test('全局预算取消在途请求并保留未核验提示', async (t) => {
  let stopped = false
  t.mock.method(globalThis, 'fetch', async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => { stopped = true; reject(options.signal.reason) }, { once: true })
  }))
  const out = await searchCharacter({ tags: ['budget_unique_tag'], mode: 'character', budgetMs: 25 })
  assert.equal(stopped, true)
  assert.match(out, /全局检索时间预算/)
  assert.match(out, /未能核验标签：budget_unique_tag/)
})

test('API Key 模式解析结构化返回，服务拒绝不重试匿名通道', async (t) => {
  const prior = process.env.SAUCENAO_API_KEY
  process.env.SAUCENAO_API_KEY = 'synthetic-test-only'
  t.after(() => { if (prior !== undefined) process.env.SAUCENAO_API_KEY = prior; else delete process.env.SAUCENAO_API_KEY })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    calls++
    assert.equal(opts.body.get('output_type'), '2')
    assert.equal(opts.body.get('api_key'), 'synthetic-test-only')
    return new Response(JSON.stringify({ header: {status: -1, message: 'limited'} }))
  })
  const out = await searchCharacter({ image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC', mode: 'source' })
  assert.equal(calls, 1)
  assert.match(out, /API 拒绝请求或额度不足/)
  assert.doesNotMatch(out, /synthetic-test-only/)
})


test('Safebooru 限流后同一请求立即熔断，最多当前并发批发出', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('', { status: 429 }) })
  const out = await searchCharacter({ tags: Array.from({length: 12}, (_, i) => 'rate_limit_case_' + i), mode: 'character' })
  assert.ok(calls <= 4)
  assert.match(out, /未能核验标签/)
})

test('标签接口偶发 404 会重试，不误标成未收录', async (t) => {
  let tagCalls = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    if (u.searchParams.get('s') === 'tag') {
      tagCalls++
      if (tagCalls === 1) return new Response('', { status: 404 })
      return new Response('<tags><tag name="retry_tag_404" type="0" count="10"/></tags>')
    }
    return new Response(JSON.stringify([{ id: 1, tags: 'retry_tag_404' }]))
  })
  const out = await searchCharacter({ tags: ['retry_tag_404'], mode: 'character' })
  assert.equal(tagCalls, 2)
  assert.match(out, /【特征标签】retry_tag_404/)
  assert.doesNotMatch(out, /标签库未收录/)
})

test('候选作品接口偶发 404 会重试，不把真实候选当成 0 样本失败', async (t) => {
  let candidatePostsCalls = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    if (u.searchParams.get('s') === 'tag') {
      const name = u.searchParams.get('name')
      return new Response(`<tags><tag name="${name}" type="${name === 'retry_char_404' ? 4 : 0}" count="50"/></tags>`)
    }
    const tags = u.searchParams.get('tags') || ''
    if (tags === 'retry_char_404') {
      candidatePostsCalls++
      if (candidatePostsCalls === 1) return new Response('', { status: 404 })
      return new Response(JSON.stringify(Array.from({ length: 12 }, (_, i) => ({
        id: i + 1, tags: 'retry_char_404 white_hair blue_eyes',
      }))))
    }
    return new Response(JSON.stringify([
      { id: 1, tags: 'white_hair blue_eyes' },
      { id: 2, tags: 'white_hair blue_eyes' },
      { id: 3, tags: 'white_hair blue_eyes' },
    ]))
  })
  const out = await searchCharacter({
    tags: ['white_hair', 'blue_eyes'], candidate: 'retry_char_404', mode: 'character',
  })
  assert.equal(candidatePostsCalls, 2)
  assert.match(out, /首选候选：`retry_char_404`/)
  assert.match(out, /样本 12 张角色图/)
  assert.doesNotMatch(out, /核对失败/)
})


test('新增通用特征：机械结构、特殊瞳形、印记、发型和节日着装', () => {
  const tags = extractFeatureTags('机械耳、机械尾、狐尾、第三只眼、条形码印记、竖瞳、特殊形状瞳孔、渐变发、多色发、螺旋卷发、魔女帽、浴衣、眼镜')
  for (const key of ['mechanical_ears','mechanical_tail','fox_tail','third_eye','barcode','slit_pupils','symbol-shaped_pupils','gradient_hair','multicolored_hair','drill_hair','witch_hat','yukata','glasses']) assert.ok(tags.includes(key), key)
  for (const key of ['tail','curly_hair','streaked_hair']) assert.ok(!tags.includes(key), key)
  assert.deepEqual(extractFeatureTags('symbol-shaped_pupils', ['symbol_shaped_pupils']), ['symbol-shaped_pupils'])
  for (const key of ['witch_hat','yukata','glasses','santa_hat','bow']) assert.equal(weightOf(key), 0)
  assert.equal(weightOf('mechanical_ears'), 3)
  assert.equal(weightOf('drill_hair'), 2)
})

test('当且仅当显式确认固定，眼镜才参与硬特征检索；纯换装不识别', () => {
  const tags = extractFeatureTags('银白长发、异色瞳、呆毛、猫耳、圣诞帽、蝴蝶结、眼镜')
  const defaultTiers = buildTiers(tags)
  for (const tier of defaultTiers) {
    for (const soft of ['santa_hat','bow','glasses']) assert.ok(!tier.tags.includes(soft))
  }
  const fixed = new Set(['glasses'])
  assert.equal(weightOf('glasses', fixed), 3)
  assert.ok(buildTiers(tags, fixed).at(-1).tags.includes('glasses'))
  assert.deepEqual(buildTiers(['glasses','santa_hat','bow']), [])
})

test('候选硬特征冲突，即使覆盖率高也拒绝高置信度', async (t) => {
  const candidate = 'conflict_demo_(fixture)'
  const keys = ['purple_hair','heterochromia','slit_pupils','ahoge','streaked_hair','bat_wings']
  t.mock.method(globalThis,'fetch',async (url) => {
    const u = new URL(url)
    assert.equal(u.hostname, 'safebooru.org')
    if (u.searchParams.get('s') === 'tag') {
      const tag = u.searchParams.get('name')
      return new Response('<tags><tag name="' + tag + '" type="' + (tag === candidate ? 4 : 0) + '" count="100"/></tags>')
    }
    if (u.searchParams.get('tags') !== candidate) return new Response('[]')
    return new Response(JSON.stringify(Array.from({length:20},() => ({tags: candidate + ' ' + keys.slice(0,-1).join(' ')}))))
  })
  const out = await searchCharacter({ mode:'character', features:'紫发、异色瞳、竖瞳、呆毛、挑染、蝠翼', candidate })
  assert.match(out, /特征覆盖率 79%/)
  assert.match(out, /bat_wings 0%/)
  assert.doesNotMatch(out, /可作为高置信候选/)
  assert.match(out, /只能算待定候选/)
})

test('显式固定眼镜作为硬特征，缺失时不允许高置信候选', async (t) => {
  const candidate = 'fixed_glasses_demo_(fixture)'
  t.mock.method(globalThis,'fetch',async (url) => {
    const u = new URL(url)
    if (u.searchParams.get('s') === 'tag') {
      const tag = u.searchParams.get('name')
      return new Response('<tags><tag name="' + tag + '" type="' + (tag === candidate ? 4 : 0) + '" count="100"/></tags>')
    }
    if (u.searchParams.get('tags') !== candidate) return new Response('[]')
    return new Response(JSON.stringify(Array.from({length:20},() => ({tags: candidate + ' purple_hair heterochromia slit_pupils ahoge streaked_hair'}))))
  })
  const out = await searchCharacter({ mode:'character', features:'紫发、异色瞳、竖瞳、呆毛、挑染', fixedTags:['glasses'], candidate })
  assert.match(out, /明确固定特征.*glasses/)
  assert.match(out, /glasses 0%/)
  assert.doesNotMatch(out, /可作为高置信候选/)
  const soft = await searchCharacter({ mode:'character', features:'紫发、异色瞳、竖瞳、呆毛、挑染、眼镜', candidate })
  assert.match(soft, /可作为高置信候选/)
})
