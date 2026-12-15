"""Run with python3 .zsh/convert-test.py (requires zsh, no conversion tools needed).

Set CONVERT_REAL_PDF=1 or CONVERT_REAL_MEDIA=1 to check installed conversion tools too.
"""

import json
import importlib.util
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET


CONVERT = Path(__file__).resolve().with_name('convert.zsh')
SUPPORT = CONVERT.with_name('convert-support.py')
INSTALL = CONVERT.parent.parent / 'install.sh'

# Model the different output conventions, including converters which report success
# without producing a file. Real converter smoke checks are run separately.
BACKEND = r'''
import json
import os
from pathlib import Path
import sys

tool = Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ['CONVERT_LOG'], 'a') as log:
    log.write(json.dumps([tool, args]) + '\n')
mode = os.environ.get('CONVERT_MODE', '')
if os.environ.get('CONVERT_MODE_TOOL', tool) != tool:
    mode = ''
if tool == 'pdfinfo':
    print('Pages:          ' + os.environ.get('CONVERT_PAGES', '1'))
    sys.exit(0)
if tool == 'ffprobe':
    if os.environ.get('CONVERT_PROBE_FAIL'):
        print('cannot inspect media', file=sys.stderr)
        sys.exit(6)
    extension = Path(args[-1]).suffix
    video = {'index': 0, 'codec_type': 'video', 'codec_name': 'h264', 'pix_fmt': 'yuv420p'}
    audio = {'index': 1, 'codec_type': 'audio', 'codec_name': 'aac'}
    if extension in ('.mp3', '.wav', '.flac'):
        streams = [dict(audio, index=0, codec_name=extension[1:])]
    elif extension == '.gif':
        streams = [dict(video, codec_name='gif', pix_fmt='bgra')]
    elif extension in ('.srt', '.vtt'):
        streams = [{'index': 0, 'codec_type': 'subtitle', 'codec_name': 'subrip'}]
    else:
        streams = [video, audio]
    print(os.environ.get('CONVERT_STREAMS', json.dumps({'streams': streams})))
    sys.exit(0)
if tool == 'ffmpeg' and os.environ.get('CONVERT_COPY_FAIL') and 'copy' in args:
    Path(args[-1]).write_text('partial')
    sys.exit(8)
if mode == 'empty':
    sys.exit(0)
if tool in ('soffice', 'libreoffice'):
    folder = Path(args[args.index('--outdir') + 1])
    ext = args[args.index('--convert-to') + 1].split(':')[0]
    output = folder / (Path(args[-1]).stem + '.' + ext)
elif tool == 'rsvg-convert':
    output = Path(args[args.index('--output') + 1])
elif tool in ('cwebp', 'dwebp'):
    output = Path(args[args.index('-o') + 1])
elif tool == 'sips':
    output = Path(args[args.index('--out') + 1])
elif tool in ('pandoc', 'img2pdf'):
    output = Path(args[args.index('--output') + 1])
elif tool == 'pdftoppm':
    ext = ('jpg' if '-jpeg' in args else 'tif' if '-tiff' in args else
           'pgm' if '-gray' in args else 'pbm' if '-mono' in args else
           'png' if '-png' in args else 'ppm')
    output = Path(args[-1] + '.' + ext)
elif tool == 'pdfseparate':
    output = Path(args[-1].replace('%d', args[args.index('-f') + 1]))
elif tool == 'latexmk':
    folder = Path(next(a.split('=', 1)[1] for a in args if a.startswith('-outdir=')))
    output = folder / (Path(args[-1]).stem + '.pdf')
elif tool == 'gs':
    output = Path(next(a.split('=', 1)[1] for a in args if a.startswith('-sOutputFile=')))
else:
    output = Path(args[-1])
if tool == 'pdftohtml':
    output.with_suffix('.png').write_bytes(b'example image')
    tag = 'image' if '-xml' in args else 'img'
    output.write_text(f'<{tag} src="result.png"/>')
    sys.exit(0)
output.write_text('converted')
if tool == 'pdftocairo' and os.environ.get('CONVERT_PAGES', '1') != '1':
    output.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="40pt" height="20pt" '
                      'viewBox="0 0 40 20"><path id="glyph0" d="M0 0L10 10"/></svg>')
if mode == 'fail':
    sys.exit(7)
if mode == 'sidecar':
    (output.parent / 'sidecar').write_text('extra')
if mode == 'race':
    Path(os.environ['CONVERT_DEST']).write_text('created meanwhile')
'''


class Conversion(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name).resolve()
        self.bin = self.work / 'bin'
        self.bin.mkdir()
        # Expose only the selected backends, independently of installed tools.
        for tool in ('mktemp', 'mkdir', 'rm', 'ln', 'mv', 'cat'):
            system = Path('/bin') / tool
            if not system.exists():
                system = Path('/usr/bin') / tool
            (self.bin / tool).symlink_to(system)
        self.log = self.work / 'calls.jsonl'
        self.env = dict(os.environ, PATH=str(self.bin), CONVERT_LOG=str(self.log))
        (self.bin / 'python3').symlink_to(sys.executable)

    def backend(self, *tools):
        if 'ffmpeg' in tools:
            tools = (*tools, 'ffprobe')
        for tool in tools:
            path = self.bin / tool
            path.write_text(f'#!{sys.executable}\n' + BACKEND)
            path.chmod(0o755)

    def source(self, name='drawing.svg'):
        path = self.work / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('original')
        return path

    def run_convert(self, *args, script='convert "$@"'):
        result = subprocess.run(
            ['/bin/zsh', '-f', '-c', 'source "$1"\nshift\n' + script,
             'convert-test', str(CONVERT), *map(str, args)],
            cwd=self.work, env=self.env, capture_output=True, text=True,
        )
        self.assertEqual(list(self.work.glob('.convert.*')), [])
        return result

    def successful(self, *args, **kwargs):
        result = self.run_convert(*args, **kwargs)
        self.assertEqual(result.returncode, 0, result.stderr)
        return Path(result.stdout.strip())

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def test_help_and_argument_validation(self):
        help_text = self.run_convert('--help').stdout
        self.assertIn('Documents:    doc, docx, odt, rtf, txt,', help_text)
        self.assertNotIn('docx, odt, rtf            -> doc', help_text)
        for args in ((), ('a',), ('a', 'b', 'c'), ('--unknown',),
                     ('--page',), ('--page', '0'), ('--page', '-1'),
                     ('--dpi', '2401'), ('--dpi', 'no'), ('--page', '9' * 30)):
            with self.subTest(args=args):
                self.assertEqual(self.run_convert(*args).returncode, 2)

    def test_replaces_last_extension_beside_source(self):
        self.backend('rsvg-convert')
        src = self.source('a folder/drawing.v2.SVG')
        dest = self.successful(src, '.PDF')
        self.assertEqual(dest, src.with_suffix('.PDF'))
        self.assertEqual(dest.read_text(), 'converted')
        self.assertEqual(src.read_text(), 'original')

    def test_explicit_destination_and_shell_metacharacters(self):
        self.backend('rsvg-convert')
        src = self.source("-a '$(touch INJECTED);*.svg")
        dest = self.successful('--', src.name, 'a b.pdf')
        self.assertEqual(dest.name, 'a b.pdf')
        self.assertFalse((self.work / 'INJECTED').exists())
        self.assertIn(str(src), self.calls()[0][1])

    def test_invalid_paths(self):
        self.source()
        self.source('noextension')
        self.source('.hidden')
        for src, dest in (('missing.svg', 'pdf'), ('bin', 'pdf'),
                          ('noextension', 'pdf'), ('.hidden', 'pdf'),
                          ('drawing.svg', 'missing/out.pdf'),
                          ('drawing.svg', 'no-extension!')):
            with self.subTest(src=src, dest=dest):
                self.assertNotEqual(self.run_convert(src, dest).returncode, 0)

    def test_existing_destination_requires_force(self):
        self.backend('rsvg-convert')
        src = self.source()
        dest = self.source('drawing.pdf')
        self.assertEqual(self.run_convert(src, 'pdf').returncode, 1)
        self.assertEqual(dest.read_text(), 'original')
        self.successful('-f', src, 'pdf')
        self.assertEqual(dest.read_text(), 'converted')

    def test_force_allows_destination_linked_to_source(self):
        self.backend('rsvg-convert')
        src = self.source()
        symlink = self.work / 'link.pdf'
        symlink.symlink_to(src)
        hardlink = self.work / 'hard.pdf'
        os.link(src, hardlink)
        for dest in (symlink, hardlink):
            self.assertEqual(self.run_convert(src, dest).returncode, 1)
            self.successful('-f', src, dest)
            self.assertEqual(dest.read_text(), 'converted')
        self.assertEqual(src.read_text(), 'original')

    def test_force_allows_replacing_source_through_a_link(self):
        self.backend('rsvg-convert')
        dest = self.source('drawing.pdf')
        src = self.work / 'drawing.svg'
        src.symlink_to(dest)
        self.successful('-f', src, dest)
        self.assertEqual(dest.read_text(), 'converted')
        self.assertEqual(src.read_text(), 'converted')

    def test_dangling_symlink_requires_force(self):
        self.backend('rsvg-convert')
        src = self.source()
        dest = self.work / 'drawing.pdf'
        dest.symlink_to(self.work / 'absent')
        self.assertEqual(self.run_convert(src, 'pdf').returncode, 1)
        self.successful('-f', src, 'pdf')
        self.assertFalse(dest.is_symlink())
        self.assertFalse((self.work / 'absent').exists())

    def test_same_format_aliases_rejected(self):
        for src, dest in (('a.jpeg', 'JPG'), ('a.tif', 'tiff'), ('a.markdown', 'md')):
            self.assertEqual(self.run_convert(self.source(src), dest).returncode, 2)

    def test_unsupported_pair_and_missing_dependency(self):
        src = self.source()
        self.assertEqual(self.run_convert(src, 'srt').returncode, 2)
        result = self.run_convert(src, 'pdf')
        self.assertEqual(result.returncode, 127)
        self.assertIn('rsvg-convert', result.stderr)

    def test_failures_preserve_destination_and_status(self):
        self.backend('rsvg-convert')
        src = self.source()
        dest = self.source('drawing.pdf')
        for mode, expected in (('fail', 7), ('empty', 1), ('sidecar', 1)):
            self.env['CONVERT_MODE'] = mode
            self.assertEqual(self.run_convert('-f', src, 'pdf').returncode, expected)
            self.assertEqual(dest.read_text(), 'original')

    def test_file_created_during_conversion_is_preserved(self):
        self.backend('rsvg-convert')
        src = self.source()
        dest = src.with_suffix('.pdf')
        self.env.update(CONVERT_MODE='race', CONVERT_DEST=str(dest))
        self.assertNotEqual(self.run_convert(src, 'pdf').returncode, 0)
        self.assertEqual(dest.read_text(), 'created meanwhile')

    def test_office_groups_and_isolated_profile(self):
        self.backend('soffice')
        for ext, target in (('docx', 'pdf'), ('xlsx', 'csv'), ('csv', 'xlsx'),
                            ('pptx', 'pdf'), ('ods', 'tsv'), ('txt', 'docx')):
            with self.subTest(ext=ext, target=target):
                src = self.source(f'{ext}.{ext}')
                self.successful(src, target)
                args = self.calls()[-1][1]
                profile = next(a.split('file://')[1] for a in args if a.startswith('-env:'))
                self.assertFalse(Path(profile).exists())

    def test_libreoffice_executable_fallback(self):
        self.backend('libreoffice')
        self.successful(self.source('a.docx'), 'pdf')
        self.assertEqual(self.calls()[0][0], 'libreoffice')

    def test_pdf_text_and_page_selection(self):
        self.backend('pdftotext', 'pdfinfo')
        src = self.source('book.pdf')
        self.env['CONVERT_PAGES'] = '4'
        self.successful(src, 'txt')
        self.assertNotIn('-f', self.calls()[-1][1])
        self.successful('-f', '--page', '03', src, 'txt')
        self.assertIn('3', self.calls()[-1][1])
        self.assertEqual(self.run_convert('-f', '--page', '5', src, 'txt').returncode, 2)

    def test_pdf_images_join_pages_by_default_and_allow_selection(self):
        self.backend('pdftoppm', 'pdfinfo', 'magick')
        src = self.source('book.pdf')
        self.env['CONVERT_PAGES'] = '4'
        self.successful(src, 'png')
        calls = self.calls()
        renders = [args for tool, args in calls if tool == 'pdftoppm']
        self.assertEqual([args[args.index('-f') + 1] for args in renders],
                         ['1', '2', '3', '4'])
        self.assertEqual(calls[-1][0], 'magick')
        self.assertIn('-append', calls[-1][1])
        dest = self.successful('--page', '2', '--dpi', '200', src, 'tiff')
        self.assertEqual(dest.suffix, '.tiff')
        self.assertIn('-tiff', self.calls()[-1][1])
        self.assertIn('200', self.calls()[-1][1])

    def test_pdf_join_uses_numeric_page_order_and_encodes_after_joining(self):
        self.backend('pdftoppm', 'pdfinfo', 'magick')
        self.env['CONVERT_PAGES'] = '12'
        self.successful(self.source('book.pdf'), 'jpg')
        calls = self.calls()
        join = next(args for tool, args in calls if tool == 'magick' and '-append' in args)
        self.assertEqual([Path(arg).name for arg in join[:12]],
                         [f'page-{number}.png' for number in range(1, 13)])
        renders = [args for tool, args in calls if tool == 'pdftoppm']
        self.assertTrue(all('-png' in args and '-jpeg' not in args for args in renders))
        self.assertEqual(calls[-1][0], 'magick')
        self.assertNotIn('-append', calls[-1][1])
        self.assertEqual(Path(calls[-1][1][0]).name, 'joined.png')

    def test_pdf_join_missing_dependency_is_clear(self):
        self.backend('pdftoppm', 'pdfinfo')
        self.env['CONVERT_PAGES'] = '2'
        src = self.source('book.pdf')
        result = self.run_convert(src, 'png')
        self.assertEqual(result.returncode, 127)
        self.assertIn('imagemagick', result.stderr)
        self.assertFalse(src.with_suffix('.png').exists())
        self.assertEqual([tool for tool, args in self.calls()], ['pdfinfo'])

    def test_pdf_join_failure_does_not_replace_destination(self):
        self.backend('pdftoppm', 'pdfinfo', 'magick')
        self.env.update(CONVERT_PAGES='3', CONVERT_MODE='fail', CONVERT_MODE_TOOL='magick')
        src = self.source('book.pdf')
        dest = self.source('book.png')
        result = self.run_convert('-f', src, 'png')
        self.assertEqual(result.returncode, 7, result.stderr)
        self.assertEqual(dest.read_text(), 'original')

    def test_single_page_pdf_and_jpeg_alias(self):
        self.backend('pdftoppm', 'pdfinfo')
        self.successful(self.source('a.pdf'), 'JPEG')
        self.assertIn('-jpeg', self.calls()[-1][1])

    def test_irrelevant_options_rejected(self):
        self.backend('ffmpeg', 'rsvg-convert')
        self.assertEqual(self.run_convert('--page', '1', self.source(), 'pdf').returncode, 2)
        self.assertEqual(self.run_convert('--dpi', '150', self.source('a.wav'), 'flac').returncode, 2)

    def test_image_backends(self):
        for tool, src, dest in (('sips', 'a.png', 'jpeg'), ('cwebp', 'b.png', 'webp'),
                                ('dwebp', 'c.webp', 'png'), ('magick', 'd.gif', 'pdf')):
            with self.subTest(tool=tool):
                self.backend(tool)
                self.successful(self.source(src), dest)
                self.assertEqual(self.calls()[-1][0], tool)

    def test_pandoc_formats_and_resources(self):
        self.backend('pandoc')
        src = self.source('notes/chapter.MARKDOWN')
        self.successful(src, self.work / 'chapter.tex')
        args = self.calls()[-1][1]
        self.assertEqual(args[:2], ['--from', 'markdown'])
        self.assertIn('latex', args)
        self.assertIn('--resource-path=' + str(src.parent), args)

    def test_ffmpeg_audio_extraction(self):
        self.backend('ffmpeg')
        self.successful(self.source('clip.mov'), 'mp3')
        args = self.calls()[-1][1]
        self.assertIn('-nostdin', args)
        self.assertIn('0:1', args)
        self.assertIn('libmp3lame', args)
        self.assertNotIn('0:0', args)

    def test_pdf_html_and_xml_embed_images(self):
        self.backend('pdftohtml', 'pdfinfo')
        src = self.source('book.pdf')
        for ext in ('html', 'xml'):
            with self.subTest(ext=ext):
                dest = self.successful(src, ext)
                self.assertIn('data:image/png;base64,', dest.read_text())
                self.assertNotIn('src="result.png"', dest.read_text())
                self.assertEqual(list(self.work.glob('result*')), [])

    def test_pdf_vector_formats(self):
        self.backend('pdftocairo', 'pdftops', 'pdfinfo')
        src = self.source('book.pdf')
        for ext, tool in (('svg', 'pdftocairo'), ('ps', 'pdftops'), ('eps', 'pdftops')):
            with self.subTest(ext=ext):
                self.successful(src, ext)
                self.assertEqual(self.calls()[-1][0], tool)
                if ext != 'ps':
                    self.assertIn('-' + ext, self.calls()[-1][1])

    def test_removed_directory_export_options_are_rejected(self):
        for option in ('--all-pages', '-a'):
            result = self.run_convert(option, self.source('book.pdf'), 'png')
            self.assertEqual(result.returncode, 2)
            self.assertIn('unknown option', result.stderr)
        self.assertNotIn('--all-pages', self.run_convert('--help').stdout)

    def test_selected_ranges_stack_in_requested_order(self):
        self.backend('pdftoppm', 'pdftocairo', 'pdfinfo', 'magick')
        self.env['CONVERT_PAGES'] = '5'
        src = self.source('book.pdf')
        for extension in ('png', 'svg'):
            with self.subTest(extension=extension):
                self.log.unlink(missing_ok=True)
                self.successful('--page', '3-1,-1,2-3', src, extension)
                renders = [args for tool, args in self.calls()
                           if tool in ('pdftoppm', 'pdftocairo')]
                self.assertEqual([args[args.index('-f') + 1] for args in renders],
                                 ['3', '2', '1', '5', '2', '3'])

    def test_contiguous_ranges_are_passed_to_text_and_markup_tools(self):
        self.backend('pdftotext', 'pdftohtml', 'pdfinfo', 'pdftops')
        self.env['CONVERT_PAGES'] = '5'
        src = self.source('book.pdf')
        for extension in ('txt', 'html', 'ps'):
            self.successful('--page', '02-04', src, extension)
            args = next(args for tool, args in reversed(self.calls())
                        if tool in ('pdftotext', 'pdftohtml', 'pdftops'))
            self.assertEqual(args[args.index('-f') + 1], '2')
            self.assertEqual(args[args.index('-l') + 1], '4')

    def test_reordered_text_pages_use_selected_pdf(self):
        self.backend('pdftotext', 'pdfinfo', 'pdfseparate', 'pdfunite')
        self.env['CONVERT_PAGES'] = '5'
        self.successful('--page', '3-1,-1', self.source('book.pdf'), 'txt')
        calls = self.calls()
        merge = next(args for tool, args in calls if tool == 'pdfunite')
        self.assertEqual([Path(arg).name for arg in merge[:-1]],
                         [f'selected-{number}-{number}.pdf' for number in (3, 2, 1, 5)])
        self.assertEqual(Path(calls[-1][1][-2]).name, 'selected.pdf')
        self.assertNotIn('-f', calls[-1][1])

    def test_pdf_vectors_stack_by_default_and_allow_selection(self):
        self.backend('pdftocairo', 'pdftops', 'pdfinfo', 'rsvg-convert')
        self.env['CONVERT_PAGES'] = '12'
        src = self.source('book.pdf')
        dest = self.successful(src, 'svg')
        root = ET.parse(dest).getroot()
        self.assertEqual(root.attrib['viewBox'], '0 0 40 240')
        self.assertEqual([node.attrib['id'] for node in root.iter() if 'id' in node.attrib],
                         [f'page{number}-glyph0' for number in range(1, 13)])
        calls = [args for tool, args in self.calls() if tool == 'pdftocairo']
        self.assertEqual([args[args.index('-f') + 1] for args in calls],
                         [str(number) for number in range(1, 13)])
        self.successful(src, 'eps')
        self.assertEqual(self.calls()[-1][0], 'rsvg-convert')
        self.successful('--page', '2', src, 'selected.svg')
        self.assertEqual(self.calls()[-1][0], 'pdftocairo')
        self.assertIn('2', self.calls()[-1][1])

    def test_pdf_vector_stack_failure_preserves_destination(self):
        self.backend('pdftocairo', 'pdfinfo')
        self.env.update(CONVERT_PAGES='2', CONVERT_MODE='fail', CONVERT_MODE_TOOL='pdftocairo')
        src = self.source('book.pdf')
        dest = self.source('book.svg')
        self.assertEqual(self.run_convert('-f', src, dest).returncode, 7)
        self.assertEqual(dest.read_text(), 'original')

    def test_pdf_vector_stack_missing_dependency(self):
        self.backend('pdftops', 'pdfinfo')
        self.env['CONVERT_PAGES'] = '2'
        result = self.run_convert(self.source('book.pdf'), 'eps')
        self.assertEqual(result.returncode, 127)
        self.assertIn("requires 'pdftocairo'", result.stderr)

    def test_pdf_bitmap_and_coordinate_formats(self):
        self.backend('pdftoppm', 'pdftotext', 'pdfinfo')
        src = self.source('book.pdf')
        for ext in ('ppm', 'pgm', 'pbm', 'tsv'):
            self.successful(src, ext)
        self.assertIn('-tsv', self.calls()[-1][1])

    def test_svg_and_pdf_chain_to_other_images(self):
        self.backend('rsvg-convert', 'pdftoppm', 'pdfinfo', 'cwebp', 'sips')
        self.successful(self.source(), 'jpg')
        self.assertEqual([c[0] for c in self.calls()], ['rsvg-convert', 'sips'])
        self.successful(self.source('book.pdf'), 'webp')
        self.assertEqual([c[0] for c in self.calls()][-2:], ['pdftoppm', 'cwebp'])

    def test_lossless_image_pdf_route(self):
        self.backend('img2pdf', 'magick')
        self.successful(self.source('photo.jpg'), 'pdf')
        self.assertEqual(self.calls()[-1][0], 'img2pdf')

    def test_postscript_to_pdf(self):
        self.backend('gs')
        self.successful(self.source('drawing.eps'), 'pdf')
        self.assertIn('-dEPSCrop', self.calls()[-1][1])

    def test_latex_compiles_source_document(self):
        self.backend('latexmk')
        self.successful(self.source('project/document.tex'), 'pdf')
        self.assertEqual(self.calls()[-1][0], 'latexmk')

    def test_media_automatic_reuse_and_subtitles(self):
        self.backend('ffmpeg')
        self.successful(self.source('clip.mov'), 'mp4')
        args = self.calls()[-1][1]
        self.assertEqual(args.count('copy'), 2)
        self.successful(self.source('captions.srt'), 'vtt')
        self.assertIn('webvtt', self.calls()[-1][1])
        self.assertIn('0:0', self.calls()[-1][1])

    def test_copy_option_is_removed(self):
        self.assertNotIn('--copy', self.run_convert('--help').stdout)
        result = self.run_convert('--copy', self.source('clip.mov'), 'mp4')
        self.assertEqual(result.returncode, 2)
        self.assertIn('unknown option', result.stderr)

    def test_media_mixed_tracks_preserved_and_converted_individually(self):
        self.backend('ffmpeg')
        self.env['CONVERT_STREAMS'] = json.dumps({'streams': [
            {'index': 0, 'codec_type': 'video', 'codec_name': 'h264', 'pix_fmt': 'yuv420p'},
            {'index': 1, 'codec_type': 'audio', 'codec_name': 'aac'},
            {'index': 2, 'codec_type': 'audio', 'codec_name': 'flac'},
            {'index': 3, 'codec_type': 'subtitle', 'codec_name': 'subrip'},
            {'index': 4, 'codec_type': 'subtitle', 'codec_name': 'hdmv_pgs_subtitle'},
        ]})
        result = self.run_convert(self.source('film.mkv'), 'mp4')
        self.assertEqual(result.returncode, 0, result.stderr)
        args = self.calls()[-1][1]
        for index, codec in enumerate(('copy', 'copy', 'aac', 'mov_text')):
            self.assertEqual(args[args.index(f'-c:{index}') + 1], codec)
            self.assertIn(f'0:{index}', args)
        self.assertNotIn('0:4', args)
        self.assertIn('omitting subtitle track 4', result.stderr)

    def test_media_copy_failure_retries_encoding(self):
        self.backend('ffmpeg')
        self.env['CONVERT_COPY_FAIL'] = '1'
        self.successful(self.source('clip.mov'), 'mp4')
        calls = [args for tool, args in self.calls() if tool == 'ffmpeg']
        self.assertEqual(len(calls), 2)
        self.assertIn('copy', calls[0])
        self.assertNotIn('copy', calls[1])
        self.assertIn('libx264', calls[1])

    def test_media_failure_and_probe_failure_preserve_destination(self):
        self.backend('ffmpeg')
        src = self.source('clip.mov')
        dest = self.source('clip.mp4')
        for setting, expected in (({'CONVERT_PROBE_FAIL': '1'}, 6),
                                  ({'CONVERT_MODE': 'fail', 'CONVERT_MODE_TOOL': 'ffmpeg'}, 7)):
            with self.subTest(setting=setting):
                self.env.update(setting)
                result = self.run_convert('-f', src, 'mp4')
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertEqual(dest.read_text(), 'original')
                for key in setting:
                    self.env.pop(key)

    def test_media_warns_when_extracting_one_audio_track(self):
        self.backend('ffmpeg')
        self.env['CONVERT_STREAMS'] = json.dumps({'streams': [
            {'index': 0, 'codec_type': 'audio', 'codec_name': 'aac'},
            {'index': 1, 'codec_type': 'audio', 'codec_name': 'aac'},
        ]})
        result = self.run_convert(self.source('clip.mov'), 'mp3')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('omitting audio track 1', result.stderr)
        self.assertNotIn('0:1', self.calls()[-1][1])

    def test_media_requires_probe_before_conversion(self):
        self.backend('ffmpeg')
        (self.bin / 'ffprobe').unlink()
        result = self.run_convert(self.source('clip.mov'), 'mp4')
        self.assertEqual(result.returncode, 127)
        self.assertIn('ffprobe', result.stderr)
        self.assertFalse(self.log.exists())

    def test_additional_document_readers_and_writers(self):
        self.backend('pandoc')
        for source, target, reader, writer in (
            ('article.adoc', 'html', 'asciidoc', 'html'),
            ('book.fb2', 'epub', 'fb2', 'epub'),
            ('notes.rtf', 'md', 'rtf', 'markdown'),
            ('slides.pptx', 'md', 'pptx', 'markdown'),
            ('table.xlsx', 'html', 'xlsx', 'html'),
            ('table.csv', 'md', 'csv', 'markdown'),
        ):
            with self.subTest(source=source, target=target):
                self.successful(self.source(source), target)
                args = self.calls()[-1][1]
                self.assertEqual(args[args.index('--from') + 1], reader)
                self.assertEqual(args[args.index('--to') + 1], writer)

    def test_document_family_chains(self):
        self.backend('soffice', 'pandoc')
        for ext, target, tools, intermediate in (
            ('md', 'doc', ['pandoc', 'soffice'], 'docx'),
            ('doc', 'md', ['soffice', 'pandoc'], 'docx'),
            ('txt', 'org', ['soffice', 'pandoc'], 'docx'),
            ('xls', 'md', ['soffice', 'pandoc'], 'xlsx'),
            ('ods', 'html', ['soffice', 'pandoc'], 'xlsx'),
            ('ppt', 'md', ['soffice', 'pandoc'], 'pptx'),
            ('odp', 'rtf', ['soffice', 'pandoc'], 'pptx'),
            ('md', 'ppt', ['pandoc', 'soffice'], 'pptx'),
            ('html', 'odp', ['pandoc', 'soffice'], 'pptx'),
        ):
            with self.subTest(ext=ext, target=target):
                self.log.unlink(missing_ok=True)
                src = self.source(f'{ext}.{ext}')
                dest = self.successful(src, target)
                calls = self.calls()
                self.assertEqual([call[0] for call in calls], tools)
                self.assertEqual(Path(calls[1][1][-1]).suffix, '.' + intermediate)
                self.assertEqual(dest.read_text(), 'converted')
                self.assertEqual(src.read_text(), 'original')
                # Intermediates stay private and disappear after completion.
                self.assertEqual(sorted(p.name for p in self.work.iterdir() if p.is_dir()), ['bin'])

    def test_direct_routes_still_take_priority(self):
        self.backend('soffice', 'pandoc')
        self.successful(self.source('a.docx'), 'doc')
        self.assertEqual([c[0] for c in self.calls()], ['soffice'])

    def test_chains_across_more_than_two_backends(self):
        self.backend('gs', 'pdfinfo', 'pdftohtml', 'pandoc')
        self.successful(self.source('drawing.eps'), 'md')
        self.assertEqual([c[0] for c in self.calls()], ['gs', 'pdfinfo', 'pdftohtml', 'pandoc'])

    def test_chains_do_not_bridge_unrelated_content(self):
        self.backend('ffmpeg', 'magick', 'pandoc', 'soffice', 'pdfinfo',
                     'pdftohtml', 'pdftotext', 'pdftoppm')
        for source, target in (
            ('audio.mp3', 'docx'), ('audio.wav', 'pdf'),
            ('photo.png', 'mp3'), ('book.pdf', 'wav'),
            ('clip.mp4', 'png'),
            ('photo.png', 'docx'), ('photo.png', 'txt'),
            ('notes.docx', 'mp3'), ('notes.md', 'xlsx'),
            ('book.pdf', 'xlsx'), ('drawing.svg', 'csv'),
        ):
            with self.subTest(source=source, target=target):
                result = self.run_convert(self.source(source), target)
                self.assertEqual(result.returncode, 2, result.stderr)
        self.assertFalse(self.log.exists())

    def test_still_content_cannot_acquire_video_timing_through_a_chain(self):
        self.backend('soffice', 'pandoc', 'gs', 'rsvg-convert', 'pdfinfo',
                     'pdftoppm', 'magick', 'ffmpeg')
        for name in ('photo.png', 'photo.jpg', 'notes.doc', 'notes.md',
                     'table.xls', 'slides.ppt', 'book.pdf', 'drawing.svg',
                     'drawing.eps'):
            with self.subTest(source=name):
                src = self.source(name)
                for options in ((), ('--page', '1')):
                    result = self.run_convert(*options, src, 'mp4')
                    self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(src.read_text(), 'original')
                self.assertFalse(src.with_suffix('.mp4').exists())
        self.assertFalse(self.log.exists())

    def test_gif_retains_its_image_and_media_conversions(self):
        self.backend('ffmpeg', 'magick')
        src = self.source('animation.gif')
        self.successful(src, 'png')
        self.successful(src, 'mp4')
        self.assertEqual([c[0] for c in self.calls()], ['magick', 'ffprobe', 'ffmpeg'])

    def test_audio_and_gif_cannot_invent_missing_streams(self):
        self.backend('ffmpeg', 'magick')
        for source, target in (('animation.gif', 'mp3'), ('animation.gif', 'wav'),
                               ('sound.mp3', 'gif'), ('sound.wav', 'gif')):
            with self.subTest(source=source, target=target):
                src = self.source(source)
                result = self.run_convert(src, target)
                self.assertEqual(result.returncode, 2, result.stderr)
        self.assertFalse(self.log.exists())

    def test_audio_can_use_a_media_container_without_video(self):
        self.backend('ffmpeg')
        self.successful(self.source('sound.mp3'), 'mp4')
        args = self.calls()[-1][1]
        self.assertIn('0:0', args)
        self.assertIn('aac', args)
        self.assertNotIn('libx264', args)

    def test_chained_pdf_rendering_options_and_ranges(self):
        self.backend('gs', 'pdfinfo', 'pdftoppm', 'magick')
        self.env['CONVERT_PAGES'] = '3'
        src = self.source('drawing.ps')
        self.successful(src, 'png')
        self.assertIn('-append', self.calls()[-1][1])
        self.assertEqual(len([args for tool, args in self.calls() if tool == 'pdftoppm']), 3)
        self.successful('-f', '--page', '2', '--dpi', '210', src, 'png')
        self.assertIn('210', self.calls()[-1][1])
        self.assertIn('2', self.calls()[-1][1])
        self.log.unlink()
        self.successful('-f', '--page', '3-2', '--dpi', '180', src, 'png')
        renders = [args for tool, args in self.calls() if tool == 'pdftoppm']
        self.assertEqual([args[args.index('-f') + 1] for args in renders], ['3', '2'])
        self.assertIn('-append', self.calls()[-1][1])

    def test_chained_pdf_page_selection_before_document_conversion(self):
        self.backend('pdfinfo', 'pdftohtml', 'pandoc')
        self.env['CONVERT_PAGES'] = '3'
        self.successful('--page', '2', self.source('book.pdf'), 'md')
        args = self.calls()[1][1]
        self.assertEqual(args[args.index('-f') + 1], '2')
        self.assertEqual(args[args.index('-l') + 1], '2')

    def test_chained_failures_leave_destination_untouched(self):
        self.backend('pandoc', 'soffice')
        src = self.source('notes.md')
        dest = self.source('notes.doc')
        for tool in ('pandoc', 'soffice'):
            for mode, expected in (('fail', 7), ('empty', 1), ('sidecar', 1)):
                with self.subTest(tool=tool, mode=mode):
                    self.env.update(CONVERT_MODE=mode, CONVERT_MODE_TOOL=tool)
                    result = self.run_convert('-f', src, 'doc')
                    self.assertEqual(result.returncode, expected, result.stderr)
                    self.assertEqual(dest.read_text(), 'original')

    def test_chain_preflights_every_backend(self):
        self.backend('pandoc')
        result = self.run_convert(self.source('notes.md'), 'doc')
        self.assertEqual(result.returncode, 127)
        self.assertIn('soffice', result.stderr)
        self.assertFalse(self.log.exists())

    def test_chained_destination_collision_is_preserved(self):
        self.backend('pandoc', 'soffice')
        src = self.source('notes.md')
        dest = src.with_suffix('.doc')
        self.env.update(CONVERT_MODE='race', CONVERT_MODE_TOOL='soffice', CONVERT_DEST=str(dest))
        self.assertNotEqual(self.run_convert(src, 'doc').returncode, 0)
        self.assertEqual(dest.read_text(), 'created meanwhile')

    def test_shell_options_do_not_leak_or_change_routing(self):
        self.backend('rsvg-convert')
        self.successful(self.source(), 'pdf', script='''
setopt shwordsplit nonomatch
convert "$@" || exit $?
[[ -o shwordsplit && -o nonomatch && ! -o extendedglob ]] || exit 99
''')


class Support(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('convert_support', SUPPORT)
        self.support = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.support)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)

    def test_svg_stack_keeps_clipping_and_glyph_references_with_their_page(self):
        page = self.work / 'page.svg'
        page.write_text('''<svg xmlns="http://www.w3.org/2000/svg"
            xmlns:xlink="http://www.w3.org/1999/xlink" width="20pt" height="30pt"
            viewBox="0 0 20 30"><defs><path id="glyph" d="M0 0L10 10"/>
            <clipPath id="clip"><rect width="10" height="10"/></clipPath></defs>
            <g clip-path="url(#clip)"><use xlink:href="#glyph"/></g></svg>''')
        output = self.work / 'joined.svg'
        self.support.stack_svg([page, page], output)
        root = ET.parse(output).getroot()
        for number, child in enumerate(list(root)[1:], 1):
            group = child.find('{http://www.w3.org/2000/svg}g')
            self.assertEqual(group.attrib['clip-path'], f'url(#page{number}-clip)')
            self.assertEqual(group[0].attrib['{http://www.w3.org/1999/xlink}href'],
                             f'#page{number}-glyph')
            self.assertEqual(child.attrib['y'], str((number - 1) * 30))
            self.assertEqual(child.attrib['overflow'], 'hidden')

    def test_caf_warns_about_additional_audio(self):
        streams = [{'index': index, 'codec_type': 'audio', 'codec_name': 'pcm_s16le'}
                   for index in range(2)]
        args, warnings = self.support.media_arguments(streams, 'caf')
        self.assertIn('0:0', args)
        self.assertNotIn('0:1', args)
        self.assertEqual(len(warnings), 1)
        self.assertIn('audio track 1', warnings[0])

    def test_matroska_keeps_bitmap_subtitles_during_encoding_fallback(self):
        streams = [
            {'index': 0, 'codec_type': 'video', 'codec_name': 'hevc'},
            {'index': 1, 'codec_type': 'subtitle', 'codec_name': 'hdmv_pgs_subtitle'},
            {'index': 2, 'codec_type': 'attachment', 'codec_name': 'ttf'},
        ]
        args, warnings = self.support.media_arguments(streams, 'mkv', reuse=False)
        self.assertEqual(warnings, [])
        self.assertEqual(args[args.index('-c:0') + 1], 'libx264')
        self.assertEqual(args[args.index('-c:1') + 1], 'copy')
        self.assertEqual(args[args.index('-c:2') + 1], 'copy')

    def test_cover_art_survives_audio_conversion(self):
        streams = [
            {'index': 0, 'codec_type': 'audio', 'codec_name': 'flac'},
            {'index': 1, 'codec_type': 'video', 'codec_name': 'png',
             'disposition': {'attached_pic': 1}},
        ]
        args, warnings = self.support.media_arguments(streams, 'mp3')
        self.assertEqual(warnings, [])
        self.assertEqual(args[args.index('-c:0') + 1], 'libmp3lame')
        self.assertEqual(args[args.index('-c:1') + 1], 'copy')

    def test_missing_required_tracks_fail_clearly(self):
        with self.assertRaisesRegex(ValueError, 'no tracks suitable for mp3'):
            self.support.media_arguments(
                [{'index': 0, 'codec_type': 'video', 'codec_name': 'h264'}], 'mp3')

    def test_page_selection_syntax_and_bounds(self):
        for spec, expected in (('03', [3]), ('2-4', [2, 3, 4]), ('4-2', [4, 3, 2]),
                               ('1,-1', [1, 5]), ('-1--3', [5, 4, 3]),
                               ('1,3-4,1', [1, 3, 4, 1]), ('2-2', [2])):
            with self.subTest(spec=spec):
                self.assertEqual(self.support.select_pages(spec, 5), expected)
        for spec in ('', '0', '6', '-6', '1,', '1,,2', '1-', '!1', '...',
                     '1-3-4', '1;touch bad', '9' * 30):
            with self.subTest(spec=spec):
                with self.assertRaises(ValueError):
                    self.support.select_pages(spec, 5)

    def test_inline_rejects_missing_and_escaping_images(self):
        source = self.work / 'file.html'
        for reference in ('missing.png', '../outside.png', 'https://example.com/image.png'):
            source.write_text(f'<img src="{reference}"/>')
            with self.assertRaises(ValueError):
                self.support.inline_images(source, self.work / 'out.html')


@unittest.skipUnless(os.environ.get('CONVERT_REAL_PDF') == '1' and
                     all(shutil.which(tool) for tool in ('magick', 'pdftoppm', 'pdfinfo')),
                     'set CONVERT_REAL_PDF=1 to check installed PDF/image tools')
class RealPDF(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='convert-real-pdf-')
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)
        self.source = self.work / 'pages.pdf'
        # Three solid-colour pages of different sizes make order and padding observable.
        objects = [b'<< /Type /Catalog /Pages 2 0 R >>',
                   b'<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>']
        for width, height, colour in ((40, 20, '1 0 0'), (20, 30, '0 1 0'),
                                      (30, 10, '0 0 1')):
            content_index = len(objects) + 2
            objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] '
                           f'/Resources << >> /Contents {content_index} 0 R >>'.encode())
            content = f'{colour} rg 0 0 {width} {height} re f\n'.encode()
            objects.append(f'<< /Length {len(content)} >>\nstream\n'.encode() +
                           content + b'endstream')
        pdf = bytearray(b'%PDF-1.4\n')
        offsets = [0]
        for index, obj in enumerate(objects, 1):
            offsets.append(len(pdf))
            pdf += f'{index} 0 obj\n'.encode() + obj + b'\nendobj\n'
        xref = len(pdf)
        pdf += f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode()
        for offset in offsets[1:]:
            pdf += f'{offset:010d} 00000 n \n'.encode()
        pdf += (f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\n'
                f'startxref\n{xref}\n%%EOF\n').encode()
        self.source.write_bytes(pdf)

    def run_tool(self, *args):
        result = subprocess.run(list(map(str, args)), capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        return result.stdout

    def convert_to(self, name, *options):
        destination = self.work / name
        dpi = () if destination.suffix in ('.svg', '.eps', '.ps') else ('--dpi', '72')
        self.run_tool('/bin/zsh', '-f', '-c', 'source "$1"; shift; convert "$@"',
                      'real-pdf', CONVERT, *dpi, *options, self.source, destination)
        self.assertEqual(list(self.work.glob('.convert.*')), [])
        return destination

    def dimensions(self, image):
        return self.run_tool('magick', 'identify', '-format', '%w %h %n', image).decode()

    def test_joined_image_has_all_pages_in_order_and_white_padding(self):
        original = self.source.read_bytes()
        image = self.convert_to('joined.png')
        self.assertEqual(self.dimensions(image), '40 60 1')
        pixels = self.run_tool('magick', image, '-depth', '8', 'rgb:-')

        def pixel(x, y):
            start = (y * 40 + x) * 3
            return tuple(pixels[start:start + 3])

        self.assertEqual(pixel(20, 5), (255, 0, 0))
        self.assertEqual(pixel(20, 30), (0, 255, 0))
        self.assertEqual(pixel(20, 55), (0, 0, 255))
        self.assertEqual(pixel(0, 30), (255, 255, 255))
        self.assertEqual(self.source.read_bytes(), original)

    def test_joined_outputs_contain_one_image(self):
        for extension in ('jpg', 'tiff', 'webp', 'gif', 'ppm', 'pgm', 'pbm'):
            with self.subTest(extension=extension):
                image = self.convert_to('joined.' + extension)
                self.assertEqual(self.dimensions(image), '40 60 1')

    @unittest.skipUnless(all(shutil.which(tool) for tool in
                             ('pdftocairo', 'pdftops', 'rsvg-convert', 'gs')),
                         'requires installed vector conversion tools')
    def test_joined_vectors_retain_page_geometry_and_colours(self):
        for extension in ('svg', 'eps'):
            with self.subTest(extension=extension):
                vector = self.convert_to('joined.' + extension)
                pdf = self.work / (extension + '.pdf')
                if extension == 'svg':
                    root = ET.parse(vector).getroot()
                    self.assertEqual(root.attrib['viewBox'], '0 0 40 60')
                    self.assertFalse(list(root.iter('{http://www.w3.org/2000/svg}image')))
                    self.run_tool('rsvg-convert', '--format', 'pdf', '--output', pdf, vector)
                else:
                    self.run_tool('gs', '-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-dEPSCrop',
                                  '-sDEVICE=pdfwrite', f'-sOutputFile={pdf}', vector)
                stem = self.work / extension
                self.run_tool('pdftoppm', '-singlefile', '-r', '72', '-png', pdf, stem)
                image = stem.with_suffix('.png')
                self.assertEqual(self.dimensions(image), '40 60 1')
                pixels = self.run_tool('magick', image, '-depth', '8', 'rgb:-')
                for x, y, colour in ((20, 5, (255, 0, 0)), (20, 30, (0, 255, 0)),
                                     (20, 55, (0, 0, 255)), (0, 30, (255, 255, 255))):
                    start = (y * 40 + x) * 3
                    self.assertEqual(tuple(pixels[start:start + 3]), colour)

    def test_page_selection_and_ranges(self):
        selected = self.convert_to('selected.png', '--page', '2', '--dpi', '144')
        self.assertEqual(self.dimensions(selected), '40 60 1')
        selected = self.convert_to('range.png', '--page', '3-2')
        self.assertEqual(self.dimensions(selected), '30 40 1')
        pixels = self.run_tool('magick', selected, '-depth', '8', 'rgb:-')
        self.assertEqual(tuple(pixels[(5 * 30 + 15) * 3:][:3]), (0, 0, 255))
        self.assertEqual(tuple(pixels[(25 * 30 + 15) * 3:][:3]), (0, 255, 0))

    @unittest.skipUnless(all(shutil.which(tool) for tool in
                             ('pdfseparate', 'pdfunite', 'pdftops', 'gs')),
                         'requires installed PDF page and PostScript tools')
    def test_postscript_preserves_reordered_and_repeated_pages(self):
        output = self.convert_to('selected.ps', '--page', '3-2,3')
        pdf = self.work / 'selected.pdf'
        self.run_tool('gs', '-q', '-dSAFER', '-dBATCH', '-dNOPAUSE',
                      '-sDEVICE=pdfwrite', f'-sOutputFile={pdf}', output)
        stem = self.work / 'render'
        self.run_tool('pdftoppm', '-r', '72', '-png', pdf, stem)
        images = sorted(self.work.glob('render-*.png'))
        self.assertEqual(len(images), 3)
        for image, colour in zip(images, ((0, 0, 255), (0, 255, 0), (0, 0, 255))):
            pixel = self.run_tool('magick', image, '-gravity', 'center', '-crop', '1x1+0+0',
                                  '-depth', '8', 'rgb:-')
            self.assertEqual(tuple(pixel), colour)


@unittest.skipUnless(os.environ.get('CONVERT_REAL_MEDIA') == '1' and
                     shutil.which('ffmpeg') and shutil.which('ffprobe'),
                     'set CONVERT_REAL_MEDIA=1 to check installed media tools')
class RealMedia(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='convert-real-media-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.work = Path(cls.temp.name)
        cls.source = cls.work / 'film.mkv'
        captions = cls.work / 'captions.srt'
        captions.write_text('1\n00:00:00,000 --> 00:00:00,500\nHello\n')
        cls.run_tool('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                     'testsrc2=size=64x48:rate=10:duration=0.6',
                     '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
                     '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.6',
                     '-i', captions, '-map', '0:v', '-map', '1:a', '-map', '2:a',
                     '-map', '3:s', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', '-c:s', 'srt',
                     '-metadata:s:a:1', 'language=fra', cls.source)

    @staticmethod
    def run_tool(*args):
        result = subprocess.run(list(map(str, args)), capture_output=True, text=True)
        if result.returncode:
            raise AssertionError(result.stderr)
        return result.stdout

    def convert_to(self, source, name):
        destination = self.work / name
        self.run_tool('/bin/zsh', '-f', '-c', 'source "$1"; convert "$2" "$3"',
                      'real-media', CONVERT, source, destination)
        streams = json.loads(self.run_tool('ffprobe', '-v', 'error', '-show_streams',
                                          '-of', 'json', destination))['streams']
        self.run_tool('ffmpeg', '-v', 'error', '-i', destination, '-f', 'null', '-')
        return destination, streams

    def test_conversion_preserves_languages_and_multiple_tracks(self):
        _, streams = self.convert_to(self.source, 'converted.mp4')
        self.assertEqual([s['codec_name'] for s in streams],
                         ['h264', 'aac', 'aac', 'mov_text'])
        self.assertEqual(streams[2]['tags']['language'], 'fra')

    def test_compatible_video_packets_are_reused(self):
        source, _ = self.convert_to(self.source, 'reuse-source.mp4')
        destination, streams = self.convert_to(source, 'reused.mov')
        self.assertEqual(len(streams), 4)

        def hashes(path):
            packets = json.loads(self.run_tool(
                'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_packets',
                '-show_data_hash', 'sha256', '-of', 'json', path))['packets']
            return [packet['data_hash'] for packet in packets]

        self.assertEqual(hashes(source), hashes(destination))

    def test_single_track_audio_formats_are_valid(self):
        for extension in ('mp3', 'wav', 'flac', 'aac', 'aiff', 'ac3', 'caf'):
            with self.subTest(extension=extension):
                _, streams = self.convert_to(self.source, 'audio.' + extension)
                self.assertEqual([s['codec_type'] for s in streams], ['audio'])

    def test_webm_and_matroska_audio_preserve_tracks(self):
        for extension in ('webm', 'mka'):
            with self.subTest(extension=extension):
                _, streams = self.convert_to(self.source, 'multiple.' + extension)
                audio = [s for s in streams if s['codec_type'] == 'audio']
                self.assertEqual(len(audio), 2)
                self.assertEqual(audio[1]['tags']['language'], 'fra')


class Installer(unittest.TestCase):
    def test_conversion_dependencies_skip_existing_tools(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            binary = work / 'bin'
            binary.mkdir()
            installer = INSTALL.read_text()
            helpers = installer.split('# Installation checks:', 1)[1].partition('\n')[2]
            helpers = helpers.split('# Handy CLI tools', 1)[0]
            section = installer.split('# File conversions (`convert`', 1)[1]
            section = '# File conversions (`convert`' + section
            section = section.replace('/Library/TeX/texbin', str(work / 'texbin'))
            log = work / 'brew.log'
            script = 'set -eu\nbrew() { echo "$*" >> "$BREW_LOG"; }\n' + helpers + section
            env = dict(os.environ, PATH=str(binary), BREW_LOG=str(log))

            def run():
                result = subprocess.run(['/bin/bash', '-c', script], env=env,
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)

            run()
            installed = log.read_text().splitlines()
            for package in ('librsvg', 'webp', 'imagemagick', 'img2pdf',
                            'ffmpeg', 'pandoc', 'ghostscript'):
                self.assertIn('install ' + package, installed)
            self.assertIn('install --cask mactex', installed)
            for tool in ('rsvg-convert', 'cwebp', 'dwebp', 'magick', 'img2pdf',
                         'ffmpeg', 'ffprobe', 'pandoc', 'gs', 'pdflatex', 'latexmk'):
                path = binary / tool
                path.write_text('#!/bin/sh\nexit 0\n')
                path.chmod(0o755)
            log.unlink()
            run()
            self.assertFalse(log.exists())

            # A partially installed tool family still needs repair.
            (binary / 'dwebp').unlink()
            run()
            self.assertEqual(log.read_text(), 'install webp\n')

            # MacTeX's standard directory also counts before PATH is refreshed.
            (binary / 'dwebp').write_text('#!/bin/sh\nexit 0\n')
            (binary / 'dwebp').chmod(0o755)
            texbin = work / 'texbin'
            texbin.mkdir()
            for tool in ('pdflatex', 'latexmk'):
                (binary / tool).rename(texbin / tool)
            log.unlink()
            run()
            self.assertFalse(log.exists())


if __name__ == '__main__':
    unittest.main()
