#!/bin/sh
# install.sh — install the plugin globally or into the current repository.
set -eu

usage() {
  echo "usage: $0 [--project]"
  echo "  --project  install into .vibe/plugins/ticketing in the current directory"
}

SCOPE="global"
case "${1:-}" in
  "") ;;
  --project) SCOPE="project" ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then
  usage >&2
  exit 2
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "error: bun is required on PATH" >&2
  exit 1
fi

SRC="$(cd "$(dirname "$0")" && pwd)"
if [ "$SCOPE" = "project" ]; then
  DEST="$(pwd)/.vibe/plugins/ticketing"
else
  DEST="${HOME}/.vibe/plugins/ticketing"
fi
PARENT="$(dirname "$DEST")"
STAGE="${DEST}.tmp.$$"
BACKUP="${DEST}.previous.$$"

cleanup() {
  rm -rf "$STAGE"
  if [ ! -e "$DEST" ] && [ -e "$BACKUP" ]; then
    mv "$BACKUP" "$DEST"
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

for path in plugin.json mcp.json README.md LICENSE SECURITY.md install.sh ai.mistral.vibe server skills; do
  if [ ! -e "$SRC/$path" ]; then
    echo "error: missing runtime path: $SRC/$path" >&2
    exit 1
  fi
done

mkdir -p "$PARENT"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$SRC/plugin.json" "$SRC/mcp.json" "$SRC/README.md" "$SRC/LICENSE" "$SRC/SECURITY.md" "$SRC/install.sh" \
  "$SRC/ai.mistral.vibe" "$SRC/server" "$SRC/skills" "$STAGE/"

if [ -e "$DEST" ]; then
  rm -rf "$BACKUP"
  mv "$DEST" "$BACKUP"
fi
if ! mv "$STAGE" "$DEST"; then
  echo "error: install failed; previous installation restored" >&2
  exit 1
fi
rm -rf "$BACKUP"
trap - EXIT HUP INT TERM

echo "installed: $DEST ($SCOPE)"
echo "reload with /reload"
