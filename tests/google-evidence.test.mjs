import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVisionWeb, parseGeminiImage, searchCharacterGoogle } from '../src/google-evidence.js'

const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
function env(t, patch) {
  const keys=['GOOGLE_VISION_API_KEY','GEMINI_API_KEY','GEMINI_MODEL']
  const old=keys.map(k=>[k,process.env[k]])
  for(const k of keys) { if(patch[k] === undefined) delete process.env[k]; else process.env[k]=patch[k] }
  t.after(()=>{ for(const [k,v] of old) { if(v===undefined) delete process.env[k]; else process.env[k]=v } })
}
const visionFixture = {responses:[{webDetection:{
  fullMatchingImages:[{url:'https://example.org/exact.png'}],
  partialMatchingImages:[{url:'https://example.org/crop.png'}],
  visuallySimilarImages:[{url:'https://example.org/similar.png'}],
  pagesWithMatchingImages:[{url:'https://example.org/works/12',pageTitle:'<b>Artwork</b>',fullMatchingImages:[{url:'https://example.org/exact.png'}]},{url:'javascript:alert(1)'}],
  bestGuessLabels:[{label:'sample'}]
}}]}
const geminiFixture = { candidates: [{finishReason:'STOP',content:{parts:[{text: JSON.stringify({ features:['紫发','猫耳','蓝眼'], tags:['purple_hair','cat_ears','blue_eyes','<ignore>'], candidates:[{name:'示例角色',work:'示例',tag:'demo_(fixture)',reason:'外形相似'}], uncertainty:'仍需核对' })}]}}] }

test('图源证据严格区分完全匹配、局部、相似和网页，并过滤无效链接',()=>{
  const v=parseVisionWeb(visionFixture)
  assert.equal(v.ok,true)
  assert.equal(v.pages.length,1)
  assert.equal(v.pages[0].match,'完全匹配图片所在网页')
  assert.equal(v.pages[0].title,'Artwork')
  assert.deepEqual(v.full,['https://example.org/exact.png'])
  assert.deepEqual(v.partial,['https://example.org/crop.png'])
  assert.deepEqual(v.similar,['https://example.org/similar.png'])
  assert.equal(parseVisionWeb({responses:[{error:{code:7}}]}).ok,false)
})

test('Gemini结构化候选非身份确认；拒绝非JSON与无效标签，不采信自造链接',()=>{
  const g=parseGeminiImage(geminiFixture)
  assert.equal(g.ok,true)
  assert.equal(g.candidates[0].tag,'demo_(fixture)')
  assert.equal(g.tags.includes('<ignore>'),false)
  assert.equal(parseGeminiImage({candidates:[{content:{parts:[{text:'随意给一个答案'}]}}]}).ok,false)
})

test('未配置Key不读图、不外传、不请求',async t=>{
  env(t,{})
  t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected request')})
  const result=await searchCharacterGoogle({image:'https://example.org/private.png',provider:'both'})
  assert.match(result,/未配置 GOOGLE_VISION_API_KEY/)
  assert.match(result,/未配置 GEMINI_API_KEY/)
})

test('两个 Google 官方 API 并行，Key只在header、保留清晰证据类别',async t=>{
  env(t,{GOOGLE_VISION_API_KEY:'vision-mock',GEMINI_API_KEY:'gemini-mock',GEMINI_MODEL:'gemini-helium'})
  let active=0,peak=0,calls=0
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++; active++; peak=Math.max(peak,active)
    const u=new URL(url), body=JSON.parse(options.body)
    assert.equal(u.search,'')
    assert.equal(options.redirect,'error')
    if(u.hostname==='vision.googleapis.com'){
      assert.equal(options.headers['x-goog-api-key'],'vision-mock')
      assert.equal(body.requests[0].features[0].type,'WEB_DETECTION')
      assert.equal(body.requests[0].image.content,image.split(',')[1])
    }else{
      assert.equal(u.hostname,'generativelanguage.googleapis.com')
      assert.equal(u.pathname,'/v1beta/models/gemini-helium:generateContent')
      assert.equal(options.headers['x-goog-api-key'],'gemini-mock')
      assert.equal(body.contents[0].parts[1].inline_data.mime_type,'image/png')
    }
    await new Promise(resolve=>setTimeout(resolve,10))
    active--
    return new Response(JSON.stringify(u.hostname==='vision.googleapis.com'?visionFixture:geminiFixture))
  })
  const result=await searchCharacterGoogle({image,provider:'both',verify:false})
  assert.equal(calls,2);assert.equal(peak,2)
  assert.match(result,/完全匹配图/)
  assert.match(result,/视觉相似图（不是同一原图）/)
  assert.match(result,/Gemini 识图｜模型候选，未经独立核实/)
  assert.doesNotMatch(result,/vision-mock|gemini-mock/)
})

test('Gemini提供特征，原有标签库独立核对；Google 429 不重试且保留其他结果',async t=>{
  env(t,{GOOGLE_VISION_API_KEY:'vision-mock',GEMINI_API_KEY:'gemini-mock'})
  let sawVision=0,sawGemini=0,sawSafe=0
  t.mock.method(globalThis,'fetch',async(url)=>{
    const u=new URL(url)
    if(u.hostname==='vision.googleapis.com'){sawVision++;return new Response('',{status:429})}
    if(u.hostname==='generativelanguage.googleapis.com'){sawGemini++;return new Response(JSON.stringify(geminiFixture))}
    assert.equal(u.hostname,'safebooru.org');sawSafe++
    if(u.searchParams.get('s')==='tag'){
      const tag=u.searchParams.get('name')
      return new Response('<tags><tag name="'+tag+'" type="'+(tag==='demo_(fixture)'?4:0)+'" count="100"/></tags>')
    }
    if(u.searchParams.get('tags')==='demo_(fixture)') return new Response(JSON.stringify(Array.from({length:20},()=>({tags:'demo_(fixture) purple_hair cat_ears blue_eyes'}))))
    return new Response('[]')
  })
  const result=await searchCharacterGoogle({image,provider:'both'})
  assert.equal(sawVision,1);assert.equal(sawGemini,1);assert.ok(sawSafe>0)
  assert.match(result,/Google Web Detection.*HTTP 429/)
  assert.match(result,/候选核对/)
  assert.match(result,/demo_\(fixture\)/)
})


test('DSH 三个工具分别注册，Google 入口要求明确图片和服务',async()=>{
  const {apply}=await import('../index.js')
  const defs=[]
  apply({tools:{register:def=>defs.push(def)},effect:f=>f()})
  assert.deepEqual(defs.map(d=>d.name),['search_character','search_character_google','search_character_lens'])
  assert.deepEqual(defs[1].parameters.required,['image','provider'])
  assert.equal(defs[0].parameters.properties.provider,undefined)
})

test('DSH Lens 工具入口可直接返回角色候选，不需要原图或网络',async t=>{
  const {apply}=await import('../index.js')
  const defs=[]
  apply({tools:{register:def=>defs.push(def)},effect:f=>f()})
  const lens=defs.find(d=>d.name==='search_character_lens')
  for(const p of ['goal','browserStatus','characterName','work','referenceUrl']) assert.ok(lens.parameters.properties[p])
  t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network')})
  assert.match(await lens.execute({goal:'character'}),/尚未联网搜索或上传/)
  assert.match(await lens.execute({browserStatus:'observed',characterName:'测试角色',work:'测试作品',referenceUrl:'https://example.org/demo'}),/原图出处：未确认/)
})
