#!/usr/bin/env python3
"""把一集 glm 项目的素材写成剪映草稿(draft_info.json)。

用途:让用户在剪映 app 里试**云端资源**——胶片滤镜、解说 TTS 音色、贴纸文字模板。
本脚本只搬运素材与时间轴,**不预设滤镜/音色**(那些是我们拿不到名字的云端货,
正是要用户在 app 里挑的)。

用法:
    python3 scripts/build_jianying_draft.py <项目根目录> [--name 草稿名]

产物:~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft/<名字>/
  draft_info.json + draft_meta_info.json + draft_cover.jpg
时间轴:封面卡 3s + 正文底图均分余下时长;配音与 BGM 两条音轨全程。
字幕不写入(文本材质 schema 未实测,风险大)——用户在 app 里"识别字幕"或粘贴 narration.txt 朗读。

⚠️ 置信度:🟡 schema 以 2023-08 真实草稿(draft_info.json)为样板克隆,新版 11.5 未实测打开。
打不开就回来改本脚本,别改技能其他部分。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
import uuid
from pathlib import Path

US = 1_000_000  # 剪映时间单位是微秒


def new_id() -> str:
    return str(uuid.uuid4()).upper()


def read_episode(root: Path) -> dict:
    """只读 episode.yaml 里需要的几个标量(自己解析,不引依赖)。"""
    text = (root / 'episode.yaml').read_text(encoding='utf-8')
    out = {}
    for key in ('episode', 'title'):
        m = re.search(rf"^{key}:\s*['\"]?([^'\"\n#]+)", text, re.M)
        if m:
            out[key] = m.group(1).strip()
    m = re.search(r'name:\s*["\']?([^"\'\n#]+)', text)
    out['book_name'] = m.group(1).strip() if m else ''
    m = re.search(r'author:\s*["\']?([^"\'\n#]+)', text)
    out['book_author'] = m.group(1).strip() if m else ''
    return out


def parse_srt(p: Path):
    cues = []
    block = []
    for line in p.read_text(encoding='utf-8').splitlines() + ['']:
        if line.strip():
            block.append(line)
            continue
        if len(block) >= 3:
            m = re.match(r'(\d+):(\d+):(\d+),(\d+)\s*-->\s*(\d+):(\d+):(\d+),(\d+)', block[1])
            if m:
                g = [int(x) for x in m.groups()]
                start = g[0] * 3600 + g[1] * 60 + g[2] + g[3] / 1000
                end = g[4] * 3600 + g[5] * 60 + g[6] + g[7] / 1000
                cues.append((start, end, ' '.join(block[2:])))
        block = []
    return cues


def probe_duration_us(path: Path) -> int:
    import subprocess
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                        '-of', 'csv=p=0', str(path)], capture_output=True, text=True)
    return int(float(r.stdout.strip()) * US)


def photo_material(path: Path, w: int, h: int, dur_us: int) -> dict:
    return {
        'audio_fade': None, 'cartoon_path': '', 'category_id': '', 'category_name': 'local',
        'check_flag': 63487,
        'crop': {'lower_left_x': 0.0, 'lower_left_y': 1.0, 'lower_right_x': 1.0,
                 'lower_right_y': 1.0, 'upper_left_x': 0.0, 'upper_left_y': 0.0,
                 'upper_right_x': 1.0, 'upper_right_y': 0.0},
        'crop_ratio': None, 'crop_scale': None, 'duration': dur_us, 'extra_type_option': 0,
        'formula_id': '', 'freeze': None, 'gameplay': None, 'has_audio': False,
        'height': h, 'id': new_id(), 'intensifies_audio_path': '', 'intensifies_path': '',
        'is_ai_generate_content': False, 'is_unified_beauty_mode': True,
        'local_id': 0, 'local_material_id': '', 'material_id': '', 'material_name': path.name,
        'material_url': '', 'matting': None, 'media_path': '', 'object_locked': None,
        'origin_material_id': '', 'path': str(path), 'picture_from': 'preview',
        'picture_set_category_id': '', 'picture_set_category_name': '', 'request_id': '',
        'reverse_intensifies_path': '', 'reverse_path': '', 'smart_motion': None,
        'source': '', 'source_platform': 0, 'stable': None, 'team_id': '',
        'type': 'photo', 'video_algorithm': None, 'width': w,
    }


def audio_material(path: Path, dur_us: int) -> dict:
    return {
        'app_id': '', 'category_id': '', 'category_name': 'local', 'check_flag': 63487,
        'copyright_id': '', 'duration': dur_us, 'effect_id': '', 'formula_id': '',
        'id': new_id(), 'intensifies_audio_path': '', 'is_ai_generate_content': False,
        'is_unified_beauty_mode': True, 'local_material_id': '', 'music_id': '',
        'path': str(path), 'request_id': '', 'resource_id': '', 'search_id': '',
        'source_from': '', 'source_platform': 0, 'stable': '', 'team_id': '',
        'title': path.stem, 'total_duration': dur_us, 'type': 'extractor',
        'usage_id': '', 'video_algorithm': None,
    }


def video_segment(mat_id: str, speed_id: str, canvas_id: str, scm_id: str,
                  start_us: int, dur_us: int) -> dict:
    return {
        'cartoon': False,
        'clip': {'alpha': 1.0, 'flip': {'horizontal': False, 'vertical': False},
                 'rotation': 0.0, 'scale': {'x': 1.0, 'y': 1.0},
                 'transform': {'x': 0.0, 'y': 0.0}},
        'common_keyframes': [], 'enable_adjust': True, 'enable_color_curves': True,
        'enable_color_wheels': True, 'enable_lut': True, 'enable_smart_color_adjust': False,
        'extra_material_refs': [speed_id, canvas_id, scm_id], 'group_id': '',
        'hdr_settings': {'intensity': 1.0, 'mode': 1, 'nits': 1000},
        'id': new_id(), 'intensifies_audio': False, 'is_placeholder': False,
        'is_tone_modify': False, 'keyframe_refs': [], 'last_nonzero_volume': 1.0,
        'material_id': mat_id, 'render_index': 0,
        'responsive_layout': {'enable': False, 'horizontal_pos_layout': 0,
                              'size_layout': 0, 'target_follow': '',
                              'vertical_pos_layout': 0},
        'reverse': False, 'source_timerange': {'duration': dur_us, 'start': 0},
        'speed': 1.0, 'target_timerange': {'duration': dur_us, 'start': start_us},
        'template_id': '', 'template_scene': '', 'track_attribute': None,
        'track_render_index': 0, 'uniform_scale': None, 'visible': True, 'volume': 1.0,
    }


def audio_segment(mat_id: str, speed_id: str, scm_id: str, fade_id: str,
                  start_us: int, dur_us: int, volume: float) -> dict:
    return {
        'audio_effect': '', 'audio_fade': fade_id, 'audio_reverse': None,
        'cartoon': False,
        'clip': {'alpha': 1.0, 'flip': {'horizontal': False, 'vertical': False},
                 'rotation': 0.0, 'scale': {'x': 1.0, 'y': 1.0},
                 'transform': {'x': 0.0, 'y': 0.0}},
        'common_keyframes': [], 'enable_adjust': True, 'enable_color_curves': False,
        'enable_color_wheels': False, 'enable_lut': False, 'enable_smart_color_adjust': False,
        'extra_material_refs': [speed_id, scm_id], 'group_id': '',
        'hdr_settings': None, 'id': new_id(), 'intensifies_audio': False,
        'is_placeholder': False, 'is_tone_modify': False, 'keyframe_refs': [],
        'last_nonzero_volume': volume, 'material_id': mat_id, 'render_index': 0,
        'responsive_layout': None, 'reverse': False,
        'source_timerange': {'duration': dur_us, 'start': 0},
        'speed': 1.0, 'target_timerange': {'duration': dur_us, 'start': start_us},
        'template_id': '', 'template_scene': '', 'track_attribute': None,
        'track_render_index': 0, 'uniform_scale': None, 'visible': True, 'volume': volume,
    }


def main() -> int:
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('root')
    ap.add_argument('--name', default='')
    args = ap.parse_args()
    root = Path(args.root).resolve()
    ep = read_episode(root)
    name = args.name or f"glm-{ep.get('episode', 'draft')}"

    images = sorted((root / 'visual' / 'images').glob('*.jpg'))
    if not images:
        print('✗ 没有 visual/images/*.jpg —— 先跑 glm visual', file=sys.stderr)
        return 1
    stem = ep.get('episode', 'ep')
    narration = root / 'audio' / f'{stem}.mp3'
    bgm = Path(__file__).resolve().parent.parent / 'assets' / 'sfx' / 'piano-reflections-22.mp3'
    if not narration.exists():
        print(f'✗ 没有配音 {narration} —— 先跑 glm voice', file=sys.stderr)
        return 1

    total_us = probe_duration_us(narration)
    cover = root / '.cache' / 'assemble' / 'cover.png'
    leads = ([cover] if cover.exists() else []) + images
    lead_us = 3 * US if cover.exists() else 0
    body_us = total_us - lead_us
    per = body_us // len(images)

    videos, speeds, canvases, scms, fades = [], [], [], [], []
    vsegs, asegs = [], []
    t = 0
    for p in leads:
        dur = lead_us if p == cover and cover.exists() else per
        import subprocess
        out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v',
                              '-show_entries', 'stream=width,height', '-of', 'csv=p=0', str(p)],
                             capture_output=True, text=True).stdout.strip()
        w, h = (int(x) for x in out.split(',')[:2]) if ',' in out else (864, 1152)
        mat = photo_material(p, w, h, dur)
        sp = {'curve_speed': None, 'id': new_id(), 'mode': 0, 'speed': 1.0, 'type': 'speed'}
        cv = {'album_image': '', 'blur': 0.0, 'color': '#000000', 'id': new_id(), 'image': '',
              'image_id': '', 'image_name': '', 'source_platform': 0, 'team_id': '',
              'type': 'canvas_color'}
        sc = {'audio_channel_mapping': 0, 'id': new_id(), 'is_config_open': False, 'type': ''}
        speeds.append(sp); canvases.append(cv); scms.append(sc)
        videos.append(mat)
        vsegs.append(video_segment(mat['id'], sp['id'], cv['id'], sc['id'], t, dur))
        t += dur

    nmat = audio_material(narration, total_us)
    nspeed = {'curve_speed': None, 'id': new_id(), 'mode': 0, 'speed': 1.0, 'type': 'speed'}
    nscm = {'audio_channel_mapping': 0, 'id': new_id(), 'is_config_open': False, 'type': ''}
    nfade = {'fade_in_duration': 0, 'fade_out_duration': 0, 'fade_type': 0, 'id': new_id(), 'type': 'audio_fade'}
    speeds.append(nspeed); scms.append(nscm); fades.append(nfade)
    asegs.append(audio_segment(nmat['id'], nspeed['id'], nscm['id'], nfade['id'], 0, total_us, 1.0))

    bmat, bstart, bvol = None, 0, 0.23
    if bgm.exists():
        bdur = min(probe_duration_us(bgm), total_us)
        bmat = audio_material(bgm, bdur)
        bspeed = {'curve_speed': None, 'id': new_id(), 'mode': 0, 'speed': 1.0, 'type': 'speed'}
        bscm = {'audio_channel_mapping': 0, 'id': new_id(), 'is_config_open': False, 'type': ''}
        bfade = {'fade_in_duration': 800000, 'fade_out_duration': 2500000, 'fade_type': 0, 'id': new_id(), 'type': 'audio_fade'}
        speeds.append(bspeed); scms.append(bscm); fades.append(bfade)
        asegs.append(audio_segment(bmat['id'], bspeed['id'], bscm['id'], bfade['id'], 0, bdur, bvol))

    draft = {
        'canvas_config': {'height': 1280, 'ratio': '9:16', 'width': 720},
        'color_space': '', 'config': {}, 'cover': '', 'create_time': int(time.time()),
        'duration': total_us, 'extra_info': None, 'fps': 30.0,
        'free_render_index_mode_on': False, 'group_container': None, 'id': new_id(),
        'keyframe_graph_list': [], 'keyframes': None,
        'last_modified_platform': {'app_id': 3704, 'app_source': 'vig', 'app_version': '11.5.0',
                                   'device_id': '', 'hard_disk_id': '', 'mac_id': '', 'os': 'mac'},
        'materials': {
            'audio_balances': [], 'audio_effects': [], 'audio_fades': fades, 'audios':
            ([nmat] + ([bmat] if bmat else [])), 'beats': [], 'canvases': canvases,
            'chromas': [], 'color_curves': [], 'digital_humans': [], 'drafts': [],
            'effects': [], 'flowers': [], 'green_screens': [], 'handwrites': [], 'hsl': [],
            'images': [], 'log_color_wheels': [], 'manual_deformations': [], 'masks': [],
            'material_animations': [], 'material_colors': [], 'placeholders': [],
            'plugin_effects': [], 'primary_color_wheels': [], 'realtime_denoises': [],
            'shapes': [], 'smart_crops': [], 'sound_channel_mappings': scms, 'speeds': speeds,
            'stickers': [], 'tail_leaders': [], 'text_templates': [], 'texts': [],
            'transitions': [], 'video_effects': [], 'video_trackings': [], 'videos': videos,
        },
        'mutable_config': None, 'name': name, 'new_version': '110.0.0',
        'platform': {'app_id': 3704, 'app_source': 'vig', 'app_version': '11.5.0',
                     'device_id': '', 'hard_disk_id': '', 'mac_id': '', 'os': 'mac'},
        'relationships': [], 'render_index_track_mode_on': True, 'retouch_cover': None,
        'source': 'default', 'static_cover_image_path': '', 'tracks': [
            {'attribute': 0, 'flag': 0, 'id': new_id(), 'is_default_name': True,
             'name': '', 'segments': vsegs, 'type': 'video'},
            {'attribute': 0, 'flag': 0, 'id': new_id(), 'is_default_name': True,
             'name': '', 'segments': asegs, 'type': 'audio'},
        ],
        'update_time': int(time.time()), 'version': 110000,
    }

    drafts_root = Path.home() / 'Movies' / 'JianyingPro' / 'User Data' / 'Projects' / 'com.lveditor.draft'
    out_dir = drafts_root / name
    if out_dir.exists():
        print(f"✗ 草稿已存在,拒绝覆盖:{out_dir}", file=sys.stderr)
        return 2
    out_dir.mkdir(parents=True)

    draft_id = new_id()
    meta = {
        'draft_cloud_capcut_purchase_info': '', 'draft_cloud_last_action_download': False,
        'draft_cloud_materials': [], 'draft_cloud_purchase_info': '',
        'draft_cloud_template_id': '', 'draft_cloud_tutorial_info': '',
        'draft_cloud_videocut_purchase_info': '', 'draft_cover': 'draft_cover.jpg',
        'draft_deeplink_url': '', 'draft_enterprise_info': {'draft_enterprise_extra': '',
        'draft_enterprise_id': '', 'draft_enterprise_name': ''}, 'draft_fold_path': str(out_dir),
        'draft_id': draft_id, 'draft_is_article_video_draft': False, 'draft_is_from_deeplink': 'false',
        'draft_materials': [], 'draft_name': name, 'draft_new_version': '',
        'draft_removable_storage_device': '', 'draft_root_path': str(drafts_root),
        'draft_timeline_file_path_': str(out_dir / 'draft_info.json'),
        'draft_type': 0, 'tm_draft_cloud_completed': str(int(time.time() * 1000)),
        'tm_draft_create': int(time.time() * 1000), 'tm_draft_modified': int(time.time() * 1000),
        'tm_duration': total_us,
    }
    (out_dir / 'draft_info.json').write_text(json.dumps(draft, ensure_ascii=False, indent=1), 'utf-8')
    (out_dir / 'draft_meta_info.json').write_text(json.dumps(meta, ensure_ascii=False), 'utf-8')
    # 封面:随手拷一帧,没有就算了(app 会自己生成)
    frames = sorted((root / 'renders' / 'frames').glob('*.jpg'))
    src = frames[0] if frames else (images[0] if images else None)
    if src:
        shutil.copy(src, out_dir / 'draft_cover.jpg')
    print(f"✓ 草稿已写出:{out_dir}")
    print('  打开剪映 → 草稿列表应出现「%s」;若提示缺文件/打不开,回来改 build_jianying_draft.py' % name)
    print('  在里面试:①滤镜·胶片类 ②文本→朗读·解说音色 ③转场/贴纸')
    return 0


if __name__ == '__main__':
    sys.exit(main())
