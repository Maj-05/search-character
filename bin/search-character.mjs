#!/usr/bin/env node
import { searchCharacter } from '../src/character-search.js'

const HELP = `search-character — 二次元角色识别 / 通用搜图

用法：
  search-character --image <图片> [--features "中文固定特征"] [--tags tag1,tag2]
  search-character --features "白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环" --candidate hina_(blue_archive)

选项：
  -i, --image <路径|URL|data URL>  要查的图（本地路径、http/https、data URL）
  -f, --features <文本>            固定特征，中文描述或英文 tag 均可
  -t, --tags <tag1,tag2>          显式 Booru 标签（可重复，逗号分隔）
  --uncertain-tags <tag1,tag2>    不确定的标签，仅提示，不参与过滤或评分
  -c, --candidate <名字|tag>      候选角色名或标准角色标签，单独做逐项核对
  -n, --numres <1-10>             SauceNAO 返回条数，默认 5
  --mode <auto|source|character|deep>  自动、仅图源、仅认角色、深度
  --stats                         输出耗时、实际请求和缓存命中次数
  -h, --help                      显示本帮助

示例：
  node bin/search-character.mjs --image ./pic.jpg --features "银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾"
  node bin/search-character.mjs --image ./pic.jpg --features "白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环"
  node bin/search-character.mjs --features "白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环" --candidate hina_(blue_archive)

只访问 SauceNAO 与 Safebooru 的站内接口；图片会匿名上传到 SauceNAO。`

function fail(message) {
  console.error(message)
  console.error('\n运行 search-character --help 查看用法。')
  process.exit(2)
}

function parseArgs(argv) {
  const options = { image: '', features: '', tags: [], uncertainTags: [], candidate: '', numres: 5, mode: 'auto', help: false, stats: false }
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) fail(`选项 ${arg} 缺少参数`)
      return argv[++i]
    }
    if (arg === '-h' || arg === '--help') options.help = true
    else if (arg === '--stats') options.stats = true
    else if (arg === '-i' || arg === '--image') options.image = next()
    else if (arg === '-f' || arg === '--features') options.features = next()
    else if (arg === '-c' || arg === '--candidate') options.candidate = next()
    else if (arg === '-n' || arg === '--numres') options.numres = Number(next())
    else if (arg === '--mode') options.mode = next()
    else if (arg === '--uncertain-tags') options.uncertainTags.push(...next().split(/[,，]/).map(t => t.trim()).filter(Boolean))
    else if (arg === '-t' || arg === '--tags') {
      const value = next()
      options.tags.push(...value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))
    } else if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    } else if (arg.startsWith('-')) {
      fail(`未知选项：${arg}`)
    } else {
      positionals.push(arg)
    }
  }
  if (!options.help) {
    // Friendly positional form: search-character <image> [features...]
    if (!options.image && positionals.length) options.image = positionals.shift()
    if (!options.features && positionals.length) options.features = positionals.join(' ')
  }
  if (options.numres !== undefined) {
    if (!Number.isFinite(options.numres) || options.numres < 1 || options.numres > 10) fail('--numres 需要在 1 到 10 之间')
  }
  if (!['auto', 'source', 'character', 'deep'].includes(options.mode)) fail('--mode 无效')
  return options
}

const options = parseArgs(process.argv.slice(2))
if (options.help) {
  console.log(HELP)
  process.exit(0)
}
if (!options.image && !options.features && options.tags.length === 0 && !options.candidate) {
  console.log(HELP)
  process.exit(2)
}

try {
  const result = await searchCharacter({
    image: options.image,
    features: options.features,
    tags: options.tags,
    uncertainTags: options.uncertainTags,
    candidate: options.candidate,
    numres: options.numres,
    mode: options.mode,
    stats: options.stats,
  })
  console.log(result)
} catch (error) {
  console.error(`search-character 运行失败：${error?.message || error}`)
  process.exit(1)
}
