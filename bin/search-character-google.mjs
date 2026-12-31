#!/usr/bin/env node
import { searchCharacterGoogle } from '../src/google-evidence.js'
const help = '用法：search-character-google --image <path|url|data> [--provider vision|gemini|both] [--no-verify]\n仅在你允许将图片发送给所选 Google 服务时使用；可能产生 API 费用。'
const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) { console.log(help); process.exit(0) }
let opts = { provider: 'both', verify: true }, invalid = false
for(let i = 0; i < args.length; i++) {
  if(args[i] === '--image') opts.image = args[++i]
  else if(args[i] === '--provider') opts.provider = args[++i]
  else if(args[i] === '--no-verify') opts.verify = false
  else invalid = true
}
if(invalid || !opts.image || !['vision','gemini','both'].includes(opts.provider)) { console.error(help); process.exit(2) }
try { console.log(await searchCharacterGoogle(opts)) }
catch { console.error('Google 检索失败'); process.exit(1) }
