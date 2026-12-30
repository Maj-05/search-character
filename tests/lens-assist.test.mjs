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
