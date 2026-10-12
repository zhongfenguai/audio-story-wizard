"""下载完整性与入账边界回归，不访问外部素材站。"""
import io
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


class Response(io.BytesIO):
    def __init__(self, body, status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {}


class TestMediaDownload(unittest.TestCase):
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
