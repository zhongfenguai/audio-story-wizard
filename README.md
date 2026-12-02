# audio-story-wizard

音频优先的竖屏书评 / 金句视频生产工具：选书与选句 → 配音 → 素材 → 字幕 → 预览 → 成片检查 → 多平台发布辅助。

这是个人生产工作流的**代码版**。分集文稿、成片、音频、书封、素材池、竞品抓包与音色样本不随仓库分发——它们涉及第三方版权、肖像/声音权利或本地账号数据，不适合公开。

## 包含什么

| 目录 | 用途 |
|---|---|
| `audio-story-video-wizard/` | 核心 Skill 与 Node CLI：分集状态机、配音、素材、字幕、合成、检查、封面 |
| `douyin-autopublish/` | 抖音上传填表与发布辅助（浏览器自动化） |
| `channels-autopublish/` | 视频号上传填表与发表辅助 |
| `autopublish/` | 两个平台共用的发布调用链与账号隔离 |
| `小红书同步发布器.html` | 分集文案、视频路径与人工上传辅助页 |

制作入口见 [向导 README](audio-story-video-wizard/README.md)，宿主使用规则见 [SKILL.md](audio-story-video-wizard/SKILL.md)。

## 环境

- **Node.js 22.12+**（CLI 使用内置模块）
- **Python 3**（建议 3.10+；基础测试在 3.9 下也可运行）
- **ffmpeg**（`GLM_FFMPEG` 指定路径、PATH，或 Python imageio-ffmpeg）
- **Chrome**（发布工具通过 `puppeteer-core` 复用本机浏览器；用 `CHROME_BIN` 指定路径）
- 配音引擎按需：VoiceStudio 本地服务或 edge-tts

```bash
npm ci --ignore-scripts
npm test
```

`npm test` 会跑 Node 测试和 Python 单元测试。没有本地素材时，依赖素材的用例会自动跳过。

## 新集入口

```bash
GLM_ENTRY="$(pwd)/audio-story-video-wizard/cli/glm.mjs"
node "$GLM_ENTRY" init <本集目录> --title "<标题>" --host <宿主>
cd <本集目录>
node "$GLM_ENTRY" doctor
node "$GLM_ENTRY" status
```

按生产手册完成文稿、素材与人工确认后继续 `run`。不要复制旧状态，也不要把机器检查通过当作人工定稿。

## 素材与占位资产

公开仓库只提供代码、模板和占位素材，以下内容需要自备：

| 位置 | 说明 |
|---|---|
| `episodes/` | 每集配置、文稿、音频、字幕与交付文件，不随仓库分发 |
| `audio-story-video-wizard/assets/bookplates/` | 12 张纯色占位书封；正式生产请替换为你有权使用的封面 |
| `audio-story-video-wizard/assets/sfx/` | 仅含静音占位 `camera-click-1434.mp3`；其余音效按 `LICENSE.md` 自备 |
| `audio-story-video-wizard/assets/bgm/` | 只有曲库清单，音频本体需自备 |
| `audio-story-video-wizard/assets/pool/` | 只有 pack 登记模板，图片/视频本体需自备 |
| `audio-story-video-wizard/assets/brand/opening.json` | 品牌开场配置；指向的江南视频需自备 |
| `audio-story-video-wizard/assets/fonts/` | 按 [字体 README](audio-story-video-wizard/assets/fonts/README.md) 下载霞鹜文楷 |

素材入库前先确认授权；不要提交未经授权的书封、影视片段、音乐或他人照片。

## 发布工具

抖音、视频号与小红书的脚本都是**浏览器自动化辅助**，没有执行真实平台上传的回归测试。平台页面改版后脚本可能失效；请只操作自己拥有的账号，并遵守各平台条款。

账号配置、登录态、cookie 与浏览器 profile 留在本机，不随仓库同步（见 `.gitignore`）。仓库不包含任何账号凭据。

## 测试说明

- Node：`node --test audio-story-video-wizard/tests/*.mjs`
- Python：`python3 -m unittest discover -s audio-story-video-wizard/tests`
- 媒体冒烟：`npm run test:media`（需要 ffmpeg 与本地素材）

没有 BGM 音频、品牌开场视频或分集文稿时，相关用例会显式 `SKIP`，不会伪装成通过。

## 许可

MIT，见 [LICENSE](LICENSE)。

本项目基于 `image-story-video-wizard` 二次开发。
