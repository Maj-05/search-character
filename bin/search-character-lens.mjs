#!/usr/bin/env node
import { searchCharacterLens } from '../src/lens-assist.js'
const help='用法：search-character-lens --image <图片路径|URL> [--goal character|source]  # 自动用本地无头浏览器实搜 Google Lens\n或：search-character-lens [--goal character|source --status pending|observed|no_match|unavailable --name <角色> --work <作品> --reference <角色资料页> --source <公开作品页> --match exact|partial|similar|unknown --candidate <tag> --features <文本> --tags <逗号标签>]\n无 --image 时输出免 Key 网页搜图指引，不自动上传。'
const args=process.argv.slice(2);let opts={},invalid=false
if(args.includes('--help')){console.log(help);process.exit(0)}
for(let i=0;i<args.length;i++){
  let arg=args[i]
  if(arg==='--image') opts.image=args[++i]
  else if(arg==='--goal') opts.goal=args[++i]
  else if(arg==='--status') opts.browserStatus=args[++i]
  else if(arg==='--name') opts.characterName=args[++i]
  else if(arg==='--work') opts.work=args[++i]
  else if(arg==='--reference') opts.referenceUrl=args[++i]
  else if(arg==='--source') opts.sourceUrl=args[++i]
  else if(arg==='--match') opts.matchType=args[++i]
  else if(arg==='--candidate') opts.candidate=args[++i]
  else if(arg==='--features') opts.features=args[++i]
  else if(arg==='--tags') opts.tags=(args[++i]||'').split(',').map(x=>x.trim()).filter(Boolean)
  else if(arg==='--verify') opts.verify=true
  else if(arg==='--no-verify') opts.verify=false
  else invalid=true
}
if(invalid){console.error(help);process.exit(2)}
console.log(await searchCharacterLens(opts))
