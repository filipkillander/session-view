#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"

node --check "$repo_root/desktop-plugins/all-sessions/plugin.js"
node --experimental-vm-modules "$repo_root/tests/test_desktop_plugin.mjs"
bash -n "$repo_root/scripts/install-desktop.sh"
python3 "$repo_root/tests/test_plugin_api.py"
node --check "$repo_root/dashboard/plugin.js"
node "$repo_root/tests/test_dashboard_plugin.mjs"
python3 -c 'import json,pathlib,sys; r=pathlib.Path(sys.argv[1]); assert json.loads((r/"dashboard/manifest.json").read_text())["version"] == (r/"VERSION").read_text().strip()' "$repo_root"

echo "HDA plugin verification passed: all-sessions"
