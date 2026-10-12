# HyperFrames 合成实测坑(音频故事视频)

2026-09-30 用 HyperFrames 0.8.96 做第 01 集(29 秒竖屏金句短条,7 场景子合成 + 逐句揭示 + 片尾卡)
时实测踩到的四个真问题。共同教训:**`lint` / `check` 通过不等于渲染正确**——静态检查只验证
"结构写对了",不验证"浏览器里真的这样跑"。

## 坑 1(最深):`local()` 静默失败,`lint` 不报警

```css
/* ❌ 能过 lint,渲染时静默 fallback */
@font-face { font-family: "Songti SC"; src: local("Songti SC"); }
```

**症状** 快照报告 `Fonts: 0 loaded, 2 failed` / `Fonts FAILED: Songti SC`,文字悄悄换成了别的字体。
本机 macOS 中文 fallback 恰好也是宋体,肉眼几乎看不出来——换台机器或换成非中文默认字体就露馅。

**根因** CSS Fonts 规范规定:`local()` 的实参只与字体的 **full name(全称)** 和 **PostScript 名**
比对,**不比对族名**。实测值:

| 键 | Songti SC 常规体 | Hiragino Sans GB W3 |
|---|---|---|
| 族名 family(nameID 1) | `Songti SC` | `Hiragino Sans GB W3` |
| 全称 full(nameID 4) | `Songti SC Regular` | `Hiragino Sans GB W3` |
| PostScript 名(nameID 6) | `STSongti-SC-Regular` | `HiraginoSansGB-W3` |

所以 `local("Songti SC")` 什么都不匹配。注意 PowerPoint/字体册里看到的往往就是族名,直接抄过来必踩。

**为什么 lint 抓不到** `font_family_without_font_face` 这条规则只检查"用到的字体族有没有对应的
`@font-face` 声明";声明里的名字写错了它不管,渲染期加载失败它也不知道。它给的修法提示
(`src: local('Exact Font Name')`)反而容易让人照抄族名,把坑埋得更深。

**正确写法** 写成回退链,至少一项命中全称或 PostScript 名(链上第一项命中即生效):

```css
@font-face { font-family: "Songti SC"; font-weight: 400;
  src: local("STSongti-SC-Regular"), local("Songti SC Regular"); }
@font-face { font-family: "Songti SC"; font-weight: 700;
  src: local("STSongti-SC-Bold"), local("Songti SC Bold"); }
@font-face { font-family: "Hiragino Sans GB"; font-weight: 400;
  src: local("HiraginoSansGB-W3"), local("Hiragino Sans GB W3"); }
```

**自查(补 lint 的盲区)**

```bash
python3 scripts/check_font_face_local.py <项目目录>     # 0=可解析 1=有解析不到且无兜底
```

脚本按规范键(全称 + PostScript 名)校验每个 `@font-face` 的 `local()`,命中不了就报 error,
并直接从本机字体库反查给出该族的正确名字。**渲染后必须再核一遍**:看快照/`check` 输出里的
`Fonts: N loaded` 一行,`failed` 不为 0 就是没修好。

## 坑 2:`tl.set(..., 0)` 在帧 0 不生效,淡入形同虚设

```js
tl.set(el, { autoAlpha: 0 }, 0);   // ❌ 零时长设置在帧 0 不生效
tl.to(el, { autoAlpha: 1, duration: .6 }, 0);
```

元素默认 `opacity: 1`,`set` 没生效则 `to {autoAlpha: 1}` 是从 1 到 1,淡入消失(看起来"文字直接
硬切上来")。lint 给的 warning 指向的就是这个真 bug,别当噪音忽略。

**修法** 初始隐藏态交给 CSS,JS 只负责动画:

```css
.reveal { opacity: 0; }
```

```js
tl.to(el, { autoAlpha: 1, duration: .6 }, start);   // 起点由 CSS 决定,稳定
```

## 坑 3:同一元素两次 `fromTo` 没有稳定基线

lint 报 `gsap_repeated_fromto_without_baseline`:对同一元素连续两次 `fromTo`,第二次的起点取决于
第一次结束时的实际计算值,确定性渲染会漂移。修法:一个元素只留一次 `fromTo`;进出场需要不同起点
就用两个元素,或把起点写死在各自的 `fromTo`(`zoomIn` 从 `1.0`,`zoomOut` 从 `1.09`)。

## 坑 4:渲染管线会重做音频归一,预混响度不会原样保留

实测:预混母带 **-16.1 LUFS** → 出片测得 **-13.1 LUFS**(真峰值 -1.5 dBFS 保留)。
渲染管线自己做了响度归一,**不要**把预混时的响度数字写进交付说明或验收结论。

**对策** 响度以**成片实测**为准(`ffmpeg -i out.mp4 -af ebur128 -f null -` 或 loudnorm 的分析输出),
预混阶段只保证不失真、不爆音;若平台有硬性响度要求,在成片后校验并按需二次处理。

## 其他值得记的检查习惯

- **检查顺序**:`lint`(秒级,快速反馈)→ `check --snapshots`(内含 lint + 运行时 + 排版 + 对比度)→
  **抽帧人眼核验**。三级都过才算过。
- **快照要覆盖每一类镜头**:第 01 集快照只拍了正片,漏了片尾卡,差点漏掉坑 1 的字体失败报告
  (片尾卡是纯文字,最能暴露字体问题)。每加一类新版式,补一次定向快照。
- **`nested_structure_needs_subcomposition` 通常不是 bug**:连续音轨 + 多个场景切点就该做成
  子合成(1 个 orchestrator + N 个 `compositions/sc*.html`)。linter 是在提示结构模式,不是在报错。
- **渲染耗时与工程质量无关**:官方 kinetic 模板首次 `check` 要几分钟(编译开销),自建瘦工程
  同一台机器 23.6 秒渲染完 29 秒成片。别用耗时判断工程好坏。
