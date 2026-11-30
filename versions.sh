#!/bin/bash
# Record the version of every tool this config uses into VERSIONS.md, so there's a known-good
# version to go back to if an upgrade breaks something. Run it once everything is confirmed working
# (e.g. after `brew upgrade`), then commit VERSIONS.md. `git diff VERSIONS.md` beforehand shows
# exactly what changed since the last working record.
set -euo pipefail
script_dir="$(cd "$(dirname "$(realpath "$0")")" && pwd)"
out="$script_dir/VERSIONS.md"

# First line of a command's output, or "not found" if the command doesn't exist or fails
first_line() {
  local output
  output="$("$@" 2>/dev/null)" || output=""
  output="${output%%$'\n'*}"
  printf '%s\n' "${output:-not found}"
}

# Homebrew version of each formula/cask that install.sh installs (read from install.sh itself, so
# the list never drifts)
brew_rows() {
  local kind name version
  grep -oE '^[[:space:]]*brew install( --cask)? [^ #]+' "$script_dir/install.sh" |
  while read -r _ _ kind name; do
    if [[ "$kind" == --cask ]]; then
      version="$(brew list --cask --versions "$name" 2>/dev/null | awk '{print $NF}' || true)"
    else
      name="$kind"
      version="$(brew list --versions "$name" 2>/dev/null | awk '{print $NF}' || true)"
    fi
    printf '| %s | %s |\n' "$name" "${version:-not installed with Homebrew}"
  done
}

{
  cat <<EOF
# Working versions

The versions of every tool this config was last confirmed working with, recorded on $(date +%Y-%m-%d) by
\`./versions.sh\`. See README.md for how to update this file and how to go back to a version listed here.

## System

| Tool | Version |
| --- | --- |
| macOS | $(sw_vers -productVersion) ($(sw_vers -buildVersion)) |
| Homebrew | $(first_line brew --version | awk '{print $2}') |
| Claude Code | $(first_line claude --version | awk '{print $1}') |

## Homebrew packages (from install.sh)

| Package | Version |
| --- | --- |
EOF
  brew_rows
  cat <<'EOF'

## Commands on PATH

What actually runs, which can differ from the Homebrew package above (e.g. macOS's own git, zsh, vim and jq, or
an app installed outside Homebrew).

| Command | Path | Version |
| --- | --- | --- |
EOF
  for entry in 'zsh --version' 'git --version' 'vim --version' 'jq --version' 'go version' \
    'python3 --version' 'uv --version' 'ipython --version' \
    'docker --version' 'code --version'; do
    read -r cmd flag <<< "$entry"
    printf '| %s | %s | %s |\n' "$cmd" "$(command -v "$cmd" || echo -)" \
      "$(first_line "$cmd" "$flag")"
  done
  cat <<'EOF'

## VS Code extensions

Installed third-party extensions, including those pulled in by vscode-extensions.txt's packs/dependencies.
Internal extensions published as tlmorgan24 are tracked by this repo's Git history instead.

| Extension | Version |
| --- | --- |
EOF
  { code --list-extensions --show-versions 2>/dev/null || true; } \
    | sed -E '/^tlmorgan24\./d; s/(.*)@(.*)/| \1 | \2 |/'
  cat <<'EOF'

## Go modules

cmdlog's and rebase's dependencies are pinned in their go.mod and go.sum files, so they need no record here.
EOF
} > "$out"

echo "Wrote $out"
