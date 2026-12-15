#!/bin/sh
# Startet Chromium isoliert in Docker, ohne Dateien im Projekt anzulegen.
# Das angepasste Image enthält Playwright und Chromium bereits; beim ersten Lauf
# wird es automatisch gebaut.
# Verwendung: playwright-docker.sh /absoluter/pfad/zum/projekt 'node /artifacts/test.cjs'
set -eu

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 PROJECT_DIR 'PLAYWRIGHT_COMMAND'" >&2
  exit 64
fi

project_dir=$1
shift
artifact_dir="/private/tmp/agent-control-center-playwright/$(date +%Y%m%d-%H%M%S)-$$"
image="agent-control-center-playwright:1.57.0"
docker_context=${DOCKER_CONTEXT:-desktop-linux}
dockerfile_dir="$(CDPATH= cd -- "$(dirname -- "$0")/../playwright" && pwd)"

if ! docker --context "$docker_context" image inspect "$image" >/dev/null 2>&1; then
  printf '%s\n' 'Richte Playwright einmalig in Docker ein …' >&2
  docker --context "$docker_context" build --tag "$image" "$dockerfile_dir"
fi

mkdir -p "$artifact_dir"
printf '%s\n' "Playwright-Artefakte: $artifact_dir" >&2

exec docker --context "$docker_context" run --rm --init --ipc=host \
  -v "$project_dir:/work:ro" \
  -v "$artifact_dir:/artifacts" \
  -w /artifacts \
  -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  "$image" \
  sh -lc "$*"
