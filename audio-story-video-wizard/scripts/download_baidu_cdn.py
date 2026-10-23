#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
download_baidu_cdn.py — 利用 BaiduPCS-Go 的 P2SP CDN 节点与专用客户端指纹，
实现 30MB/s+ 满速直连下载百度网盘文件。
"""
import sys
import os
import re
import subprocess
import time

PCS_BIN = "<repo>/.tools/BaiduPCS-Go-v4.0.2-darwin-osx-arm64/BaiduPCS-Go"
UA = "netdisk;P2SP;3.0.0.8;netdisk;11.12.3;ANG-AN00;android-android;10.0;JSbridge4.4.0;jointBridge;1.1.0;"
DEFAULT_DEST = "<repo>/.downloads"


def locate_links(remote_path):
    print(f"[*] 正在向网盘 CDN 申请直连节点: {remote_path} ...")
    res = subprocess.run([PCS_BIN, "locate", remote_path], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"[!] 申请直链失败: {res.stderr}")
        return []
    urls = []
    for line in res.stdout.splitlines():
        line = line.strip()
        m = re.match(r"^\d+\s+(https://\S+)", line)
        if m:
            urls.append(m.group(1))
    return urls


def download_file(remote_path, dest_dir=DEFAULT_DEST):
    os.makedirs(dest_dir, exist_ok=True)
    urls = locate_links(remote_path)
    if not urls:
        print("[!] 未找到有效下载节点。")
        return False
    
    filename = os.path.basename(remote_path.strip().replace("\\", "/"))
    dest_file = os.path.join(dest_dir, filename)
    print(f"[*] 找到 {len(urls)} 个直连高速节点，目标保存至: {dest_file}")

    # 尝试节点下载
    for i, url in enumerate(urls):
        print(f"[*] 尝试接入节点 {i+1}/{len(urls)} (P2SP 满速通道)...")
        # 使用 curl 原生断点续传与高带宽拉取
        cmd = [
            "curl", "-L", "-C", "-",
            "--retry", "3",
            "--retry-delay", "2",
            "-A", UA,
            url,
            "-o", dest_file,
            "--progress-bar"
        ]
        t0 = time.time()
        proc = subprocess.run(cmd)
        if proc.returncode == 0 and os.path.exists(dest_file) and os.path.getsize(dest_file) > 1024:
            dt = time.time() - t0
            size_mb = os.path.getsize(dest_file) / (1024 * 1024)
            print(f"\n[✓] 下载完成！大小: {size_mb:.1f} MB, 耗时: {dt:.1f}s, 平均速度: {size_mb/dt:.2f} MB/s")
            return dest_file
        else:
            print(f"[!] 节点 {i+1} 传输中断，切换备用节点...")

    print("[!] 所有节点均重试失败。")
    return None


if __name__ == "__main__":
    if len(sys.argv) > 1:
        target = sys.argv[1]
    else:
        # 默认优先下载 6400x4000 超清包
        target = "/4K高清风景图库电脑桌面壁纸宽屏唯美自然风光摄影图片合集素材/1/6400x4000 [24P].zip"
    
    out = download_file(target)
    if out:
        print(f"[SUCCESS] {out}")
    else:
        sys.exit(1)
