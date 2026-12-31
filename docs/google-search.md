# Google Lens 网页辅助（默认推荐免 Key）与可选 Google/Gemini API

## 自动无头浏览器实搜（小蓝 DSH 适配）

DSH 工具 `search_character_lens` 传 `image` 时，会由服务器本地启动无头 Edge/Chrome，打开 Google 首页的 Lens 上传入口，像正常网页一样上传图片并读取实际结果页。它**不依赖桌面解锁或 CUA**，也**不需要 Key**；默认 `goal: "character"` 返回 Lens 的 AI 概览、外观匹配条目和来源提醒，`goal: "source"` 会点开“完全匹配”页读结果。不传 `image` 时仍返回下面的手动网页辅助流程。

- 浏览器路径自动探测 Edge/Chrome；可用 `SEARCH_CHARACTER_BROWSER` 或 `LENS_BROWSER_PATH` 指定。网络代理沿用 `HTTPS_PROXY` / `HTTP_PROXY`。
- 只访问公开的 Google 首页与 Lens 结果页，不调用私有接口、不读账号密码、不导出 Cookie；每次调用使用临时浏览器配置并在结束后清理。浏览器保留自身沙箱，不传 `--no-sandbox`。
- `goal: "source"` 会把结果里的 Google `/goto` 跳转解析成真实公开来源 URL 并附在标题下一行；部分 Google 跳转页要求浏览器执行 JS，解析不到真实 URL 的条目会保留标题并明确注明（不伪造链接）。没有完全匹配时回退展示外观匹配链接，并标明它们不是原图来源。
- 实际 CLI 实测（2026-12-31，小蓝服务器，无头 Edge 159）：对白紫发红发卡表情包返回 Lens 的 AI 概览与外观匹配列表；对一张 pixiv 插画返回 AI 概览及 Danbooru / Virtual YouTuber Wiki 等“akugaki koa”候选条目；`goal=source` 对后者返回“找不到完全匹配的结果”。耗时约十几到二十几秒。AI 概览可能只描述画面或猜错，必须结合条目标题与来源核对；结果不等于已确认角色或原作者。
- 自动路线要求本机有 Chrome/Edge、能访问 Google，且 Google 未返回人机验证页；遇到验证会明确失败，不绕过。图片支持 JPEG/PNG/WebP 等 `loadImage` 支持的格式。

## 不需要 API Key：Lens 辅助路线

在能够正常使用 Google Lens 的浏览器中开 https://www.google.com/ ，点以图搜图图标上传用户明确授权的图片。按照实际返回的“完全匹配”与“视觉相似”分组，只认角色时优先看 AI 概览、视觉相似及官方角色资料；查原图时才优先选择原作者或官方公开发布页；不采集 Google 会话 ID、Cookie 或私有内部接口，不对 Google 搜索页自动抓取。

本地免 Key 实测（2026-12-31）：使用《蔚蓝档案》动画官方公开角色正面立绘，保存为 `sample.png` 后通过网页文件选择上传。无需登录，即返回空崎日奈（Hina Sorasaki）的角色名及松竹官网同尺寸 1500×2000 PNG 对应条目。扩展测试：对同一公开角色的普通头像及圣诞装二创，分别裁出角色图像、移除截图所有答案文本，Lens 两次识别为《赛马娘》机伶金花（Curren Bouquetd'or），并找到公开角色资料。圣诞图未确认原作者，不能视作找到了原图。这是少量案例，不代表所有二创图的准确率。Gemini 网页图片上传要求登录，现有 Lens 路线无需登录。

### 手动网页辅助流程（未传 image 时）

更新本 Host bundle，确保只注册一次，再重启 DSH。工具 `search_character_lens` 默认 `goal: "character"`：不要求原图链接，不需要 Key，也不需要每次再做 Safebooru 网络核验。

1. 当用户发图问“这个角色是谁”，调用 `search_character_lens({"goal":"character"})` 获取明确流程。
2. 如果宿主已具备**可正常访问网页、文件上传**的浏览器能力，用正常 Google 首页 Lens 图标上传本轮用户指定的图；复杂截图仅裁出目标角色。不要上传聊天界面、文本答案、其他无关个人信息。图片不写进仓库。
3. 阅读真实网页返回的 AI 概览、视觉相似和角色名链接，打开一个官方或可信角色资料核对外观。确认后再次调用 `search_character_lens`，按如下结构填本次实际观察（示例仅展示字段）：

```json
{
  "goal": "character",
  "browserStatus": "observed",
  "characterName": "机伶金花（Curren Bouquetd'or）",
  "work": "赛马娘 Pretty Derby",
  "features": "马耳、棕色双辫、白色挑染",
  "referenceUrl": "https://gametora.com/umamusume/characters/curren-bouquetdor"
}
```

4. 如果用户只需要角色身份，可直接给简洁中文名称、作品、关键证据与公开参考链接，无需等待原图，也无需反复调用标签库。证据相互矛盾时才传 `candidate`（标准标签）和 `verify: true` 做独立核对。若用户需要原图，设置 `goal: "source"`，补真实 `sourceUrl`、`matchType`；区分相似图、完全匹配及真正原作者。
5. 如果小蓝所在宿主没有正常浏览器、网页拒绝访问或需要登录/验证，提交 `browserStatus: "unavailable"`，明确未完成而不是猜测已搜到；真正检索但无可靠线索用 `no_match`。按需要退回已有 `search_character`。

本工具的手动分支**不是自动后台 Google Lens API**，不调用未公开接口、不抓取搜索页、不部署浏览器控制通道、也不读账号密码。具备浏览器的调用者才可接续上述真实搜索；不能在仅安装此包后宣称自动搜图可用。自动实搜分支由上面的本地无头浏览器执行，已在小蓝服务器用 CLI 实测，DSH 工具注册在宿主加载后再确认。

### 命令行

```bash
node bin/search-character-lens.mjs --image ./sample.png --goal character
node bin/search-character-lens.mjs --image ./sample.png --goal source
node bin/search-character-lens.mjs --goal character
node bin/search-character-lens.mjs --goal character --status observed \
  --name "机伶金花" --work "赛马娘" \
  --reference "https://gametora.com/umamusume/characters/curren-bouquetdor"
```

前两条传 `--image` 会启动本地无头浏览器实搜 Lens；后两条不传图片，只输出辅助指引或整理调用者的实际浏览器观察，不发网络请求，不代表 CLI 已自行搜图。旧的 `--source`、`--match`、`--candidate`、`--features` 与 `--no-verify` 仍兼容；新字符识别模式用 `--verify` 显式开启额外标签核验。

## 可选正式 API（需要 Key）

这是 Search Character 的独立可选入口，不修改默认 `search_character`，不自动向新增服务上传普通 QQ 群图，不启用网页抓取或非官方 Lens 接口。只有明确选择要发送给哪个 Google 服务的图片，且已配置对应 Key 时才执行。两种官方 API 可能计费，启用前请查看各自计费与数据处理条款。

| 路线 | 环境变量 | 用途 |
| --- | --- | --- |
| Google Cloud Vision WEB_DETECTION | `GOOGLE_VISION_API_KEY` | 完全/局部匹配、相似图及带匹配图的页面；不等于确认原创发布者 |
| Gemini GenerateContent (image input) | `GEMINI_API_KEY`, 可选 `GEMINI_MODEL`（默认 `gemini-helium`） | 读取图片并提供角色候选/特征，作为猜测；可用 Safebooru 独立核对 |

Google Vision 需要在项目启用 API、按平台要求配置账单和受限 Key；Gemini Key 在 Google AI Studio 管理。不要把 Key 写入 Git、聊天或 CLI 参数；服务器部署应使用 Secret 或环境变量。支持 JPEG/PNG/WebP，≤6 MiB；不支持文件的替代格式时明确提示。两种 API 并行，不发第二次请求绕开限流，默认约20秒网络预算；未配置服务跳过。Gemini 不启用 Google Search Grounding（该工具有独立检索计费及展示要求），网页反查由 Vision 完成。

## CLI
```bash
node bin/search-character-google.mjs --image ./sample.png --provider vision
node bin/search-character-google.mjs --image ./sample.png --provider gemini
node bin/search-character-google.mjs --image ./sample.png --provider both
node bin/search-character-google.mjs --image ./sample.png --provider both --no-verify
```

DSH 工具 `search_character_google` 同样要求明确 `image` 与 `provider`（vision / gemini / both）；`verify` 默认 true。只供用户已明确允许外传该图的检索任务使用，不自动对群消息调用。

## 官方参考
- [Google Vision Web Detection](https://cloud.google.com/vision/docs/detecting-web)
- [Vision REST 请求说明](https://cloud.google.com/vision/docs/request)
- [Gemini 图像理解](https://ai.google.dev/gemini-api/docs/image-understanding)
- [Gemini 模型列表](https://ai.google.dev/gemini-api/docs/models)

接口实现的自动化测试使用合成夹具，不使用真实 Key 或上传真实图片；上述 Lens 浏览器案例是独立手动实测。Google Lens 网页和 Cloud Vision Web Detection 不同，不能保证匹配速度、覆盖率与 Gemini 网页产品相同。
