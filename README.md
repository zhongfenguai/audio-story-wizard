# 音频故事工作区

本工作区包含音频优先的视频制作 CLI、分集文件、素材池和发布辅助工具。

| 位置 | 用途 |
|---|---|
| audio-story-video-wizard/ | 核心 Skill、CLI、参数默认、素材与测试 |
| episodes/ | 每集配置、文稿、音频、字幕与交付文件 |
| douyin-autopublish/ | 抖音上传填表与单独点击发布 |
| channels-autopublish/ | 视频号上传填表与单独发表 |
| 小红书同步发布器.html | 分集文案、视频路径与人工上传辅助 |
| PROJECT_REVIEW.md | 项目体验、发现与改进结果 |

制作入口见 [向导 README](audio-story-video-wizard/README.md)，宿主使用规则见 [SKILL.md](audio-story-video-wizard/SKILL.md)。

抖音与视频号的调用链、扫码与后台运行、批量发布入口见 [发布流程](autopublish/README.md)。

## 环境与验证

制作 CLI 本身不需要 npm 依赖。发布工具需要 puppeteer-core；依赖版本固定为本工作区已使用的版本。完整工作区要求 Node.js 22.12 或更新版本，另需 Python 3 和 ffmpeg。

```bash
npm ci --ignore-scripts
npm test
npm run test:media
```

发布工具的浏览器路径通过 CHROME_BIN 指定，账号配置留在本机。puppeteer-core 不附带浏览器；复用已安装且能运行的 Chrome。没有执行真实平台上传或发表的测试，不能从本地回归推断这些页面自动化一直可用。

## 新集入口

```bash
GLM_ENTRY="$(pwd)/audio-story-video-wizard/cli/glm.mjs"
node "$GLM_ENTRY" init <本集目录> --title "<标题>" --host <宿主>
cd <本集目录>
node "$GLM_ENTRY" doctor
node "$GLM_ENTRY" status
```

按生产手册完成文稿、素材与人工确认后继续 run。不要复制旧状态，也不要把机器通过当作人工定稿。

## 小红书页面

```bash
npm run catalog
```

发布目录从分集文稿、配置和真实母片生成，然后直接打开根目录的 HTML。新增分集、修改发布信息或出母片后重新生成目录。预览标记待验收，粘贴单独稿件不会沿用旧视频路径。

本工作区使用 Git 管理源码、分集配置和文稿。账号凭据、浏览器登录态、运行日志、生成音频、成片和素材池视频保留在本机，不随仓库同步；在其他机器使用时需另行准备这些文件。

新集素材运行 `glm visual`：优先从本地素材池（`pool`）按需准备，或从夸克补充，背景保持账号观感，不跟书目或文稿题材绑定；操作与本机配置见 [素材流程](audio-story-video-wizard/references/quark-material-spec.md)。
