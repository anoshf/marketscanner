#!/usr/bin/env bash
set -e

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ ! -x .venv/bin/python ]]; then
    uv venv .venv
fi

if [[ ! -f web/node_modules/vite/bin/vite.js ]]; then
    npm --prefix web ci
fi
UV_CACHE_DIR="${UV_CACHE_DIR:-.venv/.uv-cache}" uv pip install --python .venv/bin/python -r requirements.txt

.venv/bin/python - <<'PY'
from socket import create_connection

try:
    with create_connection(("127.0.0.1", 8765), timeout=0.5):
        raise SystemExit("Port 8765 is in use. Stop the existing scanner before starting v2.")
except ConnectionRefusedError:
    pass
PY

scanner_pid=
vite_pid=
cleanup() {
    if [[ -n "$vite_pid" ]]; then
        kill -TERM "$vite_pid" 2>/dev/null || true
        wait "$vite_pid" 2>/dev/null || true
    fi
    if [[ -n "$scanner_pid" ]]; then
        kill -TERM "$scanner_pid" 2>/dev/null || true
        wait "$scanner_pid" 2>/dev/null || true
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

.venv/bin/python -u -c 'from main import run_scanner; run_scanner()' &
scanner_pid=$!

# Wait for the loopback API before Vite advertises the dashboard.
.venv/bin/python - "$scanner_pid" <<'PY'
import os
import sys
import time
from socket import create_connection

pid = int(sys.argv[1])
for _ in range(100):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        raise SystemExit("The scanner stopped before its API was ready.")
    try:
        with create_connection(("127.0.0.1", 8765), timeout=0.1):
            break
    except OSError:
        time.sleep(0.1)
else:
    raise SystemExit("The scanner API did not become ready on port 8765.")
PY

node web/node_modules/vite/bin/vite.js web --host 0.0.0.0 --port 5173 --strictPort &
vite_pid=$!

while kill -0 "$scanner_pid" 2>/dev/null && kill -0 "$vite_pid" 2>/dev/null; do
    sleep 1
done
if ! kill -0 "$scanner_pid" 2>/dev/null; then
    wait "$scanner_pid"
else
    wait "$vite_pid"
fi
