typeset -g _CONFIG_CONVERT_SUPPORT="${${(%):-%x}:A:h}/convert-support.py"

# Shared by direct raster conversions and SVG/PDF conversions through an intermediate PNG.
_config_convert_raster() {
  local input=$1 output=$2 src_ext=$3 dest_ext=$4 tool=magick fmt=$4
  local -a options=()
  if [[ "$dest_ext" == pdf && "$src_ext" == (png|jpg|tiff|bmp|gif|webp|ico|ppm|pgm|pbm|jp2) ]] \
    && (( $+commands[img2pdf] )); then
    command img2pdf --output "$output" -- "$input"
    return $?
  fi
  if (( ! $+commands[magick] )); then
    case "$src_ext:$dest_ext" in
      ((png|jpg|tiff):webp) tool=cwebp ;;
      webp:png) tool=dwebp ;;
      ((png|jpg|bmp|webp|heic|heif|avif):(png|jpg|tiff|bmp|gif|heic|avif|pdf)) tool=sips ;;
    esac
  fi
  if (( ! $+commands[$tool] )); then
    print -ru2 -- "convert: $src_ext -> $dest_ext requires '$tool'; install it and retry"
    return 127
  fi
  case "$tool" in
    magick)
      # JPEG cannot represent transparency. Use a predictable white background.
      [[ "$dest_ext" != jpg ]] || options=(-background white -alpha remove -alpha off)
      command magick "$input" "${options[@]}" "$output" ;;
    cwebp) command cwebp -quiet "$input" -o "$output" ;;
    dwebp) command dwebp "$input" -quiet -o "$output" ;;
    sips)
      [[ "$fmt" != jpg ]] || fmt=jpeg
      command sips -s format "$fmt" "$input" --out "$output" >&2 ;;
  esac
}

# These helpers use the format groups and route variables local to convert.
_config_convert_route() {
  route=''; tool=''
  case "$src_ext:$dest_ext" in
    tex:pdf) route=latex; tool=latexmk ;;
    (${~word}:(${~word}|html|epub|pdf)|${~sheet}:(${~sheet}|pdf)|${~slides}:(${~slides}|pdf))
      route=office; tool=soffice
      (( $+commands[soffice] || ! $+commands[libreoffice] )) || tool=libreoffice ;;
    pdf:(txt|tsv)) route=pdf_text; tool=pdftotext ;;
    pdf:(html|xml)) route=pdf_markup; tool=pdftohtml ;;
    pdf:(svg|ps|eps))
      route=pdf_vector; tool=pdftocairo
      [[ "$dest_ext" == svg ]] || tool=pdftops ;;
    (pdf:${~image}) route=pdf_image; tool=pdftoppm ;;
    ((svg|svgz):(pdf|ps|eps)) route=svg; tool=rsvg-convert ;;
    ((svg|svgz):${~image}) route=svg_image; tool=rsvg-convert ;;
    ((ps|eps):pdf) route=postscript; tool=gs ;;
    (${~image}:(${~image}|pdf)) route=image; tool='' ;;
    (${~pandoc_in}:${~pandoc_out}) route=pandoc; tool=pandoc ;;
    (${~audio}:(${~audio}|${~video})|${~video}:(${~audio}|${~video}|gif)|gif:${~video}|${~subtitle}:${~subtitle})
      route=media; tool=ffmpeg ;;
    *) return 1 ;;
  esac
}

# Keep structured content in structured intermediates, and use PDF/PNG for rendering. GIF and layout
# metadata are endpoints, rather than intermediate formats that could introduce timing or
# reinterpret word positions as tables.
_config_convert_plan() {
  local source=$src_ext target=$dest_ext current candidate
  local -a queue=("$source") candidates
  local -A paths=("$source" "$source")
  case "$source" in
    (${~word}|${~sheet}|${~slides}|${~pandoc_in})
      if [[ "$target" != (${~word}|${~pandoc_out}|${~slides}|${~image}|svg|ps|eps|xml|tsv) ]]; then
        [[ "$source" == ${~sheet} && "$target" == ${~sheet} ]] || return 1
      fi
      candidates=(docx xlsx pptx html odt pdf png) ;;
    pdf|svg|svgz|ps|eps)
      [[ "$target" == (${~word}|${~pandoc_out}|${~slides}|${~image}|svg|ps|eps|xml|tsv) ]] || return 1
      candidates=(pdf html docx pptx odt png) ;;
    (${~image})
      [[ "$target" == (${~image}|pdf|svg|ps|eps) ]] || return 1
      candidates=(png pdf) ;;
    *) return 1 ;;
  esac
  while (( ${#queue} )); do
    current=$queue[1]; queue[1]=()
    src_ext=$current; dest_ext=$target
    if _config_convert_route; then
      reply=(${=paths[$current]} "$target")
      src_ext=$source; dest_ext=$target
      return 0
    fi
    for candidate in "${candidates[@]}"; do
      [[ -z ${paths[$candidate]-} ]] || continue
      dest_ext=$candidate
      if _config_convert_route; then
        paths[$candidate]="${paths[$current]} $candidate"
        queue+=("$candidate")
      fi
    done
  done
  src_ext=$source; dest_ext=$target
  return 1
}

_config_convert_dependencies() {
  [[ -z "$tool" ]] || dependencies+=("$tool")
  if [[ "$route" == pdf_* ]]; then dependencies+=(pdfinfo); fi
  if [[ "$route" == pdf_markup || "$route:$dest_ext" == office:html ]]; then
    dependencies+=(python3)
  fi
  if [[ "$route:$dest_ext" == pandoc:pdf ]]; then dependencies+=(pdflatex); fi
  if [[ "$route" == media ]]; then dependencies+=(ffprobe python3); fi
}

# Run in a subshell so options, traps and temporary files cannot affect the calling shell.
convert() (
  emulate -L zsh
  setopt extendedglob no_aliases

  local force=0 page='' dpi=150 dpi_set=0
  local src dest src_ext dest_ext route tool output stage='' profile=''
  local arg fmt input pages number first last rendered result join_pages=0
  local -a positional=() files=() args=() dependencies=() reply=()
  local -a chain_routes=() rendered_pages=() selected_pages=()
  local chain_source chain_target page_step=0 dpi_step=0 step
  local word='(doc|docx|odt|rtf|txt)' sheet='(xls|xlsx|ods|csv|tsv)'
  local slides='(ppt|pptx|odp)'
  local image='(png|jpg|tiff|bmp|gif|webp|heic|heif|avif|ico|icns|jp2|j2k|jxl|exr|tga|ppm|pgm|pbm)'
  local pandoc_in='(md|rst|html|tex|org|docx|odt|rtf|epub|ipynb|textile|mediawiki|dokuwiki|docbook|fb2|opml|typst|man|adoc|gfm|djot|fodt|pptx|xlsx|csv|tsv)'
  local pandoc_out='(md|rst|html|tex|org|docx|odt|rtf|epub|ipynb|textile|mediawiki|dokuwiki|docbook|fb2|opml|typst|man|adoc|gfm|djot|fodt|pptx|txt|pdf)'
  local audio='(mp3|wav|flac|ogg|opus|m4a|aac|aiff|wma|ac3|caf|mka)'
  local video='(mp4|mkv|mov|webm|avi|m4v|mpeg|mpg|ts|flv|ogv|wmv)'
  local subtitle='(srt|vtt|ass|ssa|sub)'
  # MacTeX may have just been installed, before this shell's PATH was refreshed.
  [[ ! -d /Library/TeX/texbin ]] || path+=(/Library/TeX/texbin)

  while (( $# )); do
    case "$1" in
      -h|--help)
        command cat <<'EOF'
Usage: convert [options] <source> <destination or extension>

With a destination path, infers the output format from its extension:
  `convert file.svg converted.pdf` -> converted.pdf
With just an extension, replaces the source's final extension and keep its name and directory:
  `convert file.svg pdf` -> file.pdf
The parent directory must exist. Success prints the absolute output path.

Options:
  -f, --force      Replace an existing destination file.
  -p, --page SPEC  Select PDF pages (1-based) to include in the conversion.
                   Can use comma-separated pages/ranges and -i for "ith page from last", 
                   e.g. `1,3-5,-1`. By default, all pages are used. 
                   Image output formats stack the selected pages vertically in the specified order.
  -r, --dpi N      PDF/SVG rendering resolution, 1–2400 (default: 150).
  -h, --help       Show usage and supported conversions.

Supported conversions (some use one internal conversion, others automatically chain conversions):
  Documents                ->  Documents, Slides, Images, gif, pdf, svg, ps,
                               eps, xml, tsv
  Spreadsheets             ->  Spreadsheets, Documents, Slides, Images, gif,
                               pdf, svg, ps, eps, xml
  Slides                   ->  Slides, Documents, Images, gif, pdf, svg, ps,
                               eps, xml, tsv
  Images                   ->  Images, gif, pdf, svg, ps, eps
  pdf, svg, svgz, ps, eps  ->  Documents, Slides, Images, gif, pdf, svg, ps,
                               eps, xml, tsv
  Audio                    ->  Audio, Video
  Video                    ->  Video, Audio, gif
  gif                      ->  Images, Video, pdf, svg, ps, eps
  Subtitles                ->  Subtitles

Format groups used above:
  Documents:    doc, docx, odt, rtf, txt, html, epub, md, rst, tex, org, ipynb, textile,
                mediawiki, dokuwiki, docbook, fb2, opml, typst, man, adoc, gfm,
                djot, fodt
  Spreadsheets: xls, xlsx, ods, csv, tsv
  Slides:       ppt, pptx, odp
  Images:       png, jpg, tiff, bmp, webp, heic, heif, avif, ico, icns, jp2,
                j2k, jxl, exr, tga, ppm, pgm, pbm
  Audio:        mp3, wav, flac, ogg, opus, m4a, aac, aiff, wma, ac3, caf, mka
  Video:        mp4, mkv, mov, webm, avi, m4v, mpeg, mpg, ts, flv, ogv, wmv
  Subtitles:    srt, vtt, ass, ssa, sub

Aliases: jpeg=jpg, tif=tiff, htm=html, markdown=md, aif=aiff, latex=tex,
         xhtml=html, dib=bmp, asciidoc=adoc.
EOF
        return 0 ;;
      -f|--force) force=1; shift ;;
      -p|--page)
        if (( $# < 2 )) || [[ -z "$2" ]]; then
          print -ru2 -- 'convert: --page requires pages or ranges, e.g. 1,3-5,-1'; return 2
        fi
        page=$2; shift 2 ;;
      -r|--dpi)
        if (( $# < 2 )) || [[ "$2" != <-> ]] || (( ${#2} > 6 )); then
          print -ru2 -- "convert: $1 requires a positive integer"; return 2
        fi
        dpi=$(( 10#$2 )); dpi_set=1
        (( dpi >= 1 && dpi <= 2400 )) || {
          print -ru2 -- 'convert: dpi must be between 1 and 2400'; return 2
        }
        shift 2 ;;
      --) shift; positional+=("$@"); break ;;
      -*) print -ru2 -- "convert: unknown option: $1 (see --help)"; return 2 ;;
      *) positional+=("$@"); break ;;
    esac
  done
  if (( ${#positional} != 2 )); then
    print -ru2 -- 'Usage: convert [options] <source> <destination or extension> (see --help)'
    return 2
  fi
  src=${positional[1]:a}
  dest=${positional[2]}
  if [[ ! -f "$src" || ! -r "$src" ]]; then
    print -ru2 -- "convert: source is not a readable regular file: ${positional[1]}"; return 1
  fi
  if [[ ${src:t} != ?*.* || ${src:e} == '' ]]; then
    print -ru2 -- 'convert: source needs a filename extension to identify its format'; return 2
  fi
  if [[ "$dest" == .#[[:alnum:]]## ]]; then
    dest="${src:r}.${dest#.}"
  elif [[ ${dest:t} != ?*.* || ${dest:e} == '' ]]; then
    print -ru2 -- 'convert: destination needs an extension (or supply just the extension)'; return 2
  fi
  src_ext=${(L)src:e}
  dest_ext=${(L)dest:e}
  dest=${dest:a}
  if [[ ! -d ${dest:h} || -d "$dest" ]]; then
    print -ru2 -- 'convert: destination must have an existing parent directory'; return 1
  fi
  if [[ -e "$dest" || -L "$dest" ]] && (( ! force )); then
    print -ru2 -- "convert: destination already exists (use --force): $dest"
    return 1
  fi

  # Normalise routing and tool arguments, keeping the user's destination spelling.
  for arg in src_ext dest_ext; do
    case "${(P)arg}" in
      jpeg) local "$arg=jpg" ;; tif) local "$arg=tiff" ;;
      htm|xhtml) local "$arg=html" ;; markdown) local "$arg=md" ;;
      aif) local "$arg=aiff" ;; latex) local "$arg=tex" ;;
      dib) local "$arg=bmp" ;;
      asciidoc) local "$arg=adoc" ;;
    esac
  done
  if [[ "$src_ext" == "$dest_ext" ]]; then
    print -ru2 -- 'convert: source and destination have the same format; use cp to copy a file'; return 2
  fi

  if ! _config_convert_route; then
    _config_convert_plan || {
      print -ru2 -- "convert: unsupported conversion: $src_ext -> $dest_ext (see --help)"; return 2
    }
    route=chain; tool=''
  fi
  if [[ "$route" == chain ]]; then
    chain_source=$src_ext; chain_target=$dest_ext
    for (( step=1; step<${#reply}; step++ )); do
      src_ext=$reply[$step]; dest_ext=$reply[$((step+1))]
      _config_convert_route || return 2
      chain_routes+=("$route")
      _config_convert_dependencies
      if [[ "$route" == pdf_* ]] && (( ! page_step )); then page_step=$step; fi
      if [[ "$route" == (pdf_image|svg|svg_image) ]] && (( ! dpi_step )); then dpi_step=$step; fi
    done
    src_ext=$chain_source; dest_ext=$chain_target; route=chain; tool=''
  else
    _config_convert_dependencies
    [[ "$route" != pdf_* ]] || page_step=1
    [[ "$route" != (pdf_image|svg|svg_image) ]] || dpi_step=1
  fi
  if [[ -n "$page" ]] && (( ! page_step )); then
    print -ru2 -- 'convert: --page requires a route through PDF'; return 2
  fi
  if (( dpi_set && ! dpi_step )); then
    print -ru2 -- 'convert: --dpi only applies to PDF images and SVG rendering'; return 2
  fi
  [[ -z "$page" ]] || dependencies+=(python3)
  for arg in "${(@u)dependencies}"; do
    if (( ! $+commands[$arg] )); then
      print -ru2 -- "convert: $src_ext -> $dest_ext requires '$arg'; install it and retry"; return 127
    fi
  done

  stage=$(command mktemp -d "${dest:h}/.convert.XXXXXXXX") || return 1
  trap 'command rm -rf -- "$stage"; [[ -z "$profile" ]] || command rm -rf -- "$profile"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  command mkdir -- "$stage/out" "$stage/work" || return 1
  output="$stage/out/result.$dest_ext"

  # Resolve page selections before rendering or exporting structured content.
  if [[ "$route" == pdf_* ]]; then
    pages=$(LC_ALL=C command pdfinfo "$src") || return $?
    pages=${${(M)${(f)pages}:#Pages:*}#Pages:}
    pages=${pages//[[:space:]]/}
    [[ "$pages" == <-> ]] && (( pages > 0 )) || {
      print -ru2 -- 'convert: could not determine the PDF page count'; return 1
    }
    first=1; last=$pages
    if [[ -n "$page" ]]; then
      result=$(command python3 "$_CONFIG_CONVERT_SUPPORT" select-pages "$page" "$pages") || return 2
      selected_pages=("${(@f)result}")
      first=$selected_pages[1]; last=$selected_pages[-1]
      args=(-f "$first" -l "$last")
    else
      for (( number=1; number<=pages; number++ )); do selected_pages+=("$number"); done
    fi
    # Poppler's text, markup and PS tools accept only a contiguous ascending range.
    if [[ "$route" != pdf_image && "$route:$dest_ext" != pdf_vector:(svg|eps) && -n "$page" ]]; then
      local contiguous=1 previous=$(( first - 1 ))
      for number in "${selected_pages[@]}"; do
        (( number == previous + 1 )) || contiguous=0
        previous=$number
      done
      if (( ! contiguous )); then
        for arg in pdfseparate pdfunite; do
          if (( ! $+commands[$arg] )); then
            print -ru2 -- "convert: reordering PDF pages requires '$arg'; install it and retry"
            return 127
          fi
        done
        files=()
        for number in "${selected_pages[@]}"; do
          rendered="$stage/work/selected-$number-%d.pdf"
          command pdfseparate -f "$number" -l "$number" "$src" "$rendered" || return $?
          files+=("$stage/work/selected-$number-$number.pdf")
        done
        rendered="$stage/work/selected.pdf"
        command pdfunite "${files[@]}" "$rendered" || return $?
        src=$rendered; args=()
      fi
    fi
    if [[ "$route:$dest_ext" == pdf_vector:(svg|eps) ]] && (( ${#selected_pages} > 1 )); then
      join_pages=1
      dependencies=(python3 pdftocairo)
      [[ "$dest_ext" != eps ]] || dependencies+=(rsvg-convert)
      for arg in "${dependencies[@]}"; do
        if (( ! $+commands[$arg] )); then
          print -ru2 -- "convert: joining PDF pages as $dest_ext requires '$arg'; install it and retry"
          return 127
        fi
      done
    fi
    if [[ "$route" == pdf_image ]] && (( ${#selected_pages} > 1 )); then
      join_pages=1
      if (( ! $+commands[magick] )); then
        print -ru2 -- "convert: joining PDF pages requires 'magick'; install imagemagick and retry"
        return 127
      fi
    fi
  fi

  case "$route" in
    chain)
      input=$src
      for (( step=1; step<${#reply}; step++ )); do
        args=()
        if (( step == page_step )) && [[ -n "$page" ]]; then args+=(--page "$page"); fi
        if (( step == dpi_step && dpi_set )); then args+=(--dpi "$dpi"); fi
        rendered="$stage/work/step-$step.$reply[$((step+1))]"
        if (( step == ${#reply}-1 )); then
          rendered=$output
        fi
        convert "${args[@]}" -- "$input" "$rendered" > /dev/null || return $?
        input=$rendered
      done
      ;;
    office)
      # Isolate LibreOffice from open GUI sessions; /tmp is safe to use as a file URI.
      profile=$(command mktemp -d /tmp/convert-office.XXXXXXXX) || return 1
      fmt=$dest_ext
      case "$dest_ext" in
        txt) fmt='txt:Text (encoded):UTF8' ;;
        csv) fmt='csv:Text - txt - csv (StarCalc):44,34,76,1' ;;
        tsv) fmt='tsv:Text - txt - csv (StarCalc):9,34,76,1' ;;
      esac
      command "$tool" "-env:UserInstallation=file://$profile" --headless \
        --convert-to "$fmt" --outdir "$stage/work" "$src" >&2 || {
          result=$?; print -ru2 -- "convert: LibreOffice failed: $src_ext -> $dest_ext"; return "$result"
        }
      files=("$stage/work/"*(DN.))
      files=("${(@M)files:#*.${dest_ext}}")
      (( ${#files} == 1 )) || {
        print -ru2 -- 'convert: LibreOffice did not produce the requested output'; return 1
      }
      if [[ "$dest_ext" == html ]]; then
        command python3 "$_CONFIG_CONVERT_SUPPORT" inline "${files[1]}" "$output" || return $?
      else
        # Other exports should be self-contained; reject unexpected auxiliary files.
        local -a office_files=("$stage/work/"*(DN))
        (( ${#office_files} == 1 )) || {
          print -ru2 -- 'convert: LibreOffice produced additional files; destination left untouched'; return 1
        }
        command mv -- "${files[1]}" "$output" || return $?
      fi ;;
    pdf_text)
      fmt=-layout
      [[ "$dest_ext" != tsv ]] || fmt=-tsv
      command pdftotext "$fmt" -enc UTF-8 "${args[@]}" "$src" "$output" || return $? ;;
    pdf_markup)
      if [[ "$dest_ext" == html ]]; then
        args+=(-s -noframes -c)
      else
        args+=(-xml)
      fi
      command pdftohtml "${args[@]}" -enc UTF-8 "$src" "$stage/work/result.$dest_ext" >&2 || return $?
      command python3 "$_CONFIG_CONVERT_SUPPORT" inline \
        "$stage/work/result.$dest_ext" "$output" || return $? ;;
    pdf_image|pdf_vector)
      for number in "${selected_pages[@]}"; do
        if [[ "$route" == pdf_vector ]]; then
          if (( join_pages )); then
            rendered="$stage/work/page-$number.svg"
            command pdftocairo -svg -f "$number" -l "$number" "$src" "$rendered" || return $?
            rendered_pages+=("$rendered")
            continue
          fi
          case "$dest_ext" in
            svg) command pdftocairo -svg -f "$number" -l "$number" "$src" "$output" || return $? ;;
            eps) command pdftops -eps -f "$number" -l "$number" "$src" "$output" || return $? ;;
            ps)
              command pdftops "${args[@]}" "$src" "$output" || return $?
              break ;;
          esac
        else
          fmt=$dest_ext
          case "$fmt" in
            jpg) args=(-jpeg); fmt=jpg ;; tiff) args=(-tiff); fmt=tif ;;
            png) args=(-png) ;; ppm) args=() ;; pgm) args=(-gray) ;; pbm) args=(-mono) ;;
            *) args=(-png); fmt=png ;;
          esac
          # Join lossless PNG renders, then encode the destination only once.
          if (( join_pages )); then args=(-png); fmt=png; fi
          rendered="$stage/work/page-$number.$fmt"
          command pdftoppm -f "$number" -l "$number" -singlefile -r "$dpi" \
            "${args[@]}" "$src" "$stage/work/page-$number" || return $?
          if (( join_pages )); then
            rendered_pages+=("$rendered")
            continue
          fi
          if [[ "$dest_ext" == (png|jpg|tiff|ppm|pgm|pbm) ]]; then
            command mv -- "$rendered" "$output" || return $?
          else
            _config_convert_raster "$rendered" "$output" png "$dest_ext" || return $?
          fi
        fi
      done
      if (( join_pages )); then
        if [[ "$route" == pdf_vector ]]; then
          rendered="$stage/work/joined.svg"
          command python3 "$_CONFIG_CONVERT_SUPPORT" stack-svg \
            "$rendered_pages[1]" "$rendered" "${rendered_pages[@]:1}" || return $?
          if [[ "$dest_ext" == svg ]]; then
            command mv -- "$rendered" "$output" || return $?
          else
            command rsvg-convert --format eps --output "$output" "$rendered" || return $?
          fi
        else
          rendered="$stage/work/joined.png"
          command magick "${rendered_pages[@]}" -background white -gravity center -append \
            "$rendered" || return $?
          if [[ "$dest_ext" == png ]]; then
            command mv -- "$rendered" "$output" || return $?
          else
            _config_convert_raster "$rendered" "$output" png "$dest_ext" || return $?
          fi
        fi
      fi ;;
    svg|svg_image)
      fmt=$dest_ext; rendered=$output
      if [[ "$route" == svg_image ]]; then fmt=png; rendered="$stage/work/render.png"; fi
      command rsvg-convert --format "$fmt" --dpi-x "$dpi" --dpi-y "$dpi" \
        --output "$rendered" "$src" || return $?
      if [[ "$route" == svg_image ]]; then
        if [[ "$dest_ext" == png ]]; then
          command mv -- "$rendered" "$output" || return $?
        else
          _config_convert_raster "$rendered" "$output" png "$dest_ext" || return $?
        fi
      fi ;;
    image) _config_convert_raster "$src" "$output" "$src_ext" "$dest_ext" || return $? ;;
    postscript)
      [[ "$src_ext" != eps ]] || args=(-dEPSCrop)
      command gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite "${args[@]}" \
        "-sOutputFile=$output" -f "$src" || return $? ;;
    latex)
      (cd -- "${src:h}" && command latexmk -pdf -interaction=nonstopmode -halt-on-error \
        "-outdir=$stage/work" "$src" >&2) || return $?
      input="$stage/work/${src:t:r}.pdf"
      [[ -f "$input" ]] || { print -ru2 -- 'convert: latexmk produced no PDF'; return 1; }
      command mv -- "$input" "$output" || return $? ;;
    pandoc)
      case "$src_ext" in
        md) fmt=markdown ;; tex) fmt=latex ;; adoc) fmt=asciidoc ;; *) fmt=$src_ext ;;
      esac
      args=(--from "$fmt")
      case "$dest_ext" in
        md) args+=(--to markdown) ;; tex) args+=(--to latex) ;;
        txt) args+=(--to plain) ;; html) args+=(--to html --embed-resources) ;;
        adoc) args+=(--to asciidoc) ;; pdf) ;; *) args+=(--to "$dest_ext") ;;
      esac
      command pandoc "${args[@]}" --standalone --resource-path="${src:h}" \
        --output "$output" -- "$src" || return $? ;;
    media)
      command python3 "$_CONFIG_CONVERT_SUPPORT" media "$src" "$output" || return $? ;;
  esac

  files=("$stage/out/"*(DN))
  if (( ${#files} != 1 )) || [[ ! -f "$output" || -L "$output" ]]; then
    print -ru2 -- 'convert: converter did not produce a single output file; destination left untouched'
    return 1
  fi
  if (( force )); then
    command mv -f -- "$output" "$dest" || return $?
  else
    command ln -h -- "$output" "$dest" || return $?
  fi
  print -r -- "$dest"
)
