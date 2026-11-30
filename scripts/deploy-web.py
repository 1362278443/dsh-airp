#!/usr/bin/env python3
"""Build, install and restart the existing local DSH Web profile.

The freshly packed tarball is installed through `dsh plugin` (pnpm), the profile's
`dsh.profile.bundles` list is kept in sync, and the running `dsh web` process is
restarted with the command line and environment it was started with.

Probe the local AIRP endpoint directly once the Web port is ready. A protected
profile can fall back to the fresh startup token, without a DSH Pocket login.
"""

from contextlib import closing
import http.cookiejar
import json
import os
from pathlib import Path
import re
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def run(command, cwd, capture=False):
    return subprocess.run(command, cwd=cwd, check=True, text=True,
                          stdout=subprocess.PIPE if capture else None)


def read_process(pid):
    proc = Path('/proc') / str(pid)
    args = [value.decode() for value in (proc / 'cmdline').read_bytes().split(b'\0') if value]
    env = dict(value.decode().split('=', 1) for value in (proc / 'environ').read_bytes().split(b'\0') if b'=' in value)
    return {'pid': pid, 'args': args, 'env': env, 'cwd': os.readlink(proc / 'cwd'), 'exe': os.readlink(proc / 'exe')}


def find_web_process(home):
    matches = []
    for proc in Path('/proc').iterdir():
        if not proc.name.isdigit(): continue
        try:
            info = read_process(int(proc.name))
        except (OSError, ValueError, UnicodeError):
            continue  # Other users' processes and processes that already exited.
        args = info['args']
        if len(args) < 3: continue
        if args[2] != 'web':
            if '--profile' not in args: continue
            profile_at = args.index('--profile')
            if profile_at + 1 >= len(args) or args[profile_at + 1] != 'web': continue
        entry = Path(args[1])
        if entry.name != 'dsh' and not (entry.name == 'bin.js' and entry.parent.parent.name == 'dsh'): continue
        env = info['env']
        process_home = Path(env.get('DSH_HOME', str(Path(env.get('HOME', str(Path.home()))) / '.dsh'))).resolve()
        if process_home == home.resolve(): matches.append(info)
    if len(matches) != 1:
        raise RuntimeError(f'找到 {len(matches)} 个对应的 DSH Web 进程，需要先启动且仅运行一个 web profile。')
    return matches[0]


def url_base(info):
    """Resolve the app URL from DSH_WEB_URL, then the process command line."""
    override = os.environ.get('DSH_WEB_URL')
    if override: return override.rstrip('/')
    args = info['args']
    port = 3080
    for index, value in enumerate(args):
        if value == '--port' and index + 1 < len(args):
            port = int(args[index + 1])
        elif value.startswith('--port='):
            port = int(value.split('=', 1)[1])
    return f'http://127.0.0.1:{port}'


def airp_activity(home):
    """Running generations recorded by AIRP, read straight from its database."""
    database = home / 'airp/airp.sqlite'
    if not database.is_file(): return 0, 0
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        attempts = db.execute("SELECT COUNT(*) FROM attempts WHERE status='running'").fetchone()[0]
        sessions = db.execute("SELECT COUNT(*) FROM sessions WHERE active_attempt_id IS NOT NULL").fetchone()[0]
    return attempts, sessions


def wait_idle(home, timeout=300):
    deadline = time.monotonic() + timeout
    announced = False
    while True:
        attempts, sessions = airp_activity(home)
        if attempts == sessions == 0: return
        if not announced:
            print('有生成中的 AIRP 请求，等待结束后继续（Ctrl+C 可取消）…', flush=True)
            announced = True
        if time.monotonic() >= deadline:
            raise RuntimeError('等待生成结束超时，未停止 DSH；请稍后重新执行。')
        time.sleep(2)


def verify_files(source, installed):
    files = [path for path in source.rglob('*') if path.is_file()]
    if not files: raise RuntimeError('构建目录为空。')
    for path in files:
        target = installed / path.relative_to(source)
        if not target.is_file() or path.read_bytes() != target.read_bytes():
            raise RuntimeError(f'安装文件与构建不一致：{path.relative_to(source)}')
    return len(files)


def install_tarball(profile, package, offline):
    command = ['dsh', 'plugin', '--profile', 'web', 'add']
    if offline: command.append('--offline')
    command += ['--allow-build=esbuild', str(package)]
    try:
        run(command, profile)
    except subprocess.CalledProcessError:
        # pnpm before 12 has no --allow-build; esbuild's own postinstall is optional
        # there because the platform binary ships without a build script.
        if '--allow-build=esbuild' not in command: raise
        command.remove('--allow-build=esbuild')
        print('pnpm 不支持 --allow-build，改为直接安装…', flush=True)
        run(command, profile)


def ensure_bundle(profile, name):
    """`dsh plugin` forwards to pnpm only, so the bundle layer list is kept here."""
    manifest_path = profile / 'package.json'
    manifest = json.loads(manifest_path.read_text())
    bundles = manifest.setdefault('dsh', {}).setdefault('profile', {}).setdefault('bundles', [])
    if name in bundles: return False
    bundles.append(name)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')
    return True


def process_alive(pid):
    try:
        status = (Path('/proc') / str(pid) / 'status').read_text()
        return not any(line.startswith('State:') and 'Z' in line for line in status.splitlines())
    except FileNotFoundError:
        return False


def restart_process(info, log_path, reset_data_root=None, *, database_only=False):
    current = read_process(info['pid'])
    if current['args'] != info['args'] or current['cwd'] != info['cwd']:
        raise RuntimeError('DSH 进程已变化，取消重启；请重新执行。')
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_offset = log_path.stat().st_size if log_path.exists() else 0
    with log_path.open('ab', buffering=0) as log:
        os.kill(info['pid'], signal.SIGTERM)
        deadline = time.monotonic() + 20
        while process_alive(info['pid']):
            if time.monotonic() >= deadline: raise RuntimeError('旧 DSH 未正常退出，未启动重复进程。')
            time.sleep(.2)
        if reset_data_root is not None:
            scope = '聊天数据库' if database_only else '数据'
            print(f'清空已确认的 AIRP {scope}：{reset_data_root}', flush=True)
            command = ['node', str(Path(__file__).resolve().parent / 'reset-airp-test-data.mjs'), str(reset_data_root)]
            if database_only: command.append('--database-only')
            run(command, Path(__file__).resolve().parents[1])
        args = [info['exe'], os.path.realpath(info['args'][1]), *info['args'][2:]]
        return subprocess.Popen(args, cwd=info['cwd'], env=info['env'], stdin=subprocess.DEVNULL,
                                stdout=log, stderr=subprocess.STDOUT, start_new_session=True, close_fds=True), log_offset


def wait_listening(base, child, log_path, timeout=60):
    address = urllib.parse.urlsplit(base)
    host = address.hostname or '127.0.0.1'
    port = address.port or (443 if address.scheme == 'https' else 80)
    deadline = time.monotonic() + timeout
    while True:
        if child.poll() is not None: raise RuntimeError(f'DSH 启动退出，请查看 {log_path}')
        try:
            with socket.create_connection((host, port), timeout=2):
                return
        except OSError as error:
            if time.monotonic() >= deadline:
                raise RuntimeError(f'DSH 启动验证超时，请查看 {log_path}') from error
            time.sleep(.5)


def boot_token(log_path, offset):
    """The one-time console token the app prints when it starts, if it is there."""
    try:
        text = log_path.read_bytes()[offset:].decode(errors='replace')
    except OSError:
        return None
    tokens = re.findall(r'\?token=([A-Za-z0-9_\-]+)', text)
    return tokens[-1] if tokens else None


def probe_airp(base, opener):
    address = urllib.parse.urlsplit(base)
    origin = f'{address.scheme}://{address.netloc}'
    request = urllib.request.Request(base + '/api/airp/rpc', data=json.dumps({'op': 'bootstrap'}).encode(),
                                     headers={'Content-Type': 'application/json', 'Origin': origin})
    try:
        with opener.open(request, timeout=15) as response:
            if response.headers.get_content_type() != 'application/json': return False
            result = json.load(response)
    except urllib.error.HTTPError as error:
        if error.code not in (401, 403): raise
        error.close()
        return None
    except (json.JSONDecodeError, UnicodeDecodeError):
        return False
    value = result.get('value') if isinstance(result, dict) and result.get('ok') is True else None
    return isinstance(value, dict) and isinstance(value.get('sessions'), list)


def verify_airp(base, log_path=None, offset=0):
    """Probe AIRP directly; fall back to the startup token only if access is denied."""
    proxy = urllib.request.ProxyHandler({})
    result = probe_airp(base, urllib.request.build_opener(proxy))
    if result is not None or log_path is None: return result
    token = boot_token(log_path, offset)
    if not token: return None
    cookies = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(cookies))
    with opener.open(base + '/?token=' + urllib.parse.quote(token), timeout=10) as response:
        response.read()
    if not any(cookie.name.startswith('dsh-auth-') or cookie.name == 'dsh_pocket_token' for cookie in cookies):
        return None
    return probe_airp(base, opener)

def wait_airp_ready(base, log_path, offset, timeout=45):
    """Plugin routes register after the port opens; retry until AIRP answers or the wait expires."""
    deadline = time.monotonic() + timeout
    while True:
        try:
            return verify_airp(base, log_path, offset)
        except OSError:
            if time.monotonic() >= deadline: raise
            time.sleep(1)


def main():
    if sys.platform != 'linux': raise RuntimeError('此脚本用于当前 Linux DSH Web 环境。')
    flags = sys.argv[1:]
    unknown = [flag for flag in flags if flag not in ('--reset-airp-db', '--reset-airp-data', '--offline')]
    if unknown:
        raise RuntimeError('用法：deploy-web.py [--reset-airp-db | --reset-airp-data] [--offline]')
    reset_data = '--reset-airp-data' in flags
    reset_db = '--reset-airp-db' in flags
    if reset_data and reset_db: raise RuntimeError('请只选择一种 AIRP 重置范围。')
    offline = '--offline' in flags
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads((root / 'package.json').read_text())
    name = manifest['name']
    home = Path(os.environ.get('DSH_HOME', str(Path.home() / '.dsh'))).resolve()
    profile = home / 'profiles/web'
    if not (profile / 'package.json').is_file(): raise RuntimeError(f'Web profile 不存在：{profile}')
    info = find_web_process(home)
    base = url_base(info)
    print(f'目标：{profile}（{base}）', flush=True)

    print('1/5 构建插件…', flush=True)
    run(['npm', 'run', 'build'], root)
    print('2/5 打包…', flush=True)
    package = root / run(['npm', 'pack', '--silent'], root, capture=True).stdout.strip().splitlines()[-1]
    wait_idle(home)
    print('3/5 安装到 Web profile…', flush=True)
    install_tarball(profile, package, offline)
    installed = profile / 'node_modules' / name
    count = verify_files(root / 'lib', installed / 'lib')
    if ensure_bundle(profile, name):
        print(f'  已把 {name} 加入 dsh.profile.bundles', flush=True)
    wait_idle(home)
    print('4/5 重启 DSH Web…', flush=True)
    log_path = home / 'logs/deploy-web.log'
    child, offset = restart_process(info, log_path, home / 'airp' if reset_data or reset_db else None, database_only=reset_db)
    wait_listening(base, child, log_path)
    print('5/5 校验…', flush=True)
    airp = wait_airp_ready(base, log_path, offset)
    interface = {True: 'AIRP 接口正常', None: 'AIRP 接口未校验（访问需认证或被拒绝）', False: 'AIRP 接口未返回有效的 bootstrap 响应'}[airp]
    print(f'完成：{package.name}，{count} 个安装文件一致，DSH Web PID {child.pid}，端口已就绪，{interface}。', flush=True)
    print(f'启动日志：{log_path}', flush=True)
    if airp is False: sys.exit(1)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\n部署已取消。', file=sys.stderr); sys.exit(130)
    except subprocess.CalledProcessError as error:
        print(f'部署停止：{error.cmd[0]} 返回 {error.returncode}。', file=sys.stderr); sys.exit(error.returncode or 1)
    except (OSError, RuntimeError, ValueError, KeyError, sqlite3.Error) as error:
        if isinstance(error, urllib.error.HTTPError): error.close()
        print(f'部署失败：{error}', file=sys.stderr); sys.exit(1)
