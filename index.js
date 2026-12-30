/**
 * DSH host bundle entry for search_character.
 *
 * The same module can also be used directly:
 *   import { searchCharacter } from 'search-character'
 */
import { searchCharacter } from './src/character-search.js'

export { searchCharacter }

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
        features: str('从图里看到的固定特征（中文描述或英文标签），如「银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾、圣诞帽」。优先写抗换装的角/翼/尾/耳/异色瞳/挑染/固定配饰，忽略背景；圣诞帽、丝带等换装项可写但只作参考'),
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '显式 Safebooru/Danbooru 标签数组（如 ["dragon_horns","white_hair","blue_eyes"]）；与 features 合并',
        },
        fixedTags: {
          type: 'array', items: { type: 'string' },
          description: '只有确认这确实是角色的固定配饰或特征时使用（如 ["glasses"]）；加入特征并提升为硬特征，默认普通配饰不参与排除。',
        },
        candidate: str('已想到的候选角色名或标准标签（如 "hina_(blue_archive)" / "空崎日奈"）；传入后会单独拉该角色的作品逐项核对特征'),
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
}
