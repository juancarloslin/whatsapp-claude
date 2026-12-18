#!/usr/bin/env bash
# Construye el RPM (noarch) y el SRPM de whatsapp-claude.
# Uso: packaging/build-rpm.sh            (desde la raíz del repositorio)
# Requiere: nodejs, npm, rpm-build, tar.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NAME=whatsapp-claude
VERSION="$(node -p "require('./package.json').version")"
TOP="$ROOT/build/rpmbuild"
STAGE="$ROOT/build/stage/$NAME-$VERSION"

rm -rf "$ROOT/build"
mkdir -p "$TOP"/{BUILD,RPMS,SOURCES,SPECS,SRPMS} "$STAGE"

# Fuente con las dependencias de producción incluidas
cp -a bin src packaging package.json README.md LICENSE "$STAGE/"
[ -f package-lock.json ] && cp package-lock.json "$STAGE/"
if [ -f "$STAGE/package-lock.json" ]; then NPMCMD=ci; else NPMCMD=install; fi
( cd "$STAGE" && npm $NPMCMD --omit=dev --ignore-scripts --no-audit --no-fund )
# Quitar archivos que no se usan en tiempo de ejecución
find "$STAGE/node_modules" \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \
  -o -name '*.md' -o -name '*.markdown' -o -name 'CHANGELOG*' -o -name '.github' \) -prune -exec rm -rf {} +
find "$STAGE/node_modules" -type d -empty -delete

tar -C "$ROOT/build/stage" -czf "$TOP/SOURCES/$NAME-$VERSION.tar.gz" "$NAME-$VERSION"
sed "s/^Version:.*/Version:        $VERSION/" packaging/$NAME.spec > "$TOP/SPECS/$NAME.spec"

DIST="$(rpm --eval '%{?dist}')"; [ -n "$DIST" ] || DIST=.fc44
rpmbuild --define "_topdir $TOP" --define "dist $DIST" -ba "$TOP/SPECS/$NAME.spec"

mkdir -p "$ROOT/dist"
cp "$TOP"/RPMS/noarch/*.rpm "$TOP"/SRPMS/*.rpm "$ROOT/dist/"
echo
echo "Paquetes generados:"
ls -lh "$ROOT/dist/"
