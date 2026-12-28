"""deploy/start.py runs the API and nginx in the one-container image.

tests/image/check_image.py tests the finished image.
"""

import http.server
import importlib.util
import os
import re
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SETTINGS = (ROOT / "deploy" / "public-site.settings").read_text(encoding="utf-8")
TEMPLATE = (ROOT / "deploy" / "nginx.conf").read_text(encoding="utf-8")

spec = importlib.util.spec_from_file_location("start", ROOT / "deploy" / "start.py")
start = importlib.util.module_from_spec(spec)
spec.loader.exec_module(start)


# ---- settings --------------------------------------------------------------------------

def test_the_settings_file_is_used_and_the_host_can_override_it():
    env = start.with_settings("# note\r\nA=1\r\n\r\nB=2\nC=3\n", {"A": "5", "B": " ", "PATH": "/bin"})
    # An empty value counts as not set: it must not switch a limit off.
    assert env == {"A": "5", "B": "2", "C": "3", "PATH": "/bin"}


def test_the_server_knows_every_setting_and_accepts_its_value(store, monkeypatch):
    from app.main import create_app

    settings = start.with_settings(SETTINGS, {})
    readers = "".join((ROOT / p).read_text(encoding="utf-8") for p in ("backend/app/main.py", "frontend/site-settings.js"))
    assert [name for name in settings if name not in readers] == []
    for name, value in settings.items():
        monkeypatch.setenv(name, value)
    create_app(store=store)


def test_one_visitor_cannot_use_up_the_days_downloads():
    settings = start.with_settings(SETTINGS, {})
    all_day = 24 * int(settings["BURNBOX_CLIENT_EGRESS_BYTES_PER_HOUR"])
    assert all_day < int(settings["BURNBOX_MAX_EGRESS_BYTES_PER_DAY"]) / 2


def test_nginx_lets_the_largest_upload_through():
    settings = start.with_settings(SETTINGS, {})
    largest = (int(settings["BURNBOX_MAX_CONTENT_BYTES"]) + 4117 + 2) // 3 * 4 + 1024
    [megabytes] = re.findall(r"client_max_body_size (\d+)m;", TEMPLATE)
    assert largest <= int(megabytes) * 1024 * 1024 < 1.2 * largest


# ---- ports -----------------------------------------------------------------------------

@pytest.mark.parametrize("env, port", [({}, 8080), ({"PORT": ""}, 8080), ({"PORT": "3000"}, 3000)])
def test_the_host_picks_the_port(env, port):
    assert start.port_from(env) == port


@pytest.mark.parametrize("value", ["0", "65536", "http", "80 80"])
def test_a_wrong_port_stops_the_start(value):
    with pytest.raises(SystemExit, match="PORT"):
        start.port_from({"PORT": value})


def test_nginx_gets_its_port_and_the_way_to_the_api():
    conf = start.nginx_config(TEMPLATE, 3000)
    assert "listen 3000;" in conf
    assert f"proxy_pass http://unix:{start.API_SOCKET};" in conf
    assert not re.search(r"@\w+@", conf)


def test_a_placeholder_nobody_fills_stops_the_start():
    with pytest.raises(ValueError, match="@OTHER@"):
        start.nginx_config(TEMPLATE + "\n@OTHER@\n", 3000)


# ---- storage ---------------------------------------------------------------------------

def test_the_storage_folder_is_checked_and_left_clean(tmp_path):
    assert start.storage_dir({"DATA_DIR": str(tmp_path)}) == tmp_path
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("data_dir", [None, "", "missing"])
def test_without_storage_nothing_starts(tmp_path, data_dir):
    """Links in a folder that is lost with the container would vanish without a word."""
    env = {} if data_dir is None else {"DATA_DIR": data_dir and str(tmp_path / data_dir)}
    with pytest.raises(SystemExit, match="app storage"):
        start.storage_dir(env)


@pytest.mark.skipif(os.name == "nt" or getattr(os, "geteuid", lambda: 1)() == 0, reason="needs a folder this user can't write to")
def test_read_only_storage_stops_the_start(tmp_path):
    tmp_path.chmod(0o555)
    with pytest.raises(SystemExit, match="app storage"):
        start.storage_dir({"DATA_DIR": str(tmp_path)})


# ---- the two programs ------------------------------------------------------------------

def program(code):
    return subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)


RUNS = "import time; time.sleep(60)"
ENDS = "raise SystemExit(3)"
NOBODY = 9  # a port without visitors


@pytest.mark.parametrize("api, web", [(ENDS, RUNS), (RUNS, ENDS)])
def test_when_one_program_ends_the_other_is_stopped_too(api, web):
    programs = program(api), program(web)
    assert start.supervise(*programs, NOBODY, stopping=lambda: False) == 1
    assert all(p.returncode is not None for p in programs)


def test_a_stop_from_the_host_ends_both(monkeypatch):
    programs = program(RUNS), program(RUNS)
    assert start.supervise(*programs, NOBODY, stopping=lambda: True) == 0
    assert all(p.returncode is not None for p in programs)


@pytest.mark.skipif(os.name == "nt", reason="needs Unix signals")
def test_nginx_finishes_its_transfers_before_the_api_stops():
    """An open counts as soon as it is sent, so a restart must not cut it off."""
    prints_time = "import signal, sys, time\ndef end(*_):\n    time.sleep({wait}); print(time.time(), flush=True); sys.exit(0)\n" \
                  "signal.signal(signal.{signal}, end); print('ready', flush=True); time.sleep(60)"
    api = program(prints_time.format(signal="SIGTERM", wait=0))
    web = program(prints_time.format(signal="SIGQUIT", wait=0.5))
    for p in (api, web):
        assert p.stdout.readline() == "ready\n"
    assert start.supervise(api, web, NOBODY, stopping=lambda: True) == 0
    assert (api.returncode, web.returncode) == (0, 0)
    assert float(web.stdout.read()) < float(api.stdout.read())


@pytest.mark.skipif(os.name == "nt", reason="needs Unix signals and /proc")
def test_an_answer_has_arrived_before_the_container_ends():
    """nginx is done once the system has taken its last bytes. For a slow visitor
    many of them are still on their way then, and would end with the container."""
    size = 3_000_000
    web = program(f"""
import signal, socket
signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGQUIT])
server = socket.create_server(("127.0.0.1", 0))
print(server.getsockname()[1], flush=True)
visitor, _ = server.accept()
visitor.sendall(bytes({size}))
visitor.close()
signal.sigwait([signal.SIGQUIT])
""")
    port = int(web.stdout.readline())
    visitor = socket.socket()
    visitor.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
    visitor.connect(("127.0.0.1", port))
    got = []

    def read_slowly():
        while part := visitor.recv(65536):
            got.append(len(part))
            time.sleep(len(part) / 2_000_000)

    reader = threading.Thread(target=read_slowly)
    reader.start()
    assert start.supervise(program(RUNS), web, port, stopping=lambda: True) == 0
    arrived = sum(got)
    reader.join()
    visitor.close()
    assert arrived > size - 100_000


def test_a_program_that_ignores_the_stop_is_ended_anyway():
    code = "import signal, time\nfor s in ('SIGTERM', 'SIGQUIT'):\n    hasattr(signal, s) and signal.signal(getattr(signal, s), signal.SIG_IGN)\n" \
           "print('ready', flush=True); time.sleep(60)"
    p = program(code)
    assert p.stdout.readline() == "ready\n"
    began = time.monotonic()
    start.end(p, signal.SIGTERM, seconds=0.3)
    assert p.returncode is not None and time.monotonic() - began < 10


# ---- nginx waits for the API -----------------------------------------------------------

@pytest.mark.skipif(not hasattr(socket, "AF_UNIX"), reason="needs Unix sockets")
@pytest.mark.parametrize("status, healthy", [(200, True), (503, False)])
def test_it_waits_for_a_healthy_api(tmp_path, status, healthy):
    class Health(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(status if self.path == "/api/health" else 404)
            self.end_headers()

        def log_message(self, *args):
            pass

    where = str(tmp_path / "api")
    api = program(RUNS)
    try:
        assert not start.wait_until_healthy(where, api, seconds=0.3)
        with socketserver.UnixStreamServer(where, Health) as server:
            threading.Thread(target=server.serve_forever).start()
            assert start.wait_until_healthy(where, api, seconds=1) is healthy
            server.shutdown()
    finally:
        api.kill()


def test_it_stops_waiting_when_the_api_is_gone():
    api = program(ENDS)
    api.wait()
    began = time.monotonic()
    assert not start.wait_until_healthy("nowhere", api, seconds=30)
    assert time.monotonic() - began < 10
