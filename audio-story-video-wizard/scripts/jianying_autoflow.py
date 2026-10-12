#!/usr/bin/env python3
"""剪映配音全自动流程（CGEvent 版）— 2026-10-10 全链路实测校准

用法:
  python jianying_autoflow.py --ep episodes/ep011   # 全流程
  python jianying_autoflow.py --step 5                             # 从第 N 步续跑

前置: 系统设置已授权辅助功能; 剪映已打开且处于编辑器界面(文本面板状态可从 --step 2 起跑)
产物: 朗读完成后用 jianying_voice.py pull --ep <ep> 收音对齐
"""
import Quartz, time, subprocess, os, sys, argparse

FF = os.path.expanduser('~/.workbuddy/binaries/python/envs/default/lib/python3.13/site-packages/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v7.1')
SHOT_DIR = '/tmp/jy_test/autoflow'
BUNDLE = 'com.lemon.lvpro'
CMD = Quartz.kCGEventFlagMaskCommand
os.makedirs(SHOT_DIR, exist_ok=True)

# ---- 校准坐标 (主屏 pts, 剪映编辑器全屏 0,25 1440x875 状态) ----
COORD = {
    '文本菜单':   (131, 85),
    '默认文本卡': (165, 181),
    '卡片加号':   (141, 166),
    '拖拽起点':   (120, 141),
    '时间线落点': (350, 555),
    '文本输入框': (1411, 176),
    '朗读tab':    (1271, 80),
    '搜索按钮':   (1352, 130),
    '首条音色':   (1271, 193),
    '开始朗读':   (1381, 487),
}

def activate(retries=15):
    for _ in range(retries):
        apps = Quartz.NSRunningApplication.runningApplicationsWithBundleIdentifier_(BUNDLE)
        if apps:
            apps[0].activateWithOptions_(3)
            time.sleep(2)
            if Quartz.NSWorkspace.sharedWorkspace().frontmostApplication().bundleIdentifier() == BUNDLE:
                return True
    print('!! 无法将剪映带到前台(锁屏/用户在操作?)'); return False

def click(x, y, hold=0.12):
    p = Quartz.CGPointMake(x, y)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, p, 0)); time.sleep(0.15)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, p, 0))
    time.sleep(hold)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, p, 0)); time.sleep(0.1)

def drag(x1, y1, x2, y2, steps=25):
    p1 = Quartz.CGPointMake(x1, y1)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, p1, 0)); time.sleep(0.15)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, p1, 0)); time.sleep(0.25)
    for i in range(1, steps+1):
        p = Quartz.CGPointMake(x1+(x2-x1)*i/steps, y1+(y2-y1)*i/steps)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDragged, p, 0)); time.sleep(0.02)
    time.sleep(0.3)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, Quartz.CGPointMake(x2, y2), 0)); time.sleep(0.1)

def key(code, flags=0):
    e = Quartz.CGEventCreateKeyboardEvent(None, code, True); Quartz.CGEventSetFlags(e, flags)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, e); time.sleep(0.05)
    e = Quartz.CGEventCreateKeyboardEvent(None, code, False); Quartz.CGEventSetFlags(e, flags)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, e); time.sleep(0.08)

def shot(name, crop=(2880, 1750, 0, 50), grid=False):
    f = f'{SHOT_DIR}/{name}.png'
    subprocess.run(['screencapture', '-x', '-D', '1', f])
    if crop:
        vf = f"crop={crop[0]}:{crop[1]}:{crop[2]}:{crop[3]}"
        if grid:
            vf = f"drawgrid=w=100:h=100:t=1:c=red@0.5,{vf}"
        subprocess.run([FF, '-y', '-i', f, '-vf', vf, f'{SHOT_DIR}/{name}_view.png'],
                       capture_output=True)
    return f

def pbcopy(text):
    subprocess.run(['pbcopy'], input=text.encode(), check=True)

# ---- 步骤 ----
def step1_clean(ep):
    """清洗文案进剪贴板"""
    import re, glob
    src = glob.glob(f'{ep}/audio/*.narration.txt')[0]
    text = re.sub(r'\[\+\d+(?:\.\d+)?\]', '', open(src, encoding='utf-8').read())
    text = re.sub(r'\s+', '', text).strip()
    pbcopy(text)
    print(f'① 文案 {len(text)} 字进剪贴板')

def step2_text_panel():
    """顶部菜单 -> 文本"""
    assert activate(), '需要剪映在前台(解锁屏幕)'
    click(*COORD['文本菜单']); time.sleep(2.5)
    print('② 已打开文本面板')

def step3_add_text():
    """默认文本 -> 拖拽进时间线"""
    assert activate(), '需要剪映在前台'
    click(*COORD['默认文本卡']); time.sleep(1.5)
    drag(*COORD['拖拽起点'], *COORD['时间线落点']); time.sleep(3)
    print('③ 默认文本已加入时间线')

def step4_paste(ep=None):
    """输入框全选粘贴"""
    assert activate(), '需要剪映在前台'
    click(*COORD['文本输入框']); time.sleep(1)
    key(0, CMD); time.sleep(0.3)   # Cmd+A
    key(9, CMD); time.sleep(0.5)   # Cmd+V
    time.sleep(2)
    print('④ 文案已粘贴')

def step5_read_panel():
    """切到朗读tab"""
    assert activate(), '需要剪映在前台'
    click(*COORD['朗读tab']); time.sleep(2.5)
    print('⑤ 朗读面板已打开')

def step6_pick_voice(voice='温柔气泡音'):
    """搜索并选中音色"""
    assert activate(), '需要剪映在前台'
    pbcopy(voice)
    click(*COORD['搜索按钮']); time.sleep(1.5)
    key(9, CMD); time.sleep(3)     # Cmd+V 搜索词
    shot('autoflow_search', grid=True)
    click(*COORD['首条音色']); time.sleep(2)   # 搜索结果第一条
    print('⑥ 音色已选(需截图核验是「温柔气泡音」)')

def step7_start_read(wait=180):
    """开始朗读并等待落盘"""
    assert activate(), '需要剪映在前台'
    before = _tts_snapshot()
    click(*COORD['开始朗读'])
    print('⑦ 已点开始朗读, 等待合成落盘...')
    deadline = time.time() + wait
    while time.time() < deadline:
        time.sleep(5)
        now = _tts_snapshot()
        new = [f for f in now if f not in before]
        if new:
            for f in new:
                print('   落盘:', os.path.basename(f), os.path.getsize(f), 'B')
            return new
    print('!! 超时未检测到新音频'); return []

def _tts_snapshot():
    base = os.path.expanduser('~/Movies/JianyingPro/User Data/Cache/tts')
    out = []
    for root, _, files in os.walk(base):
        for f in files:
            if f.endswith(('.mp3', '.wav')):
                out.append(os.path.join(root, f))
    return out

STEPS = [step1_clean, step2_text_panel, step3_add_text, step4_paste,
         step5_read_panel, step6_pick_voice, step7_start_read]

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--ep', default='episodes/ep011')
    ap.add_argument('--step', type=int, default=1, help='从第几步开始(1-7)')
    a = ap.parse_args()
    for i, fn in enumerate(STEPS[a.step-1:], start=a.step):
        print(f'--- Step {i}: {fn.__name__} ---')
        if fn.__name__ == 'step4_paste':
            fn(a.ep)
        else:
            fn()
        time.sleep(1)
    print('\n完成。收音: python jianying_voice.py pull --ep', a.ep)
