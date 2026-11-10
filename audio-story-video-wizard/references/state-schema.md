# PROJECT_STATE.json 结构规范

`PROJECT_STATE.json` 是流程位置的唯一事实源。它不存密钥,也不替代真实产物。

## 顶层结构

```json
{
  "schema_version": 1,
  "project_id": "uuid",
  "title": "项目标题",
  "project_root": "/绝对/路径",
  "host": {
    "name": "dsh",
    "capabilities": {
      "local_files": true, "shell": true, "network_api": true, "vision": true,
      "tts_cli": true, "assembly": true, "web_search": false,
      "browser_cdp": true, "ocr_text": true, "asr": false
    }
  },
  "current_stage": "START",
  "stage_status": "进行中",
  "pending_request": "等待用户提供的最小输入",
  "next_stage": "BRIEF",
  "decisions": { "brief": "已确认的选题与范围", "voice": "已确认的音色" },
  "artifacts": { "BRIEF.md": "已确认", "SCRIPT.md": "已做待验" },
  "stage_history": [
    { "stage": "BRIEF", "status": "已确认", "at": "ISO时间", "note": "备注" }
  ],
  "created_at": "ISO时间",
  "updated_at": "ISO时间"
}
```

## 字段规则

- `schema_version` 必须为 1。
- `current_stage` 必须是 11 阶段之一;`stage_status` 必须是六种状态之一。
  `START BRIEF BENCHMARKS WRITING_PACK SCRIPT VOICE VISUAL SUBTITLE PREVIEW FINAL_RENDER FEEDBACK`
- `host.name` 是任意非空字符串(如 `dsh`、`zcode`、`codex`、`claude-code`、`chat-only`),由实际宿主自报;`host.capabilities` 的值必须全为布尔。
- 能力基线字段:`local_files`、`shell`、`network_api`、`vision`、`tts_cli`(本集配音引擎)、`assembly`(ffmpeg/HyperFrames)、`web_search`、`browser_cdp`(登录态浏览器只读抓取)、`ocr_text`、`asr`。`init` 时全部为 `false`,START 阶段逐项实测后经状态脚本写回。
- `project_root` 必须是绝对路径,且与状态文件所在目录一致(校验脚本会检查)。
- `decisions` 记录已确认决策。**本范式关键字段是 `duration_s` 与 `wpm`**——中文字数预算 = `duration_s ÷ 60 × wpm`,改任一项都要重算字数与节拍数。
- `artifacts` 记录产物相对路径或状态;`stage_history` 是数组,按时间追加，各阶段只认最后一次状态。
- 每次写回前更新 `updated_at`。

## 维护纪律

1. 创建或修改状态前,先跑 `node cli/glm.mjs status`(或 `python3 scripts/project_state.py validate PROJECT_STATE.json`)。
2. **只推进已过门控的阶段。** 四道进入门控由脚本强制：SCRIPT 需要 BRIEF、VOICE 需要 SCRIPT、PREVIEW 需要 VISUAL、FINAL_RENDER 需要 PREVIEW；另外两道为付费与发布授权，共 6 道硬门控。`ep050+` 的 SCRIPT 确认绑定 `SCRIPT.md`、`BRIEF.md` 与 `review/QUOTE_CHECK.md`；`ep049` 及更早按各自已确认口径回看。这是同一人工门的产物校验，不是新增人工阶段。
3. 返工使用 `advance --to <受影响阶段> --status 需要返工`，目标及下游的历史确认失效，保留已有产物供对照。
4. 绝不在状态文件里写明文密钥、cookie、兑换码或登录地址。
5. `--closing-status` 记录调用前的当前阶段。同阶段确认后 `stage_status` 也显示已确认；写回使用原子替换。
