#!/bin/bash
# Copy all files in this repo (relative to the repo root) into the corresponding location relative
# to the home directory (~), excluding .git and the repo's own scripts/docs. All the files in the
# repo are structured with this in mind, so running this script should place them all in the correct
# locations automatically.
set -euo pipefail
script_dir="$(cd "$(dirname "$(realpath "$0")")" && pwd)"

# Exclude tests from copied configuration and packaged extensions.
test_excludes=(
  --exclude='*.test.*'
  --exclude='*_test.go'
  --exclude='tests/'
  --exclude='test/'
  --exclude='testdata/'
  --exclude='*-test'
  --exclude='*-test.*'
  --exclude='__pycache__/'
  --exclude='*.pyc'
)

rsync -av "${test_excludes[@]}" \
  --filter=':- .gitignore' \
  --exclude='.git/' \
  --exclude='.gitignore' \
  --exclude='/README.md' \
  --exclude='/VERSIONS.md' \
  --exclude='/docs/' \
  --exclude='/cmdlog/' \
  --exclude='/git-tools/' \
  --include='/comment-format/' \
  --include='/comment-format/config.jsonc' \
  --exclude='/comment-format/***' \
  --exclude='/vscode-extensions.txt' \
  --exclude='/vscode-extensions/' \
  --exclude='/setup.sh' \
  --exclude='/install.sh' \
  --exclude='/copy.sh' \
  --exclude='/versions.sh' \
  "$script_dir/" \
  "$HOME/"

# Install generated command help so it works without the original config repo.
help_dir="$HOME/.local/share/config-help"
python3 "$script_dir/.local/share/config-help/build.py" "$script_dir/docs" > "$help_dir/commands.zsh.tmp"
mv "$help_dir/commands.zsh.tmp" "$help_dir/commands.zsh"

# Ensure custom commands are accessible.
ZPROFILE="$HOME/.zprofile"  # Best place to put PATH exports
# Where custom commands are stored (already copied across as part of rsync)
LOCAL_BIN="$HOME/.local/bin"
# E.g. `'export PATH="/Users/thomas/.local/bin:$PATH"'`
LOCAL_PATH_EXPORT="export PATH=\"$LOCAL_BIN:\$PATH\""
if ! grep -Fqx "$LOCAL_PATH_EXPORT" "$ZPROFILE" 2>/dev/null; then
  echo "$LOCAL_PATH_EXPORT" >> "$ZPROFILE"
fi

# Build my cmdlog program (see README.md) from its source in this repo.
(cd "$script_dir/cmdlog" && go build -o "$LOCAL_BIN/cmdlog" .)
# Build each git tool from the shared source (the executable's name selects its command).
for command_name in rebase pick drop checkout; do
  (cd "$script_dir/git-tools" && go build -o "$LOCAL_BIN/$command_name" .)
done
# Build every comment tool (formatters and doc comment helpers). Each command directory becomes an
# executable with the same name, so adding a tool only requires adding another entry under
# comment-format/cmd/. Language mappings and shared defaults live in comment-format/config.jsonc.
for command_dir in "$script_dir/comment-format/cmd"/*/; do
  [[ -d "$command_dir" ]] || continue
  command_name="$(basename "$command_dir")"
  (cd "$script_dir/comment-format" && go build -o "$LOCAL_BIN/$command_name" "./cmd/$command_name")
done

# Personal Python environment with IPython and useful packages for interactive work. Uses the base
# executable even if this script was started from a virtual environment.
python_executable="$(python3 -c 'import sys; print(sys._base_executable)')"
bash "$script_dir/.local/share/python/setup.sh" "$HOME/.local/share/python-env" "$python_executable"

# Python commands declare their dependencies inline; uv prepares cached environments on first run.

if [[ ! " $* " =~ " --skip-safari " ]]; then
  # Apply Safari's shortcuts and enable its Develop menu and "Allow JavaScript from Apple Events"
  # (used by my scrollshot tool). Note this will quit Safari.
  #
  # Safari is sandboxed, so macOS only lets the terminal write its preferences if the terminal has
  # Full Disk Access (Settings -> Preferences -> Full Disk Access -> turn on the terminal you use).
  osascript -e 'tell application "Safari" to quit' 2>/dev/null || true
  if ! {
    # Make cmd+d duplicate the tab and remove the Add Bookmark shortcut to avoid a conflict.
    defaults write com.apple.Safari NSUserKeyEquivalents -dict-add \
      'Duplicate Tab' '@d' 'Add Bookmark…' '' &&
    defaults write com.apple.Safari IncludeDevelopMenu -bool true &&
    defaults write com.apple.Safari WebKitDeveloperExtrasEnabledPreferenceKey -bool true &&
    defaults write com.apple.Safari \
      "com.apple.Safari.ContentPageGroupIdentifier.WebKit2DeveloperExtrasEnabled" -bool true &&
    defaults write com.apple.Safari AllowJavaScriptFromAppleEvents -bool true
  } 2>/dev/null; then
    cat >&2 <<'EOF'
warning: couldn't write Safari's preferences (the terminal probably lacks Full Disk Access).
Set shortcuts manually in System Settings > Keyboard > Keyboard Shortcuts > App Shortcuts.
Enable developer settings in Safari > Settings > Advanced > 'Show features for web developers', then
Settings > Developer > 'Allow JavaScript from Apple Events'.
EOF
  fi
fi

# Install custom VS Code extensions from their source in this repo. VS Code only loads extensions it
# installed itself, so package each source directory as a .vsix (a zip with the extension under
# `extension/`) and install it, replacing any earlier install.
if command -v code >/dev/null; then
  vsix_dir="$(mktemp -d)"
  trap 'rm -rf "$vsix_dir"' EXIT
  for source_dir in "$script_dir/vscode-extensions"/*/; do
    [[ -d "$source_dir" ]] || continue
    package_name="$(basename "$source_dir")"
    if [[ "$package_name" == git-tools ]]; then
      # The extension's native gutter buttons require a proposed VS Code API, which this script
      # enables. --enable-snapshots also enables a loopback debugging port which gutter mode uses to
      # hold the displayed frame during sidebar transitions and keep blame gutters attached to each
      # editor. Inline mode never connects to this port.
      python3 "$source_dir/scripts/configure-runtime.py" --enable-snapshots
    fi
    mkdir "$vsix_dir/extension"
    rsync -a --exclude='/node_modules/' "${test_excludes[@]}" \
      "$source_dir/" "$vsix_dir/extension/"
    # Include the shared parser modules in the VS Code extensions that use them.
    if [[ "$package_name" == wrap-select || "$package_name" == comment-format ]]; then
      mkdir -p "$vsix_dir/extension/shared"
      rsync -a "${test_excludes[@]}" "$script_dir/.local/share/text-editing/" \
        "$vsix_dir/extension/shared/"
    fi
    if [[ -f "$vsix_dir/extension/package-lock.json" ]]; then
      npm ci --prefix "$vsix_dir/extension" --omit=dev --ignore-scripts --no-audit --no-fund
    fi
    (cd "$vsix_dir" && zip -qr "$package_name.vsix" extension \
      -x 'extension/package-lock.json' 'extension/node_modules/.package-lock.json')
    rm -rf "$vsix_dir/extension"
    # This prints a `url.parse()` deprecation warning (DEP0169), which is VS Code's fault: after
    # installing, its CLI always looks the extension up on the Marketplace, using a request helper
    # that still calls `url.parse()`. I cannot remove the warning, it's down to the VS Code devs to
    # change their code.
    code --install-extension "$vsix_dir/$package_name.vsix" --force
  done
fi

# Open SVG, HTML, XHTML and WebM files in Safari (I set these explicitly because I noticed Chrome
# could become the default for them if installed).
osascript -l JavaScript <<'JXA'
ObjC.import('AppKit');
ObjC.import('CoreServices');

function run() {
    var bundleID = $('com.apple.Safari');
    var application = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(bundleID);
    if (!ObjC.unwrap(application.path)) {
        console.log("warning: Safari isn't installed; skipping its file associations.");
        return;
    }
    ['public.svg-image', 'public.html', 'public.xhtml', 'org.webmproject.webm'].forEach(function (identifier) {
        var status = $.LSSetDefaultRoleHandlerForContentType($(identifier), 0xffffffff, bundleID);
        if (status !== 0) {
            throw new Error("Couldn't associate " + identifier + ' with Safari (error ' + status + ').');
        }
    });
}
JXA

# Open coding and documentation files in VS Code. Leave the existing HTML default alone.
osascript -l JavaScript <<'JXA'
ObjC.import('AppKit');
ObjC.import('CoreServices');

function run() {
    var bundleID = $('com.microsoft.VSCode');
    var application = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(bundleID);
    if (!ObjC.unwrap(application.path)) {
        console.log("warning: VS Code isn't installed; skipping its file associations.");
        return;
    }
    // Keep the existing explicit type preferences as well as resolving extensions below.
    var types = [
        ['JSON', $('public.json')],
        ['JavaScript', $('com.netscape.javascript-source')],
        ['CSS', $('public.css')],
        ['Python', $('public.python-script')],
    ];
    var extensions = [
        // Web source and styles. Deliberately omit html, htm, xhtml and other HTML variants.
        // macOS shares .ts/.mts types with video files, so those will also open in VS Code.
        'js', 'mjs', 'ts', 'mts', 'css',
        // General-purpose languages, headers and build files.
        'c', 'h', 'cc', 'hh', 'cpp', 'hpp', 'cxx', 'hxx', 'm', 'mm',
        'fs', 'swift', 'java', 'py', 'r', 'rb', 'php', 'pl', 'pm',
        'edn', 'f', 'f90', 'f95', 's', 'mk',
        // Shell scripts and automation.
        'sh', 'bash', 'zsh', 'ksh',
        // Structured data, configuration, queries and infrastructure.
        'json', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'plist',
        // Documentation and text.
        'md', 'markdown', 'txt',
    ];
    // Excluded because the native API cannot set defaults for these unregistered (dynamic)
    // types (error -50).
    // .jsx, .cjs, .tsx, .cts, .vue, .svelte, .astro, .scss, .sass, .less, .cs, .fsi, .fsx, .vb,
    // .go, .mod, .sum, .work, .rs, .kt, .kts, .scala, .sc, .groovy, .gradle, .dart, .pyi, .pyw,
    // .ipynb, .rmd, .jl, .rake, .gemspec, .lua, .ex, .exs, .erl, .hrl, .clj, .cljs, .cljc, .hs,
    // .lhs, .elm, .ml, .mli, .zig, .sol, .asm, .v, .sv, .vhd, .vhdl, .cmake, .fish, .ps1, .psm1,
    // .psd1, .bat, .cmd, .awk, .sed, .jsonl, .jsonc, .json5, .toml, .ini, .cfg, .conf, .properties, .env,
    // .xsd, .xsl, .xslt, .dtd, .sql, .graphql, .gql, .proto, .prisma, .tf, .tfvars, .hcl, .nix,
    // .mdx, .rst, .adoc, .org, .tex, .bib.
    extensions.forEach(function (extension) {
        var type = $.UTTypeCreatePreferredIdentifierForTag(
            $('public.filename-extension'), $(extension), null);
        types.push(['.' + extension, ObjC.castRefToObject(type)]);
    });
    var seen = {};
    types.forEach(function (entry) {
        var identifier = ObjC.unwrap(entry[1]);
        // The API rejects unregistered (dynamic) types. Leave their existing app choice alone.
        if (identifier && identifier.indexOf('dyn.') === 0) return;
        if (!identifier || seen[identifier]) return;
        seen[identifier] = true;
        // Several extensions can share a type. Never change HTML indirectly through an alias,
        // or set a catch-all handler for unrelated documents.
        if ($.UTTypeConformsTo(entry[1], $('public.html')) ||
            ['public.item', 'public.content', 'public.data', 'public.text'].indexOf(identifier) !== -1) {
            console.log('warning: skipping ' + entry[0] + ' because it resolves to ' + identifier + '.');
            return;
        }
        var status = $.LSSetDefaultRoleHandlerForContentType(entry[1], 0xffffffff, bundleID);
        if (status !== 0) {
            console.log("warning: couldn't associate " + entry[0] + ' files with VS Code (error ' + status + ').');
        }
    });
}
JXA

# Apply Maccy (clipboard history) settings with `defaults write` rather than by copying its
# preferences file (macOS caches preferences, so a copied file can be ignored or overwritten, and
# the file also holds window positions etc). Skip this if Maccy isn't installed (install.sh installs
# it).
if [ -d /Applications/Maccy.app ]; then
  # Writing Maccy's preferences requires Full Disk Access, as with Safari.
  if {
    # Open with cmd+shift+v. The shortcut is a Carbon key code (9 = V) plus modifiers summed (cmd =
    # 256, shift = 512, alt = 2048, ctrl = 4096).
    defaults write org.p0deje.Maccy KeyboardShortcuts_popup -string \
      '{"carbonKeyCode":9,"carbonModifiers":768}' &&
    defaults write org.p0deje.Maccy menuIcon -string paperclip &&
    # Choosing an item pastes it, not just copies it.
    defaults write org.p0deje.Maccy pasteByDefault -bool true &&
    defaults write org.p0deje.Maccy removeFormattingByDefault -bool true &&
    defaults write org.p0deje.Maccy searchMode -string mixed &&
    defaults write org.p0deje.Maccy openPreviewAutomatically -bool true &&
    defaults write org.p0deje.Maccy previewDelay -int 500 &&  # Milliseconds
    defaults write org.p0deje.Maccy showRecentCopyInMenuBar -bool false &&
    defaults write org.p0deje.Maccy SUEnableAutomaticChecks -bool false  # Homebrew handles updates.
  }; then
    # Restart Maccy so it picks up the settings.
    killall Maccy 2>/dev/null || true
    # Opening Maccy straight after killing it can fail with LaunchServices error -600, even once its
    # process has exited (LaunchServices can briefly still treat it as running), so retry for up to
    # 5 seconds.
    attempts=0
    until open -a Maccy 2>/dev/null; do
      attempts=$((attempts + 1))
      if [ "$attempts" -ge 50 ]; then
        open -a Maccy  # Final attempt, letting its error show
        break
      fi
      sleep 0.1
    done
  else
    echo "warning: couldn't write Maccy's preferences (the terminal probably lacks Full Disk Access)." >&2
  fi

  # Launch at login (not stored in Maccy's preferences, so can't be set with `defaults write`).
  # macOS will ask for permission for the terminal to control System Events the first time.
  if ! osascript -e 'tell application "System Events" to get the name of every login item' \
    | grep -q Maccy; then
    osascript -e \
      'tell application "System Events" to make login item at end with properties {path:"/Applications/Maccy.app", hidden:true}' >/dev/null ||
      echo \
        "warning: couldn't add Maccy as a login item. Enable 'Launch at login' in Maccy's settings instead." >&2
  fi
fi

# Turn off macOS's ctrl+up (Mission Control) and ctrl+down (App Exposé, i.e. the current app's
# windows) shortcuts, so editors can jump between changes and terminals between prompts (see
# config.ghostty). Also free ctrl+left/right and their shift variants for VS Code's cursor history
# by disabling the Spaces switching shortcuts. F3 or a four-finger swipe up still opens Mission
# Control, and a four-finger swipe down (turned on below) opens App Exposé.
#
# 32/33 are Mission Control/App Exposé, with shift variants 34/35; 79/81 switch Spaces left/right,
# with shift variants 80/82. Their default keys are kept, so System Settings still shows them (65535
# = no character, key codes 126/125 = up/down and 123/124 = left/right, 8650752 = ctrl plus the fn
# flag that arrow keys always carry; shift adds 131072). The values are written as XML, as the
# shorter `{enabled = 0; ...}` form stores them as strings, which macOS ignores.
for hotkey in '32 126 8650752' '33 125 8650752' '34 126 8781824' '35 125 8781824' \
  '79 123 8650752' '80 123 8781824' '81 124 8650752' '82 124 8781824'; do
  read -r id key_code modifiers <<< "$hotkey"
  params="<integer>65535</integer><integer>$key_code</integer><integer>$modifiers</integer>"
  value="<dict><key>parameters</key><array>$params</array><key>type</key><string>standard</string></dict>"
  defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add "$id" \
    "<dict><key>enabled</key><false/><key>value</key>$value</dict>"
done
# Apply the shortcut changes now, rather than at the next login.
/System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings -u

# Usage: `trackpad_setting <trackpad name> <global name> <type flag> <value>`
#
# Sets a trackpad setting the way System Settings does, i.e. for the built-in trackpad, for a
# Bluetooth (Magic) trackpad, and in this Mac's global settings (under a different name). Written
# like this, it takes effect at the next login.
trackpad_setting() {
  defaults write com.apple.AppleMultitouchTrackpad "$1" "$3" "$4"
  defaults write com.apple.driver.AppleBluetoothMultitouch.trackpad "$1" "$3" "$4"
  defaults -currentHost write -g "$2" "$3" "$4"
}

# Drag with three fingers (e.g. to select text or move a window), without pressing.
trackpad_setting TrackpadThreeFingerDrag com.apple.trackpad.threeFingerDragGesture -bool true
# Swipe with four fingers rather than three (2 = on, 0 = off), as three fingers now drag. Up opens
# Mission Control, down opens App Exposé, and left/right move between spaces and full-screen apps.
# The Dock reads the up/down ones when it starts, so they also take effect at the next login.
trackpad_setting TrackpadThreeFingerVertSwipeGesture \
  com.apple.trackpad.threeFingerVertSwipeGesture \
  -int 0
trackpad_setting TrackpadFourFingerVertSwipeGesture com.apple.trackpad.fourFingerVertSwipeGesture \
  -int 2
trackpad_setting TrackpadThreeFingerHorizSwipeGesture \
  com.apple.trackpad.threeFingerHorizSwipeGesture \
  -int 0
trackpad_setting TrackpadFourFingerHorizSwipeGesture \
  com.apple.trackpad.fourFingerHorizSwipeGesture \
  -int 2
defaults write com.apple.dock showMissionControlGestureEnabled -bool true
defaults write com.apple.dock showAppExposeGestureEnabled -bool true
# Tap to click. It's a boolean for the trackpads but an integer globally, so it can't be set with
# `trackpad_setting`.
defaults write com.apple.AppleMultitouchTrackpad Clicking -bool true
defaults write com.apple.driver.AppleBluetoothMultitouch.trackpad Clicking -bool true
defaults -currentHost write -g com.apple.mouse.tapBehavior -int 1

# Turn off iCloud Drive's "Optimize Mac Storage" to keep files locally as well as in iCloud. Can
# verify the toggle in System Settings > Apple Account > iCloud > Drive. If run out of space, can
# turn back on globally and only keep selected files/folders locally (Finder -> right-click -> "Keep
# Downloaded").
defaults write com.apple.bird optimize-storage -bool false
defaults write -g AppleShowAllExtensions -bool true  # Show every file's extension in Finder.
# Don't capitalise words automatically.
defaults write -g NSAutomaticCapitalizationEnabled -bool false
# Don't turn two spaces into a full stop.
defaults write -g NSAutomaticPeriodSubstitutionEnabled -bool false
# Tab moves between all controls in dialogs, not just text fields.
defaults write -g AppleKeyboardUIMode -int 2
defaults write com.apple.finder ShowPathbar -bool true
defaults write com.apple.finder ShowStatusBar -bool true
defaults write com.apple.finder FXPreferredViewStyle -string Nlsv  # List view by default in Finder
# Delete items from the Bin after 30 days.
defaults write com.apple.finder FXRemoveOldTrashItems -bool true
# Save screenshots to Downloads, not Desktop.
defaults write com.apple.screencapture location -string '~/Downloads'
# Only show the desktop when clicking the wallpaper in Stage Manager, not normally.
defaults write com.apple.WindowManager EnableStandardClickToShowDesktop -bool false
# No gaps between tiled windows
defaults write com.apple.WindowManager EnableTiledWindowMargins -bool false
