"""Checks the image of the public site (Dockerfile in the repository root).

    docker build -t burnbox-public .
    python tests/image/check_image.py burnbox-public

The container gets a quarter of a processor, as on the host, and 210 of the
host's 256 MB, so that some are left over. Its disk is read-only, and it runs
under a user id it doesn't know. Needs Docker and nothing else, and takes a
minute or two.
"""

import base64
import gzip
import http.client
import itertools
import json
import os
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

IMAGE = sys.argv[1]
NAME = f"burnbox-check-{os.getpid()}"
MB = 1024 * 1024
FULL_SIZE = 2 * MB + 4117  # the largest file, encrypted: with its header and tag

port = 0
ids = []  # of every link, to look for them in the log
visitors = itertools.count(1)


def docker(*args, ok=True):
    done = subprocess.run(["docker", *args], capture_output=True, encoding="utf-8", errors="replace")
    if ok and done.returncode:
        raise SystemExit(f"docker {args[0]}: {done.stderr.strip()}")
    return done.stdout + done.stderr


def call(method, path, body=None, visitor=None, forged=""):
    """One request as the host's proxy passes it on: the visitor's address comes
    last in X-Forwarded-For, after whatever the visitor put there."""
    if not visitor:
        number = next(visitors)
        visitor = f"198.18.{number // 256}.{number % 256}"
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
    try:
        connection.request(method, path, body and json.dumps(body), {
            "Content-Type": "application/json", "Accept-Encoding": "gzip",
            "X-Forwarded-For": f"{forged}, {visitor}" if forged else visitor})
        answer = connection.getresponse()
        return answer.status, answer.headers, answer.read()
    finally:
        connection.close()


def paste(size=64, **changes):
    return {"ciphertext": base64.b64encode(os.urandom(size)).decode(), "iv": base64.b64encode(os.urandom(12)).decode(),
            "has_password": False, "expires_in_seconds": 3600, "max_views": 1, **changes}


def create(**changes):
    body = paste(**changes)
    status, _, answer = call("POST", "/api/pastes", body)
    assert status == 201, status
    ids.append(json.loads(answer)["id"])
    return ids[-1], body["ciphertext"]


def read(id, **how):
    return call("GET", f"/api/pastes/{id}", **how)


def wait_until_up():
    global port
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline and docker("inspect", "-f", "{{.State.Running}}", NAME).strip() == "true":
        try:
            port = int(docker("port", NAME, "3000", ok=False).split(":")[-1])
            if call("GET", "/api/health")[0] == 200:
                return
        except (OSError, ValueError, http.client.HTTPException):
            pass
        time.sleep(0.2)
    raise SystemExit("The site did not start:\n" + docker("logs", NAME, ok=False))


# ---- the checks, in this order -----------------------------------------------------------

def the_image_is_small_enough():
    """The host takes 300 MB. This counts the files as they are on disk."""
    docker("create", "--name", f"{NAME}-files", IMAGE)
    try:
        export = subprocess.Popen(["docker", "export", f"{NAME}-files"], stdout=subprocess.PIPE)
        size = sum(len(part) for part in iter(lambda: export.stdout.read(MB), b""))
    finally:
        docker("rm", f"{NAME}-files")
    assert 50 * MB < size < 300 * 1_000_000, size
    return f"{size / 1_000_000:.0f} MB"


def without_storage_it_says_what_to_do():
    assert "Turn on app storage" in docker("run", "--rm", IMAGE, ok=False)


def it_starts():
    # Without "nocopy" Docker would give the empty volume the image's rights again at every start.
    docker("run", "--rm", "--user", "0", "-v", f"{NAME}:/data:nocopy", IMAGE, "python", "-c", "import os; os.chmod('/data', 0o777)")
    docker("run", "-d", "--name", NAME, "--memory", "210m", "--memory-swap", "210m", "--cpus", "0.25",
           "--read-only", "-v", "/tmp", "--user", "12345:12345", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
           "-v", f"{NAME}:/data:nocopy", "-e", "DATA_DIR=/data", "-e", "PORT=3000", "-p", "127.0.0.1::3000", IMAGE)
    began = time.monotonic()
    wait_until_up()
    return f"{time.monotonic() - began:.1f} s"


def the_page_comes_with_its_headers():
    pages = [call("GET", path) for path in ("/", "/new", "/report", f"/p/{'A' * 22}")]
    for status, headers, page in pages:
        assert status == 200 and page == pages[0][2] and b"burnbox" in page
        assert "frame-ancestors 'none'" in headers["Content-Security-Policy"]
        assert headers["Cache-Control"] == "no-store" and headers["Referrer-Policy"] == "no-referrer"
    script = pages[0][2].decode().split('src="/assets/')[1].split('"')[0]
    status, headers, code = call("GET", f"/assets/{script}")
    assert status == 200 and "javascript" in headers["Content-Type"]
    assert headers["Content-Encoding"] == "gzip" and "Content-Security-Policy" in headers
    assert b"maxContentBytes:2097152" in gzip.decompress(code), "this is not the public site's page"
    status, headers, _ = call("GET", "/assets/none.js")
    assert status == 404 and "Content-Security-Policy" in headers


def a_link_works_as_often_as_allowed():
    id, ciphertext = create(max_views=2)
    assert [read(id)[0] for _ in range(3)] == [200, 200, 404]
    id, ciphertext = create(size=FULL_SIZE, max_views=5)
    assert json.loads(read(id)[2])["ciphertext"].rstrip("=") == ciphertext.replace("+", "-").replace("/", "_").rstrip("=")


def the_limits_hold():
    refused = [call("POST", "/api/pastes", paste(**too_much))[0] for too_much in
               ({"size": FULL_SIZE + 1}, {"size": 3 * MB}, {"expires_in_seconds": 3601}, {"max_views": 6})]
    assert refused == [413, 413, 422, 422], refused


def a_reported_link_is_gone():
    id, _ = create(max_views=5)
    assert call("POST", "/api/reports", {"id": id})[0] == 202
    assert read(id)[0] == 404


def visitors_are_counted_one_by_one():
    """Whatever a visitor writes into the header, the host's entry counts."""
    missing = "A" * 22
    answers = [read(missing, visitor="203.0.113.5", forged=f"192.0.2.{n}")[0] for n in range(31)]
    assert answers == [404] * 30 + [429], answers
    assert read(missing, visitor="203.0.113.6", forged="203.0.113.5")[0] == 404


def an_early_refusal_reaches_the_visitor():
    """After 10 uploads in a minute the server refuses the next ones unread.
    nginx is still sending then, and sometimes can only say that it is busy."""
    answers = [call("POST", "/api/pastes", paste(size=FULL_SIZE), visitor="203.0.113.7") for _ in range(20)]
    codes = [status for status, _, _ in answers]
    assert codes[:10] == [201] * 10 and set(codes[10:]) <= {429, 503} and codes.count(429) >= 8, codes
    assert all(int(headers["Retry-After"]) > 0 for _, headers, _ in answers[10:])


def slow_uploads_block_only_their_sender():
    body = json.dumps(paste(size=MB)).encode()
    slow = []
    try:
        for _ in range(12):
            connection = socket.create_connection(("127.0.0.1", port))
            connection.sendall(b"POST /api/pastes HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 203.0.113.8\r\n"
                               b"Content-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body) + body[:1000])
            slow.append(connection)
        time.sleep(1)
        assert read("A" * 22, visitor="203.0.113.8")[0] == 429
        create()
    finally:
        for connection in slow:
            connection.close()


def full_loads_fit_into_the_memory():
    """More opens and uploads at once than the server takes, all of full size.
    Three times in a row: memory that the server doesn't reuse adds up."""
    waited = []
    for _ in range(3):
        links = [create(size=FULL_SIZE, max_views=5) for _ in range(8)]
        big = paste(size=FULL_SIZE)
        with ThreadPoolExecutor(48) as pool:
            opens = [pool.submit(read, id) for id, _ in links * 5]
            uploads = [pool.submit(call, "POST", "/api/pastes", big) for _ in range(8)]
            opened, uploaded = ([job.result()[0] for job in jobs] for jobs in (opens, uploads))
        assert set(opened) <= {200, 503} and set(uploaded) <= {201, 503}, (opened, uploaded)
        # "Busy" must not cost an open: what was refused can still be opened.
        for id, _ in links:
            while (status := read(id)[0]) == 200:
                opened.append(status)
            assert status == 404, status
        assert opened.count(200) == 40, opened
        waited.append(f"{opened.count(503)} + {uploaded.count(503)}")
    events = docker("exec", NAME, "cat", "/sys/fs/cgroup/memory.events")
    assert "oom_kill 0" in events, events
    assert docker("inspect", "-f", "{{.RestartCount}} {{.State.OOMKilled}} {{.State.Running}}", NAME).split() == ["0", "false", "true"]
    return f"of 40 opens + 8 uploads, {', '.join(waited)} were asked to wait"


def a_link_outlives_a_restart():
    id, _ = create()
    docker("restart", "-t", "60", NAME)
    wait_until_up()
    assert [read(id)[0] for _ in range(2)] == [200, 404]


# A visitor with a slow connection. It runs in a container of its own, because
# what hasn't reached it when the site's container ends is lost, as for a real
# visitor. (Docker's port forwarding would take in the whole answer at once, and
# so would this reader's own system without the small buffer.) It reads one
# full-size paste in about 4 seconds and counts the missing bytes.
SLOW_READER = """
import socket, sys, time
s = socket.socket()
s.settimeout(10)
s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
s.connect((sys.argv[1], 3000))
s.sendall(b"GET /api/pastes/%s HTTP/1.1\\r\\nHost: x\\r\\nX-Forwarded-For: 203.0.113.9\\r\\nConnection: close\\r\\n\\r\\n" % sys.argv[2].encode())
got = s.recv(2000)
print("started", flush=True)
try:
    while part := s.recv(65536):
        got += part
        time.sleep(len(part) / 700_000)
except OSError:
    pass
head, body = got.split(b"\\r\\n\\r\\n", 1)
print(head.split()[1].decode(), int(head.lower().split(b"content-length: ")[1].split()[0]) - len(body), flush=True)
"""


def an_open_finishes_before_the_stop():
    id, _ = create(size=FULL_SIZE)
    address = docker("inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", NAME).strip()
    reader = subprocess.Popen(["docker", "run", "--rm", "--name", f"{NAME}-reader", IMAGE, "python", "-c", SLOW_READER, address, id],
                              stdout=subprocess.PIPE, text=True)
    assert reader.stdout.readline() == "started\n"
    began = time.monotonic()
    docker("stop", "-t", "60", NAME)
    took = time.monotonic() - began
    assert reader.stdout.read().split() == ["200", "0"], "the visitor did not get everything"
    assert docker("inspect", "-f", "{{.State.ExitCode}}", NAME).strip() == "0"
    assert 1 < took < 20, took
    return f"{took:.1f} s"


def the_log_names_nobody():
    log = docker("logs", NAME)
    assert " POST 201 " in log and " GET 200 " in log and " 429 " in log
    found = [word for word in [*ids, "198.18.", "203.0.113.", "192.0.2.", "/api/pastes/", "/p/", "Traceback"] if word in log]
    assert not found, found


CHECKS = [
    the_image_is_small_enough, without_storage_it_says_what_to_do, it_starts, the_page_comes_with_its_headers,
    a_link_works_as_often_as_allowed, the_limits_hold, a_reported_link_is_gone, visitors_are_counted_one_by_one,
    an_early_refusal_reaches_the_visitor, slow_uploads_block_only_their_sender, full_loads_fit_into_the_memory,
    a_link_outlives_a_restart, an_open_finishes_before_the_stop, the_log_names_nobody,
]

if __name__ == "__main__":
    try:
        for check in CHECKS:
            began = time.monotonic()
            note = check()
            print(f"ok  {check.__name__.replace('_', ' ')}{f': {note}' if note else ''} ({time.monotonic() - began:.0f} s)", flush=True)
    except AssertionError:
        print(docker("logs", "--tail", "40", NAME, ok=False), file=sys.stderr)
        raise
    finally:
        docker("rm", "-f", "-v", NAME, f"{NAME}-reader", ok=False)
        docker("volume", "rm", NAME, ok=False)
