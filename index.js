/**
 * DSH host bundle entry for search_character.
 *
 * The same module can also be used directly:
 *   import { searchCharacter } from 'search-character'
 */
import { searchCharacter } from './src/character-search.js'
import { searchCharacterGoogle } from './src/google-evidence.js'
import { searchCharacterLens } from './src/lens-assist.js'

export { searchCharacter, searchCharacterGoogle, searchCharacterLens }

export const name = 'search-character'
export const inject = ['tools']

const textOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

const str = (description) => ({ type: 'string', description })
const num = (description) => ({ type: 'number', description })

export function apply(ctx) {
  const def = {
    name: 'search_character',
    description: '二次元角色识别/通用搜图（SauceNAO 图搜 + Safebooru 标签库），用于「这是谁」、换装图或 AI 图认角色。传 image 会跑 SauceNAO 通用反查；同时按 features（固定特征，如「银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾」）映射 Booru 标签反查角色候选，并逐项核对候选作品里角/翼/尾/发色/瞳色的覆盖率。只看发色瞳色对不上硬特征不算；覆盖率低时不要拍板，没有可靠命中就如实说。搜本/同人志仍用 reverse_image_search，动漫截图用 search_anime。',
    parameters: {
      type: 'object',
      properties: {
        image: str('要查的图：本地图片路径、http/https 链接或 data URL；不传则只做标签反查'),
        features: str('从图里看到的固定特征（中文描述或英文标签），如「银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾、圣诞帽」。优先写抗换装的角/翼/尾/耳/异色瞳/挑染/固定配饰，忽略背景；模糊瞳色或犹豫的特征单独用 uncertainTags，勿作为确定标签；圣诞帽、丝带等换装项可写但只作参考'),
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '显式 Safebooru/Danbooru 标签数组（如 ["dragon_horns","white_hair","blue_eyes"]）；与 features 合并',
        },
        uncertainTags: { type: 'array', items: { type: 'string' }, description: '不确定标签（如模糊的瞳色），仅备注，不参与查询、覆盖率或冲突；与固定标签重复时以不确定为准' },
        candidate: str('已想到的候选角色名或标准标签（如 "hina_(blue_archive)" / "空崎日奈"）；传入后会单独拉该角色的作品逐项核对特征'),
        stats: { type: 'boolean', description: '可选，输出真实请求次数、缓存命中和耗时' },
        numres: num('SauceNAO 返回条数，默认 5'),
        mode: { type: 'string', enum: ['auto', 'source', 'character', 'deep'], description: 'auto 默认；source 只找原图来源；character 只做角色标签核对；deep 深度核对。找图源不等于认出角色。' },
      },
      required: [],
      additionalProperties: false,
    },
    output: textOutput,
    execute: async (args) => searchCharacter(args),
  }
  ctx.effect(() => ctx.tools.register(def), 'search-character')
  ctx.effect(() => ctx.tools.register({
    name: 'search_character_google',
    description: '用户明确允许将图片发给 Google 时调用。Google Vision 搜索原图来源线索，Gemini 阅读图片提名角色，Safebooru 核对标签。需要对应环境变量，可能计费；不要自动对所有群图片调用。',
    parameters: { type: 'object', required: ['image','provider'], additionalProperties: false, properties: {
      image: str('用户指定、允许外传检索的图片或附件路径'),
      provider: { type: 'string', enum: ['vision','gemini','both'], description: 'vision 仅Google图像匹配；gemini 仅角色识别；both 并行' },
      verify: { type: 'boolean', description: 'Gemini给出标签后进行Safebooru核对，默认true' },
    } },
    output: textOutput,
    execute: async (args) => searchCharacterGoogle(args),
  }), 'search-character-google')
  ctx.effect(() => ctx.tools.register({
    name: 'search_character_lens',
    description: '优先用于用户要求认二次元角色、截图或换装图。传 image 会直接用服务器本地的无头 Chrome/Edge 打开 Google Lens 上传并返回真实结果（无需 Key、无需解锁桌面）；只需认角色时默认 goal=character，看 AI 概览和外观匹配；要找原图传 goal=source 查完全匹配。不传 image 时只返回网页辅助操作流程。若自动检索失败会明确说明，不会假报成功。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      image: str('要查的图片：本地图片路径（聊天附件规范化副本）、http/https 链接或 data URL；传了就会自动用无头浏览器实搜 Google Lens'),
      goal: {type:'string',enum:['character','source'],description:'默认 character，只认角色；source 才要求找原图'},
      browserStatus: {type:'string',enum:['pending','observed','no_match','unavailable'],description:'实际网页搜索状态；默认 pending，不能在未搜时标 observed'},
      characterName: str('Lens 实际观察到的角色名称，支持中文或其他语言'),
      work: str('实际观察到的所属作品'),
      referenceUrl: str('公开官方或可信角色资料链接，不能当作原图'),
      sourceUrl: str('仅确认图源线索时填写真实公开页面；不要传 Google 搜索、中转或内部会话 URL'),
      matchType: { type: 'string', enum: ['exact','partial','similar','unknown'] },
      candidate: str('物料、原图或搜索提供的角色候选标签'),
      features: str('实际看见的特征'), tags: {type:'array',items:{type:'string'}},
      verify: {type:'boolean',description:'额外标签核对；认角色模式默认 false，原图/旧调用方式仍默认保留旧核对行为'},
    } }, output: textOutput, execute: async (args) => searchCharacterLens(args),
  }), 'search-character-lens')
}
