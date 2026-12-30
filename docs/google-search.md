# Google Lens 网页辅助（默认推荐免 Key）与可选 Google/Gemini API

## 不需要 API Key：Lens 辅助路线

在能够正常使用 Google Lens 的浏览器中开 https://www.google.com/ ，点以图搜图图标上传用户明确授权的图片。按照实际返回的“完全匹配”与“视觉相似”分组，优先选择原作者或官方公开发布页；不采集 Google 会话 ID、Cookie 或私有内部接口，不对 Google 搜索页自动抓取。

本地免 Key 实测（2026-12-31）：使用《蔚蓝档案》动画官方公开角色正面立绘，保存为 `sample.png` 后通过网页文件选择上传。无需登录，即返回空崎日奈（Hina Sorasaki）的角色名及松竹官网同尺寸 1500×2000 PNG 对应条目。此为单例已知答案，不代表所有二创图的准确率。Gemini 网页图片上传要求登录，按用户选择不再测试。

新 DSH 工具 `search_character_lens` 无参数返回正常网页操作指引；已有公开来源页时传 `sourceUrl`、`matchType`（exact / partial / similar / unknown）、候选 `candidate` 与 `features`/`tags`，可独立核对角色；输出明确标注来源由调用者记录，并非工具抓取。CLI `node bin/search-character-lens.mjs` 同样返回指引，浏览器完成后使用 `--source <公开作品页> --match exact --candidate <角色标签> --features <可见特征>`。这不是自动后台 Google Lens API，不需要 Key，不读取图片或浏览器私有数据。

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

本次实现使用合成测试夹具，不使用真实 Key 或真实图片。Google Lens 网页和 Cloud Vision Web Detection 不同，不能保证匹配速度、覆盖率与 Gemini 网页产品相同。
