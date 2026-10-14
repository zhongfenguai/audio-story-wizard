"""解析实际合成引擎和克隆参考，防止同一音色 ID 沿用过期原声。"""
import hashlib
import json
import os
from pathlib import Path
import urllib.parse
import urllib.request


def generation_context(api, profile_id):
    """缓存身份取实际模型、参考声音和参考文字，服务读取失败时停止。"""
    def read(path, binary=False):
        with urllib.request.urlopen(api.rstrip('/') + path, timeout=30) as response:
            data = response.read()
        return data if binary else json.loads(data)

    state = read('/engines/tts')
    profile_path = '/profiles/' + urllib.parse.quote(profile_id, safe='')
    profile = read(profile_path)
    engine, model = state.get('active'), state.get('active_model')
    if not engine or not model:
        raise RuntimeError('合成引擎或模型未就绪，无法确定缓存身份')
    reference = read(profile_path + '/audio', binary=True)
    hub = Path(os.environ.get('HF_HUB_CACHE') or
        Path(os.environ.get('HF_HOME', str(Path.home() / '.cache/huggingface'))) / 'hub')
    revision_file = hub / ('models--' + model.replace('/', '--')) / 'refs/main'
    revision = revision_file.read_text().strip() if revision_file.is_file() else None
    if not revision:
        raise RuntimeError('无法确定已下载模型版本，拒绝复用身份不明的配音缓存')
    return {'engine': engine, 'model': model, 'revision': revision,
        'reference_sha256': hashlib.sha256(reference).hexdigest(),
        'ref_text': profile.get('ref_text') or '', 'instruct': profile.get('instruct') or '',
        'language': profile.get('language'), 'normalization': 'spoken-zero-v1'}


def context_hash(context):
    return hashlib.sha256(json.dumps(context, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
