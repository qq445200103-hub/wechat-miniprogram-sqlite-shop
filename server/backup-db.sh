#!/bin/bash
set -euo pipefail
src=/opt/xiaochaling-shop/server/data/shop.sqlite
dest=/var/backups/xiaochaling-shop
mkdir -p "$dest"
if [ ! -f "$src" ]; then
  exit 0
fi
stamp=$(date +%Y%m%d-%H%M%S)
target="$dest/shop-$stamp.sqlite"
if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$src" ".backup '$target'"
else
  cp -- "$src" "$target"
fi
chmod 600 "$target"
find "$dest" -name 'shop-*.sqlite' -mtime +7 -delete
