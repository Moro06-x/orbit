#!/usr/bin/env bash
set -euo pipefail
VENCORD_PATH="${1:-$HOME/Vencord}"
if [ ! -f "$VENCORD_PATH/package.json" ]; then
  echo "Could not find Vencord at $VENCORD_PATH"
  echo "Clone it first: git clone https://github.com/Vendicated/Vencord.git"
  exit 1
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$VENCORD_PATH/src/userplugins/orbit"
cp "$SCRIPT_DIR/src/userplugins/orbit/index.tsx" "$VENCORD_PATH/src/userplugins/orbit/index.tsx"
echo "Orbit copied to $VENCORD_PATH/src/userplugins/orbit"
cd "$VENCORD_PATH"
pnpm install
pnpm build
echo ""
echo "Done. Fully restart Discord, then enable Orbit in Settings > Vencord > Plugins."
