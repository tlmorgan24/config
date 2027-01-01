### `convert`

Provides a simple, consistent interface for all sorts of file conversions.

Usage: `convert [options] <source> <destination or extension>`

With a destination path, infers the output format from its extension:
  `convert file.svg converted.pdf` -> converted.pdf
With just an extension, replaces the source's final extension and keep its name and directory:
  `convert file.svg pdf` -> file.pdf

The parent directory must exist. Success prints the absolute output path.

Options:
* `-f, --force` - Replace an existing destination file.
* `-p, --page SPEC` - Select PDF pages (1-based) to include in the conversion. Can use comma-separated pages/ranges and -i for "ith page from last", e.g. `1,3-5,-1`. By default, all pages are used. Image output formats stack the selected pages vertically in the specified order.
* `-r, --dpi N` - PDF/SVG rendering resolution, 1–2400 (default: 150).
* `-h, --help` - Show usage and supported conversions.
