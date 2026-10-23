#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""夸克素材提供器：有界目录索引、真实预览、可续传下载；选材与使用记录由 glm 管理。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from urllib.parse import parse_qs, urlencode, urlparse

import requests
from media_download import download

SKILL_ROOT = Path(__file__).resolve().parent.parent
IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.webp'}
VIDEO_EXTENSIONS = {'.mp4', '.mov', '.m4v', '.mkv', '.webm'}


class QuarkError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def read_config(config_path=None):
    config_path = config_path or os.environ.get('GLM_QUARK_CONFIG') or SKILL_ROOT / '.quark-materials.local.json'
    try:
        value = json.loads(Path(config_path).read_text())
        if not isinstance(value, dict):
            raise ValueError('config')
        return value
    except FileNotFoundError:
        return {}
    except (ValueError, OSError):
        raise QuarkError('CONFIG', '无法读取夸克本机配置，请检查 JSON 格式和文件权限')


def exec_quark_js(js_code):
    """只在既有夸克标签页执行同源请求，浏览器错误不回显会话信息。"""
    literal = json.dumps(js_code, ensure_ascii=False)
    script = f'''tell application "Google Chrome"
        repeat with w in windows
            repeat with t in tabs of w
                if URL of t starts with "https://pan.quark.cn/" then
                    return execute t javascript {literal}
                end if
            end repeat
        end repeat
        return "__GLM_NO_QUARK_TAB__"
    end tell'''
    try:
        result = subprocess.run(['osascript', '-e', script], capture_output=True, text=True, timeout=25)
        if result.returncode == 0 and result.stdout.strip() == '__GLM_NO_QUARK_TAB__':
            # 缺少页面可自动恢复；登录或浏览器执行权限仍由真实会话决定。
            subprocess.run(['open', '-a', 'Google Chrome', 'https://pan.quark.cn/'], capture_output=True, timeout=10)
            for _ in range(6):
                time.sleep(0.5)
                result = subprocess.run(['osascript', '-e', script], capture_output=True, text=True, timeout=25)
                if result.returncode == 0 and result.stdout.strip() != '__GLM_NO_QUARK_TAB__':
                    break
        if result.returncode == 0 and result.stdout.strip() and result.stdout.strip() != '__GLM_NO_QUARK_TAB__':
            return result.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        pass
    raise QuarkError('SESSION', '无法使用夸克浏览器会话：请检查 Chrome 登录状态及 Apple Events JavaScript 权限')


class QuarkShareClient:
    """个人网盘与公开分享使用独立根节点和鉴权，失败不跨命名空间回退。"""
    def __init__(self, share_url=None, passcode='', config=None):
        self.config = read_config() if config is None else config
        self.mode = 'share' if share_url else self.config.get('mode', 'account')
        if self.mode not in ('account', 'share'):
            raise QuarkError('CONFIG', '夸克 mode 只支持 account 或 share')
        self.share_url = share_url or self.config.get('share_url', '')
        self.pwd_id, self.initial_pdir = self._parse_url(self.share_url)
        self.passcode = passcode or self.config.get('passcode', '')
        self.stoken = None
        self.headers = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://pan.quark.cn/'}
        self.session = requests.Session() if self.mode == 'share' else None
        self._share_visited = False

    def _ensure_share_session(self):
        if self.mode != 'share' or self._share_visited:
            return
        try:
            self.session.get(self.share_url, headers=self.headers, timeout=15)
        except requests.RequestException as error:
            raise QuarkError('NETWORK', '夸克分享页会话建立失败，请检查分享地址或网络') from error
        self._share_visited = True

    @staticmethod
    def _parse_url(url):
        if not url:
            return '', '0'
        parsed = urlparse(url)
        if parsed.hostname != 'pan.quark.cn':
            raise QuarkError('CONFIG', '夸克分享地址必须属于 pan.quark.cn')
        match = re.search(r'/s/([A-Za-z0-9]+)', parsed.path)
        if not match:
            raise QuarkError('CONFIG', '夸克分享地址缺少分享标识')
        folder = re.search(r'/(?:share|all)/([A-Za-z0-9]+)', parsed.fragment)
        query = parse_qs(parsed.query)
        return match[1], folder[1] if folder else query.get('pdir_fid', ['0'])[0]

    def _request(self, route, payload=None, query=None):
        params = {'pr': 'ucpro', 'fr': 'pc', **(query or {})}
        endpoint = '/1/clouddrive/' + route + '?' + urlencode(params)
        try:
            if self.mode == 'account':
                body = json.dumps(payload) if payload is not None else None
                js = ('var x = new XMLHttpRequest();'
                      f'x.open({json.dumps("POST" if body else "GET")},{json.dumps(endpoint)},false);'
                      'x.setRequestHeader("Content-Type","application/json");'
                      f'x.send({json.dumps(body)});x.responseText;')
                data = json.loads(exec_quark_js(js))
            else:
                self._ensure_share_session()
                response = self.session.request('POST' if payload is not None else 'GET',
                    'https://pan.quark.cn' + endpoint, json=payload, headers=self.headers, timeout=15)
                if response.status_code in (401, 403):
                    raise QuarkError('AUTH', '夸克分享访问被拒绝，请检查分享权限或提取码')
                response.raise_for_status()
                data = response.json()
        except QuarkError:
            raise
        except requests.Timeout:
            raise QuarkError('TIMEOUT', '夸克请求超时，可重跑继续准备素材')
        except (requests.RequestException, ValueError):
            raise QuarkError('NETWORK', '夸克请求失败或返回无效响应')
        if str(data.get('code', 0)) != '0' or data.get('status', 200) not in (200, '200'):
            code = str(data.get('code', 'unknown'))
            raise QuarkError('API', f'夸克接口拒绝请求（错误码 {code}），请检查登录、节点权限或分享有效性')
        if not isinstance(data.get('data'), dict) and not isinstance(data.get('data'), list):
            raise QuarkError('API', '夸克响应缺少有效数据，不能判定为空目录')
        return data['data']

    def _ensure_token(self):
        if self.stoken:
            return
        if not self.pwd_id:
            raise QuarkError('CONFIG', '分享模式缺少 share_url')
        self._ensure_share_session()
        self.stoken = self._request('share/sharepage/token', {'pwd_id': self.pwd_id, 'passcode': self.passcode}).get('stoken')
        if not self.stoken:
            raise QuarkError('AUTH', '未取得夸克分享访问凭证')

    def resolve_folder(self, query=None):
        root = self.initial_pdir if self.mode == 'share' else self.config.get('root_fid')
        if not root:
            raise QuarkError('CONFIG', '缺少夸克根目录：设置 GLM_QUARK_CONFIG 或本机 .quark-materials.local.json')
        if not query or query in ('root', '0'):
            return root
        # 个人节点别名不能传入分享命名空间。
        aliases = self.config.get('folders', {}) if self.mode == 'account' else {}
        if query in aliases:
            entry = aliases[query]
            return entry['fid'] if isinstance(entry, dict) else entry
        if re.fullmatch(r'[0-9a-fA-F]{32}', query):
            return query
        matches = []
        for page in range(1, 21):
            result = self.list_page(root, page=page, page_size=100)
            matches.extend(item['fid'] for item in result['items'] if item.get('dir') and query == item.get('file_name'))
            if not result['more']:
                break
        if len(matches) != 1:
            raise QuarkError('FOLDER', '目录名称不存在、不唯一或超出检索范围，请指定有效节点标识')
        return matches[0]

    def list_page(self, folder_fid, page=1, page_size=100):
        query = {'pdir_fid': folder_fid, '_page': page, '_size': page_size}
        route = 'file/sort'
        if self.mode == 'share':
            self._ensure_token()
            query.update(pwd_id=self.pwd_id, stoken=self.stoken)
            route = 'share/sharepage/detail'
        data = self._request(route, query=query)
        items = data.get('list')
        if not isinstance(items, list):
            raise QuarkError('API', '夸克目录响应缺少 list，不能判定为无素材')
        total = data.get('metadata', {}).get('_total', data.get('_total'))
        more = page * page_size < int(total) if total is not None else len(items) == page_size
        return {'items': items, 'more': more, 'folder': folder_fid}

    def list_files(self, folder_fid, page=1, page_size=100):
        return self.list_page(folder_fid, page, page_size)['items']

    def index(self, folder=None, kind='all', query='', max_pages=60, max_items=400, max_seconds=120, cursor=None):
        """广度遍历目录和分页；报告预算耗尽，不能把未查完解释成没有素材。"""
        root = self.resolve_folder(folder)
        scope = [self.mode, self.pwd_id if self.mode == 'share' else '', root, kind, query]
        if cursor and cursor.get('scope') != scope:
            raise QuarkError('CURSOR', '索引续查范围与当前来源不一致，请重新索引')
        preferred = self.config.get(kind + '_folders', []) if not folder and self.mode == 'account' else []
        queue = list(cursor['queue']) if cursor else [(self.resolve_folder(alias), alias, 1) for alias in preferred] + [(root, '', 1)]
        visited, items, pages = set(), list(cursor.get('pending', [])) if cursor else [], 0
        started = time.monotonic()
        while queue and pages < max_pages and len(items) < max_items and time.monotonic() - started < max_seconds:
            fid, label, page = queue.pop(0)
            if (fid, page) in visited:
                continue
            visited.add((fid, page))
            result = self.list_page(fid, page)
            pages += 1
            children = []
            for entry in result['items']:
                name = entry.get('file_name', '')
                if entry.get('dir'):
                    children.append((entry['fid'], label + '/' + name, 1))
                    continue
                ext = Path(name).suffix.lower()
                media_kind = 'image' if ext in IMAGE_EXTENSIONS else 'video' if ext in VIDEO_EXTENSIONS else None
                if media_kind and kind in ('all', media_kind) and query in name:
                    items.append({'fid': entry['fid'], 'name': name, 'kind': media_kind,
                        'folder': fid, 'directory': label, 'size': entry.get('size'),
                        'width': entry.get('video_width') or entry.get('image_width'),
                        'height': entry.get('video_height') or entry.get('image_height')})
            if result['more']:
                queue.insert(0, (fid, label, page + 1))
            queue.extend(children)
            if kind == 'image':
                queue.sort(key=lambda node: 0 if re.search(r'图片|照片|壁纸|photo|image', node[1], re.I) else 1)
        return {'items': items[:max_items], 'pages': pages, 'complete': not queue and len(items) <= max_items,
                'stop_reason': 'complete' if not queue and len(items) <= max_items else 'budget', 'mode': self.mode,
                'continuation': {'scope': scope, 'queue': queue, 'pending': items[max_items:]} if queue or len(items) > max_items else None}

    def search_share(self, query, folder_fid=None, limit=30):
        return self.index(folder_fid, query=query, max_items=limit)['items']

    def get_download_url(self, fid):
        if self.mode == 'account':
            data = self._request('file/download', {'fids': [fid]})
        else:
            self._ensure_token()
            data = self._request('file/share/download', {'pwd_id': self.pwd_id, 'stoken': self.stoken, 'fids': [fid]})
        entries = data if isinstance(data, list) else data.get('list', [])
        if not entries or not entries[0].get('download_url'):
            raise QuarkError('DOWNLOAD', '夸克未签发下载地址，请检查会话和文件访问权限')
        return entries[0]

    def fetch_file(self, fid, out_dir, max_bytes=None):
        if not re.fullmatch(r'[0-9a-fA-F]{32}', fid):
            raise QuarkError('TARGET', '下载使用索引返回的精确 FID，不使用易混淆的序号或模糊文件名')
        info = self.get_download_url(fid)
        name = Path(info.get('file_name') or '').name
        ext = Path(name).suffix.lower()
        if ext not in IMAGE_EXTENSIONS | VIDEO_EXTENSIONS:
            raise QuarkError('FORMAT', '下载对象不是受支持的摄影图片或实拍视频')
        target = Path(out_dir) / f'quark_{fid}{ext}'
        target.parent.mkdir(parents=True, exist_ok=True)
        staging = target.with_name('.' + target.name)
        headers = dict(self.headers)
        if self.mode == 'account':
            headers['Cookie'] = exec_quark_js('document.cookie')
        elif self.session is not None:
            cookie = '; '.join(f'{item.name}={item.value}' for item in self.session.cookies)
            if cookie:
                headers['Cookie'] = cookie
        try:
            download(info['download_url'], staging, headers=headers, timeout=30, max_bytes=max_bytes)
        except Exception:
            raise QuarkError('DOWNLOAD', '素材下载未完整；临时文件已保留，重跑可续传')
        measured = probe_media(staging)
        os.replace(staging, target)
        digest = hashlib.sha256()
        with target.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        return {'path': str(target.resolve()), 'fid': fid, 'name': name, 'kind': 'image' if ext in IMAGE_EXTENSIONS else 'video',
                **measured, 'sha256': digest.hexdigest()}


def ffmpeg_path():
    binary = os.environ.get('GLM_FFMPEG') or shutil.which('ffmpeg')
    if not binary:
        try:
            import imageio_ffmpeg
            binary = imageio_ffmpeg.get_ffmpeg_exe()
        except ImportError:
            raise QuarkError('DEPENDENCY', '找不到 ffmpeg，请设置 GLM_FFMPEG')
    return binary


def probe_media(file):
    """规格来自真实文件，并完整解码验证；容器声明不能代替完整性检查。"""
    binary = ffmpeg_path()
    try:
        result = subprocess.run([binary, '-hide_banner', '-i', str(file)], capture_output=True, text=True, timeout=15)
        output = result.stderr
        size = re.search(r'Video:.*?\b(\d{2,6})x(\d{2,6})\b', output)
        duration = re.search(r'Duration: (\d+):(\d+):(\d+(?:\.\d+)?)', output)
        if not size:
            raise QuarkError('DECODE', '素材无法解码或没有有效画面')
        check = subprocess.run([binary, '-v', 'error', '-xerror', '-threads', '1', '-i', str(file), '-map', '0:v:0',
                                '-f', 'null', '-'], capture_output=True, timeout=60)
        if check.returncode != 0:
            raise QuarkError('DECODE', '素材存在解码错误，不提交正式文件')
        return {'width': int(size[1]), 'height': int(size[2]),
                'duration': sum(float(value) * scale for value, scale in zip(duration.groups(), (3600, 60, 1))) if duration else 0}
    except subprocess.TimeoutExpired:
        raise QuarkError('DECODE_TIMEOUT', '素材解码超时，保留候选并继续其他素材')


def preview_file(client, fid, out_dir):
    info = client.get_download_url(fid)
    target = Path(out_dir)
    target.mkdir(parents=True, exist_ok=True)
    frames = []
    # 远程抽帧只落盘图片；不把带签名链接或 Cookie 写进预览清单。
    headers = 'Referer: https://pan.quark.cn/\r\n'
    if client.mode == 'account':
        headers += 'Cookie: ' + exec_quark_js('document.cookie') + '\r\n'
    elif getattr(client, 'session', None) is not None:
        cookie = '; '.join(f'{item.name}={item.value}' for item in client.session.cookies)
        if cookie:
            headers += 'Cookie: ' + cookie + '\r\n'
    is_image = Path(info.get('file_name', '')).suffix.lower() in IMAGE_EXTENSIONS
    for index, second in enumerate((0,) if is_image else (0.1, 2, 5)):
        frame = target / f'{fid}_{index + 1}.jpg'
        try:
            seek = [] if is_image else ['-ss', str(second)]
            result = subprocess.run([ffmpeg_path(), '-v', 'error', '-y', '-headers', headers,
                *seek, '-i', info['download_url'], '-frames:v', '1', str(frame)], capture_output=True, timeout=20)
        except subprocess.TimeoutExpired:
            raise QuarkError('PREVIEW_TIMEOUT', '远程预览超时，可下载候选后本地审查')
        if result.returncode != 0 or not frame.exists():
            raise QuarkError('PREVIEW', '远程抽帧失败，可下载候选后本地审查')
        frames.append(str(frame.resolve()))
    measured = probe_media(frames[0])
    return {'fid': fid, 'frames': frames, 'width': measured['width'], 'height': measured['height']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    for command in ('list', 'index', 'search', 'preview', 'fetch'):
        item = sub.add_parser(command)
        item.add_argument('--config')
        item.add_argument('--url')
        item.add_argument('--passcode', default='')
        item.add_argument('--folder')
        item.add_argument('--json', action='store_true')
        if command in ('preview', 'fetch'):
            item.add_argument('fid')
            item.add_argument('-o', '--output', required=True)
        if command == 'fetch':
            item.add_argument('--max-bytes', type=int)
        if command in ('index', 'search'):
            if command == 'search':
                item.add_argument('query')
            item.add_argument('--kind', choices=('all', 'image', 'video'), default='all')
            item.add_argument('--max-pages', type=int, default=60)
            item.add_argument('--max-items', type=int, default=400)
            item.add_argument('--max-seconds', type=float, default=120)
            item.add_argument('--cursor-file')
        if command == 'list':
            item.add_argument('--page', type=int, default=1)
            item.add_argument('--size', type=int, default=100)
    args = parser.parse_args()
    try:
        client = QuarkShareClient(args.url, args.passcode, read_config(args.config))
        if args.command == 'list':
            result = client.list_page(client.resolve_folder(args.folder), args.page, args.size)
        elif args.command in ('index', 'search'):
            if min(args.max_pages, args.max_items, args.max_seconds) <= 0:
                raise QuarkError('BUDGET', '检索预算必须为正数')
            cursor = json.loads(Path(args.cursor_file).read_text()).get('continuation') if args.cursor_file else None
            result = client.index(args.folder, args.kind, getattr(args, 'query', ''), args.max_pages, args.max_items, args.max_seconds, cursor)
        elif args.command == 'fetch':
            result = client.fetch_file(args.fid, args.output, args.max_bytes)
        else:
            result = preview_file(client, args.fid, args.output)
        print(json.dumps({'ok': True, **result}, ensure_ascii=False))
        return 0
    except QuarkError as error:
        print(json.dumps({'ok': False, 'code': error.code, 'error': str(error)}, ensure_ascii=False))
        return 1
    except Exception:
        print(json.dumps({'ok': False, 'code': 'INTERNAL', 'error': '夸克素材操作失败；未提交成功结果'}, ensure_ascii=False))
        return 1


if __name__ == '__main__':
    sys.exit(main())
