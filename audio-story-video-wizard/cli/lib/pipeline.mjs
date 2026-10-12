/**
 * 按当前状态执行生产步骤，在文稿、画面和预览的人工验收处停止。
 * 状态修改统一调用 project_state.py；付费生图不自动触发。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  cmdScript, cmdVoice, cmdVisual, cmdSubtitle, cmdAssemble, cmdCheck, cmdRender,
  CommandError,
} from './commands.mjs';
import { readState, stateCommand, statePath, loadEpisode, confirmedStages, stageTable } from './project.mjs';
import { MIN_CLIP_COUNT } from './assets.mjs';

/** 每个阶段对应的「工具」以及推进它的判据归谁。 */
const PLAN = [
  {
    stage: 'SCRIPT',
    label: '文案自检',
    hint: '字数·节拍·禁用项·CTA',
    impl: (root, args, log) => cmdScript(root, args, log),
    gate: 'human',
  },
  {
    stage: 'VOICE',
    label: '配音',
    hint: 'TTS + 分句时间戳',
    impl: (root, args, log) => cmdVoice(root, args, log),
    gate: 'machine',
  },
  {
    stage: 'VISUAL',
    label: '画面',
    hint: '提示词 + 素材清点',
    impl: (root, args, log) => cmdVisual(root, args, log),
    gate: 'human',
    humanJudgement: '画面调性(素材是否符合这本书的气质)',
  },
  {
    stage: 'SUBTITLE',
    label: '字幕',
    hint: '中英双语 ASS',
    impl: (root, args, log) => cmdSubtitle(root, args, log),
    gate: 'machine',
  },
  {
    stage: 'PREVIEW',
    label: '合成预览',
    hint: '成片预览 + 机检',
    impl: (root, args, log) => {
      const code = cmdAssemble(root, args, log);
      if (code !== 0) return code;
      return cmdCheck(root, args, log);
    },
    // 🔴 人类判据:成片好不好看、节奏对不对、垫底乐有没有感情 —— 全是听感与审美,机器判不了。
    gate: 'human',
  },
  {
    stage: 'FINAL_RENDER',
    label: '出母片',
    hint: '母片 + 抽帧 + 交付说明',
    impl: (root, args, log) => cmdRender(root, args, log),
    gate: 'human', // 出母片前必须有人验收过 PREVIEW(由 ENTRY_GATES 强制)
  },
];

/** 推进阶段。门控由 project_state.py 强制,退出码 3 = 被拦。 */
function advance(root, to, closingStatus, note) {
  const cmd = ['advance', statePath(root), '--to', to];
  if (closingStatus) cmd.push('--closing-status', closingStatus);
  if (note) cmd.push('--note', note);
  return stateCommand(cmd);
}

/**
 * 交回方向盘。格式照 SKILL.md 的交互合同:现在进行到 / 需要你 / 我的建议。
 * 禁止泛问("接下来想做什么?")—— 必须给出具体输入或决策。
 */
function askHuman(log, where, needs, advice, code = 4) {
  console.log('');
  log.warn(`停在「${where}」—— 这一步的判据在人类手里`);
  console.log(`  现在进行到: ${where}`);
  console.log(`  需要你:     ${needs}`);
  console.log(`  我的建议:   ${advice}`);
  return code;
}

function countFiles(dir, exts) {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((f) => exts.some((e) => f.toLowerCase().endsWith(e))).length;
}

/**
 * 画面素材清点 —— 与 glm status 同一口径(实拍 clips 是主线,静态图只兜底)。
 * 段数下限与 `glm check` 第 ⑤ 项同源(style-pack 第 3 层:开场吃 3 段 + 正文 ≥2 段 = 5),
 * 不再是 4 —— 4 段在 2026-10-08「每个素材全片只用一次」之后必然塌成 1 段正文(ep004 重跑实案)。
 */
function visualInventory(root) {
  const clips = countFiles(path.join(root, 'visual', 'clips'), ['.mp4', '.mov']);
  const ai = countFiles(path.join(root, 'visual', 'ai'), ['.jpg', '.jpeg', '.png', '.webp']);
  const covers = countFiles(path.join(root, 'assets', 'covers'), ['.jpg', '.jpeg', '.png', '.webp']);
  const episode = loadEpisode(root);
  const minCount = Number(episode?.visual?.min_clip_count ?? MIN_CLIP_COUNT);
  return { clips, ai, covers, minCount, ok: (clips >= minCount || ai > 0) && covers >= 2 };
}

function stepHeader(log, i, total, step) {
  console.log('');
  console.log(`\x1b[1m─── [${i}/${total}] ${step.stage} · ${step.label}\x1b[0m \x1b[2m(${step.hint})\x1b[0m`);
}

/**
 * glm run:从当前阶段一路跑到目标阶段,撞到人类判据就停下交代。
 *
 *   --to PREVIEW(默认)     停在成片预览,等你看片
 *   --to FINAL_RENDER       继续出母片(要求 PREVIEW 已由你确认)
 *   --dry-run               只打印计划与门控状态,不执行任何工具
 *   --gate visual           在 VISUAL 也停下(画面调性由你把关,不自动确认)
 */
export function cmdRun(root, args, log) {
  const dryRun = Boolean(args.flags['dry-run']);
  const target = String(args.flags.to || 'PREVIEW').toUpperCase() === 'RENDER'
    ? 'FINAL_RENDER'
    : String(args.flags.to || 'PREVIEW').toUpperCase();
  const stopAtVisual = Boolean(args.flags.gate === 'visual' || args.flags.gate === true);

  let state = readState(root);

  // 项目被搬过家 —— 开新集最常见的动作就是 `cp -r ep009 ep010`,而状态文件里写死了旧路径,
  // 之后每一次 advance 都会 "INVALID: project_root does not match"。与其让它报一句看不懂的错,
  // 不如直接说清发生了什么、怎么补。
  // 比较前必须 realpath:macOS 的 /tmp 是 /private/tmp 的软链,只用 path.resolve 会误报
  // (实测:把项目 cp 到 /tmp 下跑 run,直接被这里拦下,报的两条"不一致"路径其实是同一个目录)。
  const realOf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (state.project_root && realOf(state.project_root) !== realOf(root)) {
    return askHuman(log, '项目路径不一致',
      `PROJECT_STATE.json 里记的是 ${state.project_root},而当前项目是 ${root}`,
      '新集请跑 glm init <新目录> --title "<标题>" 重建状态(不要直接 cp 状态文件);'
      + '素材/书封可以继续 cp,只有 PROJECT_STATE.json 要重建');
  }

  const stages = stageTable().stages;
  const targetIdx = stages.indexOf(target);
  if (!PLAN.some((step) => step.stage === target)) throw new CommandError(`未知目标阶段:${target}(可选 SCRIPT/VOICE/VISUAL/SUBTITLE/PREVIEW/FINAL_RENDER)`);

  // ── 从哪一步开始?这是 agent 的「观察」,不是「记忆」──────────────
  // 只认两件事:状态机现在在哪个阶段 + 哪些阶段还没被确认。取两者更靠后的那个,
  // 于是绝不会把已经做完的阶段倒回去重跑(曾经的第一版就是这么把 PREVIEW 退回 SCRIPT 的)。
  const confirmed = confirmedStages(state);
  const currentIdx = stages.indexOf(state.current_stage);
  const firstUnconfirmed = PLAN.findIndex((s) => !confirmed.has(s.stage));
  const explicitFrom = args.flags.from ? stages.indexOf(String(args.flags.from).toUpperCase()) : -1;
  if (args.flags.from && !PLAN.some((step) => stages.indexOf(step.stage) === explicitFrom)) {
    throw new CommandError(`未知起点阶段:${args.flags.from}`);
  }
  const startIdx = Math.max(
    explicitFrom >= 0 ? explicitFrom : Math.max(currentIdx, firstUnconfirmed >= 0
      ? stages.indexOf(PLAN[firstUnconfirmed].stage) : targetIdx),
    stages.indexOf('SCRIPT'),
  );
  const todo = PLAN.filter((s) => {
    const i = stages.indexOf(s.stage);
    return i >= startIdx && i <= targetIdx;
  });

  const nextAdvice = confirmed.has('PREVIEW')
    ? 'PREVIEW 已确认 —— 直接出母片:glm run --to FINAL_RENDER'
    : (target === 'PREVIEW'
      ? '看片后跑:glm advance --to PREVIEW --closing-status 已确认 --note "<你的判断>",再跑 glm run --to FINAL_RENDER'
      : '查看当前阶段产物;需要重跑时指定 --from <阶段>');
  if (!todo.length || startIdx > targetIdx) {
    log.ok(`SCRIPT~${target} 这一段都已完成(当前 ${state.current_stage})`);
    console.log(`  ${nextAdvice}`);
    console.log(`  \x1b[2m要重跑:glm run --from <阶段> --force\x1b[0m`);
    return 0;
  }
  if (!args.flags.force && confirmed.has(target) && todo.length === 1) {
    log.ok(`${target} 已确认,不必重跑`);
    console.log(`  ${nextAdvice}`);
    console.log(`  \x1b[2m确实要重跑:glm run --from ${target} --force\x1b[0m`);
    return 0;
  }

  console.log(`\x1b[2m项目 ${state.title} · 当前 ${state.current_stage}(${state.stage_status}) · 目标 ${target}\x1b[0m`);
  if (dryRun) console.log('\x1b[33m(--dry-run:只打印计划,不执行)\x1b[0m');

  // ── 第 1 道门控:BRIEF(选题/时长/书目)── 方向错了后面全白干,必须在动笔前拦住
  if (!confirmedStages(state).has('BRIEF')) {
    return askHuman(log, 'BRIEF', '确认选题、时长、书目(三者没定就不能动笔)',
      '定好后跑:glm advance --to BRIEF --closing-status 已确认 --note "<依据>",再跑 glm run');
  }

  const inv = visualInventory(root);
  if (dryRun) {
    console.log('\n计划:');
    for (const [i, s] of todo.entries()) {
      console.log(`  ${i + 1}. ${s.stage.padEnd(13)} ${s.label.padEnd(6)} 判据=${s.gate === 'human' ? '人类' : '机器'}  ${s.hint}`);
    }
    console.log(`\n素材清点:实拍 ${inv.clips} 段(需 ≥${inv.minCount}) / AI 图 ${inv.ai} 张 / 书封 ${inv.covers} 张 ${inv.ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ 不够\x1b[0m'}`);
    console.log(`已确认阶段:${[...confirmedStages(state)].join(', ') || '—'}`);
    return 0;
  }

  // 执行参数跟随各步骤；流程选项留在循环层解释。
  const subArgs = { positional: [], flags: { ...args.flags } };
  for (const key of ['from', 'to', 'dry-run', 'gate', 'api']) delete subArgs.flags[key];
  for (const [i, step] of todo.entries()) {
    stepHeader(log, i + 1, todo.length, step);
    state = readState(root);

    // 进入该阶段(门控由状态机强制;已被拦住就直接交回人类,不自作聪明绕过去)
    if (state.current_stage !== step.stage) {
      const res = advance(root, step.stage, null, null);
      if (!res.ok) {
        if (res.status === 3) {
          const need = (res.stderr || '').match(/需要 (\w+) 处于/);
          return askHuman(log, `${step.stage} 门控`,
            `先确认 ${need ? need[1] : '前一阶段'}(机器门控拦截,退出码 3)`,
            `先进入 ${need ? need[1] : '<前一阶段>'},确认后在同一阶段执行 --closing-status 已确认`, 3);
        }
        throw new CommandError(`推进到 ${step.stage} 失败:${res.stderr || res.error}`);
      }
      console.log(`  \x1b[2m${res.stdout}\x1b[0m`);
    }

    // 画面素材只在这一步之前查 —— 放在循环外会抢在写稿前面拦人(写稿不需要素材)。
    if (step.stage === 'VISUAL' && !visualInventory(root).ok) {
      const v = visualInventory(root);
      return askHuman(log, 'VISUAL 前置',
        `补画面素材(实拍 clips ≥${v.minCount} 段或 AI 图 ≥1 张,书封 ≥2 张);当前 ${v.clips}/${v.ai}/${v.covers}`,
        `跑 glm pool --n ${v.minCount} 取素材,再准备包含本集书目的书封`);
    }

    // 跑工具。文案是新建骨架时,cmdScript 返回 0 但稿子还没写 → 必须停。
    const scriptFile = path.join(root, 'SCRIPT.md');
    const hadScript = fs.existsSync(scriptFile);
    let code;
    if (step.stage === 'VOICE' && !fs.readdirSync(path.join(root, 'audio')).some((file) => file.endsWith('.mp3'))) {
      log.warn('首次配音可能耗时较长;已完成的分组有缓存,中断后可重跑。');
    }
    try {
      code = step.impl(root, subArgs, log);
    } catch (err) {
      if (err instanceof CommandError && err.code === 4) {
        return askHuman(log, step.stage, err.message, '这一步要花钱/要授权,run 不替你做决定');
      }
      throw err;
    }
    if (code !== 0) {
      return askHuman(log, step.stage, `修掉上面 ${step.label} 的错误(自检未通过)`,
        '改完直接重跑 glm run —— 前面的步骤命中缓存会跳过', code);
    }
    if (step.stage === 'SCRIPT' && !hadScript) {
      return askHuman(log, 'SCRIPT', '把旁白填进 SCRIPT.md 的「## 旁白」(刚生成的是空骨架)',
        '填完跑 glm script 自检通过后,再跑 glm run');
    }

    const approved = confirmedStages(readState(root)).has(step.stage);
    if (step.stage === 'VISUAL' && (stopAtVisual || !approved)) {
      return askHuman(log, 'VISUAL', '确认画面调性(素材是否符合这本书的气质)',
        '确认后跑:glm advance --to VISUAL --closing-status 已确认,再跑 glm run');
    }

    // 🔴 人类判据的阶段绝不自动推进 —— 否则就是机器替人验收。
    // 坑(写第一版时踩的):advance 是「先记 closing-status,后查门控」,
    // 所以 advance --to FINAL_RENDER --closing-status 已确认 会先把 PREVIEW 记成已确认,
    // 门控随即放行 —— 看片验收这道门形同虚设。这里必须在推进之前就停。
    const next = todo[i + 1];
    if (step.gate === 'human' && !approved && next) {
      return askHuman(log, step.stage,
        step.stage === 'SCRIPT' ? '文案机检通过,请确认旁白定稿' : `${step.label}的验收(节奏 / 听感 / 垫底乐)`,
        `看片后跑:glm advance --to ${step.stage} --closing-status 已确认 --note "<你的判断>",`
        + `再跑 glm run --to ${next.stage}`);
    }
    if (!next) {
      // 跑到目标阶段了 —— 若该阶段判据在人类手里,不替他确认,交回方向盘
      if (step.gate === 'human' || step.stage === target) {
        const done = step.stage === 'FINAL_RENDER';
        console.log('');
        log.ok(done ? `${step.label}完成` : `${step.label}已就绪`);
        if (!done && step.gate === 'human' && !approved) {
          return askHuman(log, step.stage,
            step.stage === 'SCRIPT' ? '确认旁白定稿' : '验收当前阶段产物',
            `看片后跑:glm advance --to ${step.stage} --closing-status 已确认 --note "<你的判断>",`
            + '再跑 glm run 继续');
        }
        return 0;
      }
    }
    if (next) {
      const note = `run 自动推进:${step.label}的机器判据通过`;
      const res = advance(root, next.stage, '已确认', note);
      if (!res.ok) {
        if (res.status === 3) {
          const need = (res.stderr || '').match(/需要 (\w+) 处于/);
          return askHuman(log, `${next.stage} 门控`,
            `先确认 ${need ? need[1] : '前一阶段'}`,
            `先进入 ${need ? need[1] : '<前一阶段>'},确认后在同一阶段执行 --closing-status 已确认`, 3);
        }
        throw new CommandError(`推进到 ${next.stage} 失败:${res.stderr || res.error}`);
      }
      console.log(`  \x1b[2m${res.stdout}\x1b[0m`);
    }
  }
  return 0;
}
