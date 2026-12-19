#!/bin/sh
# プラグインのできあがりファイルを Vault にコピーする。
#   ./deploy.sh todo-board
#
# Vault の場所は、環境変数 OBSIDIAN_VAULT か、このフォルダの deploy.local（git に入れない）に書く。
#   echo 'OBSIDIAN_VAULT="/path/to/your/vault"' > deploy.local
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/deploy.local" ] && . "$HERE/deploy.local"
PLUGIN="${1:-todo-board}"
VAULT="${OBSIDIAN_VAULT:-}"
SRC="$HERE/$PLUGIN"

[ -n "$VAULT" ] || { echo "OBSIDIAN_VAULT が未設定。deploy.local に書くか、環境変数で渡す。" >&2; exit 1; }
[ -d "$VAULT/.obsidian" ] || { echo "Vault が見つからない: \$OBSIDIAN_VAULT を確認する。" >&2; exit 1; }
[ -f "$SRC/manifest.json" ] || { echo "no such plugin: $PLUGIN" >&2; exit 1; }

DST="$VAULT/.obsidian/plugins/$PLUGIN"
node --check "$SRC/main.js"
mkdir -p "$DST"
# 上書きコピー（同期フォルダ上でも安全なように、一時ファイル経由の差し替えはしない）
for f in main.js manifest.json styles.css; do
  [ -f "$SRC/$f" ] && cat "$SRC/$f" > "$DST/$f"
done
echo "deployed $PLUGIN"
