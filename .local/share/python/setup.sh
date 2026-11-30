#!/bin/bash
# Create the personal environment if missing; rebuild it if broken.
set -euo pipefail
python_env="${1:-$HOME/.local/share/python-env}"
python_executable="${2:-python3}"
if ! "$python_env/bin/python3" -c 'import sys; assert sys.prefix != sys.base_prefix' \
    >/dev/null 2>&1; then
  uv venv --clear --no-managed-python --python "$python_executable" "$python_env"
fi
uv pip install --python "$python_env/bin/python3" ipython numpy scipy pandas matplotlib
