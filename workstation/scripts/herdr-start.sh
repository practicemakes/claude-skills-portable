#!/usr/bin/env bash
# Thin shim. The launcher is template-driven now — see scripts/herdr-spaces.py
# and ~/.config/walter/spaces.toml. Kept so anything already pointing here still works.
exec "$(dirname "$0")/herdr-spaces.py" "$@"
