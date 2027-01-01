# How to use

1. Clone this repo
2. Run `./setup.sh`

I.e.:
```bash
git clone https://github.com/tlmorgan24/config.git
config/setup.sh
rm -r config
```

This runs the two separate scripts required to set everything up. You can run them separately if you prefer, which also gives you the opportunity to enable full disk access (optional, but helpful for some parts of `./copy.sh`):
1. `./install.sh` - install the tools I use and add them to PATH.
2. System Settings -> Privacy & Security -> Full Disk Access -> turn on the terminal you use. Quit and reopen the terminal.
3. `./copy.sh` - to copy the associated config files into their appropriate places in your home directory (assumes same structure as on my mac), and apply any app settings that are set with commands rather than config files. Note this causes Safari to quit. To prevent this and skip the Safari-specific settings, pass `--skip-safari` as an argument to `./copy.sh`.

WARNING: the copying of files into the appropriate places in your home directory will overwrite any file that already exists at the same filepath. If you have parts of an existing config file you want to preserve, copy them into the repo files before running `./setup.sh` or `./copy.sh`.

Note, no `chmod +x` is needed for the setup scripts if cloning from my repo, as they are already tracked as executable. The .local/bin executables are also tracked as such, and `./copy.sh` (therefore `./setup.sh`) preserves these permissions, so no `chmod +x` is needed for these either.

Note .zprofile is not shown in the repo, because your .zprofile is instead appended to programmatically in `./install.sh`.

# Versions

`VERSIONS.md` records the version of every tool this config was last confirmed working with. `./install.sh` always installs the latest versions, so if something breaks after an upgrade, this is what to go back to.

* To generate `VERSIONS.md`, run `./versions.sh`.
* To go back to a Homebrew formula's version - Homebrew only installs the latest version, so copy the old one into a local tap: `brew tap-new $USER/local`, `brew extract --version=<version> <formula> $USER/local`, then `brew uninstall <formula>` and `brew install $USER/local/<formula>@<version>`. Run `brew pin <formula>` to stop a working version from being upgraded in the first place.
* To go back to a Homebrew cask's (app's) version - download that version from the app's website or GitHub releases.
* To go back to a VS Code extension's version - `code --install-extension <id>@<version>`, then turn off auto-update for it (right-click it in the Extensions view).
* To go back to Claude Code's version - `claude install <version>`.

# Documentation

* [Keybindings](docs/keybindings.md)
* [Terminals (Ghostty, Kitty & VS Code)](docs/terminals.md)
* [Zsh](docs/shell.md)
* [Python](docs/python.md)
* [Git](docs/git.md)
* [Vim](docs/vim.md)
* [Claude Code](docs/claude-code.md)
* [PDFs](docs/pdfs.md)
* [Convert](docs/convert.md)
* [VS Code](docs/vscode.md)
* [Maccy (clipboard history)](docs/clipboard.md)
* [macOS](docs/macos.md)
* [cmdlog](docs/cmdlog.md)

# Things I could not implement

* My VS Code blame view in "inline" mode gets interfered with by wrapped lines (if wrapping is toggled on, i.e. with alt+z). There is no way around this aupported by VS Code, which is why the hacky "gutter" mode exists (trade off is it is slower and may break with VS Code updates).
* VS Code opens the gutter diffs really small; this cannot be customised.
* In VS Code, double-click selects the clicked word, triple-click selects the clicked line, and quadruple click selects the entire file. I wanted to change the behaviour so that e.g. triple click selects the whole-line except leading whitespace (much like my cmd+left behaviour), and quadruple click selects the clicked paragraph. But, it was not possible.
* ctrl+cmd+down in VS Code causes a beep. This seems to be the bug of https://github.com/electron/electron/issues/2617, which won't be fixed, but I could try the suggested workarounds it if it ends up bothering me.
