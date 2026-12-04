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

# Handy CLI tools
brew install ripgrep  # Better grep (command is `rg`)
brew install fd  # Better find
brew install eza  # More visual ls
brew install bat  # More user-friendly cat
# Smart cd to most likely directory (command is `z`), paired with `eval "$(zoxide init zsh)"` in
# ~/.zshrc
brew install zoxide
brew install fzf  # Fuzzy find
# JSON processor. macOS 15+ includes it, so only install it if missing.
if ! command -v jq >/dev/null; then
  brew install jq
fi

# GNU utilities to use instead of macOS's default BSD utilities (e.g. gsed for GNU sed instead of
# BSD sed)
brew install gnu-sed
brew install grep
brew install findutils
brew install coreutils

brew install git
brew install gh
brew install --cask docker

brew install zsh-syntax-highlighting
brew install zsh-autopair  # Auto-closes quotes and brackets as they're typed.
brew install --cask maccy  # Clipboard history

# Programming languages which tools in this config depend on
brew install go
brew install node
if [[ -z "$python_executable" || ! -x "$python_executable" ]]; then
  brew install python
fi
brew install uv  # Python environments, dependencies, scripts and CLI tools.

# Go packages
#
# Required for debugging Go programs in VS Code
go install -v github.com/go-delve/delve/cmd/dlv@latest
go install github.com/segmentio/golines@latest # For line wrapping

# Coding agents
brew install --cask claude-code  # But command is just `claude`.
#brew install --cask codex

# My preferred font (alternative: `brew install --cask font-fira-code-nerd-font`)
brew install --cask font-jetbrains-mono-nerd-font
# Terminal options (plus VS Code, installed below). Choose whichever, all configs are in this repo,
# pros/cons in README.
brew install --cask ghostty
brew install --cask kitty
# My preferred prompt customiser (i.e. to replace "user@MacBook"). powerlevel10k is an alternative,
# but not actively maintained.
brew install starship

# My preferred IDE
brew install --cask visual-studio-code  # Open with `code` command.
# Install VS Code extensions (strip comments and blank lines, then install each ID). Must come after
# installation of VS Code.
sed -e 's/#.*//' -e 's/[[:space:]]//g' "$script_dir/vscode-extensions.txt" | grep . \
  | xargs -L1 code --install-extension

# Other tools with specific use cases
#
# For working with pdfs, e.g. merge with `pdfunite`, extract text with `pdftotext`
brew install poppler
brew install pdfcpu  # Crop PDF pages
