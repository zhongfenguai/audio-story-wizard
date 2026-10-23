"""共享的流式下载器：验证续传范围及总长度，完整后才提交正式文件。"""
import os
import re
import time
import urllib.request

CHUNK = 256 * 1024


def download(url, out, headers=None, timeout=180, max_bytes=None):
    """返回文件总字节数和耗时；失败保留 .part 供续传，正式文件不变。"""
    part = str(out) + ".part"
    done = os.path.getsize(part) if os.path.exists(part) else 0
    request_headers = dict(headers or {})
    request_headers["Accept-Encoding"] = "identity"
    if done:
        request_headers["Range"] = f"bytes={done}-"
    started = time.monotonic()
    request = urllib.request.Request(url, headers=request_headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        status = getattr(response, "status", 200)
        if status not in (200, 206):
            raise IOError(f"下载响应状态无效：HTTP {status}")
        content_range = response.headers.get("Content-Range", "")
        if status == 206:
            match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", content_range)
            if not match or int(match[1]) != done:
                raise IOError(f"续传范围与本地文件不符：{content_range!r}，本地 {done} 字节")
            start, end, expected = map(int, match.groups())
            if end < start or end >= expected:
                raise IOError(f"续传范围无效：{content_range!r}")
            received_expected = end - start + 1
            append = done
        else:
            # 服务端忽略 Range 时从头重写，避免把旧前缀与完整响应拼接。
            append = 0
            length = response.headers.get("Content-Length")
            expected = int(length) if length is not None else None
            received_expected = expected
        received = 0
        if max_bytes is not None and expected is not None and expected > max_bytes:
            raise IOError("素材超过下载字节预算")
        with open(part, "ab" if append else "wb") as fp:
            while True:
                chunk = response.read(CHUNK)
                if not chunk:
                    break
                if max_bytes is not None and append + received + len(chunk) > max_bytes:
                    raise IOError("素材超过下载字节预算")
                fp.write(chunk)
                received += len(chunk)
        size = os.path.getsize(part)
        if size == 0 or (received_expected is not None and received != received_expected):
            raise IOError(f"下载未完整：本次收到 {received} 字节，期望 {received_expected}")
        if expected is not None and size != expected:
            raise IOError(f"下载未完整：总计 {size} 字节，期望 {expected}")
    os.replace(part, out)
    return size, time.monotonic() - started
