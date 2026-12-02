#!/usr/bin/env bash
set -e
exec 3>&1

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
source .venv/bin/activate

npm --prefix web ci
npm --prefix web run build

child_pid=
stop() {
    if [[ -n "$child_pid" ]]; then
        kill -TERM "$child_pid" 2>/dev/null || true
        wait "$child_pid" 2>/dev/null || true
    fi
    exit "$1"
}
trap 'stop 130' INT
trap 'stop 143' TERM

UV_CACHE_DIR="${UV_CACHE_DIR:-.venv/.uv-cache}" uv pip install -r requirements.txt &
child_pid=$!
wait "$child_pid"
child_pid=

startup_args=(--announce-startup)
while true; do
    python3 -u main.py "${startup_args[@]}" &
    child_pid=$!
    startup_args=()
    wait "$child_pid" || true
    child_pid=
    sleep 5 &
    child_pid=$!
    wait "$child_pid"
    child_pid=
done
