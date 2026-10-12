/**
 * 平台数据口径表 —— `glm feedback` 的判据来源。
 *
 * 病因(2026-10-08):复盘模板原先把「转发/点赞」写死成"本赛道核心指标"。那是小红书口径
 * (小红书权重 = 藏/赞比 + 破圈比);抖音 2026 权重里**转发排最后一位**,按它优化是在调一个
 * 不涨推荐位的动作。根因是 episode 没有「发布平台」字段,口径无法随平台切。
 *
 * ⚠️ 权重排序来自调研(见 `douyin-autopublish/抖音起量调研.md` 第三节),抖音官方从未公布
 *    精确权重 —— 当启发式用。达标线只填有实测/调研依据的项,`null` = 无判据,不编数。
 */

/** 分母口径:率(/播放) 与 结构比(/点赞) 不可混在一张表里比大小。 */

export const PLATFORMS = {
  douyin: {
    label: '抖音',
    core: 'collect_rate',
    // 考核周期 7 天(不是 24h);期内持续产生收藏/复访/二次分享会触发二次、三次补流
    review_window_days: 7,
    review_note:
      '考核周期 **7 天**(不是 24h):期内持续产生收藏/复访/二次分享会触发二、三次补流 —— '
      + '别发完一天没爆就判死刑,也别指望单条救号。',
    cold_start_plays: 500,
    // 按 2026 权重从高到低排:深度互动 > 浅层点赞 > 转发
    rates: [
      {
        key: 'collect_rate', label: '收藏率', source: 'computed', num: 'collect', den: 'play',
        pass: 2.0, better: 'high',
        note: '待办 §4:0.80% → 2% 以上算有效。结尾一句价值提示(「先收藏,碎片时间照着读」)实测能拉高。',
      },
      {
        key: 'revisit_rate', label: '复访率', source: 'direct', pass: null, better: 'high',
        where: '后台 → 内容数据 → 单条「复访/回看」',
      },
      {
        key: 'fan_interact_rate', label: '铁粉互动率', source: 'direct', pass: null, better: 'high',
        where: '后台 → 粉丝数据 → 铁粉互动',
      },
      {
        key: 'completion_5s', label: '5 秒完播率', source: 'direct', pass: null, better: 'high',
        where: '后台 → 内容数据 → 留存曲线 5s 节点',
      },
      {
        key: 'completion', label: '完播率', source: 'direct', pass: 20, better: 'high',
        note: '20% 是 50 秒档合格线;**10% 算及格**(待办 §4)。另:看「有效完播」,刻意缩短凑完播率反而进不了高阶池。',
      },
      { key: 'comment_rate', label: '评论率', source: 'computed', num: 'comment', den: 'play', pass: 0.5, better: 'high' },
      { key: 'like_rate', label: '点赞率', source: 'computed', num: 'digg', den: 'play', pass: 3.0, better: 'high' },
      { key: 'share_rate', label: '转发率', source: 'computed', num: 'share', den: 'play', pass: 0.3, better: 'high', note: '权重最后一位 —— 达标是加分,不达标别优先修。' },
      { key: 'follow_rate', label: '吸粉率', source: 'computed', num: 'follow', den: 'play', pass: 1.0, better: 'high' },
    ],
    // 不在权重表里、但有硬判据的辅助项
    aux: [
      {
        key: 'bounce_2s', label: '2 秒跳出率', source: 'direct', pass: 50, better: 'low',
        note: '待办 §4:降到 50% 以下才算钩子有效,40% 以下算好钩子。',
      },
    ],
    structure: [
      { key: 'share_digg', label: '转发/点赞', num: 'share', den: 'digg', benchmark: 0.384 },
      { key: 'collect_digg', label: '收藏/点赞', num: 'collect', den: 'digg', benchmark: 0.25 },
      { key: 'comment_digg', label: '评论/点赞', num: 'comment', den: 'digg', benchmark: 0.025 },
    ],
    structure_note:
      '以上三个是**对标内容的互动结构**,分母是点赞,不是播放。用途是写作规则(落点要不要写成'
      + '「可以转给某个人」),**不是算法权重**。转/赞 0.384 实测自抖音对标号「拓读ToDo」'
      + '(references/benchmark-playbook.md),抖音算法对转发的权重排在最后 —— 两件回事,别混用。',
  },

  xiaohongshu: {
    label: '小红书',
    core: 'collect_digg',
    review_window_days: 1,
    review_note: '考核以 **24 小时**为主:当天不达标基本定局,不必等长尾。',
    cold_start_plays: 200,
    rates: [
      { key: 'collect_rate', label: '收藏率', source: 'computed', num: 'collect', den: 'play', pass: null, better: 'high' },
      { key: 'like_rate', label: '点赞率', source: 'computed', num: 'digg', den: 'play', pass: null, better: 'high' },
      { key: 'comment_rate', label: '评论率', source: 'computed', num: 'comment', den: 'play', pass: null, better: 'high' },
    ],
    aux: [],
    // 小红书的权重形态本身就是「藏/赞比 + 破圈比」,所以结构表在这里是主判据
    structure: [
      { key: 'collect_digg', label: '收藏/点赞(藏赞比)', num: 'collect', den: 'digg', benchmark: 0.25, pass: 0.25, better: 'high', core: true },
      { key: 'share_digg', label: '转发/点赞(破圈比)', num: 'share', den: 'digg', benchmark: 0.384, pass: 0.384, better: 'high', core: true },
    ],
    structure_note:
      '⚠️ 对标值 0.384 / 0.25 是从**抖音**对标号「拓读ToDo」实测来的(benchmark-playbook.md),'
      + '直接当小红书基线未经验证 —— 要用小红书的号重测一批再固化。',
  },
};

export const PLATFORM_IDS = Object.keys(PLATFORMS);

export function platformProfile(id) {
  const key = String(id || 'douyin').trim().toLowerCase();
  const profile = PLATFORMS[key];
  if (!profile) {
    throw new Error(
      `未知的发布平台:${id}\n`
      + `  支持的:${PLATFORM_IDS.join(' / ')}\n`
      + '  改这里:episode.yaml → publish.platform'
    );
  }
  return { key, ...profile };
}

const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const div = (a, b) => (a === null || !b ? null : Number((a / b).toFixed(4)));

/** 取一个指标的当前值:率类返回百分数,结构比返回比值。 */
function valueOf(entry, m, kind) {
  if (!m) return null;
  if (kind === 'structure') return div(num(m[entry.num]), num(m[entry.den]));
  if (entry.source === 'direct') return num(m[entry.key]);
  const ratio = div(num(m[entry.num]), num(m[entry.den]));
  return ratio === null ? null : Number((ratio * 100).toFixed(2));
}

/**
 * 判定:达标 / 未达标(带差距) / 缺数。
 * `better: 'low'` 的项(跳出率)方向相反。
 */
function judge(entry, value) {
  if (value === null) return { mark: '⬜', text: entry.where ? `缺数 —— ${entry.where}` : '缺数' };
  if (entry.pass === null || entry.pass === undefined) {
    return { mark: '➖', text: '无判据(先攒样本再定线)' };
  }
  const ok = entry.better === 'low' ? value <= entry.pass : value >= entry.pass;
  if (ok) return { mark: '✅', text: `达标(线 ${entry.pass})` };
  if (entry.better === 'low') {
    return { mark: '❌', text: `超线 ${(value - entry.pass).toFixed(1)} 个点(线 ≤${entry.pass})` };
  }
  if (value === 0) return { mark: '❌', text: `一次没产生(线 ${entry.pass})` };
  return { mark: '❌', text: `差 ${(entry.pass / value).toFixed(1)} 倍(线 ${entry.pass})` };
}

/** 复盘用:把平台数据算成两张可渲染的表 + 一句结论。 */
export function assess(metrics, profile) {
  const coldStart = !!metrics && num(metrics.play) !== null && num(metrics.play) < profile.cold_start_plays;
  const byKey = {};
  const rows = (list, kind) => list.map((entry) => {
    const value = valueOf(entry, metrics, kind);
    const verdict = judge(entry, value);
    const stale = coldStart && verdict.mark === '❌';
    const row = {
      ...entry,
      kind,
      value,
      mark: stale ? '⚠️' : verdict.mark,
      verdict: stale ? `样本不足(播放 <${profile.cold_start_plays}),先不下结论` : verdict.text,
      fail: verdict.mark === '❌' && !coldStart,
    };
    byKey[entry.key] = row;
    return row;
  });
  const rates = rows(profile.rates, 'rate');
  const aux = rows(profile.aux || [], 'rate');
  const structure = rows(profile.structure || [], 'structure');
  const core = byKey[profile.core] || null;
  return {
    core,
    rates,
    aux,
    structure,
    failing: rates.filter((r) => r.fail),
    failingAux: aux.filter((r) => r.fail),
    // 小红书把结构表当主判据,所以结构表也可能未达标
    failingStructure: structure.filter((r) => r.fail),
    coldStart,
  };
}
