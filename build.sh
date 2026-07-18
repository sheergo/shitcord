#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

VERSION="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')"

echo "==> Building client (version: $VERSION)"
cd client
npm install --silent
VITE_APP_VERSION="$VERSION" npm run build
cd ..

echo "==> Building and starting Docker"
docker compose up --build -d

echo "==> Done — https://localhost:9600  |  version: $VERSION"
