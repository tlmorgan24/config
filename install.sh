#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
  echo "fatal: this script only supports macOS." >&2
  exit 1
fi

script_dir="$(cd "$(dirname "$(realpath "$0")")" && pwd)"

# Remember the existing interpreter before Homebrew changes PATH. Uses its base executable even if
# this script was started from a virtual environment.
python_executable="$(python3 -c 'import sys; print(sys._base_executable)' 2>/dev/null || true)"

# Ensure Zsh is installed and set as the default shell.
if [[ ! -x /bin/zsh ]]; then
  echo "fatal: Zsh not found. This is unexpected for macOS." >&2
  exit 1
fi
if [[ "$SHELL" != /bin/zsh ]]; then
  chsh -s /bin/zsh
fi

ZPROFILE="$HOME/.zprofile"  # Best place to put PATH exports

# Install Homebrew.
if [ -x /opt/homebrew/bin/brew ]; then
  BREW="/opt/homebrew/bin/brew"
elif [ -x /usr/local/bin/brew ]; then
  BREW="/usr/local/bin/brew"
else
  echo "Homebrew not found. Installing..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  # Find the newly installed Homebrew.
  if [ -x /opt/homebrew/bin/brew ]; then
    BREW="/opt/homebrew/bin/brew"
  elif [ -x /usr/local/bin/brew ]; then
    BREW="/usr/local/bin/brew"
  else
    echo "Homebrew installation failed." >&2
    exit 1
  fi
fi

# Configure Homebrew for this session.
eval "$("$BREW" shellenv)"

# Configure Homebrew for future sessions.
BREW_SHELLENV="eval \"\$($BREW shellenv)\""
if ! grep -Fqx "$BREW_SHELLENV" "$ZPROFILE" 2>/dev/null; then
  echo "$BREW_SHELLENV" >> "$ZPROFILE"
fi

# Now, `brew` will be added to PATH, and subsequent `brew install`ed programs will also be
# discoverable through PATH.

# Installation checks: if tool is already available (including installed outside Homebrew), no need
# to `brew install` it.
install_formula_if_missing() {
  local formula="$1"
  shift
  local executable
  for executable in "$@"; do
    if ! command -v "$executable" >/dev/null 2>&1; then
      brew install "$formula"
      return
    fi
  done
}

# GUI apps need not expose a command on PATH. Honour system and per-user installs.
app_installed() {
  [[ -d "/Applications/$1" || -d "$HOME/Applications/$1" ]]
}
install_app_if_missing() {
  local cask="$1" app="$2"
  if [[ $# -ge 3 ]] && command -v "$3" >/dev/null 2>&1; then return; fi
  if ! app_installed "$app"; then
    brew install --cask "$cask"
  fi
}

# Handy CLI tools
install_formula_if_missing ripgrep rg  # Better grep (command is `rg`)
install_formula_if_missing fd fd  # Better find
install_formula_if_missing eza eza  # More visual ls
install_formula_if_missing bat bat  # More user-friendly cat
# Smart cd to most likely directory (command is `z`), paired with `eval "$(zoxide init zsh)"` in
# ~/.zshrc
install_formula_if_missing zoxide zoxide
install_formula_if_missing fzf fzf  # Fuzzy find
# JSON processor. macOS 15+ includes it, so only install it if missing.
install_formula_if_missing jq jq

# GNU utilities to use instead of macOS's default BSD utilities (e.g. gsed for GNU sed instead of
# BSD sed)
install_formula_if_missing gnu-sed gsed
install_formula_if_missing grep ggrep
install_formula_if_missing findutils gfind
install_formula_if_missing coreutils ghead gtac

install_formula_if_missing git git
install_formula_if_missing gh gh
install_app_if_missing docker Docker.app

# These plugins are sourced from fixed paths by the shell configuration.
if [[ ! -f /opt/homebrew/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh ]]; then
  brew install zsh-syntax-highlighting
fi
# Auto-closes quotes and brackets as they're typed.
if [[ ! -f /opt/homebrew/share/zsh-autopair/autopair.zsh ]]; then
  brew install zsh-autopair
fi
install_app_if_missing maccy Maccy.app maccy  # Clipboard history

# Programming languages which tools in this config depend on
install_formula_if_missing go go
install_formula_if_missing node node npm
if [[ -z "$python_executable" || ! -x "$python_executable" ]]; then
  brew install python
fi
install_formula_if_missing uv uv uvx  # Python environments, dependencies, scripts and CLI tools.

# For debugging Go programs in VS Code
go_bin="$(go env GOBIN)"
if [[ -z "$go_bin" ]]; then
  go_path="$(go env GOPATH)"
  go_bin="${go_path%%:*}/bin"
fi
if ! command -v dlv >/dev/null 2>&1 && [[ ! -x "$go_bin/dlv" ]]; then
  go install -v github.com/go-delve/delve/cmd/dlv@latest
fi
# For line wrapping of Go code
if ! command -v golines >/dev/null 2>&1 && [[ ! -x "$go_bin/golines" ]]; then
  go install github.com/segmentio/golines@latest
fi

# Coding agents
if ! command -v claude >/dev/null 2>&1; then
  brew install --cask claude-code  # But command is just `claude`.
fi
#brew install --cask codex

# My preferred font (alternative: `brew install --cask font-fira-code-nerd-font`) Both font families
# are used by the terminal configuration.
jetbrains_fonts_installed() {
  local family font found
  for family in JetBrainsMonoNerdFont JetBrainsMonoNerdFontMono; do
    found=false
    for font in "$HOME/Library/Fonts/$family"-*.[ot]tf /Library/Fonts/"$family"-*.[ot]tf; do
      if [[ -f "$font" ]]; then
        found=true
        break
      fi
    done
    if [[ "$found" == false ]]; then return 1; fi
  done
}
if ! jetbrains_fonts_installed; then
  brew install --cask font-jetbrains-mono-nerd-font
fi

# Terminal options (plus VS Code, installed below). Choose whichever, all configs are in this repo,
# pros/cons in README.
install_app_if_missing ghostty Ghostty.app ghostty
install_app_if_missing kitty kitty.app kitty

# My preferred prompt customiser (i.e. to replace "user@MacBook"). powerlevel10k is an alternative,
# but not actively maintained.
install_formula_if_missing starship starship

# My preferred IDE
if ! command -v code >/dev/null 2>&1; then
  install_app_if_missing visual-studio-code "Visual Studio Code.app"
  # An existing app may not have its CLI on PATH yet. Use it for extension installation.
  for applications in /Applications "$HOME/Applications"; do
    code_bin="$applications/Visual Studio Code.app/Contents/Resources/app/bin"
    if [[ -x "$code_bin/code" ]]; then
      export PATH="$code_bin:$PATH"
      break
    fi
  done
fi
# Install VS Code extensions (strip comments and blank lines, then install each ID). Must come after
# installation of VS Code.
sed -e 's/#.*//' -e 's/[[:space:]]//g' "$script_dir/vscode-extensions.txt" | grep . \
  | xargs -L1 code --install-extension

# For working with pdfs, e.g. merge with `pdfunite`, extract text with `pdftotext`
install_formula_if_missing poppler pdfunite pdftotext pdfinfo
install_formula_if_missing pdfcpu pdfcpu  # Crop PDF pages

# Open-source equivalent to Microsoft Office, plus file conversions
if ! command -v soffice >/dev/null 2>&1 && ! command -v libreoffice >/dev/null 2>&1; then
  install_app_if_missing libreoffice LibreOffice.app
fi

# File conversions (`convert` in .zsh/convert.zsh).
install_formula_if_missing librsvg rsvg-convert
install_formula_if_missing webp cwebp dwebp
install_formula_if_missing imagemagick magick
install_formula_if_missing img2pdf img2pdf
install_formula_if_missing ffmpeg ffmpeg ffprobe
install_formula_if_missing pandoc pandoc
install_formula_if_missing ghostscript gs

# MacTeX supplies LaTeX, latexmk and Pandoc's default PDF engine. Its binaries may not be on PATH
# until a new login shell starts, so check the standard path too.
if { ! command -v pdflatex >/dev/null 2>&1 && [[ ! -x /Library/TeX/texbin/pdflatex ]]; } \
  || { ! command -v latexmk >/dev/null 2>&1 && [[ ! -x /Library/TeX/texbin/latexmk ]]; }; then
  brew install --cask mactex
fi
