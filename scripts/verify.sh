#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node no esta en PATH (se requiere Node 22+)" >&2
  exit 1
fi

echo "== npm ci =="
npm ci
echo "== typecheck =="
npm run typecheck
echo "== tests =="
npm test
echo "== build =="
npm run build
node --check dashboard/app.js
node --check dashboard/theme.js
echo "== audit =="
npm audit --audit-level=high
echo "== smoke (gateway falso, sin Discord real) =="
npm run smoke
echo "== eval memoria (50 preguntas) =="
npm run eval:memory
echo "== carga corta =="
npm run load -- --seconds 10 --rate 100
echo "OK: verificacion completa"
