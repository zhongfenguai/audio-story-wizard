"""下载完整性与入账边界回归，不访问外部素材站。"""
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import media_download
import fetch_mixkit
import fetch_pixabay


class Response(io.BytesIO):
    def __init__(self, body, status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {}


class TestMediaDownload(unittest.TestCase):
    def test_byte_budget_rejects_declared_and_chunked_overflow_without_replacing_final(self):
        for headers in ({'Content-Length': '6'}, {}):
            with self.subTest(headers=headers), tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / 'clip.mp4'
                out.write_bytes(b'valid')
                with patch.object(media_download.urllib.request, 'urlopen', return_value=Response(b'abcdef', headers=headers)):
                    with self.assertRaisesRegex(IOError, '字节预算'):
                        media_download.download('https://example.test/clip', out, max_bytes=5)
                self.assertEqual(out.read_bytes(), b'valid')

    def test_search_keeps_sunset_tags_for_palette_measurement(self):
        args = SimpleNamespace(query='sunset', limit=1, min_duration=0,
                               min_height=1080, max_height=0, allow_low_res=False,
                               no_color_gate=False, allow_restricted=False,
                               orientation='all', check_color=True)
        video = {'id': 7, 'itemId': 7, 'tags': 'sunset, golden hour', 'duration': 12,
                 'pageURL': 'https://example.test/video', 'licenseType': 'free',
                 'videos': {'medium': {'url': 'https://example.test/clip', 'width': 1920,
                                        'height': 1080, 'thumbnail': 'https://example.test/thumb'}}}
        with patch.object(fetch_pixabay, '_api_key', return_value='fixture'), \
             patch.object(fetch_pixabay, '_get', return_value=json.dumps({'hits': [video]}).encode()), \
             patch.object(fetch_pixabay, 'precheck', return_value=(True, '通过')) as precheck, \
             redirect_stdout(io.StringIO()):
            fetch_pixabay.search(args)
        precheck.assert_called_once()
        with patch.object(fetch_mixkit, '_algolia', return_value={'hits': [video], 'nbPages': 1}), \
             patch.object(fetch_mixkit, '_hit_1080', return_value=('url', 12, 'page', 'thumb', ['sunset'])), \
             patch.object(fetch_mixkit, 'precheck', return_value=(True, '通过')) as precheck, \
             redirect_stdout(io.StringIO()):
            fetch_mixkit.search(args)
        precheck.assert_called_once()

    def test_complete_resume(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'clip.mp4'
            part = Path(str(out) + '.part')
            part.write_bytes(b'abc')
            response = Response(b'def', 206, {'Content-Range': 'bytes 3-5/6'})
            with patch.object(media_download.urllib.request, 'urlopen', return_value=response) as request:
                size, _ = media_download.download('https://example.test/clip', out)
            self.assertEqual(request.call_args[0][0].get_header('Range'), 'bytes=3-')
            self.assertEqual(size, 6)
            self.assertEqual(out.read_bytes(), b'abcdef')
            self.assertFalse(part.exists())

    def test_ignored_range_restarts(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'clip.mp4'
            Path(str(out) + '.part').write_bytes(b'old prefix')
            with patch.object(media_download.urllib.request, 'urlopen',
                              return_value=Response(b'new', headers={'Content-Length': '3'})):
                media_download.download('https://example.test/clip', out)
            self.assertEqual(out.read_bytes(), b'new')

    def test_short_response_keeps_previous_output_and_resume_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'clip.mp4'
            out.write_bytes(b'previous complete version')
            with patch.object(media_download.urllib.request, 'urlopen',
                              return_value=Response(b'ab', headers={'Content-Length': '6'})):
                with self.assertRaises(IOError):
                    media_download.download('https://example.test/clip', out)
            self.assertEqual(out.read_bytes(), b'previous complete version')
            self.assertEqual(Path(str(out) + '.part').read_bytes(), b'ab')

    def test_wrong_resume_range_does_not_append(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'clip.mp4'
            part = Path(str(out) + '.part')
            part.write_bytes(b'abc')
            with patch.object(media_download.urllib.request, 'urlopen',
                              return_value=Response(b'def', 206, {'Content-Range': 'bytes 0-2/6'})):
                with self.assertRaises(IOError):
                    media_download.download('https://example.test/clip', out)
            self.assertEqual(part.read_bytes(), b'abc')

    def test_probe_reads_only_one_byte_when_range_ignored(self):
        response = Response(b'x' * 4096, headers={'Content-Length': '4096'})
        with patch.object(fetch_mixkit.urllib.request, 'urlopen', return_value=response), \
             patch.object(response, 'read', wraps=response.read) as read:
            self.assertEqual(fetch_mixkit._probe('https://example.test/clip'), (200, 4096))
            read.assert_called_once_with(1)

    def test_rejected_download_does_not_enter_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            args = SimpleNamespace(out=tmp, episode='pool', ids=[1], force=False,
                                   allow_restricted=False, no_color_gate=True, allow_offcolor=False,
                                   dry_run=False, jobs=1, ledger=str(Path(tmp) / 'POOL.md'), min_height=1080)
            hit = {'licenseType': 'free', 'duration': 12, 'overviewData': {'video_1080_url': 'https://example.test/clip'}}
            with patch.object(fetch_mixkit, 'lookup', return_value=hit), \
                 patch.object(fetch_mixkit, '_probe', return_value=(403, 111)), \
                 patch.object(fetch_mixkit, 'append_ledger') as ledger, redirect_stdout(io.StringIO()):
                self.assertEqual(fetch_mixkit.fetch(args), 1)
            ledger.assert_not_called()


if __name__ == '__main__':
    unittest.main()
