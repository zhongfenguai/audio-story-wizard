#!/usr/bin/env python3
"""
render_bookplate.py — 生成对标级“大圆角深色透底胶囊 + 老式黑胶唱机慢速自转动效”顶栏书名卡（兼容 3D 微缩图书模式）。
全集通用：从 episode.yaml 读书名、作者。
产物：
1. 默认（老式黑胶慢速自转）：带透明通道的 6 秒无缝循环 QuickTime Animation (.mov) 与首帧 PNG。
2. 备选（3D微缩立体实体书）：带透明通道的高清静态 PNG。
2026-10-24 对标复测：胶囊为 ~33% 深色透底玻璃(无毛玻璃模糊)；文字白字黑描边(书名/作者均放大加粗)。
"""

import os
import sys
import glob
import math
import argparse
import subprocess
import yaml
from PIL import Image, ImageDraw, ImageFont, ImageFilter


def find_calligraphy_font():
    """按优先级查找浓郁书法行楷字体（行楷-简/华文行楷 > 霞鹜文楷 > 苹方）。"""
    candidates = glob.glob("/System/Library/AssetsV2/**/Xingkai.ttc", recursive=True)
    candidates.extend([
        "/System/Library/Fonts/STXingkai.ttf",
        "/Library/Fonts/Xingkai.ttc",
        "/System/Library/Fonts/Supplemental/Xingkai.ttc",
    ])
    for p in candidates:
        if os.path.exists(p):
            return p
    return find_cjk_font()


def find_cjk_font():
    """备选中文字体查找（霞鹜文楷 > 苹方 > 冬青黑 > 华文黑体 > 标宋）。"""
    repo_font = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "fonts", "LXGWWenKai-Medium.ttf"
    )
    candidates = []
    if os.path.exists(repo_font):
        candidates.append(repo_font)
    pf = glob.glob("/System/Library/AssetsV2/**/PingFang.ttc", recursive=True)
    if pf:
        candidates.append(pf[0])
    candidates.extend([
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
    ])
    for p in candidates:
        if os.path.exists(p):
            return p
    return None


def create_3d_book(cover_path, target_w=133, target_h=180, spine_w=20):
    """构建对标级 3D 微缩立体图书模型（带书脊暗部、折痕高光、底座柔和投影）。"""
    raw = Image.open(cover_path).convert("RGBA")
    front_w = target_w - spine_w
    front = raw.resize((front_w, target_h), Image.Resampling.LANCZOS)

    # 书脊：截取封面左侧 10% 纵向切片并暗化营造立体侧面深度
    spine_slice = raw.crop((0, 0, max(1, int(raw.width * 0.1)), raw.height))
    spine = spine_slice.resize((spine_w, target_h), Image.Resampling.LANCZOS)
    spine_dark = Image.new("RGBA", spine.size, (0, 0, 0, 65))
    spine.paste(spine_dark, (0, 0), spine_dark)

    book_canvas = Image.new("RGBA", (target_w + 30, target_h + 30), (0, 0, 0, 0))

    # 底部地面软阴影
    shadow = Image.new("RGBA", (target_w + 10, 24), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse([5, 4, target_w + 5, 20], fill=(0, 0, 0, 160))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=6))
    book_canvas.paste(shadow, (0, target_h + 2), shadow)

    # 拼贴书脊与封面
    book_canvas.paste(spine, (5, 5), spine)
    book_canvas.paste(front, (5 + spine_w, 5), front)

    # 书脊折痕白银高光线与微弱外轮廓
    d = ImageDraw.Draw(book_canvas)
    d.line([5 + spine_w, 5, 5 + spine_w, 5 + target_h], fill=(255, 255, 255, 120), width=1)
    d.rectangle([5, 5, 5 + target_w, 5 + target_h], outline=(255, 255, 255, 50), width=1)
    return book_canvas



def _perspective_coeffs(dst, src):
    """解 8 元线性方程组,求 PIL PERSPECTIVE 变换系数。"""
    import numpy as np
    matrix = []
    for (x, y), (X, Y) in zip(dst, src):
        matrix.append([x, y, 1, 0, 0, 0, -X * x, -X * y])
        matrix.append([0, 0, 0, x, y, 1, -Y * x, -Y * y])
    A = np.array(matrix, dtype=float)
    B = np.array([c for p in src for c in p], dtype=float)
    res = np.linalg.solve(A, B)
    return tuple(res)


def tilt_book(img, depth=0.10):
    """把正面书封压成侧视:左缘内收 + 顶边微斜,做出 3D 侧面感。"""
    w, h = img.size
    src = [(0, 0), (w, 0), (w, h), (0, h)]
    dst = [(w * depth, h * 0.045), (w, 0), (w, h), (w * depth * 0.45, h * 0.985)]
    return img.transform((w, h), Image.PERSPECTIVE, _perspective_coeffs(dst, src), Image.BICUBIC)

def create_vinyl_base(diameter=180):
    """预绘制黑胶唱片的静态底盘（同心圆细纹与复古纸标）。"""
    r = diameter / 2.0
    im = Image.new("RGBA", (diameter, diameter), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse([1, 1, diameter - 2, diameter - 2], fill=(16, 16, 18, 255), outline=(55, 55, 60, 230), width=1)
    for radius in range(int(r - 5), int(r * 0.42), -3):
        a = 26 + int(24 * math.sin(radius * 0.9))
        d.ellipse([r - radius, r - radius, r + radius, r + radius], outline=(150, 150, 150, a), width=1)

    label_r = int(r * 0.38)
    d.ellipse([r - label_r, r - label_r, r + label_r, r + label_r], fill=(185, 135, 75, 255), outline=(225, 185, 120, 255), width=1)
    d.ellipse([r - label_r + 4, r - label_r + 4, r + label_r - 4, r + label_r - 4], outline=(150, 105, 50, 200), width=1)
    hole_r = int(r * 0.08)
    d.ellipse([r - hole_r, r - hole_r, r + hole_r, r + hole_r], fill=(12, 12, 14, 255), outline=(0, 0, 0, 255), width=1)
    return im


def find_cover_image(episode_dir, book_name=""):
    """识别段/卡片用的书封图。

    2026-10-30 拆角色:`assets/book/` 放**立体书**(识别段+卡片用),
    `assets/covers/` 只放**平封面**(12 本快闪用,要求风格统一)。
    优先取 book/,没有才回退 covers/ 末张。
    """
    book_dir = os.path.join(episode_dir, "assets", "book")
    if os.path.isdir(book_dir):
        hits = []
        for ext in ("*.jpg", "*.jpeg", "*.png", "*.webp"):
            hits.extend(glob.glob(os.path.join(book_dir, ext)))
        if hits:
            hits = sorted(hits)
            if book_name:
                for c in hits:
                    if book_name in os.path.basename(c):
                        return c
            return hits[0]
    covers_dir = os.path.join(episode_dir, "assets", "covers")
    if not os.path.exists(covers_dir):
        return None
    candidates = []
    for ext in ("*.jpg", "*.jpeg", "*.png", "*.webp", "*.JPG", "*.PNG"):
        candidates.extend(glob.glob(os.path.join(covers_dir, ext)))
    if not candidates:
        return None
    candidates = sorted(candidates)
    if book_name:
        for c in candidates:
            if book_name in os.path.basename(c):
                return c
    # 本集书 = 末张(与书封快闪"末张必须本集书"同一约定);取第一张会张冠李戴
    return candidates[-1]


def render_bookplate(episode_dir, output_file, width=1080, height=1920, mode="vinyl",
                     title_scale=54, author_scale=34, stroke_scale=4.5,
                     card_w_ratio=0.932, card_h_ratio=0.329, card_top_ratio=0.285):
    os.makedirs(os.path.dirname(os.path.abspath(output_file)), exist_ok=True)
    yaml_path = os.path.join(episode_dir, "episode.yaml")
    meta = {}
    if os.path.exists(yaml_path):
        with open(yaml_path, "r", encoding="utf-8") as f:
            meta = yaml.safe_load(f) or {}

    book_name = str(meta.get("book", {}).get("name", "")).strip().replace("《", "").replace("》", "")
    author = str(meta.get("book", {}).get("author", "")).strip()

    title_text = f"《{book_name}》" if book_name else "《精选共读》"
    author_text = f"{author} / 著" if author else "共读分享"

    # 严格对标「对标账号A」原片实测规格：
    # 1080p: 944px 宽 (87.4%), 386px 高 (20.1%), Y=292 (15.2%), 角半径 60px
    # 720p:  628px 宽 (87.2%), 256px 高 (20.0%), Y=195 (15.2%), 角半径 40px
    # 2026-10-29 按参考图重新标定(以**宽度**为基准,避免 9:16 与 3:4 换算漂移):
    # 卡片宽 93.2%W、高 32.9%W、上边距 21.8%W;书封 高 55.8%卡高、宽高比 0.88。
    cw = int(round(width * card_w_ratio)) // 2 * 2
    ch = int(round(width * card_h_ratio)) // 2 * 2
    cx = (width - cw) // 2
    # 2026-10-30:对齐对标账号A(图一),卡片顶部离黑边约 90px;0.306×宽 ≈ 330px @1080
    cy = int(round(width * card_top_ratio))
    corner_radius = int(round(40 * (cw / 628.0)))

    # 1. 构建深色透底玻璃胶囊底板 (2026-10-24 竞品复测:对标账号A原片是深色透底、无毛玻璃模糊,
    #    背景轮廓清晰可辨;旧的"毛玻璃透光"说法与实片不符,模糊层在 commands.mjs 合成侧,已同步移除。
    #    不透明度从实测中线 ~33% 上调到 ~49%(alpha 124):我方素材含大量樱花/天空级高亮场景,
    #    33% 深色在近白背景上分离度不足(ΔL≈45),49% 保证近白天空 ΔL≥100 且仍 51% 透景)
    base_card = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    card_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(card_mask).rounded_rectangle([0, 0, cw, ch], radius=corner_radius, fill=255)
    card_bg = Image.new("RGBA", (cw, ch), (18, 22, 28, 124))  # 深色透底玻璃 (alpha≈124, ~49% 遮底，51% 透景)
    base_card.paste(card_bg, (0, 0), card_mask)

    # 胶囊卡边缘细高光描边:定义卡片边界,暗景下提供"玻璃卡"存在感(1.5px@1080,随分辨率缩放)
    border_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    ImageDraw.Draw(border_layer).rounded_rectangle(
        [0, 0, cw - 1, ch - 1], radius=corner_radius, outline=(255, 255, 255, 85),
        width=max(1, int(round(width / 1080.0 * 1.5)))
    )
    base_card.paste(border_layer, (0, 0), border_layer)

    # 判定渲染模式：默认走用户喜爱的招牌动效 vinyl（老式黑胶慢速自转）；显式配置 book3d 时走立体书封
    yaml_mode = meta.get("visual", {}).get("bookplate_mode", "")
    active_mode = mode if (mode and mode != "auto") else (yaml_mode or "vinyl")
    if active_mode not in ("vinyl", "book3d"):
        active_mode = "vinyl"

    left_bound = 0
    vinyl_base = None
    vx, vy, v_diam = 0, 0, 0

    if active_mode == "book3d":
        target_h = int(ch * 0.558)
        target_w = int(target_h * 0.88)
        spine_w = max(14, int(target_h * 0.11))  # 20
        cover_file = find_cover_image(episode_dir, book_name)
        if cover_file:
            # 2026-10-30:封面若是"立体产品图"(≈正方形、白底)就直接缩放粘贴、抠白底，保留它本身的立体感；
            # 正面平封面才用 create_3d_book 合成书脊。对标账号A卡片里的书就是立体产品图(图一)。
            with Image.open(cover_file) as _im:
                _ratio = _im.width / max(1, _im.height)
            book_x = int(round(cw * 0.060))   # 38
            if 0.80 <= _ratio <= 1.30:
                book = Image.open(cover_file).convert("RGBA")
                h = target_h
                w = int(round(h * _ratio))
                book = book.resize((w, h), Image.LANCZOS)
                px = book.load()
                for yy in range(h):
                    for xx in range(w):
                        r, g, b, a = px[xx, yy]
                        if a > 0 and r > 243 and g > 243 and b > 243:
                            px[xx, yy] = (r, g, b, 0)
                # 投影
                shadow = Image.new("RGBA", (w + 40, h + 40), (0, 0, 0, 0))
                from PIL import ImageDraw as _ID, ImageFilter as _IF
                _d = _ID.Draw(shadow)
                _d.ellipse([24, h + 4, w + 16, h + 30], fill=(0, 0, 0, 110))
                shadow = shadow.filter(_IF.GaussianBlur(10))
                book_y = (ch - h) // 2 - 6
                base_card.alpha_composite(shadow, (book_x - 20, book_y - 20))
                base_card.paste(book, (book_x, book_y), book)
                left_bound = book_x + w
            else:
                book_3d = create_3d_book(cover_file, target_w=target_w, target_h=target_h, spine_w=spine_w)
                book_y = (ch - (target_h + 10)) // 2
                base_card.paste(book_3d, (book_x, book_y), book_3d)
                left_bound = book_x + target_w
        else:
            sys.stderr.write("WARN: book3d 需要 assets/covers 里的本集书封,没找到 —— 回退 vinyl 黑胶卡\n")
            active_mode = "vinyl"

    if active_mode == "vinyl":
        # 招牌老式黑胶唱机慢速自转规格
        v_diam = int(round(ch * 0.70))    # 257 -> 180
        vx = int(round(cw * 0.050))        # 32
        vy = (ch - v_diam) // 2            # 38
        vinyl_asset_path = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "images", "vinyl_disc.png"
        )
        if os.path.exists(vinyl_asset_path):
            raw_vinyl = Image.open(vinyl_asset_path).convert("RGBA")
            vinyl_base = raw_vinyl.resize((v_diam, v_diam), Image.Resampling.LANCZOS)
        else:
            vinyl_base = create_vinyl_base(v_diam)
        left_bound = vx + v_diam

    # 右侧字体排版（行楷书法，固定字号不随字数伸缩，右半区纵向居中）
    font_path = find_calligraphy_font()
    # 2026-10-29 用户裁决「栏目卡字太小太细」:书名/作者/描边整体加大加粗。
    # 720p 基准:书名 64px(1080p≈96px)、作者 40px(1080p≈60px)、描边 7px(1080p≈10.5px)。
    # 倍率由 cli/lib/media.mjs 的 TITLE_STYLE(plateTitleScale/plateAuthorScale/plateStrokeScale)传入,
    # 这里只留默认值兜底,不许再写死第二份口径。
    # 长书名按 right_w 等比收缩防溢出(短书名仍严格固定字号,不随字数伸缩)。
    scale = width / 720.0
    title_size = int(round(title_scale * scale))
    author_size = int(round(author_scale * scale))

    right_start = left_bound + int(round(18 * scale))
    right_w = cw - right_start - int(round(26 * scale))
    import os as _os
    if _os.environ.get('BP_DEBUG'):
        print(f'[bp] cw={cw} ch={ch} cx={cx} cy={cy} left_bound={left_bound} right_start={right_start} right_w={right_w}')

    # 长书名**折行**,不靠缩字硬塞 —— 2026-10-29 用户判「瞎」:11 字书名被等比缩到 39px,
    # 越改越小。规则:先在 base 字号下试 1 行,不行折 2 行,两行仍超宽才缩,且不低于 base 的 70%。
    base_size = title_size
    min_size = max(28, int(round(base_size * 0.70)))

    def measure(text, size):
        f = ImageFont.truetype(font_path, size) if font_path else ImageFont.load_default()
        b = f.getbbox(text)
        return f, b[2] - b[0], b[3] - b[1]

    PUNCT = set('，。、；：）》」』!?！？')

    def split_two(text):
        """折两行:取中点断开(奇数时前短后长),只避开把标点顶到行首。"""
        chars = list(text)
        if len(chars) < 6:
            return None
        cut = len(chars) // 2
        while cut < len(chars) - 1 and chars[cut] in PUNCT:
            cut += 1
        return ''.join(chars[:cut]), ''.join(chars[cut:])

    lines = None
    f1, w1, h1 = measure(title_text, base_size)
    # 参考图的版式 = **一行、居中、撑满右区**。所以先按宽度定字号,不折行。
    # 只有当一行会缩到 base 的 45% 以下(极长书名)才退回两行,避免小到看不清。
    fit = max(24, int(base_size * right_w / max(1, w1)))
    if fit >= int(base_size * 0.75):
        f1, w1, h1 = measure(title_text, fit)
        while w1 > right_w and fit > 24:
            fit -= 1
            f1, w1, h1 = measure(title_text, fit)
        lines = [(title_text, f1, w1, h1)]
    else:
        two = split_two(title_text)
        fa, wa, ha = measure(two[0], base_size)
        fb, wb, hb = measure(two[1], base_size)
        if max(wa, wb) > right_w:
            fit2 = max(24, int(base_size * right_w / max(1, max(wa, wb))))
            fa, wa, ha = measure(two[0], fit2)
            fb, wb, hb = measure(two[1], fit2)
        lines = [(two[0], fa, wa, ha), (two[1], fb, wb, hb)]

    line_h = [l[3] for l in lines]
    line_gap = int(round(10 * scale)) if len(lines) > 1 else 0
    th = sum(line_h) + line_gap * (len(lines) - 1)

    used_title_size = max(l[1].size for l in lines) if hasattr(lines[0][1], 'size') else base_size
    author_size = max(12, int(round(used_title_size * 0.58)))
    font_author = ImageFont.truetype(font_path, author_size) if font_path else ImageFont.load_default()
    ab = font_author.getbbox(author_text)
    aw = ab[2] - ab[0]
    ah = ab[3] - ab[1]

    gap = int(round(20 * scale))
    total_text_h = th + gap + ah
    ty = max(0, (ch - total_text_h) // 2 - int(round(4 * scale)))
    ay = ty + th + gap

    card_draw = ImageDraw.Draw(base_card)
    # 对标对标账号A:白字 + 黑描边(描边取代旧的多次偏移阴影;亮背景下依然锐利,且形态与竞品一致)
    title_stroke = max(2, int(round(stroke_scale * scale)))
    line_y = ty
    for text_line, font_line, w_line, h_line in lines:
        lx = right_start + max(0, (right_w - w_line) // 2)
        card_draw.text((lx, line_y), text_line, font=font_line, fill=(255, 255, 255, 255),
                       stroke_width=title_stroke, stroke_fill=(8, 8, 10, 255))
        line_y += h_line + line_gap
    author_stroke = max(1, int(round(stroke_scale * 0.6 * scale)))
    ax = right_start + max(0, (right_w - aw) // 2)
    card_draw.text((ax, ay), author_text, font=font_author, fill=(250, 248, 242, 255),
                   stroke_width=author_stroke, stroke_fill=(8, 8, 10, 255))

    png_path = output_file if output_file.endswith(".png") else output_file + ".png"
    mov_path = output_file.replace(".png", ".mov") if output_file.endswith(".png") else output_file + ".mov"

    # 清理历史毛玻璃遮罩产物(2026-10-24 起合成侧不再做局部模糊,遮罩已无用)
    legacy_mask = output_file.replace(".mov", "_mask.png").replace(".png", "_mask.png")
    if os.path.exists(legacy_mask):
        try:
            os.remove(legacy_mask)
        except Exception:
            pass

    # 若为 3D 微缩立体书，清理旧 mov 并直接交付超高清 PNG
    if active_mode == "book3d":
        canvas_frame = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        canvas_frame.paste(base_card, (cx, cy), base_card)
        canvas_frame.save(png_path, "PNG")
        if os.path.exists(mov_path):
            try:
                os.remove(mov_path)
            except Exception:
                pass
        return png_path

    # 若为老式黑胶唱片模式：
    # 1. 产出静态 PNG 首帧快照
    card_frame_0 = base_card.copy()
    card_frame_0.paste(vinyl_base, (vx, vy), vinyl_base)
    canvas_0 = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    canvas_0.paste(card_frame_0, (cx, cy), card_frame_0)
    canvas_0.save(png_path, "PNG")

    # 2. 生成 6 秒无缝循环 30fps 透明视频 (QuickTime Animation argb / qtrle)
    try:
        ffmpeg_cmd = [
            "ffmpeg", "-y", "-f", "rawvideo", "-pix_fmt", "rgba",
            "-s", f"{width}x{height}", "-r", "30",
            "-i", "-", "-c:v", "qtrle", "-pix_fmt", "argb", mov_path
        ]
        proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        num_frames = 180  # 6 秒 @ 30fps，刚好转动 360 度
        for i in range(num_frames):
            rot_deg = i * 2
            v_frame = vinyl_base.rotate(-rot_deg, resample=Image.Resampling.BICUBIC)
            c_frame = base_card.copy()
            c_frame.paste(v_frame, (vx, vy), v_frame)
            cv_frame = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            cv_frame.paste(c_frame, (cx, cy), c_frame)
            proc.stdin.write(cv_frame.tobytes())
        proc.stdin.close()
        proc.wait()
        if proc.returncode == 0 and os.path.exists(mov_path):
            return mov_path
    except Exception as e:
        sys.stderr.write(f"Warning: failed to generate animated mov: {e}\n")

    return png_path



def render_cover_card(episode_dir, output_file, width=1080, height=1920,
                      title_scale=64, author_scale=40, stroke_scale=7, slogan="今天分享的是"):
    """首帧合卡（2026-10-29 用户裁决「视频首帧当封面帧」）。

    与顶栏胶囊卡的区别：
      - 卡片更大（944×620），因为首帧要同时当封面，字必须够大；
      - 书名/作者在卡内右半区，唱片在左，字号沿用 TITLE_STYLE 的 64/40/7 基准；
      - 左上角压一行小字栏目语（默认「今天分享的是」），不抢主视觉；
      - 只出 PNG（静帧），不做自转 MOV —— 首帧不等人转起来。
    """
    yaml_path = os.path.join(episode_dir, "episode.yaml")
    meta = {}
    if os.path.exists(yaml_path):
        with open(yaml_path, "r", encoding="utf-8") as f:
            meta = yaml.safe_load(f) or {}

    book_name = str(meta.get("book", {}).get("name", "")).strip().replace("《", "").replace("》", "")
    author = str(meta.get("book", {}).get("author", "")).strip()
    title_text = f"《{book_name}》" if book_name else "《精选共读》"
    author_text = f"{author} / 著" if author else "共读分享"

    scale = width / 1080.0
    cw = int(round(944 * scale)) // 2 * 2
    ch = int(round(540 * scale)) // 2 * 2
    cx = (width - cw) // 2
    cy = int(round((height - ch) / 2))
    radius = int(round(56 * scale))

    card = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, cw, ch], radius=radius, fill=255)
    card.paste(Image.new("RGBA", (cw, ch), (16, 20, 26, 150)), (0, 0), mask)
    border = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle([0, 0, cw - 1, ch - 1], radius=radius,
                                             outline=(255, 255, 255, 90), width=max(1, int(round(2 * scale))))
    card.paste(border, (0, 0), border)

    # 唱片：卡高的 55%，左边距 6%
    v_diam = int(round(ch * 0.56))
    vx = int(round(cw * 0.06))
    vy = (ch - v_diam) // 2
    vinyl_asset = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                               "assets", "images", "vinyl_disc.png")
    disc = Image.open(vinyl_asset).convert("RGBA").resize((v_diam, v_diam), Image.Resampling.LANCZOS) \
        if os.path.exists(vinyl_asset) else create_vinyl_base(v_diam)
    card.paste(disc, (vx, vy), disc)

    right_start = vx + v_diam + int(round(28 * scale))
    right_w = cw - right_start - int(round(40 * scale))

    font_path = find_calligraphy_font()
    title_size = int(round(title_scale * scale))
    author_size = int(round(author_scale * scale))
    font_title = ImageFont.truetype(font_path, title_size) if font_path else ImageFont.load_default()
    tb = font_title.getbbox(title_text)
    tw = tb[2] - tb[0]
    if tw > right_w:
        title_size = max(24, int(title_size * right_w / tw))
        font_title = ImageFont.truetype(font_path, title_size) if font_path else ImageFont.load_default()
        tb = font_title.getbbox(title_text)
        tw = tb[2] - tb[0]
    th = tb[3] - tb[1]
    used_title_size = max(l[1].size for l in lines) if hasattr(lines[0][1], 'size') else base_size
    author_size = max(12, int(round(used_title_size * 0.58)))
    font_author = ImageFont.truetype(font_path, author_size) if font_path else ImageFont.load_default()
    ab = font_author.getbbox(author_text)
    aw, ah = ab[2] - ab[0], ab[3] - ab[1]

    gap = int(round(22 * scale))
    total_h = th + gap + ah
    ty = (ch - total_h) // 2
    tx = right_start + max(0, (right_w - tw) // 2)
    if active_mode == 'book3d':
        tx = right_start  # 对标账号A实测:书名左对齐书封右侧,不居中
    ax = right_start + max(0, (right_w - aw) // 2)
    if active_mode == 'book3d':
        ax = right_start
    ay = ty + th + gap

    draw = ImageDraw.Draw(card)
    stroke = max(2, int(round(stroke_scale * scale)))
    draw.text((tx, ty), title_text, font=font_title, fill=(255, 255, 255, 255),
              stroke_width=stroke, stroke_fill=(8, 8, 10, 255))
    draw.text((ax, ay), author_text, font=font_author, fill=(250, 248, 242, 255),
              stroke_width=max(1, int(round(stroke * 0.6))), stroke_fill=(8, 8, 10, 255))

    # 小字栏目语：卡内左上角
    if slogan:
        s_size = max(14, int(round(30 * scale)))
        font_s = ImageFont.truetype(font_path, s_size) if font_path else ImageFont.load_default()
        draw.text((int(round(34 * scale)), int(round(26 * scale))), slogan, font=font_s,
                  fill=(255, 255, 255, 225), stroke_width=max(1, int(round(2.5 * scale))),
                  stroke_fill=(8, 8, 10, 180))

    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    canvas.paste(card, (cx, cy), card)
    out_png = output_file if output_file.endswith(".png") else output_file + ".png"
    canvas.save(out_png)
    return out_png

def main():
    parser = argparse.ArgumentParser(description="Render benchmark-grade bookplate with vintage turntable or 3D book")
    parser.add_argument("--episode-dir", required=True, help="Path to episode dir")
    parser.add_argument("--output", required=True, help="Output PNG/MOV path")
    parser.add_argument("--width", type=int, default=1080, help="Canvas width")
    parser.add_argument("--height", type=int, default=1920, help="Canvas height")
    parser.add_argument("--mode", default="auto", choices=["vinyl", "book3d", "auto"], help="Rendering mode;auto = 读 episode.yaml 的 bookplate_mode")
    parser.add_argument("--card-w-ratio", type=float, default=0.932, help="卡片宽/画布宽")
    parser.add_argument("--card-h-ratio", type=float, default=0.329, help="卡片高/画布宽")
    parser.add_argument("--card-top-ratio", type=float, default=0.285, help="卡片上边距/画布宽")
    parser.add_argument("--title-scale", type=int, default=54, help="书名 720p 基准字号")
    parser.add_argument("--author-scale", type=int, default=34, help="作者 720p 基准字号")
    parser.add_argument("--stroke-scale", type=float, default=4.5, help="描边 720p 基准宽度(可小数)")
    parser.add_argument("--layout", default="plate", choices=["plate", "cover"],
                        help="plate=顶栏胶囊卡(默认) / cover=首帧合卡")
    parser.add_argument("--slogan", default="今天分享的是", help="cover 版式左上角小字")
    args = parser.parse_args()

    if args.layout == "cover":
        res = render_cover_card(args.episode_dir, args.output, args.width, args.height,
                                args.title_scale, args.author_scale, args.stroke_scale, args.slogan)
    else:
        res = render_bookplate(args.episode_dir, args.output, args.width, args.height, args.mode,
                               args.title_scale, args.author_scale, args.stroke_scale,
                               args.card_w_ratio, args.card_h_ratio, args.card_top_ratio)
    print(f"Bookplate rendered: {res}")


if __name__ == "__main__":
    main()
