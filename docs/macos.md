Some of these are default, others are custom and applied by `./copy.sh` with `defaults write` (might not take effect until next login).

* Trackpad tap to click, three-finger drag
* Four-finger swipe up for Mission Control (show all desktop windows)
* Four-finger swipe down for App Exposé (show all windows of current app)
* Four-finger swipe left/right to switch between full-screen spaces.
* ctrl+arrow keys no longer open Mission Control / App Exposé / switch full-screen space, freeing them for other apps (e.g. terminal "jump to prompt" and VS Code "jump to previous/next cursor history location"). The functionality is not lost, thanks to the 4-finger trackpad gestures.
* cmd+tab - switch between most-recently focused apps
* alt+cmd+c - copy path(s) of currently selected Finder item(s). If multiple selected items, get copied separated by spaces.
* cmd+backspace - move currently selected Finder item(s) to bin.
* cmd+- - zoom out
* cmd+= - zoom in
* cmd+0 - reset zoom
* cmd+n - new window 
* cmd+w - close tab (if window has multiple tabs) or close window (otherwise)
* cmd+shift+w - close window (even if has multiple tabs)
* cmd+d - duplicate Safari tab (I prefer this over the default "Add bookmark")
* cmd+q - quit app
* cmd+shift+3 - screenshot entire screen.
* cmd+shift+4 - drag to select area to screenshot, or press space then click window to screenshot
* Add ctrl to either of above to save to clipboard instead of default save location.
* cmd+shift+5: show all capture options (including screen recording) and set default save location.

* touch ID button - lock screen
* `caffeinate` - prevent device from sleeping, even when device locks and display turns off (only while lid is open; a closed lid always sleeps)

* Finder: show all file extensions, path bar, status bar, list view, keep all files available locally (even if backed up in iCloud), delete items from the Bin after 30 days.
* Typing: no auto-capitalisation, no double-space full stop.
* Tab moves between all controls in dialogs.
* Screenshots save to Downloads.
* Clicking the wallpaper only shows the desktop if in Stage Manager, rather than always.
* No gaps between tiled windows.

### `scrollshot`

`scrollshot [options] output_path` - take scrolling screenshot of current Safari tab and save as PDF (if output path ends in .pdf) or PNG (otherwise).

Three modes:
  * `--click` - waits for you to click, then uses nearest scrollable ancestor of the clicked element (or the page, if none).
  * `--selector <CSS>`: uses nearest scrollable ancestor of the element matching the CSS selector (or the page, if none).
  * Default - uses the scroller (an element, or the page itself) with the most hidden scrollable content

PDF-only options:
  * `--page <width>x<height>` - set PDF page size in mm. Default is A4. Can also use `--page max` to aim for a single page which perfectly fits all the content (if too long, falls back to maximum-possible page height for each page).
  * `-A`/`-B`/`-C` `<fraction>` - intelligently search for suitable cutting location to separate the PDF pages (passed to "reslice" tool below). Cannot use with `--page max`.
