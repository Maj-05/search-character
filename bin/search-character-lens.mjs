#!/usr/bin/env node
import { searchCharacterLens } from '../src/lens-assist.js'
const help='用法：search-character-lens [--source <公开作品页> --match exact|partial|similar|unknown --candidate <tag> --features <文本> --tags <逗号标签>]\n无参数输出免 Key 网页搜图指引，不自动上传。'
const args=process.argv.slice(2);let opts={},invalid=false
if(args.includes('--help')){console.log(help);process.exit(0)}
for(let i=0;i<args.length;i++){
  let arg=args[i]
  if(arg==='--source') opts.sourceUrl=args[++i]
  else if(arg==='--match') opts.matchType=args[++i]
  else if(arg==='--candidate') opts.candidate=args[++i]
  else if(arg==='--features') opts.features=args[++i]
  else if(arg==='--tags') opts.tags=(args[++i]||'').split(',').map(x=>x.trim()).filter(Boolean)
  else if(arg==='--no-verify') opts.verify=false
  else invalid=true
}
if(invalid){console.error(help);process.exit(2)}
console.log(await searchCharacterLens(opts))
