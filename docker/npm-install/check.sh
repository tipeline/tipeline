#!/usr/bin/env bash
# Runs inside the container: install @tipeline/cli from npm, start Core,
# run a workflow, stop. Exits non-zero at the first failing step.
set -euo pipefail

VERSION="${TIPELINE_VERSION:-latest}"
step() { printf '\n=== %s\n' "$*"; }

step "Platform"
echo "$(. /etc/os-release && echo "$PRETTY_NAME") ($(uname -m))"
echo "node $(node --version), npm $(npm --version)"

step "npm install -g @tipeline/cli@$VERSION"
# Network drops (ECONNRESET) retry; the npm cache keeps what already came down.
for attempt in 1 2 3; do
  if npm install -g "@tipeline/cli@$VERSION" --no-fund --no-audit; then break; fi
  [ "$attempt" = 3 ] && { echo "FAIL: npm install failed 3 times"; exit 1; }
  echo "install attempt $attempt failed, retrying"
done

step "tipeline --version"
tipeline --version

step "tipeline start"
tipeline start
sleep 3

step "tipeline status"
tipeline status

step "tipeline workflow run"
cat > hello.yml <<'YAML'
version: 1.0.0
name: Server Install Check
description: Returns the kernel name and release, to prove workflows run here.
pipeline:
  variables:
    - type: string
      name: kernel
      value: ''
      visibility: public
      output: true
  actions:
    - group: system
      name: runApplication
      params:
        command: uname
        args: ['-sr']
      destination: kernel
YAML
out="$(tipeline workflow run ./hello.yml --verbose 2>&1)" || { echo "$out"; exit 1; }
echo "$out"
echo "$out" | grep -q "Linux" || { echo "FAIL: workflow output has no 'Linux'"; exit 1; }

step "tipeline workflow list"
tipeline workflow list

step "tipeline stop"
tipeline stop

printf '\nPASS: @tipeline/cli@%s installs and runs on this server\n' "$VERSION"
