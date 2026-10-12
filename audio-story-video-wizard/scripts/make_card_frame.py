#!/usr/bin/env python3
"""生成书封快闪用的圆角白描边框 PNG(带 alpha,叠在书封外层)。

对标「对标账号E」书评开场实测:窗是**圆角**白描边,不是直角方框。
ffmpeg 的 drawbox 画不出圆角,所以这里用 Pillow 生成一张透明描边 PNG 来叠。

用法: make_card_frame.py --w 446 --h 646 --radius 18 --border 4 --out frame.png
"""
import argparse

from PIL import Image, ImageDraw


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--w', type=int, required=True, help='书封窗宽(不含描边)')
    ap.add_argument('--h', type=int, required=True, help='书封窗高(不含描边)')
    ap.add_argument('--radius', type=int, default=18, help='圆角半径')
    ap.add_argument('--border', type=int, default=4, help='描边宽度(px)')
    ap.add_argument('--color', default='255,255,255', help='描边颜色 R,G,B')
    ap.add_argument('--alpha', type=float, default=0.92, help='描边不透明度 0~1')
    ap.add_argument('--out', required=True)
    a = ap.parse_args()

    b = a.border
    W, H = a.w + 2 * b, a.h + 2 * b
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rgb = tuple(int(x) for x in a.color.split(',')[:3])
    fill = rgb + (int(255 * max(0.0, min(1.0, a.alpha))),)
    d.rounded_rectangle(
        [b // 2, b // 2, W - 1 - b // 2, H - 1 - b // 2],
        radius=a.radius, outline=fill, width=b,
    )
    img.save(a.out)
    print(f'✓ {a.out}  {W}x{H} radius={a.radius} border={b}')


if __name__ == '__main__':
    main()
