#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"

node --check "$repo_root/desktop/plugin.js"
node --experimental-vm-modules "$repo_root/tests/test_desktop_plugin.mjs"
bash -n "$repo_root/scripts/install-desktop.sh"
python3 "$repo_root/tests/test_plugin_api.py"
node --check "$repo_root/dashboard/plugin.js"
node "$repo_root/tests/test_dashboard_plugin.mjs"

# En version, tre filer: VERSION, dashboard/manifest.json och plugin.yaml får
# aldrig glida isär — annars installerar `hermes plugins` en annan identitet än
# Desktop-halvan rapporterar.
python3 - "$repo_root" <<'PY'
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
version = (root / "VERSION").read_text().strip()
manifest = json.loads((root / "dashboard" / "manifest.json").read_text())
yaml_text = (root / "plugin.yaml").read_text()

assert manifest["version"] == version, "manifest.json version != VERSION"
assert manifest["name"] == "session-view", "manifest.json name"
assert f"version: {version}" in yaml_text, "plugin.yaml version != VERSION"
assert "name: session-view" in yaml_text, "plugin.yaml name"

# Desktop-halvan har en egen VERSION-konstant för engångshealen; glider den
# isär visas fliken en gång för mycket eller aldrig efter en uppdatering.
desktop_js = (root / "desktop" / "plugin.js").read_text()
assert f"const VERSION = '{version}'" in desktop_js, "desktop/plugin.js VERSION != VERSION"
PY

echo "HDA plugin verification passed: session-view"
