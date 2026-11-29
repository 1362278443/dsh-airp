import http.server
import importlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
deploy = importlib.import_module('deploy-web')


class DeploymentTests(unittest.TestCase):
    def test_file_verification_rejects_missing_and_changed_files(self):
        with tempfile.TemporaryDirectory() as root:
            source, installed = Path(root) / 'lib', Path(root) / 'installed'
            source.mkdir(); installed.mkdir()
            (source / 'client.js').write_text('new client')
            with self.assertRaises(RuntimeError): deploy.verify_files(source, installed)
            (installed / 'client.js').write_text('old client')
            with self.assertRaises(RuntimeError): deploy.verify_files(source, installed)
            (installed / 'client.js').write_text('new client')
            self.assertEqual(deploy.verify_files(source, installed), 1)

    def test_airp_activity_counts_only_running_attempts_and_active_sessions(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root); (home / 'airp').mkdir()
            with sqlite3.connect(home / 'airp/airp.sqlite') as db:
                db.executescript('CREATE TABLE attempts(status TEXT); CREATE TABLE sessions(active_attempt_id TEXT, json TEXT);')
                db.executemany('INSERT INTO attempts VALUES(?)', [('running',), ('completed',)])
                db.executemany('INSERT INTO sessions VALUES(?,?)', [('active', '{}'), (None, json.dumps({'activeAttemptId': 'obsolete-json-field'}))])
            self.assertEqual(deploy.airp_activity(home), (1, 1))
            with self.assertRaisesRegex(RuntimeError, '等待生成结束超时'):
                deploy.wait_idle(home, timeout=0)
            with sqlite3.connect(home / 'airp/airp.sqlite') as db:
                db.execute("UPDATE attempts SET status='completed'")
                db.execute('UPDATE sessions SET active_attempt_id=NULL')
            deploy.wait_idle(home, timeout=0)

    def test_failed_command_propagates_its_exit_code(self):
        with self.assertRaises(subprocess.CalledProcessError) as error:
            deploy.run([sys.executable, '-c', 'raise SystemExit(7)'], Path.cwd())
        self.assertEqual(error.exception.returncode, 7)

    def test_process_discovery_and_restart_preserve_home_cwd_and_environment(self):
        for arguments in [('web',), ('--profile', 'web')]:
            with self.subTest(arguments=arguments):
                self.check_process_discovery_and_restart(arguments)

    def check_process_discovery_and_restart(self, arguments):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root); script = home / 'dsh/lib/bin.js'; script.parent.mkdir(parents=True)
            state = home / 'state'
            script.write_text('require("fs").writeFileSync(process.env.DEPLOY_TEST_STATE,process.env.DEPLOY_TEST_MARKER);process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000);')
            env = {**os.environ, 'DSH_HOME': str(home), 'DEPLOY_TEST_STATE': str(state), 'DEPLOY_TEST_MARKER': 'preserved'}
            child = subprocess.Popen(['node', str(script), *arguments], cwd=home, env=env)
            restarted = None
            try:
                for _ in range(100):
                    if state.exists(): break
                    time.sleep(.02)
                self.assertTrue(state.exists())
                info = deploy.find_web_process(home)
                self.assertEqual(info['pid'], child.pid)
                self.assertEqual(Path(info['cwd']), home)
                with self.assertRaises(RuntimeError): deploy.find_web_process(home / 'other')
                state.unlink()
                log_path = home / 'restart.log'
                log_path.write_bytes(b'previous log\n')
                restarted, offset = deploy.restart_process(info, log_path)
                self.assertEqual(offset, len(b'previous log\n'))
                child.wait(timeout=5)
                for _ in range(100):
                    if state.exists(): break
                    time.sleep(.02)
                self.assertEqual(state.read_text(), 'preserved')
                self.assertNotEqual(restarted.pid, child.pid)
                self.assertIsNone(restarted.poll())
            finally:
                if restarted is not None and restarted.poll() is None: restarted.terminate(); restarted.wait(timeout=5)
                if child.poll() is None: child.terminate(); child.wait(timeout=5)

    def test_explicit_reset_removes_airp_data_only_after_the_host_stops(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root); script = home / 'dsh/lib/bin.js'; script.parent.mkdir(parents=True)
            airp = home / 'airp'; (airp / 'resources/characters').mkdir(parents=True)
            native_log = airp / 'characters/workspace/history.jsonl'; native_log.parent.mkdir(parents=True)
            native_log.write_text('native history')
            for path in [airp / 'settings.json', airp / 'airp.sqlite', airp / 'resources/characters/old.json']:
                path.write_text('old AIRP data')
            state, stopped = home / 'state', home / 'stopped'
            script.write_text('const fs=require("fs");fs.writeFileSync(process.env.DEPLOY_TEST_STATE,JSON.stringify({old:fs.existsSync(process.env.DEPLOY_TEST_OLD),stopped:fs.existsSync(process.env.DEPLOY_TEST_STOPPED),marker:process.env.DEPLOY_TEST_MARKER}));process.on("SIGTERM",()=>{fs.writeFileSync(process.env.DEPLOY_TEST_STOPPED,"stopped");process.exit(0)});setInterval(()=>{},1000);')
            env = {**os.environ, 'DSH_HOME': str(home), 'DEPLOY_TEST_STATE': str(state), 'DEPLOY_TEST_STOPPED': str(stopped), 'DEPLOY_TEST_OLD': str(airp / 'settings.json'), 'DEPLOY_TEST_MARKER': 'preserved'}
            child = subprocess.Popen(['node', str(script), 'web'], cwd=home, env=env)
            restarted = None
            try:
                for _ in range(100):
                    if state.exists(): break
                    time.sleep(.02)
                self.assertTrue(json.loads(state.read_text())['old'])
                info = deploy.find_web_process(home)
                state.unlink()
                restarted, _offset = deploy.restart_process(info, home / 'restart.log', airp)
                child.wait(timeout=5)
                for _ in range(100):
                    if state.exists(): break
                    time.sleep(.02)
                self.assertEqual(json.loads(state.read_text()), {'old': False, 'stopped': True, 'marker': 'preserved'})
                self.assertFalse((airp / 'resources').exists())
                self.assertFalse((airp / 'airp.sqlite').exists())
                self.assertEqual(native_log.read_text(), 'native history')
            finally:
                if restarted is not None and restarted.poll() is None: restarted.terminate(); restarted.wait(timeout=5)
                if child.poll() is None: child.terminate(); child.wait(timeout=5)

    def test_bootstrap_uses_local_http_without_login_and_requires_an_airp_response(self):
        requests = []
        status, content_type, payload = 200, 'application/json', b'{"ok":true,"value":{"sessions":[]}}'

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                requests.append(('GET', self.path))
                self.send_error(404)
            def do_POST(self):
                body = self.rfile.read(int(self.headers['Content-Length']))
                requests.append(('POST', self.path, json.loads(body), self.headers.get('Origin'), self.headers.get('Cookie'), self.headers.get('Authorization')))
                self.send_response(status)
                self.send_header('Content-Type', content_type)
                self.end_headers()
                self.wfile.write(payload)

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            base = f'http://127.0.0.1:{server.server_port}'
            self.assertIs(deploy.verify_airp(base), True)
            for status in (401, 403):
                with self.subTest(status=status):
                    self.assertIsNone(deploy.verify_airp(base))
            status = 200
            for content_type, payload in (
                ('text/html', b'<html>DSH</html>'),
                ('application/json', b'not json'),
                ('application/json', b'{"ok":false}'),
                ('application/json', b'{"ok":true,"value":{}}'),
            ):
                with self.subTest(payload=payload):
                    self.assertIs(deploy.verify_airp(base), False)
            self.assertEqual(requests, [('POST', '/api/airp/rpc', {'op': 'bootstrap'}, base, None, None)] * 7)
        finally: server.shutdown(); server.server_close(); thread.join(timeout=5)


if __name__ == '__main__': unittest.main()
