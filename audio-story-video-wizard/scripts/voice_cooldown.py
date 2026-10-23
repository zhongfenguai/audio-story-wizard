#!/usr/bin/env python3
"""配音单元间冷却：两次新合成之间先歇几秒，再执行原 voicestudio_tts.py。

合成(GPU)与验收识别(CPU)严格交替、中间没有空档，整集连续发热。这里只在第二次及之后的
synth() 调用前 sleep —— 此时上一单元的识别已结束、识别进程已释放 —— 不改请求、音频和验收。
包装放在 voicestudio_tts.py 之外，配音指纹、单元缓存与历史验收都不受影响。

用法: voice_cooldown.py <秒> <voicestudio_tts.py 的原参数...>
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import voicestudio_tts  # noqa: E402


def with_cooldown(synth, seconds, sleep=time.sleep):
    """首次合成不等待；之后每次合成前歇 seconds 秒。"""
    calls = 0

    def cooled(*args, **kwargs):
        nonlocal calls
        if calls and seconds > 0:
            print(f'  冷却 {seconds:g}s', flush=True)
            sleep(seconds)
        calls += 1
        return synth(*args, **kwargs)
    return cooled


def main():
    seconds = float(sys.argv[1])
    voicestudio_tts.synth = with_cooldown(voicestudio_tts.synth, seconds)
    args = sys.argv[2:]
    if args and (args[0].endswith('voicestudio_tts.py') or os.path.basename(args[0]) == os.path.basename(voicestudio_tts.__file__)):
        args = args[1:]
    sys.argv = [voicestudio_tts.__file__, *args]
    voicestudio_tts.main()


if __name__ == '__main__':
    main()
