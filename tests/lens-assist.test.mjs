import test from 'node:test'
import assert from 'node:assert/strict'
import {searchCharacterLens} from '../src/lens-assist.js'
test('免 Key 辅助不声称已搜索也不请求网络',async t=>{
  let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++; throw Error('unexpected')})
  const result=await searchCharacterLens()
  assert.match(result,/尚未联网搜索或上传/)
  assert.match(result,/https:\/\/www.google.com\//)
  assert.equal(calls,0)
})
test('拒绝Google内部重定向和会话URL',async()=>{
  for(const u of ['https://www.google.com/search?gsessionid=test','https://lens.google.com/foo','https://www.google.com/goto?a=2','javascript:alert(1)','https://user:secret@example.com/']) {
    assert.match(await searchCharacterLens({sourceUrl:u,verify:false}),/来源 URL 无效/)
  }
})
test('相似结果不当成原图，来源标注为调用者记录而未核实',async t=>{
  t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected')})
  const out=await searchCharacterLens({sourceUrl:'https://example.org/art/42',matchType:'similar',verify:false})
  assert.match(out,/视觉相似并不代表同一张原图/)
  assert.match(out,/由调用者记录，尚未由本工具核实/)
})

test('传入真实来源候选与可见特征后调用现有核对；不请求来源网页本身', async t=>{
  let calls=0
  t.mock.method(globalThis,'fetch',async (url)=>{
    calls++
    const u=new URL(url)
    assert.equal(u.hostname,'safebooru.org')
    if(u.searchParams.get('s')==='tag'){
      const tag=u.searchParams.get('name')
      return new Response('<tags><tag name="'+tag+'" type="'+(tag==='lens_demo_(fixture)'?4:0)+'" count="100"/></tags>')
    }
    if(u.searchParams.get('tags')==='lens_demo_(fixture)')return new Response(JSON.stringify(Array.from({length:20},()=>({tags:'lens_demo_(fixture) black_hair red_eyes cat_ears'}))))
    return new Response('[]')
  })
  const out=await searchCharacterLens({sourceUrl:'https://example.org/art/42',matchType:'exact',candidate:'lens_demo_(fixture)',features:'黑发、红眼、猫耳'})
  assert.ok(calls>0)
  assert.match(out,/候选核对/)
  assert.match(out,/lens_demo_\(fixture\)/)
})

test('只认角色时无需原图链接或额外网络请求',async t=>{
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('unexpected')})
  const out=await searchCharacterLens({browserStatus:'observed',characterName:'机伶金花',work:'赛马娘',features:'马耳、棕发、白色挑染',referenceUrl:'https://example.org/character'})
  assert.match(out,/机伶金花/)
  assert.match(out,/赛马娘/)
  assert.match(out,/未确认；不能据此声称找到原图/)
  assert.match(out,/公开角色参考（并非原图片出处）/)
  assert.equal(calls,0)
})
test('未执行网页时不会把猜测角色当作检索结果',async()=>{
  const out=await searchCharacterLens({characterName:'某候选',referenceUrl:'https://example.org/character'})
  assert.match(out,/尚未联网搜索或上传/)
  assert.doesNotMatch(out,/Lens 角色候选/)
})
test('浏览器无法完成时保守降级，区分无匹配与未检索',async()=>{
  assert.match(await searchCharacterLens({browserStatus:'unavailable'}),/未完成 Lens 检索/)
  assert.match(await searchCharacterLens({browserStatus:'no_match'}),/未得到可靠角色/)
  assert.match(await searchCharacterLens({browserStatus:'observed'}),/未提供角色名或来源证据/)
})
test('角色参考页也拒绝会话链接',async()=>{
  assert.match(await searchCharacterLens({browserStatus:'observed',characterName:'测试',referenceUrl:'https://www.google.com/search?gsessionid=demo'}),/来源 URL 无效/)
})
test('无原图但明确要求时仍可以独立核对角色标签',async t=>{
  let requests=0
  t.mock.method(globalThis,'fetch',async (url)=>{
    requests++
    const u=new URL(url)
    assert.equal(u.hostname,'safebooru.org')
    if(u.searchParams.get('s')==='tag'){
      const tag=u.searchParams.get('name')
      return new Response('<tags><tag name="'+tag+'" type="'+(tag==='lens_verify_only_(fixture)'?4:0)+'" count="100"/></tags>')
    }
    if(u.searchParams.get('tags')==='lens_verify_only_(fixture)')return new Response(JSON.stringify(Array.from({length:20},()=>({tags:'lens_verify_only_(fixture) blonde_hair blue_eyes rabbit_ears'}))))
    return new Response('[]')
  })
  const out=await searchCharacterLens({browserStatus:'observed',characterName:'测试角色',candidate:'lens_verify_only_(fixture)',features:'金发、蓝眼、兔耳',verify:true})
  assert.match(out,/候选核对/)
  assert.ok(requests>0)
})
