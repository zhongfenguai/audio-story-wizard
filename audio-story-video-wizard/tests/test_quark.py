"""夸克提供器的目录边界、分页、失败语义和下载提交验证。"""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
from fetch_quark import QuarkShareClient, QuarkError, exec_quark_js

ROOT = 'a' * 32
CHILD = 'b' * 32
FID = 'c' * 32


class TestQuark(unittest.TestCase):
    def test_missing_browser_tab_is_opened_before_retrying_existing_session(self):
        outputs = [SimpleNamespace(returncode=0, stdout='__GLM_NO_QUARK_TAB__'),
                   SimpleNamespace(returncode=0, stdout=''),
                   SimpleNamespace(returncode=0, stdout='{"code":0,"data":{}}')]
        with patch('fetch_quark.subprocess.run', side_effect=outputs) as execute, patch('fetch_quark.time.sleep'):
            self.assertIn('"code":0', exec_quark_js('example'))
        self.assertEqual(execute.call_args_list[1].args[0][:2], ['open', '-a'])

    def client(self):
        return QuarkShareClient(config={'mode': 'account', 'root_fid': ROOT})

    def test_share_never_uses_personal_root(self):
        client = QuarkShareClient('https://pan.quark.cn/s/example', config={'root_fid': ROOT})
        self.assertEqual(client.mode, 'share')
        self.assertEqual(client.resolve_folder(), '0')

    def test_share_mode_never_calls_browser_session(self):
        client = QuarkShareClient('https://pan.quark.cn/s/example', config={})

        def response(payload):
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: payload)

        responses = [
            response({'code': 0, 'status': 200, 'data': {'stoken': 'token'}}),
            response({'code': 0, 'status': 200, 'data': {'list': [], 'metadata': {'_total': 0}}}),
        ]
        client._share_visited = True
        with patch.object(client.session, 'request', side_effect=responses) as request, \
             patch('fetch_quark.exec_quark_js', side_effect=AssertionError('browser session used')):
            result = client.list_page('0')
        self.assertEqual(result['items'], [])
        self.assertEqual(request.call_count, 2)

    def test_share_download_uses_file_share_download_route(self):
        client = QuarkShareClient('https://pan.quark.cn/s/example', config={})
        client.stoken = 'token'
        with patch.object(QuarkShareClient, '_request', return_value=[{'file_name': 'a.jpg', 'download_url': 'https://example.com/a.jpg'}]) as request:
            info = client.get_download_url(FID)
        self.assertEqual(info['file_name'], 'a.jpg')
        self.assertEqual(request.call_args.args[0], 'file/share/download')

    def test_share_url_folder(self):
        self.assertEqual(QuarkShareClient._parse_url('https://pan.quark.cn/s/example#/list/share/' + CHILD), ('example', CHILD))
        with self.assertRaises(QuarkError):
            QuarkShareClient._parse_url('https://example.com/s/example')

    def test_unknown_folder_is_not_silently_root(self):
        with patch.object(QuarkShareClient, 'list_page', return_value={'items': [], 'more': False}):
            with self.assertRaises(QuarkError) as error:
                self.client().resolve_folder('missing')
        self.assertEqual(error.exception.code, 'FOLDER')

    def test_nested_and_paginated_images_are_discovered(self):
        def listing(fid, page=1, page_size=100):
            if fid == ROOT:
                return {'items': [{'fid': CHILD, 'file_name': '照片', 'dir': True}], 'more': False}
            if page == 1:
                return {'items': [{'fid': FID, 'file_name': 'small.jpg'}], 'more': True}
            return {'items': [{'fid': 'd' * 32, 'file_name': 'large.png'}], 'more': False}
        with patch.object(QuarkShareClient, 'list_page', side_effect=listing):
            result = self.client().index(kind='image')
        self.assertEqual([item['name'] for item in result['items']], ['small.jpg', 'large.png'])
        self.assertEqual(result['pages'], 3)
        self.assertTrue(result['complete'])

    def test_budget_exhaustion_is_reported(self):
        with patch.object(QuarkShareClient, 'list_page', return_value={'items': [], 'more': True}):
            result = self.client().index(max_pages=2)
        self.assertFalse(result['complete'])
        self.assertEqual(result['stop_reason'], 'budget')
        self.assertEqual(result['pages'], 2)

    def test_index_continuation_keeps_unreturned_files_and_remaining_pages(self):
        def listing(fid, page=1, page_size=100):
            return {'items': [{'fid': str(page) + str(i), 'file_name': f'{page}-{i}.jpg'} for i in range(3)], 'more': page == 1}
        with patch.object(QuarkShareClient, 'list_page', side_effect=listing):
            client = self.client()
            first = client.index(kind='image', max_items=2)
            second = client.index(kind='image', max_items=4, cursor=first['continuation'])
        self.assertEqual([item['name'] for item in first['items']], ['1-0.jpg', '1-1.jpg'])
        self.assertEqual([item['name'] for item in second['items']], ['1-2.jpg', '2-0.jpg', '2-1.jpg', '2-2.jpg'])
        self.assertTrue(second['complete'])

    def test_auth_and_malformed_responses_are_not_empty_directories(self):
        for response in ({'code': 401, 'data': {}}, {'code': 0, 'data': {}}, {'code': 0}):
            with patch('fetch_quark.exec_quark_js', return_value=json.dumps(response)):
                with self.assertRaises(QuarkError):
                    self.client().list_page(ROOT)

    def test_fetch_probes_actual_file_and_keeps_final_on_decode_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / f'quark_{FID}.mp4'
            target.write_bytes(b'previous-valid-file')
            def fake_download(url, output, **kwargs):
                Path(output).write_bytes(b'bad-new-file')
            with patch.object(QuarkShareClient, 'get_download_url', return_value={'file_name': 'clip.mp4', 'download_url': 'https://example.com/media'}), \
                 patch('fetch_quark.exec_quark_js', return_value=''), \
                 patch('fetch_quark.download', side_effect=fake_download), \
                 patch('fetch_quark.probe_media', side_effect=QuarkError('DECODE', 'invalid')):
                with self.assertRaises(QuarkError):
                    self.client().fetch_file(FID, tmp)
            self.assertEqual(target.read_bytes(), b'previous-valid-file')

    def test_missing_dimensions_are_not_fabricated(self):
        with patch.object(QuarkShareClient, 'list_page', return_value={'items': [{'fid': FID, 'file_name': 'clip.mp4'}], 'more': False}):
            item = self.client().index()['items'][0]
        self.assertIsNone(item['width'])
        self.assertIsNone(item['height'])


if __name__ == '__main__':
    unittest.main()
