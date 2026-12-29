"""Run the public site in one container: the API server, with nginx in front.

The host sets PORT and DATA_DIR. The site's limits come from
public-site.settings, and a variable set on the host wins over that file.
"""

import os
import re
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
NGINX_CONF = Path("/tmp/nginx.conf")

# A file instead of a port. The API can refuse an upload before it has read it
# ("wait 40 seconds"). On a port, closing the connection then cuts nginx off in
# the middle of sending, and the visitor only sees "error 502".
API_SOCKET = "/tmp/burnbox-api.sock"

# The container has 256 MB, and each open of a full-size file needs about 7 of
# them for a moment. The 16th request at once gets a quick 503.
MAX_REQUESTS = 16

# nginx ends its open transfers on SIGQUIT and cuts them off on SIGTERM.
# Windows, where only the tests run, has no SIGQUIT.
FINISH = getattr(signal, "SIGQUIT", signal.SIGTERM)


def with_settings(text: str, env: dict[str, str]) -> dict[str, str]:
    """`env` plus the settings in `text` that it doesn't have."""
    env = dict(env)
    for line in text.splitlines():
        if line.strip() and not line.startswith("#"):
            name, _, value = line.partition("=")
            if not env.get(name, "").strip():
                env[name] = value.strip()
    return env


def port_from(env: dict[str, str]) -> int:
    value = env.get("PORT") or "8080"
    if not (value.isdecimal() and 0 < int(value) < 65536):
        raise SystemExit("PORT must be a number from 1 to 65535")
    return int(value)


def storage_dir(env: dict[str, str]) -> Path:
    folder = Path(env.get("DATA_DIR") or "/no-app-storage")
    probe = folder / ".write-test"
    try:
        probe.write_bytes(b"")
        probe.unlink()
    except OSError as error:
        raise SystemExit(
            "Turn on app storage. Links are kept in the folder that DATA_DIR names, "
            f"and it can't be written to ({error.strerror})."
        ) from None
    return folder


def nginx_config(template: str, port: int) -> str:
    conf = template.replace("@PORT@", str(port)).replace("@API_SOCKET@", API_SOCKET)
    if left := re.search(r"@\w+@", conf):
        raise ValueError(f"{left[0]} in nginx.conf has no value")
    return conf


def wait_until_healthy(where: str, api: subprocess.Popen, seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while api.poll() is None and time.monotonic() < deadline:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(2)
            try:
                connection.connect(where)
                connection.sendall(b"GET /api/health HTTP/1.1\r\nHost: api\r\nConnection: close\r\n\r\n")
                if connection.recv(16).split()[1:2] == [b"200"]:
                    return True
            except OSError:
                pass
        time.sleep(0.1)
    return False


def end(program: subprocess.Popen, how: int, seconds: float) -> None:
    if program.poll() is None:
        program.send_signal(how)
        try:
            program.wait(seconds)
        except subprocess.TimeoutExpired:
            program.kill()
            program.wait()


def on_its_way(port: int) -> int:
    """How many bytes sent from `port` have not arrived yet."""
    try:
        connections = Path("/proc/net/tcp").read_text().splitlines()[1:]
    except OSError:
        return 0
    fields = [line.split() for line in connections]
    return sum(int(f[4].split(":")[0], 16) for f in fields if int(f[1].split(":")[1], 16) == port)


def supervise(api: subprocess.Popen, web: subprocess.Popen, port: int, *, stopping) -> int:
    """Wait for the host to stop the container (0), or for one of the two
    programs to end by itself (1, so that the host starts everything again)."""
    while api.poll() is None and web.poll() is None and not stopping():
        time.sleep(0.25)
    crashed = not stopping()
    # An open counts as soon as its answer is sent, so transfers may finish
    # first. The host kills everything 60 seconds after it asked to stop.
    seconds = 5 if crashed else 40
    deadline = time.monotonic() + seconds
    end(web, FINISH, seconds)
    # nginx is done once the system has taken its last bytes. What is still on
    # its way to a slow visitor then would be lost with the container.
    while on_its_way(port) and time.monotonic() < deadline:
        time.sleep(0.1)
    end(api, signal.SIGTERM, 10)
    return 1 if crashed else 0


def main() -> int:
    env = with_settings((HERE / "public-site.settings").read_text(encoding="utf-8"), os.environ)
    port = port_from(env)
    env["BURNBOX_DB"] = str(storage_dir(env) / "burnbox.db")
    NGINX_CONF.write_text(nginx_config((HERE / "nginx.conf").read_text(encoding="utf-8"), port))

    stops = []
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stops.append(True))

    # Without this, each thread of the server gets a memory pool of its own, and
    # what it frees stays in there. After a few full loads that was more than the
    # container has, and the system killed the server. Under a nonstop full load
    # the server needed 345 MB that way, and 132 MB with one pool for all threads.
    env.setdefault("MALLOC_ARENA_MAX", "1")

    # The flags are explained in backend/Dockerfile.
    api = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "--factory", "app.main:create_app",
         "--uds", API_SOCKET, "--workers", "1",
         "--no-access-log", "--no-proxy-headers", "--no-server-header",
         "--limit-concurrency", str(MAX_REQUESTS)],
        env=env,
    )
    if not wait_until_healthy(API_SOCKET, api, seconds=60):
        end(api, signal.SIGTERM, 10)
        return 1
    web = subprocess.Popen(["nginx", "-e", "stderr", "-c", str(NGINX_CONF)])
    return supervise(api, web, port, stopping=lambda: bool(stops))


if __name__ == "__main__":
    sys.exit(main())
