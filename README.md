# search-character

**Anime Character Identification & Reverse Search Tool**

Combines SauceNAO source lookup, Safebooru tag-based candidate discovery, and reference-post attribute verification. Original artwork provenance and character identification are distinct results; neither is inferred from appearance tags alone. Lightweight Node.js 22+ CLI and DSH plugin, no runtime dependencies.

二次元角色识别 / 通用搜图工具：**SauceNAO 通用反查 + Safebooru 标签库特征反查 + 候选角色逐项特征核对**。

不是“以图搜本”接口。它解决的是“这个角色是谁”：当一张图是换装、局部改图或 AI 图，搜不到原图出处时，也能从抗换装的固定特征缩小候选，并告诉你每个候选到底对上了哪些特征、哪些对不上；证据不足时明确提示不要落名字。

零依赖，需要 Node.js 22+。仓库根目录同时是一个 DeepSeek Harness（DSH）Host bundle，工具名为 `search_character`。

## 检索模式与预算

- `--mode source` 仅查原图来源；`--mode character` 只用输入特征核对角色；`--mode deep` 深度核对；默认 `auto`。
- 全局网络预算默认 20 秒，深度 30 秒，单个远端请求有更短超时；预算耗尽时报告已找到的部分证据。不会因超时证明角色或原图不存在。
- 可设置 `SAUCENAO_API_KEY` 环境变量使用 SauceNAO JSON 接口，不配置继续 HTML 模式。图片仍会上传至 SauceNAO；不要提交敏感图片。限流/拒绝时不切换账号规避。
- 无明确角色核对参数时，高相似 Pixiv 作品链接可以提前返回；原图来源线索不等于已确认角色身份。
- 标签类型先分批查询，候选先取 30 张样本并有限并行；深度模式才为领先候选追加至 100 张。进程内有 TTL 和容量上限的哈希/标签/作品元数据缓存，不缓存上传图片字节。
- Safebooru 偶发 404（标签或作品接口）会短暂重试；403/429 则立即熔断，不重试、不换账号绕过。
- 尚未集成独立视觉向量库或视觉重排，仍然依赖调用方提取特征；准确率和真实网络延迟需要用标注图片实测，不用模拟结果冒充真实测速。

## 它怎么工作

1. **图搜**：把图片匿名上传到 SauceNAO 的通用检索页，读取返回 HTML 里的匹配度、标题、来源与链接。阈值：`<50%` 直接按误配忽略；`50–60%` 标“近似，需要核对”；`≥60%` 视为值得核对的图源线索；不能直接作为原图或角色置信度。
2. **特征读图**：把 `features` 里的中文固定特征映射为 Booru 英文标签（`dragon_horns`、`bat_wings`、`violet_eyes`……），`tags` 可以直接传标准标签。优先采用抗换装的角、翼、尾、耳、光环、异色瞳、挑染与固定配饰；圣诞帽、丝带、服装、场景只作为软特征保留，不参与排除。
3. **标签反查**：只向 Safebooru 的标签/作品接口发请求。按“全部固定特征 → 硬特征+发色瞳色 → 硬特征”逐级放宽；仍无结果时退到两条硬特征的宽松组合（如 `demon_horns + demon_wings`），不无限扩散到别的网站。
4. **候选核对**：从命中样本聚合角色标签，再拉候选角色的作品样本，逐项统计输入特征在该角色作品里的占比。`demon_horns` 这类标签会用 `horns` 等上位标签兜底，`purple_eyes` 兼容 `violet_eyes`；换装类软特征不纳入门槛。按加权覆盖率排序，给出“对不上”的硬特征/发色瞳色；也可以传 `candidate` 单独核对某个名字。
5. **判断**：覆盖率 `≥70%` 且具备足够样本、至少三项强特征、无硬特征冲突与候选分差才标“高置信候选”，`45–70%` 是待定候选，低于 `45%` 明确说证据不足、不要落名字。指定候选如果特征对不上，不会被保护性排在前面。

工具只访问 SauceNAO 与 Safebooru 的站内接口，不逛百科、社交站或搜索引擎。需要看官方立绘/百科做最后确认时，由上层调用者自行决定是否再查。

## 命令行

```bash
node bin/search-character.mjs \
  --image ./example.jpg \
  --features "银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾、圣诞帽"
```

按已知候选核对（不需要图片也可以）：

```bash
node bin/search-character.mjs \
  --features "白色长发、紫眼、黑色恶魔角、黑色恶魔翼、光环" \
  --candidate hina_(blue_archive)
```

只做标签特征反查：

```bash
node bin/search-character.mjs --features "银色长发、蓝眼、黑色恶魔角、白翼" --tags halo,long_hair
```

完整选项：

| 选项 | 说明 |
| --- | --- |
| `-i, --image <路径\|URL\|data URL>` | 要查的图；本地路径、`http(s)` 链接、`data:image/...` 均可 |
| `-f, --features <文本>` | 固定特征，中文描述或英文标签均可 |
| `-t, --tags <tag1,tag2>` | 显式 Booru 标签，可重复、逗号分隔 |
| `--fixed-tags <tag1,tag2>` | 已确认固定的特征，提升权重 |
| `-c, --candidate <名字\|tag>` | 候选角色名或标准角色标签，单独核对 |
| `-n, --numres <1-10>` | SauceNAO 返回条数，默认 5 |
| `--mode <auto\|source\|character\|deep>` | 搜索路线 |
| `-h, --help` | 帮助 |

也可以 `npm link` 后直接用 `search-character ...`。

## 输出怎么看

Hina 的标签核对输出示例（仅展示格式；样本和评分可能随标签库变化）：

```text
【二次元角色识别｜SauceNAO 图搜 + Safebooru 标签核对】
【图搜｜SauceNAO 通用反查】
最高匹配 40.9%（低于 50%，按误配忽略；无可靠图搜命中）
【特征标签】white_hair, violet_eyes, long_hair, demon_horns, demon_wings, halo, black_wings
【标签库反查】硬特征+发色瞳色（demon_horns + demon_wings + halo + white_hair + violet_eyes）命中 6 张样本
【候选核对｜按输入特征在该角色作品里的占比】
- 首选候选：`hina_(blue_archive)`（特征覆盖率 73%，样本 100 张角色图）
  逐项核对：demon_horns 87% · halo 69% · demon_wings 54% · violet_eyes 79% · white_hair 77% · long_hair 92% · black_wings 54%
【判断】首选 `hina_(blue_archive)` 的特征覆盖率 73%，可作为高置信候选；仍建议用官方立绘/百科确认
```

注意：

- 图搜没有可靠命中时，低分条目会明确标成“低分误配（只作参考，不能当出处）”，不会当成结果。
- 标签候选只说明“标签库中这些角色与特征相符”，不是身份证明；高覆盖率仍建议看官方立绘。覆盖率低或硬特征对不上时，工具会直接说不要拍板。
- 换装类特征（圣诞帽、蝴蝶结等）会列出但不扣分；如果角色特征里本来就包含固定配饰（如皇冠、眼罩、耳饰），建议用 `tags` 显式传标准标签。

## 通用特征与权重

| 权重 | 特征与标签 | 说明 |
| --- | --- | --- |
| 硬特征 3 | 猫耳、机械耳 `mechanical_ears`、狐尾 `fox_tail`、机械尾 `mechanical_tail`、第三眼 `third_eye`、条形码印记 `barcode`、光环、异色瞳 | 区分高辨识度固定外观；具体标签由站点查询校验，不保证每个标签都已收录。 |
| 主要特征 2 | 竖瞳 `slit_pupils`、特殊形状瞳孔 `symbol-shaped_pupils`、泪痣、眼罩、呆毛、挑染、渐变发 `gradient_hair`、多色发 `multicolored_hair`、螺旋卷发 `drill_hair`、发色瞳色 | 作为身份辅助证据；通用或不确定形状仍须参考原设。 |
| 细节 1.5 | 长短发、普通发型、未明确固定的小配饰 | 不等于角色身份。 |
| 软特征 0 | 圣诞帽、魔女帽 `witch_hat`、泳装、浴衣 `yukata`、女仆装、丝带、蝴蝶结、眼镜 `glasses` | 默认不用于候选排除；仅有软特征不会发起身份反查。 |

确定眼镜等确为角色固定设计时，使用 `--fixed-tags glasses`（或 DSH/库 `fixedTags: ["glasses"]`），该次检索会明确提高至权重 3。单纯写在 `--tags` 中不意味着它是不可更换的。实际标签不存在或查询失败时会如实提示，不伪造映射证据。

## 实测模板

以下命令需本地图片和联网环境；仓库自动测试使用合成响应，不上传真实样图：

```bash
node bin/search-character.mjs --image ./sample_artwork.png --features "银白长发、异色瞳、呆毛、猫耳、圣诞帽、蝴蝶结"
node bin/search-character.mjs --mode character --features "黑发、挑染、尖耳、光环" --tags "pointy_ears,halo,streaked_hair"
node bin/search-character.mjs --mode character --features "紫发、异色瞳、蝠翼" --candidate "target_character_tag"
node bin/search-character.mjs --mode character --features "紫发、眼镜、竖瞳" --fixed-tags glasses
```

## 特征写法

`features` 支持自然中文，也支持英文标签；多个特征用顿号、逗号或空格分隔即可。常用映射：

| 特征 | 映射标签示例 |
| --- | --- |
| 银白/白色长发、蓝眼、紫眼 | `white_hair` `long_hair` `blue_eyes` `violet_eyes` |
| 黑色龙角、黑色恶魔角 | `dragon_horns` / `demon_horns`（若同时出现，会去掉多余的 `black_horns`） |
| 龙翼、蝠翼、恶魔翼、黑翼 | `dragon_wings` `bat_wings` `demon_wings` `black_wings`（`wings` 上位标签在核对时兜底） |
| 龙尾、尾巴 | `dragon_tail` / `tail` |
| 兽耳、马耳、猫耳、尖耳 | `animal_ears` `horse_ears` `cat_ears` `pointy_ears` |
| 光环、异色瞳、挑染 | `halo` `heterochromia` `streaked_hair` |
| 圣诞帽、蝴蝶结、丝带、女仆装 | 软特征，仅参考，不参与排除 |

没把握的标签可以直接先用 `tags` 传标准英文标签；不存在的标签会被过滤并提示“标签库未收录”。显式标签和中文特征会合并。

## 作为 Node.js 库

```js
import { searchCharacter } from './src/character-search.js'

const text = await searchCharacter({
  image: './example.jpg',
  features: '银白长发、蓝眼、黑色龙角、蓝内侧蝠翼、长龙尾',
})
console.log(text)
```

`src/character-search.js` 还导出 `searchSauceNao()`、`parseSauceHtml()`、`extractFeatureTags()`、`buildTiers()`、`buildBroadTiers()`，便于接入别的机器人或做离线单测。

## 作为 DSH 插件

仓库根目录就是 Host bundle：

- 入口：`index.js`（注册 `search_character`）
- Patch：`cordis.patch.yml`
- Bundle 声明：`package.json` 的 `dsh.bundle.patch`

在 DSH profile 的 `package.json` 里把本包作为依赖（本地用 `link:`，或安装后的包名），加入 `dsh.profile.bundles`，重启 DSH 即可。如果你的环境里已经通过 `luce-legacy-tools` 注册了同名 `search_character`，二选一，避免重复注册。

## 已知限制

- **图搜通道**：SauceNAO JSON API 需自行配置账号的 API Key，匿名使用 HTML 检索页；接口变动或触发人机验证时会明确报告失败，不会假装搜到。
- **标签库**：当前网络下 Danbooru 主站会被 Cloudflare 拦截，因此实际查询使用标签体系兼容的 Safebooru；新角色、小众作品、AI 生成图可能没有收录或标签不全。标签库包含全年龄检索接口但库内有 NSFW 投稿，本工具只统计标签，不下载、不展示图片。
- **核对是统计性的**：覆盖率来自候选角色最多 100 张作品样本；同人换装、标签习惯、别名会让真实角色某项占比不是 100%。所以硬特征组合、对不上的项和判断提示要一起看。
- **SauceNAO 对 AI 改图/局部图经常没有可靠命中**：这时主要依赖特征标签反查和候选核对；两者都没有证据时会明确说查不到。

## 开发与测试

```bash
node --test
```

测试覆盖中文特征映射、软/硬特征归类、查询分层、宽松组合与 SauceNAO HTML 解析；不联网。

## 许可

MIT。SauceNAO 与 Safebooru 是各自所有者的服务，本项目与它们没有关联；使用时请遵守它们的服务条款与频率限制。
