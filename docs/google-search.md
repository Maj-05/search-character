# Google 可选图像检索 / Gemini 识图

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
