#!/usr/bin/env bash
# .kmr/verify.sh — grinden för hda-plugins/all-sessions.
#
# Skriven av navigator-repo/scripts/install-verify-gates.py 2026-12-07.
# Bevis för kommandot: scripts/verify.sh (körning grön 1.2s)
#
# pre-push-haken kör det här skriptet före varje push. Ändra det när repot får
# ett bättre testkommando — inte för att få igenom en push som faller.
set -Eeuo pipefail
cd -- "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

echo "grind: hda-plugins/all-sessions — scripts/verify.sh (körning grön 1.2s)"
./scripts/verify.sh
echo "grind: grönt"
