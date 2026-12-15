"""Choose media settings, package Poppler exports and resolve PDF page selections."""

import base64
import html
import json
import mimetypes
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from urllib.parse import unquote, urlsplit


# Destination profiles: encoded format, encoder. Copying is an internal optimisation;
# using a conservative profile also keeps outputs useful in ordinary media players.
AUDIO = {
    'mp3': ('mp3', 'libmp3lame'), 'wav': ('pcm_s16le', 'pcm_s16le'),
    'flac': ('flac', 'flac'), 'ogg': ('vorbis', 'libvorbis'),
    'opus': ('opus', 'libopus'), 'm4a': ('aac', 'aac'), 'aac': ('aac', 'aac'),
    'aiff': ('pcm_s16be', 'pcm_s16be'), 'wma': ('wmav2', 'wmav2'),
    'ac3': ('ac3', 'ac3'), 'caf': ('pcm_s16le', 'pcm_s16le'),
    'mka': ('flac', 'flac'),
}
VIDEO = {
    'mp4': ('h264', 'libx264', 'aac', 'aac'),
    'm4v': ('h264', 'libx264', 'aac', 'aac'),
    'mov': ('h264', 'libx264', 'aac', 'aac'),
    'mkv': ('h264', 'libx264', 'aac', 'aac'),
    'webm': ('vp9', 'libvpx-vp9', 'opus', 'libopus'),
    'avi': ('mpeg4', 'mpeg4', 'mp3', 'libmp3lame'),
    'mpeg': ('mpeg2video', 'mpeg2video', 'mp2', 'mp2'),
    'mpg': ('mpeg2video', 'mpeg2video', 'mp2', 'mp2'),
    'ts': ('h264', 'libx264', 'aac', 'aac'),
    'flv': ('h264', 'libx264', 'aac', 'aac'),
    'ogv': ('theora', 'libtheora', 'vorbis', 'libvorbis'),
    'wmv': ('wmv2', 'wmv2', 'wmav2', 'wmav2'),
}
SUBTITLE = {'srt': 'subrip', 'vtt': 'webvtt', 'ass': 'ass', 'ssa': 'ass',
            'sub': 'microdvd'}
TEXT_SUBTITLES = {'subrip', 'webvtt', 'ass', 'ssa', 'mov_text', 'text',
                  'microdvd', 'sami', 'realtext', 'subviewer', 'subviewer1'}
MATROSKA_SUBTITLES = {'subrip', 'ass', 'ssa', 'webvtt', 'dvd_subtitle',
                      'hdmv_pgs_subtitle', 'dvb_subtitle'}


def media_arguments(streams, extension, reuse=True):
    """Select destination-compatible tracks and settings, reporting omissions."""
    args, warnings = [], []
    counts = {}
    primary = 0
    for stream in streams:
        kind = stream.get('codec_type')
        codec = stream.get('codec_name')
        index = stream['index']
        cover = kind == 'video' and stream.get('disposition', {}).get('attached_pic')
        target = encoder = None
        multiple = True
        if cover:
            if extension in {'mp3', 'flac', 'm4a', 'mp4', 'm4v', 'mov', 'mkv', 'mka'}:
                target = encoder = codec if codec in {'mjpeg', 'png'} else 'mjpeg'
        elif kind == 'audio':
            if extension in AUDIO:
                target, encoder = AUDIO[extension]
                multiple = extension in {'mka', 'm4a', 'ogg', 'opus', 'wma'}
            elif extension in VIDEO:
                _, _, target, encoder = VIDEO[extension]
                multiple = extension != 'flv'
            if extension in {'mkv', 'mka'} and codec in {
                'aac', 'ac3', 'eac3', 'dts', 'flac', 'mp2', 'mp3', 'opus',
                'vorbis', 'pcm_s16le', 'pcm_s24le', 'truehd',
            } and reuse:
                target = codec
        elif kind == 'video':
            if extension in VIDEO:
                target, encoder, _, _ = VIDEO[extension]
                multiple = extension != 'flv'
                if extension == 'mkv' and reuse and codec in {
                    'h264', 'hevc', 'av1', 'vp8', 'vp9', 'mpeg4', 'mpeg2video',
                    'ffv1', 'prores', 'mjpeg',
                }:
                    target = codec
            elif extension == 'gif':
                target = encoder = 'gif'
                multiple = False
        elif kind == 'subtitle':
            if extension in SUBTITLE:
                target = encoder = SUBTITLE[extension]
                multiple = False
            elif extension in {'mp4', 'm4v', 'mov'}:
                target = encoder = 'mov_text'
            elif extension == 'webm':
                target = encoder = 'webvtt'
            elif extension == 'mkv':
                target = encoder = codec if codec in MATROSKA_SUBTITLES else 'subrip'
            elif (extension, codec) in {('ts', 'dvb_subtitle'), ('avi', 'xsub')}:
                target = encoder = codec
            if target != codec and codec not in TEXT_SUBTITLES:
                target = None
        elif kind == 'attachment' and extension in {'mkv', 'mka'}:
            target = encoder = 'copy'

        count = counts.get(kind, 0)
        if target is None or (not multiple and count):
            warnings.append(f'convert: warning: omitting {kind or "unknown"} track '
                            f'{index} ({codec or "unknown"}); {extension} cannot retain it')
            continue
        counts[kind] = count + 1
        output_index = sum(counts.values()) - 1
        args += ['-map', f'0:{index}']
        # Attached pictures and attachments have no useful re-encoding fallback.
        copying = target == 'copy' or (codec == target and (reuse or cover or kind == 'subtitle'))
        if kind == 'video' and not cover and extension != 'mkv':
            copying = copying and stream.get('pix_fmt') == 'yuv420p'
        args += [f'-c:{output_index}', 'copy' if copying else encoder]
        if kind == 'video' and not cover and not copying and extension != 'gif':
            args += [f'-pix_fmt:{output_index}', 'yuv420p',
                     f'-filter:{output_index}', 'pad=ceil(iw/2)*2:ceil(ih/2)*2']
            if encoder == 'libx264':
                args += [f'-crf:{output_index}', '18', f'-preset:{output_index}', 'medium']
            elif encoder == 'libvpx-vp9':
                args += [f'-crf:{output_index}', '30', f'-b:{output_index}', '0']
            elif encoder in {'mpeg4', 'mpeg2video', 'libtheora'}:
                args += [f'-q:{output_index}', '3' if encoder != 'libtheora' else '7']
        if kind == 'audio' and not copying:
            if encoder in {'aac', 'libmp3lame', 'libopus', 'libvorbis', 'wmav2'}:
                args += [f'-b:{output_index}', '192k']
            if encoder in {'libmp3lame', 'wmav2', 'mp2'}:
                args += [f'-ac:{output_index}', '2', f'-ar:{output_index}', '44100']
            elif encoder == 'libopus':
                args += [f'-ar:{output_index}', '48000']
        if not cover and kind in {'audio', 'video', 'subtitle'}:
            primary += 1
    if not primary:
        raise ValueError(f'source contains no tracks suitable for {extension}')
    if extension in {'mp4', 'm4v', 'mov', 'm4a'}:
        args += ['-movflags', '+faststart']
    if extension in {'ts', 'm4v'}:
        args += ['-f', 'mpegts' if extension == 'ts' else 'mp4']
    return args, warnings


def convert_media(source, destination):
    """Inspect media, then reuse compatible tracks or encode them automatically."""
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', source],
                           capture_output=True, text=True)
    if probe.returncode:
        print(probe.stderr.strip() or 'convert: could not inspect source media', file=sys.stderr)
        return probe.returncode
    streams = json.loads(probe.stdout)['streams']
    extension = Path(destination).suffix[1:].lower()
    args, warnings = media_arguments(streams, extension)
    for warning in warnings:
        print(warning, file=sys.stderr)
    command = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-i', source]
    result = subprocess.run(command + args + [destination], capture_output=True, text=True)
    fallback, _ = media_arguments(streams, extension, reuse=False)
    if result.returncode and fallback != args:
        # The output is private staging, never the user's destination. Some streams
        # need re-encoding even when their codec is compatible with the container.
        Path(destination).unlink(missing_ok=True)
        result = subprocess.run(command + fallback + [destination], capture_output=True, text=True)
    if result.returncode:
        print(result.stderr.strip() or 'convert: media conversion failed', file=sys.stderr)
    return result.returncode


def inline_images(source, destination):
    """Embed local image references from Poppler's generated HTML or XML."""
    source = Path(source)
    root = source.parent.resolve()

    def replace(match):
        value = html.unescape(match['value'])
        url = urlsplit(value)
        if url.scheme == 'data':
            return match[0]
        if url.scheme or url.netloc:
            raise ValueError(f'unexpected external image in Poppler output: {value}')
        image = (root / unquote(url.path)).resolve()
        if root not in image.parents or not image.is_file():
            raise ValueError(f'image is missing or outside the export directory: {value}')
        mime = mimetypes.guess_type(image.name)[0]
        if not mime or not mime.startswith('image/'):
            raise ValueError(f'unrecognised image format: {image.name}')
        encoded = base64.b64encode(image.read_bytes()).decode('ascii')
        return f'{match["prefix"]}{match["quote"]}data:{mime};base64,{encoded}{match["quote"]}'

    # Poppler emits quoted src attributes for both HTML <img> and XML <image>.
    pattern = r'(?P<prefix>\bsrc\s*=\s*)(?P<quote>[\x22\x27])(?P<value>.*?)(?P=quote)'
    content = re.sub(pattern, replace, source.read_text(encoding='utf-8'), flags=re.I)
    Path(destination).write_text(content, encoding='utf-8')


def stack_svg(sources, destination):
    """Centre Poppler SVG pages vertically, retaining vector artwork and page clipping."""
    namespace = 'http://www.w3.org/2000/svg'
    ET.register_namespace('', namespace)
    ET.register_namespace('xlink', 'http://www.w3.org/1999/xlink')
    pages = []
    for number, source in enumerate(sources, 1):
        root = ET.parse(source).getroot()
        # Poppler writes page dimensions in points and a matching viewBox.
        dimensions = []
        for name in ('width', 'height'):
            value = root.attrib[name]
            if not re.fullmatch(r'[0-9]+(?:\.[0-9]+)?pt', value):
                raise ValueError(f'unsupported SVG page {name}: {value}')
            dimensions.append(float(value[:-2]))
        identifiers = {node.attrib['id']: f'page{number}-{node.attrib["id"]}'
                       for node in root.iter() if 'id' in node.attrib}

        def references(value):
            return re.sub(r'url\(#([^)]+)\)',
                          lambda match: f'url(#{identifiers.get(match[1], match[1])})', value)

        for node in root.iter():
            for key, value in list(node.attrib.items()):
                if key == 'id':
                    node.set(key, identifiers[value])
                elif key in ('href', '{http://www.w3.org/1999/xlink}href'):
                    node.set(key, '#' + identifiers[value[1:]]
                             if value.startswith('#') and value[1:] in identifiers else value)
                else:
                    node.set(key, references(value))
            if node.tag == f'{{{namespace}}}style' and node.text:
                node.text = references(node.text)
        pages.append((root, *dimensions))
    width = max(width for _, width, _ in pages)
    height = sum(height for _, _, height in pages)
    combined = ET.Element(f'{{{namespace}}}svg', width=f'{width:g}pt', height=f'{height:g}pt',
                          viewBox=f'0 0 {width:g} {height:g}')
    ET.SubElement(combined, f'{{{namespace}}}rect', width='100%', height='100%', fill='white')
    y = 0
    for root, page_width, page_height in pages:
        root.set('x', f'{(width - page_width) / 2:g}')
        root.set('y', f'{y:g}')
        root.set('width', f'{page_width:g}')
        root.set('height', f'{page_height:g}')
        root.set('overflow', 'hidden')
        combined.append(root)
        y += page_height
    ET.ElementTree(combined).write(destination, encoding='utf-8', xml_declaration=True)


def select_pages(specification, count):
    """Resolve 1-based pages and inclusive ranges, preserving order and repetitions."""
    selected = []

    def resolve(value):
        if len(value.lstrip('-')) > 6:
            raise ValueError('page number is too large')
        number = int(value)
        if number < 0:
            number += count + 1
        if not 1 <= number <= count:
            raise ValueError(f"page {value} is outside this PDF's {count} pages")
        return number

    for item in specification.split(','):
        match = re.fullmatch(r'\s*(-?[0-9]+)(?:-(-?[0-9]+))?\s*', item)
        if not match:
            raise ValueError('invalid page selection; use pages or ranges, e.g. 1,3-5,-1')
        start = resolve(match[1])
        end = resolve(match[2]) if match[2] is not None else start
        direction = 1 if end >= start else -1
        selected.extend(range(start, end + direction, direction))
    return selected


if __name__ == '__main__':
    try:
        action, source, destination, *extra = sys.argv[1:]
        if action == 'stack-svg':
            stack_svg([source, *extra], destination)
        elif action == 'inline':
            inline_images(source, destination)
        elif action == 'select-pages':
            print(*select_pages(source, int(destination)), sep='\n')
        elif action == 'media':
            sys.exit(convert_media(source, destination))
        else:
            raise ValueError(f'unknown action: {action}')
    except (OSError, ValueError, KeyError, ET.ParseError) as error:
        print(f'convert: {error}', file=sys.stderr)
        sys.exit(1)
