### Reslice

`reslice [options] input.pdf output.pdf` - re-paginate a PDF by treating its pages as one vertical strip, scaling to the target width, and cutting into new pages. Text stays selectable and vector graphics stay vector; links and bookmarks are not carried over.

* `--page a4` (default), `a3`, `a5`, `letter`, `legal`, or `<width>x<height>` in mm sets the target size.
* `--margin <mm>` adds a margin (default 0).
* `-A <fraction>`, `-B <fraction>`, or `-C <fraction>` searches for blank gaps after, before, or around each nominal cut. For example, `-C 0.1` searches within 10% of the nominal content height on either side. Page heights can then vary; the last page is padded to at least the target height.

E.g.: `reslice --page a4 -C 0.1 capture.pdf paginated.pdf`.

### Cropping PDFs

Usage: `pdfcrop [options] <input-path> <output-path> `

Options:
  * --pages <selection> - page number(s) to crop, as comma-separated ranges, e.g. '1-3,5,7'
  * --all <mm> - amount to crop from to all sides of the selected pages (can override selected sides below)
  * --top <mm> - override crop amount from top
  * --right <mm> - override crop amount from right
  * --bottom <mm> - override crop amount from bottom
  * --left <mm> - override crop amount from left
  * `--force` - allow overwriting an existing output file
  * `--upw`, `--opw`, `--upw-file`, `--opw-file` - pass PDF passwords or password file paths

Individual edges override --all regardless of option order. Cropping preserves text and vectors;
excluded content remains in the PDF (just hidden).

Uses `pdfcpu crop` (installed by `./install.sh`) internally.

### Poppler PDF tools

These tools come from Poppler (`brew install poppler` in `install.sh`):

* `pdfunite <source-paths...> <output-path>` - merge PDFs in the given order into the final output path.
* `pdfseparate <source-path> <output-path-format>` - split a PDF into one file per page. Output format uses `%d` for 1-based page number, e.g. `'page-%d.pdf'` produces `page-1.pdf`, `page-2.pdf`, etc.
* `pdfimages -all <source-path> <output-path-prefix>` - extract embedded images, saved as `<output-path-prefix>001.png`, `<output-path-prefix>002.jpg`, etc. Add `-p` to include page numbers in the suffix.
