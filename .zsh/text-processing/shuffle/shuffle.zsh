# Usage: `shuffle [options] [<new-order> [files]]`
#
# `<new-order>` contains comma-separated fields, where each field can be:
#   An integer i, to mean the original field i (0-based); negative indices count from the end
#     (-1 is the last field). Range endpoints can also be negative.
#   A range `i-j`, as shorthand for `i,i+1,etc,j-1,j` (if `i < j`) or `i,i-1,etc,j+1,j` (if `i > j`)
#     or i (if `i == j`)
#   `!i` or `!i-j`, to exclude fields from `...` without outputting them. Negative indices
#     work here too (`!-1` excludes the last field). Explicit selections still output those fields.
#   `...`, to mean "all fields not captured by explicit integers/ranges, in their original order"
#   `join("delimiter", list)`, to combine a list of items into one output field. Fields used
#     inside joins are also excluded from `...`. Joins can be nested.
#   A string `"s"` (double quotes are necessary and must be passed without being interpreted by the
#     shell)
#
# With no positional arguments, read stdin using `0--1` (all fields in order). Otherwise the first
# positional argument is always `<new-order>`; file input requires an explicit order.
#
# Each record of the input (a line, by default) is split into fields, which are shuffled according
# to `<new-order>` and printed back out. Uppercase options describe the input and lowercase ones the
# output. Input separators and boundaries are perl regexes, optionally written `/like this/`; output
# ones are fixed strings with printf-style backslash escapes (e.g. `\n`, `\t`, `\\`).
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
#   `-A<re>, --start=<re>`             regex that each record starts with, removed before splitting.
#   `-Z<re>, --end=<re>`               regex that each record ends with, removed before splitting.
#   `-B<re>, --bounds=<re>`            shorthand for `-A<re>` `-Z<re>`.
#   `-a<str>, --out-start=<str>`       start to prepend to each output record (default: whatever
#                                      `-A` matched).
#   `-z<str>, --out-end=<str>`         end to append to each output record (default: whatever `-Z`
#                                      matched).
#   `-b<str>, --out-bounds=<str>`      shorthand for `-a<str>` `-z<str>`.
#   `-t, --trim`                       strip leading and trailing whitespace from every field before
#                                      processing.
#   `-p, --print`                      print records that are malformed (a missing boundary, or too
#                                      few fields) unchanged.
#   `-x, --skip`                       skip such records.
#   `-e, --error`                      stop with an error on such records (the default).
#   `--sort="<sort options>"`         sort original records before uniq and rendering.
#   `--uniq="<uniq options>"`         deduplicate original records before rendering.
#                                      Both use outer input settings and original-field keys
#                                      (`--fields`, default: all fields). Nested strings use shell
#                                      quoting without expansion or execution. Input/output options,
#                                      sort checks, counts and group separators are rejected.
#                                      Processing is always sort -> uniq -> render, regardless of
#                                      option order. Uniq is adjacent unless --global is nested.
#
# E.g.: `shuffle -tB'\|' -F'\|' -f' | ' -a'| ' -z' |' '!0,1-2,"hi",...' file.txt` turns `|a|b|c |
# d|` into `| b | c | hi | d |`.
#
# E.g.: `shuffle -F, --sort '--fields=1 -nr' --uniq '--fields=0 -g' '2,0'` sorts by original
# field 1 numerically descending, keeps the first record per original field 0, and outputs 2,0.
# For nested field expressions containing quotes, preserve them with another quoting level:
# `shuffle --uniq "--fields='join(\" \",0,1)'" '1,0'`.
#
# My regex highlighter (in syntax-highlighting.zsh) parses the arguments of this function too, to
# colour the regexes given to `-R`, `-F`, `-A`, `-Z` and `-B` and the `<new-order>`, so update it to
# match if they change. Shared with shellify. Assigns caller locals: mode, trim, code, rs, files,
# and SH_* settings. The exporter uses this parser too.
_SHUFFLE_ENGINE="${${(%):-%x}:A:h}/../field-tools/field-tools.py"

_shuffle_prepare() {
  local o_R= o_r= o_F= o_f= o_A= o_a= o_Z= o_z= o_B= o_b=
  local has_R=0 has_r=0 has_F=0 has_f=0 has_A=0 has_a=0 has_Z=0 has_z=0 has_B=0 has_b=0
  local valued=RrFfAaZzBb arg name c bundle val hasval
  # Options end at the first argument that isn't one: a lone `-`, or something like `-0,1-2` (an
  # order, not an option).
  while [[ $1 == -* && $1 != - && $1 != -[0-9]* ]]; do
    arg=$1; shift
    [[ $arg == -- ]] && break
    if [[ $arg == --* ]]; then
      name=${arg#--} val= hasval=0
      if [[ $name == *=* ]]; then val=${name#*=} name=${name%%=*} hasval=1; fi
      if [[ $name == (sort|uniq) ]]; then
        if (( !hasval )); then
          (( $# )) || { echo "shuffle: --$name needs an argument" >&2; return 2; }
          val=$1; shift
        fi
        if [[ $name == sort ]]; then
          (( SH_HAS_SORT )) && { echo 'shuffle: --sort may only be specified once' >&2; return 2; }
          SH_HAS_SORT=1 SH_SORT=$val
        else
          (( SH_HAS_UNIQ )) && { echo 'shuffle: --uniq may only be specified once' >&2; return 2; }
          SH_HAS_UNIQ=1 SH_UNIQ=$val
        fi
        continue
      fi
      case $name in
        record-sep) c=R ;; out-record-sep) c=r ;;
        field-sep) c=F ;; out-field-sep) c=f ;;
        start) c=A ;; out-start) c=a ;; end) c=Z ;; out-end) c=z ;;
        bounds) c=B ;; out-bounds) c=b ;;
        trim) c=t ;; print) c=p ;; skip) c=x ;; error) c=e ;; *) c= ;;
      esac
      [[ -n $c ]] || { echo "shuffle: unknown option --$name" >&2; return 2; }
      if [[ $valued == *$c* ]]; then
        if (( !hasval )); then
          (( $# )) || { echo "shuffle: --$name needs an argument" >&2; return 2; }
          val=$1; shift
        fi
        printf -v "o_$c" '%s' "$val"
        printf -v "has_$c" '%s' 1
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
        x) mode=skip ;;
        e) mode=error ;;
        # The value is the rest of the bundle, as in perl and p.
        [RrFfAaZzBb])
          printf -v "o_$c" '%s' "$bundle"
          printf -v "has_$c" '%s' 1
          bundle= ;;
        *) echo "shuffle: unknown option -$c" >&2; return 2 ;;
      esac
    done
  done
  local order=0--1 k v
  if (( $# )); then
    order=$1
    shift
  fi

  if (( has_B )); then
    (( has_A )) || { o_A=$o_B; has_A=1; }
    (( has_Z )) || { o_Z=$o_B; has_Z=1; }
  fi
  if (( has_b )); then
    (( has_a )) || { o_a=$o_b; has_a=1; }
    (( has_z )) || { o_z=$o_b; has_z=1; }
  fi
  # Input regexes may be written `/like this/`. (`-R` is unwrapped by p itself.)
  for k in F A Z; do
    eval 'v=$o_'"$k"
    [[ $v == /*/ && ${#v} -ge 2 ]] && printf -v "o_$k" '%s' "${v:1:${#v}-2}"
  done
  (( has_F )) && [[ -z $o_F ]] &&
    { echo "shuffle: -F separator can't be empty" >&2; return 2; }

  SH_ORDER=$order SH_MODE=$mode SH_TRIM=$trim
  SH_F=$o_F SH_S=$o_A SH_E=$o_Z
  SH_FO=$o_f SH_SO=$o_a SH_EO=$o_z SH_RO=$o_r
  SH_HAS_FO=$has_f SH_HAS_SO=$has_a SH_HAS_EO=$has_z SH_HAS_RO=$has_r

  # p `-l` strips each record's separator from `$_` and puts the exact matched one back on every
  # print, via `$\` . Fixed separators (including escaped spellings) use Perl's native reader.
  code='
BEGIN {
  # Decode fixed output strings in Perl so NUL escapes survive the environment transport.
  # Like printf %b: recognised escapes change, unknown ones and regex punctuation stay literal.
  my %escape = (a => "\a", b => "\b", e => "\e", f => "\f", n => "\n",
                r => "\r", t => "\t", v => chr(11), "\\" => "\\");
  our ($out_field, $out_start, $out_end, $out_record) = map {
    my $s = $_;
    $s =~ s{\\(0[0-7]{0,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|c.*|[abefnrtv\\])}{
      my $e = $1;
      exists $escape{$e} ? $escape{$e}
      : $e =~ /\A0/ ? chr(oct($e) & 255)
      : $e =~ /\Ac/ ? ""
      : do {
          my $char = chr(hex(substr($e, 1)));
          utf8::encode($char) if $e =~ /\A[uU]/;
          $char;
        }
    }gse;
    $s;
  } @ENV{qw(SH_FO SH_SO SH_EO SH_RO)};
  our $custom = length $ENV{SH_F};  # Without -F, split like perl -a does.
  our $fs = $custom ? qr/$ENV{SH_F}/ : qr/\s+/;
  our $ls = length $ENV{SH_S} ? qr/\A($ENV{SH_S})/ : undef;
  our $es = length $ENV{SH_E} ? qr/($ENV{SH_E})\z/ : undef;
  our (@items, @selections);
  our $needed = 0;
  my $o;
  # Parse a tree once; signed indices and range directions resolve separately for each record.
  my ($list, $string);
  $string = sub {
    $o =~ /\G\s*"((?:[^"\\]|\\.)*)"/gc or die "shuffle: bad <new-order>\n";
    (my $s = $1) =~ s/\\(.)/$1/gs;
    return $s;
  };
  $list = sub {
    my @nodes;
    while (1) {
      if ($o =~ /\G\s*(?=")/gc) {
        push @nodes, ["s", $string->()];
      } elsif ($o =~ /\G\s*join\s*\(/gc) {
        my $delimiter = $string->();
        $o =~ /\G\s*,/gc or die "shuffle: bad <new-order>\n";
        my $children = $list->();
        $o =~ /\G\s*\)/gc or die "shuffle: bad <new-order>\n";
        push @nodes, ["join", $delimiter, $children];
      } elsif ($o =~ /\G\s*(!\s*)?(-?\d+)(?:\s*-\s*(-?\d+))?/gc) {
        my ($exclude, $from, $to) = (defined $1, 0 + $2, defined $3 ? 0 + $3 : 0 + $2);
        for ($from, $to) {
          my $need = $_ < 0 ? -$_ : $_ + 1;
          $needed = $need if !$exclude && $need > $needed;
        }
        push @nodes, [$exclude ? "exclude" : "range", $from, $to];
      } elsif ($o =~ /\G\s*\.\.\./gc) {
        push @nodes, ["rest"];
      } else {
        die "shuffle: bad <new-order>\n";
      }
      last unless $o =~ /\G\s*,/gc;
    }
    return \@nodes;
  };
  for my $order ($ENV{SH_ORDER},
                 ($ENV{SH_COMBINED} ? @ENV{qw(SH_SORT_FIELDS SH_UNIQ_FIELDS)} : ())) {
    $o = $order;
    pos($o) = 0;
    push @selections, $list->();
    $o =~ /\G\s*\z/gc or die "shuffle: bad <new-order>\n";
  }
  @items = @{$selections[0]};
}
# Resolve explicit selections throughout the tree before expanding any `...`, including in joins.
sub shuffle_resolve {
  my ($nodes, $count, $used) = @_;
  return [map {
    my ($type, $a, $b) = @$_;
    if ($type eq "range" || $type eq "exclude") {
      $a += $count if $a < 0;
      $b += $count if $b < 0;
      if ($type eq "exclude") {
        # Exclusions outside this record have no effect, as with the original exclusion syntax.
        ($a, $b) = ($b, $a) if $a > $b;
        $a = 0 if $a < 0;
        $b = $count - 1 if $b >= $count;
      }
      my @indices = ($type eq "exclude" || $a <= $b) ? $a .. $b : reverse $b .. $a;
      $used->{$_} = 1 for @indices;
      $type eq "exclude" ? () : map { ["f", $_] } @indices;
    } elsif ($type eq "join") {
      ["join", $a, shuffle_resolve($b, $count, $used)];
    } else { $_ }
  } @$nodes];
}
sub shuffle_render {
  my ($nodes, $fields, $used) = @_;
  return map {
    my ($type, $a, $b) = @$_;
    $type eq "s" ? $a
    : $type eq "f" ? $fields->[$a]
    : $type eq "join" ? join($a, shuffle_render($b, $fields, $used))
    : map { $fields->[$_] } grep { !$used->{$_} } 0 .. $#$fields;
  } @$nodes;
}
my ($rec, $body, $pre, $post, $bad) = ($_, $_, "", "");
my $input_sep = $\;
# This is a per-record wrapper default, not a user override of the separator handling.
{
  local $POutputSeparator::internal = 1;
  $\ = $out_record if $ENV{SH_HAS_RO} && length $\;  # Not for an unterminated final record.
}
if ($ls) { $body =~ s/$ls// ? ($pre = $1) : ($bad = "has no left boundary") }
if ($es && !$bad) { $body =~ s/$es// ? ($post = $1) : ($bad = "has no right boundary") }
my @fld;
unless ($bad) {
  @fld = $custom ? split($fs, $body, -1) : split(" ", $body, -1);
  $bad = "has " . @fld . " fields, needs at least " . $needed if @fld < $needed;
}
if ($bad) {
  if    ($ENV{SH_MODE} eq "print") { shuffle_emit(undef, $rec, $rec, undef, $input_sep); next }
  elsif ($ENV{SH_MODE} eq "skip")  { next }
  warn "shuffle: record $. $bad\n"; exit 1;
}
if ($ENV{SH_TRIM}) { s/\A\s+|\s+\z//g for @fld }
my $j  = $ENV{SH_HAS_FO} ? $out_field : ($body =~ /($fs)/ ? $1 : "");
my $lo = $ENV{SH_HAS_SO} ? $out_start : $pre;
my $ro = $ENV{SH_HAS_EO} ? $out_end : $post;
my %used;
my $resolved = shuffle_resolve(\@items, scalar @fld, \%used);
my @out = shuffle_render($resolved, \@fld, \%used);
shuffle_emit(\@out, $rec, $lo . join($j, @out) . $ro, \@fld, $input_sep);
'
  # Consumers may supply an emitter while sharing all field parsing and validation.
  local emitter='print $_[2];'
  (( ${+_shuffle_emit} )) && emitter=$_shuffle_emit
  code=$'sub shuffle_emit {\n'"$emitter"$'\n}\n'"$code"
  rs=$'\n'
  (( has_R )) && rs=$o_R
  files=("$@")
}

# Build the byte-safe field transport used by sort/uniq and their standalone exports.
_shuffle_prepare_keys() {
  local label=$1
  shift
  local _shuffle_emit='
  my $sep = $\ // "";
  local $POutputSeparator::internal = 1;
  local $\;
  require JSON::PP;
  print JSON::PP::encode_json([
    defined($_[0]) ? [map { unpack("H*", $_) } @{$_[0]}] : undef,
    unpack("H*", $_[1]), unpack("H*", $sep)
  ]), "\n";
'
  _shuffle_prepare "$@" || return
  code=$'BEGIN { $| = 1 }\n'${code//shuffle:/$label:}
}

# Parse all key selections and the projection together, retaining original tie-break records.
_shuffle_prepare_combined() {
  local _shuffle_emit='
  my ($out, $original, $rendered, $fields, $original_sep) = @_;
  my @keys;
  if (defined $out) {
    for my $selection (@selections[1, 2]) {
      my %used;
      my $resolved = shuffle_resolve($selection, scalar @$fields, \%used);
      push @keys, [map { unpack("H*", $_) } shuffle_render($resolved, $fields, \%used)];
    }
  }
  my $sep = $\ // "";
  local $POutputSeparator::internal = 1;
  local $\;
  require JSON::PP;
  print JSON::PP::encode_json([
    defined($out) ? $keys[0] : undef,
    unpack("H*", $original), unpack("H*", $original_sep // $sep),
    [unpack("H*", $rendered), unpack("H*", $sep), defined($out) ? @{$keys[1]} : ()]
  ]), "\n";
'
  _shuffle_prepare "$@" || return
  code=$'BEGIN { $| = 1 }\n'"$code"
}

# p provides record reading, including regex `-R` support for the interactive function.
shuffle() {
  local mode=error trim=0 code rs
  local -x SH_HAS_SORT=0 SH_HAS_UNIQ=0 SH_SORT= SH_UNIQ= SH_COMBINED=0
  local -a files=()
  local -x SH_ORDER SH_MODE SH_TRIM SH_F SH_S SH_E SH_FO SH_SO SH_EO SH_RO
  local -x SH_HAS_FO SH_HAS_SO SH_HAS_EO SH_HAS_RO
  _shuffle_prepare "$@" || return
  if (( SH_HAS_SORT || SH_HAS_UNIQ )); then
    command python3 "$_SHUFFLE_ENGINE" shuffle "$@"
    return
  fi
  p -l -R"$rs" -- "$code" "${files[@]}"
}
