"""Run the public site in one container: the API server, with nginx in front.

The host sets PORT and DATA_DIR. The site's limits come from
public-site.settings, and a variable set on the host wins over that file.
"""

import os
import re
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
NGINX_CONF = Path("/tmp/nginx.conf")

# The container has 256 MB. Each open of a full-size file needs a few MB for a
# moment, so more requests than this at once get a quick 503.
MAX_REQUESTS = 24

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


def api_port_for(port: int) -> int:
    return 8000 if port != 8000 else 8001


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


def nginx_config(template: str, port: int, api_port: int) -> str:
    conf = template.replace("@PORT@", str(port)).replace("@API_PORT@", str(api_port))
    if left := re.search(r"@\w+@", conf):
        raise ValueError(f"{left[0]} in nginx.conf has no value")
    return conf


def wait_until_healthy(url: str, api: subprocess.Popen, seconds: float) -> bool:
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + seconds
    while api.poll() is None and time.monotonic() < deadline:
        try:
            with direct.open(url, timeout=2):
                return True
        except OSError:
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


def supervise(api: subprocess.Popen, web: subprocess.Popen, *, stopping) -> int:
    """Wait for the host to stop the container (0), or for one of the two
    programs to end by itself (1, so that the host starts everything again)."""
    while api.poll() is None and web.poll() is None and not stopping():
        time.sleep(0.25)
    crashed = not stopping()
    # An open counts as soon as its answer is sent, so transfers may finish
    # first. The host kills everything 60 seconds after it asked to stop.
    end(web, FINISH, 5 if crashed else 40)
    end(api, signal.SIGTERM, 10)
    return 1 if crashed else 0


def main() -> int:
    env = with_settings((HERE / "public-site.settings").read_text(encoding="utf-8"), os.environ)
    port = port_from(env)
    api_port = api_port_for(port)
    env["BURNBOX_DB"] = str(storage_dir(env) / "burnbox.db")
    NGINX_CONF.write_text(nginx_config((HERE / "nginx.conf").read_text(encoding="utf-8"), port, api_port))

    stops = []
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stops.append(True))

    # The flags are explained in backend/Dockerfile.
    api = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "--factory", "app.main:create_app",
         "--host", "127.0.0.1", "--port", str(api_port), "--workers", "1",
         "--no-access-log", "--no-proxy-headers", "--no-server-header",
         "--limit-concurrency", str(MAX_REQUESTS)],
        env=env,
    )
    if not wait_until_healthy(f"http://127.0.0.1:{api_port}/api/health", api, seconds=60):
        end(api, signal.SIGTERM, 10)
        return 1
    web = subprocess.Popen(["nginx", "-e", "stderr", "-c", str(NGINX_CONF)])
    return supervise(api, web, stopping=lambda: bool(stops))


if __name__ == "__main__":
    sys.exit(main())
