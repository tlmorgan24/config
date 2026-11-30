# Usage: `shuffle [options] <new-order> [files]`
#
# `<new-order>` contains comma-separated fields, where each field can be:
#   An integer i, to mean the original field i (0-based)
#   A range `i-j`, as shorthand for `i,i+1,etc,j-1,j` (if `i < j`) or `i,i-1,etc,j+1,j` (if `i > j`)
#     or i (if `i == j`)
#   `-i`, to mean "ignore field i" for the `...` syntax below
#   `...`, to mean "all fields not captured by explicit integers/ranges, in their original order"
#   A string `"s"` (double quotes are necessary and must be passed without being interpreted by the
#     shell)
#
# Each record of the input (a line, by default) is split into fields, which are shuffled according
# to `<new-order>` and printed back out. Uppercase options describe the input and lowercase ones the
# output. Input separators and boundaries are perl regexes, optionally written `/like this/`; output
# ones are used literally.
#
# Options (short flags can be bundled, long options can take either `--name=value` or `--name
# value`):
#   `-R<sep>, --record-sep=<sep>`      input record separator, as for p (default: newline).
#   `-r<sep>, --out-record-sep=<sep>`  output record separator (default: whatever `-R` matched, so a
#                                      record keeps its own separator). A final unterminated record
#                                      stays unterminated.
#   `-F<sep>, --field-sep=<sep>`       input field separator (default: whitespace, as in `perl -a`).
#   `-f<sep>, --out-field-sep=<sep>`   output field separator (default: the first match of `-F` in
#                                      the record. Unlike for records there is no "current match",
#                                      as fields can be skipped and reordered).
#   `-S<re>, --start=<re>`             regex that each record starts with, removed before splitting.
#   `-E<re>, --end=<re>`               regex that each record ends with, removed before splitting.
#   `-B<re>, --bounds=<re>`            shorthand for `-S<re>` `-E<re>`.
#   `-s<str>, --out-start=<str>`       start to prepend to each output record (default: whatever
#                                      `-S` matched).
#   `-e<str>, --out-end=<str>`         end to append to each output record (default: whatever `-E`
#                                      matched).
#   `-b<str>, --out-bounds=<str>`      shorthand for `-s<str>` `-e<str>`.
#   `-t, --trim`                       strip leading and trailing whitespace from every field before
#                                      processing.
#   `-p, --print`                      print records that are malformed (a missing boundary, or too
#                                      few fields) unchanged.
#   `-d, --drop`                       drop such records.
#   `-x, --error`                      stop with an error on such records (the default).
#
# E.g.: `shuffle -tB'\|' -F'\|' -f' | ' -s'| ' -e' |' '-0,1-2,"hi",...' file.txt` turns `|a|b|c |
# d|` into `| b | c | hi | d |`.
#
# My regex highlighter (in syntax-highlighting.zsh) parses the arguments of this function too, to
# colour the regexes given to `-R`, `-F`, `-S`, `-E` and `-B` and the `<new-order>`, so update it to
# match if they change. Shared with perlify. Assigns caller locals: o, mode, trim, settings, code,
# rs, files.
_shuffle_prepare() {
  local -A long=(
    record-sep R out-record-sep r field-sep F out-field-sep f
      start S out-start s end E out-end e bounds B out-bounds b
    trim t print p drop d error x
  )
  local valued=RrFfSsEeBb arg name c bundle val hasval
  # Options end at the first argument that isn't one: a lone `-`, or something like `-0,1-2` (an
  # order, not an option).
  while [[ $1 == -* && $1 != - && $1 != -[0-9]* ]]; do
    arg=$1; shift
    [[ $arg == -- ]] && break
    if [[ $arg == --* ]]; then
      name=${arg#--} val= hasval=0
      if [[ $name == *=* ]]; then val=${name#*=} name=${name%%=*} hasval=1; fi
      c=${long[$name]}
      [[ -n $c ]] || { echo "shuffle: unknown option --$name" >&2; return 2; }
      if [[ $valued == *$c* ]]; then
        if (( !hasval )); then
          (( $# )) || { echo "shuffle: --$name needs an argument" >&2; return 2; }
          val=$1; shift
        fi
        o[$c]=$val
        continue
      fi
      (( hasval )) && { echo "shuffle: --$name takes no argument" >&2; return 2; }
      bundle=$c  # An argless long option is handled like its short one.
    else
      bundle=${arg#-}
    fi
    while [[ -n $bundle ]]; do
      c=${bundle:0:1} bundle=${bundle:1}
      case $c in
        t) trim=1 ;;
        p) mode=print ;;
        d) mode=drop ;;
        x) mode=error ;;
        # The value is the rest of the bundle, as in perl and p.
        [RrFfSsEeBb]) o[$c]=$bundle bundle= ;;
        *) echo "shuffle: unknown option -$c" >&2; return 2 ;;
      esac
    done
  done
  (( $# >= 1 )) || { echo "usage: shuffle [options] <new-order> [files]" >&2; return 2; }
  local order=$1 k v
  shift

  (( ${+o[B]} )) && { (( ${+o[S]} )) || o[S]=${o[B]}; (( ${+o[E]} )) || o[E]=${o[B]}; }
  (( ${+o[b]} )) && { (( ${+o[s]} )) || o[s]=${o[b]}; (( ${+o[e]} )) || o[e]=${o[b]}; }
  # Input regexes may be written `/like this/`. (`-R` is unwrapped by p itself.)
  for k in F S E; do
    v=${o[$k]-}
    [[ $v == /*/ && ${#v} -ge 2 ]] && o[$k]=${v:1:${#v}-2}
  done
  (( ${+o[F]} )) && [[ -z ${o[F]} ]] && \
    { echo "shuffle: -F separator can't be empty" >&2; return 2; }

  settings=(
    SH_ORDER "$order" SH_MODE "$mode" SH_TRIM "$trim" \
      SH_F "${o[F]-}" SH_S "${o[S]-}" SH_E "${o[E]-}"
    SH_FO "${o[f]-}" SH_SO "${o[s]-}" SH_EO "${o[e]-}" SH_RO "${o[r]-}"
    SH_HAS_FO ${+o[f]} SH_HAS_SO ${+o[s]} SH_HAS_EO ${+o[e]} SH_HAS_RO ${+o[r]}
  )

  # p `-l` strips each record's separator from `$_` and puts the exact matched one back on every
  # print, via `$\` . Fixed separators (including escaped spellings) use Perl's native reader.
  code='
BEGIN {
  our $custom = length $ENV{SH_F};  # Without -F, split like perl -a does.
  our $fs = $custom ? qr/$ENV{SH_F}/ : qr/\s+/;
  our $ls = length $ENV{SH_S} ? qr/\A($ENV{SH_S})/ : undef;
  our $es = length $ENV{SH_E} ? qr/($ENV{SH_E})\z/ : undef;
  our (@items, %used, %ign); our $max = -1;
  my $o = $ENV{SH_ORDER};
  while ($o =~ /\G\s*(?:"((?:[^"\\]|\\.)*)"|-(\d+)|(\d+)-(\d+)|(\d+)|(\.\.\.))\s*(?:,|\z)/gc) {
    if    (defined $1) { (my $s = $1) =~ s/\\(.)/$1/g; push @items, ["s", $s] }
    elsif (defined $2) { $ign{$2} = 1 }
    elsif (defined $3) { push @items, map { ["f", $_] } ($3 <= $4 ? $3 .. $4 : reverse $4 .. $3) }
    elsif (defined $5) { push @items, ["f", $5] }
    else               { push @items, ["rest"] }
  }
  die "shuffle: bad <new-order>\n"
      unless $o =~ /\S/ && $o !~ /,\s*\z/ && (pos($o) // 0) == length $o;
  for (@items) { next unless $_->[0] eq "f"; $used{$_->[1]} = 1; $max = $_->[1] if $_->[1] > $max }
}
my ($rec, $body, $pre, $post, $bad) = ($_, $_, "", "");
# This is a per-record wrapper default, not a user override of the separator handling.
{
  local $POutputSeparator::internal = 1;
  $\ = $ENV{SH_RO} if $ENV{SH_HAS_RO} && length $\;  # Not for an unterminated final record.
}
if ($ls) { $body =~ s/$ls// ? ($pre = $1) : ($bad = "has no left boundary") }
if ($es && !$bad) { $body =~ s/$es// ? ($post = $1) : ($bad = "has no right boundary") }
my @fld;
unless ($bad) {
  @fld = $custom ? split($fs, $body, -1) : split(" ", $body, -1);
  $bad = "has " . @fld . " fields, needs at least " . ($max + 1) if @fld <= $max;
}
if ($bad) {
  if    ($ENV{SH_MODE} eq "print") { print $rec; next }
  elsif ($ENV{SH_MODE} eq "drop")  { next }
  warn "shuffle: record $. $bad\n"; exit 1;
}
if ($ENV{SH_TRIM}) { s/\A\s+|\s+\z//g for @fld }
my $j  = $ENV{SH_HAS_FO} ? $ENV{SH_FO} : ($body =~ /($fs)/ ? $1 : "");
my $lo = $ENV{SH_HAS_SO} ? $ENV{SH_SO} : $pre;
my $ro = $ENV{SH_HAS_EO} ? $ENV{SH_EO} : $post;
my @out = map {
  $_->[0] eq "s" ? $_->[1]
  : $_->[0] eq "f" ? $fld[$_->[1]]
  : (map { $fld[$_] } grep { !$used{$_} && !$ign{$_} } 0 .. $#fld)
} @items;
print $lo, join($j, @out), $ro;
'
  rs=${o[R]-$'\n'}
  files=("$@")
}

# p provides record reading, including regex `-R` support for the interactive function.
shuffle() {
  local -A o=() settings=()
  local mode=error trim=0 code rs k
  local -a files=()
  _shuffle_prepare "$@" || return
  for k in ${(k)settings}; do
    local -x "$k=$settings[$k]"
  done
  p -l -R"$rs" -- "$code" "${files[@]}"
}
