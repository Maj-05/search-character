import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBroadTiers,
  buildTiers,
  extractFeatureTags,
  splitFeatureEvidence,
  parseSauceHtml,
  parseSauceJson,
  strongSourceLead,
  searchCharacter,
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


test('不确定特征独立保留，不把双麻花辫当成两个独立硬线索', () => {
  const x = splitFeatureEvidence('深棕色长发、白色挑染、马耳、双麻花辫、紫蓝色瞳孔、疑似紫眼', ['purple_eyes'], ['violet_eyes'])
  assert.deepEqual(new Set(x.fixed), new Set(['brown_hair','long_hair','streaked_hair','horse_ears','twin_braids']))
  assert.ok(x.uncertain.includes('blue_eyes'))
  assert.ok(x.uncertain.includes('violet_eyes'))
  assert.ok(!x.fixed.includes('purple_eyes'))
  assert.ok(!x.fixed.includes('braids'))
  const certain = splitFeatureEvidence('紫眼、红发', [], [])
  assert.deepEqual(new Set(certain.fixed), new Set(['red_hair','violet_eyes']))
})

test('纯特征搜索不上传图、不查询不确定瞳色，正常解析转义撇号并保留排名', async (t) => {
  const ordered = []
  const candidate = "test_hero's_name_(work)"
  const encoded = "test_hero&#039;s_name_(work)"
  const features = ['horse_ears','brown_hair','streaked_hair','twin_braids','long_hair']
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    assert.equal(u.hostname, 'safebooru.org')
    if (u.searchParams.get('s') === 'tag') {
      const tag = u.searchParams.get('name')
      assert.notEqual(tag, 'purple_eyes')
      return new Response('<tags><tag name="' + (tag === encoded ? encoded : tag) + '" type="' + (tag === encoded ? 4 : 0) + '" count="50"/></tags>')
    }
    const tags = u.searchParams.get('tags')
    ordered.push(tags)
    assert.doesNotMatch(tags, /purple_eyes|violet_eyes/)
    const posts = Array.from({length: 20}, (_, i) => ({ id: i, tags: encoded + ' ' + features.join(' ') }))
    return new Response(JSON.stringify(posts))
  })
  const out = await searchCharacter({mode:'character',image:'not-uploaded', tags:[...features,'purple_eyes'], uncertainTags:['purple_eyes']})
  assert.match(out, /【不确定特征】purple_eyes/)
  assert.match(out, /首选候选：`test_hero's_name_\(work\)`/)
  assert.match(out, /特征覆盖率 100%/)
  assert.ok(ordered.includes(encoded))
  assert.doesNotMatch(out, /&#039;/)
})

test('严格组合已达到样本门槛，跳过宽松查询及已知通用特征类型；重复检索命中缓存', async (t) => {
  const calls = []
  const tags = ['horse_ears', 'brown_hair', 'twin_braids', 'perf_fixed_marker']
  const hero = 'perf_hero_(example)'
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    assert.equal(u.hostname, 'safebooru.org')
    calls.push({type:u.searchParams.get('s'), name:u.searchParams.get('name'), tags:u.searchParams.get('tags')})
    if (u.searchParams.get('s') === 'tag') {
      const name = u.searchParams.get('name')
      return new Response(`<tag name="${name}" type="${name === hero ? 4 : 0}" count="50"/>`)
    }
    const records = Array.from({length:20}, () => ({tags: hero+' '+tags.join(' ')+' long_hair halo violet_eyes hime_cut', file_url:'https://example.invalid/not-downloaded.jpg'}))
    return new Response(JSON.stringify(records))
  })
  const first = await searchCharacter({tags, mode:'character', stats:true})
  assert.match(first, /首选候选：`perf_hero_\(example\)`/)
  const queries = calls.filter(c => c.type==='post')
  assert.equal(queries.length,2) // strict discovery + independent verification
  assert.equal(queries[0].tags,tags.join(' '))
  assert.equal(queries[1].tags,hero)
  assert.equal(calls.some(c => ['long_hair','halo','violet_eyes','hime_cut'].includes(c.name)),false)
  assert.match(first, new RegExp('外部请求 '+calls.length+' 次'))
  const before = calls.length
  const second = await searchCharacter({tags, mode:'character', stats:true})
  assert.equal(calls.length,before)
  assert.match(second,/外部请求 0 次/)
  assert.match(second,/缓存命中 [1-9]\d* 次/)
})

test('严格组合只有1条时继续至下一层，找到3条即停止；保留稀疏结果和真实异常提示', async (t) => {
  const queries = []
  const tags=['fox_ears','orange_hair','perf_sparse_detail']
  const hero='perf_sparse_(example)'
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url)
    const name=u.searchParams.get('name')
    if(u.searchParams.get('s')==='tag') return new Response(`<tag name="${name}" type="${name===hero?4:0}" count="20"/>`)
    const q=u.searchParams.get('tags')
    queries.push(q)
    const n=q===tags.join(' ')?1:q===hero?20:3
    return new Response(JSON.stringify(Array.from({length:n},()=>({tags:hero+' '+tags.join(' ')}))))
  })
  const result=await searchCharacter({tags,mode:'character',stats:true})
  assert.match(result,/硬特征\+发色瞳色/)
  assert.deepEqual(queries,[tags.join(' '),'fox_ears orange_hair',hero])
})

test('高覆盖的初批候选跳过低频标签尾部，deep 仍完整分类', async (t) => {
  const names = ['perf_cover_hero_(work)','perf_cover_alt_(work)']
  const distinct = ['rabbit_ears','grey_hair','perf_cover_marker']
  const remoteNames=[]
  const rows = Array.from({length:20}, (_,i)=>({tags: names[i<17?0:1]+' '+distinct.join(' ')+' '+Array.from({length:18},(_,j)=>'perf_extra_'+j+'_'+i).join(' ')}))
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url)
    if(u.searchParams.get('s')==='tag'){
      const name=u.searchParams.get('name')
      remoteNames.push(name)
      return new Response(`<tag name="${name}" type="${names.includes(name)?4:0}" count="20"/>`)
    }
    return new Response(JSON.stringify(rows))
  })
  const first=await searchCharacter({tags:distinct,mode:'character',stats:true})
  assert.match(first,/覆盖 20\/20 张检索样本，跳过低频尾部标签/)
  const count=remoteNames.filter(n=>n.startsWith('perf_extra')).length
  assert.equal(count,10)
  const later=await searchCharacter({tags:distinct,mode:'deep',stats:true})
  assert.doesNotMatch(later,/跳过低频尾部标签/)
  assert.ok(remoteNames.filter(n=>n.startsWith('perf_extra')).length>count)
})

test('高频普通标签不挤掉带作品限定的角色标签', async (t) => {
  const tags=['dog_ears','pink_hair','perf_priority_marker']
  const names=['perf_priority_main_(work)','perf_priority_alt_(work)']
  const distractors=Array.from({length:18},(_,n)=>'perf_priority_noise_'+n)
  const rows=Array.from({length:20},(_,i)=>({tags:[names[i<11?0:1],...tags,...distractors].join(' ')}))
  const queried=[]
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url)
    if(u.searchParams.get('s')==='tag'){
      const name=u.searchParams.get('name')
      queried.push(name)
      return new Response(`<tag name="${name}" type="${names.includes(name)?4:0}" count="20"/>`)
    }
    return new Response(JSON.stringify(rows))
  })
  const out=await searchCharacter({tags,mode:'character'})
  assert.match(out,/覆盖 20\/20 张检索样本/)
  assert.ok(queried.includes(names[0])&&queried.includes(names[1]))
  assert.ok(queried.filter(n=>n.startsWith('perf_priority_noise_')).length<18)
})

test('普通人类角色严格特征无命中时，优先以稀有组合发现；仍按全部标签核对', async (t) => {
  const traits = ['blue_hair','gradient_hair','drill_hair','ahoge']
  const hero = 'rare_combo_human_(work)'
  const calls = []
  t.mock.method(globalThis,'fetch',async url => {
    const u = new URL(url)
    const name = u.searchParams.get('name')
    if(u.searchParams.get('s') === 'tag') {
      const counts = {blue_hair:100000,gradient_hair:500,drill_hair:100,ahoge:10000}
      return new Response(`<tag name="${name}" type="${name===hero?4:0}" count="${counts[name]||100}"/>`)
    }
    const q = u.searchParams.get('tags')
    calls.push(q)
    if (q===traits.join(' ') || q==='blue_hair gradient_hair') return new Response('[]')
    if (q===hero || (q.includes('drill_hair') && q.includes('gradient_hair'))) {
      return new Response(JSON.stringify(Array.from({length:20},()=>({tags:hero+' '+traits.join(' ')}))))
    }
    return new Response('[]')
  })
  const out = await searchCharacter({tags:traits, mode:'character', stats:true})
  assert.match(out,/稀有固定特征组合/)
  assert.match(out,/首选候选：`rare_combo_human_\(work\)`/)
  assert.match(out,/特征覆盖率 100%/)
  assert.equal(calls.filter(q=>q!==hero).length,3)
})

test('持续404不能缓存为标签不存在', async t => {
  let count=0
  const tag='persistent_404_tag_uncached'
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url)
    if(u.searchParams.get('s')==='tag'){
      count++
      return count<=3?new Response('',{status:404}):new Response(`<tag name="${tag}" type="0" count="20"/>`)
    }
    return new Response('[]')
  })
  const first=await searchCharacter({tags:[tag],mode:'character'})
  assert.match(first,/未能核验标签/)
  assert.doesNotMatch(first,/标签库未收录/)
  const second=await searchCharacter({tags:[tag],mode:'character'})
  assert.match(second,new RegExp('【特征标签】'+tag))
  assert.equal(count,4)
})

test('渐变发、挑染和螺旋卷区分，避免重复普通卷发', () => {
  assert.deepEqual(new Set(extractFeatureTags('渐变发、螺旋卷发、竖瞳',[])),new Set(['gradient_hair','drill_hair','slit_pupils']))
  assert.deepEqual(extractFeatureTags('挑染',[]),['streaked_hair'])
})

test('多人合照串扰时优先同特征单人样本，不让同框角色挤占候选',async t=>{
  const traits=['drill_hair','gradient_hair','green_eyes','perf_solo_marker']
  const hero='perf_solo_hero_(work)'
  const wrong='perf_group_wrong_(work)'
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url)
    const name=u.searchParams.get('name')
    if(u.searchParams.get('s')==='tag') return new Response(`<tag name="${name}" type="${[hero,wrong].includes(name)?4:0}" count="200"/>`)
    const q=u.searchParams.get('tags')
    calls.push(q)
    const singles=Array.from({length:12},()=>({tags:hero+' solo '+traits.join(' ')}))
    const groups=Array.from({length:24},()=>({tags:wrong+' multiple_girls '+traits.join(' ')}))
    return new Response(JSON.stringify(q===hero?[...singles,...groups.slice(0,18)]:q.includes(' solo')?singles:groups))
  })
  const out=await searchCharacter({tags:traits,mode:'character'})
  assert.match(out,/单人优先/)
  assert.match(out,/首选候选：`perf_solo_hero_\(work\)`/)
  assert.match(out,/样本 12 张角色图/)
  assert.match(out,/优先采用单人作品/)
  assert.doesNotMatch(out,/perf_group_wrong/)
  assert.equal(calls.length,3)
})
