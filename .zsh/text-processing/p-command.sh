# Shared by interactive Zsh and standalone Bash exports. Keep this file valid in both shells.
_p_parse() {
  local b plain c
  while [[ $1 == -* ]]; do
    [[ $1 == -- ]] && { shift; break; }
    args+=("$1")
    # Split a switch bundle the way perl does: argless switches combine, and a switch that takes a
    # value (`-i`, `-F`, `-e`, `-M`, ...) uses up the rest of the bundle.
    b=${1#-} plain=
    while [[ -n $b ]]; do
      c=${b:0:1}; b=${b:1}
      case $c in
        R) has_rs=1; rs=$b; b= ;;
        0) has_0=1
          if [[ $b == x* ]]; then
            b=${b:1}
            while [[ $b == [[:xdigit:]]* ]]; do b=${b:1}; done
          else
            while [[ $b == [0-7]* ]]; do b=${b:1}; done
          fi ;;
        l) nl=1; while [[ $b == [0-7]* ]]; do b=${b:1}; done ;;
        a) ;;
        i) ip=1; inplace=$b; b= ;;
        F) fs=$b; b= ;;
        [npscSTtUuWwX]) plain+=$c ;;
        *) flags+=("-$c$b"); b= ;;
      esac
    done
    [[ -n $plain ]] && flags+=("-$plain")
    shift
  done
  code=$1 files=("${@:2}")
}

_p_run() {
  local -a args=() flags=() files=()
  local prelude=
  local rs= has_rs=0 has_0=0 kind= fs= nl=0 inplace= ip=0 code
  _p_parse "$@"
  # Exports use fresh Bash backtick commands instead of the persistent interactive Zsh worker.
  if (( ${_p_portable:-0} )); then
    prelude=${_P_BACKTICKS_PRELUDE-}
    [[ $code == *'once('* ]] && prelude+=$_P_PRELUDE
  else
    local -x P_SHELL_LIB=$_P_SHELL_LIB
    prelude='BEGIN { require $ENV{P_SHELL_LIB}; PZsh::install() }'$_P_PRELUDE
  fi
  local -a prelude_args=()
  [[ -n $prelude ]] && prelude_args=(-e "$prelude")
  # From here on, `$1` is the code and the rest are the files, as before.
  set -- "$code" "${files[@]}"
  if (( !has_rs )); then
    "${_p_executor:-perl}" -an "${args[@]}" "${prelude_args[@]}" -e "$1" "${@:2}"
    return
  fi

  (( has_0 )) && { echo "p: -R can't be combined with -0" >&2; return 2; }
  kind=$(_p_separator_kind "$rs") || return
  # Perl's own `-i` works with its own `$/`.
  [[ $kind != regex ]] && (( ip )) && flags+=("-i$inplace")
  local split='our @F = length $PRS::FS ? split(/$PRS::FS/) : split(" ");'
  local endfix=';END { POutputSeparator::set_default("\n") if $ENV{PRS_L}; select STDOUT }'  # Runs before user END blocks.

  if [[ $kind != regex ]]; then
    PRS_OUTPUT_LIB=$_P_OUTPUT_LIB PRS_LIB=$_P_SEPARATOR_LIB PRS_RS=$rs PRS_FS=$fs PRS_L=$nl "${_p_executor:-perl}" -n "${flags[@]}" -e '
BEGIN { if ($ENV{PRS_L}) { require $ENV{PRS_OUTPUT_LIB}; POutputSeparator::install() }
    require $ENV{PRS_LIB}; $/ = RecordSeparator::parse($ENV{PRS_RS})->{literal};
    ($PRS::FS = $ENV{PRS_FS}) =~ s{^/(.*)/$}{$1}s }
# Put back exactly what chomp removed.
if ($ENV{PRS_L}) { my $o = $_; chomp; POutputSeparator::set_default(substr $o, length) }
'"$split" "${prelude_args[@]}" -e "$1" -e "$endfix" "${@:2}"
    return
  fi

  # Build the loop explicitly so the transport can localise $/ around each native <> read.
  # Keep LINE and continue semantics, including automatic printing after next LINE.
  local -a reader_flags=()
  local flag auto_print=0
  for flag in "${flags[@]}"; do
    if [[ $flag == -[npscSTtUuWwX]* && $flag != *[!npscSTtUuWwX-]* ]]; then
      [[ $flag == *p* ]] && auto_print=1
      flag=${flag//[np]/}
      [[ $flag != - ]] && reader_flags+=("$flag")
    else
      reader_flags+=("$flag")
    fi
  done
  endfix=';} continue { print or die "-p destination: $!\n" if $ENV{PRS_PRINT} }
END { PInputSeparator::set_default(undef); POutputSeparator::set_default("\n") if $ENV{PRS_L}; select STDOUT }'
  PRS_INPUT_LIB=$_P_INPUT_LIB PRS_OUTPUT_LIB=$_P_OUTPUT_LIB PRS_LIB=$_P_SEPARATOR_LIB PRS_RS=$rs PRS_FS=$fs PRS_L=$nl PRS_IP=$ip PRS_BAK=$inplace PRS_PRINT=$auto_print \
  "${_p_executor:-perl}" -Mopen=IN,':via(PRS)' "${reader_flags[@]}" -e '
BEGIN {
  require $ENV{PRS_INPUT_LIB}; PInputSeparator::install();
  if ($ENV{PRS_L}) { require $ENV{PRS_OUTPUT_LIB}; POutputSeparator::install() }
  package PRS;
  our $S = "\x{1E}PRS\x{1E}";  # Private transport separator.
  require $ENV{PRS_LIB};
  our $pattern = RecordSeparator::parse($ENV{PRS_RS})->{pattern};
  our $RS = qr/$pattern/;
  if ("" =~ $RS) { warn "p: separator /$ENV{PRS_RS}/ can match the empty string\n"; exit 2 }
  ($PRS::FS = $ENV{PRS_FS}) =~ s{^/(.*)/$}{$1}s;
  # A flush (which perl does to every handle before system, fork, etc) drops whatever is left of the
  # result of the last FILL, so FILL hands out one record at a time and nothing is left over.
  sub PUSHED { bless ["", []], shift }  # [unscanned input, queued raw records and separator lengths]
  sub FILL {
    my ($self, $fh) = @_;
    my ($buf, $q) = (\$self->[0], $self->[1]);
    while (1) {
      if ($PRS::native) {
        # Records queued by the regex scan are still raw bytes, so the native reader can split
        # them again using the explicitly assigned separator.
        my $pending = join "", map { $_->[0] } @$q;
        @$q = ();
        $pending .= substr($$buf, 0, length($$buf), "");
        return $pending if length $pending;
        my $n = read $fh, my $chunk, 65536;
        die "p: cannot read input: $!\n" unless defined $n;
        return $n ? $chunk : undef;
      }
      if (@$q) {
        my ($record, $length) = @{shift @$q};
        return $record . "\0" . $length . $S;
      }
      my $n = read $fh, my $chunk, 65536;
      die "p: cannot read input: $!\n" unless defined $n;
      $$buf .= $chunk;
      my $at_eof = !$n;
      my $keep = 0;
      while ($$buf =~ /\G(.*?)($RS)/gcs) {
        my ($rec, $sep) = ($1, $2);
        last if !$at_eof && $+[0] >= length $$buf;  # Match might extend further.
        last if !length $sep;  # Ignore empty matches.
        push @$q, [$rec . $sep, length($sep)];
        $keep = $+[0];
      }
      substr($$buf, 0, $keep) = "";
      if ($at_eof && length $$buf) { push @$q, [$$buf, 0]; $$buf = "" }
      return undef if $at_eof && !@$q;
    }
  }
  # stdin must be opened by name so the layer applies.
  @ARGV = ("-") unless @ARGV;
  our %name;
  for (@ARGV) { if ($_ eq "-") { $_ = "/dev/stdin"; $name{$_} = "-" } }
  # Emulate -i the way perl does: write each file to a new temporary file beside it, which replaces
  # the file (renamed to the backup first, if an extension was given) once the next file starts or
  # the code ends. If the code dies, the file it was on is left untouched.
  use Fcntl ();
  our ($tmp, $orig);
  sub commit {  # Return false, with a warning, if the file could not be replaced.
    return 1 unless defined $tmp;
    my $t = $tmp; undef $tmp;
    my $ok = close(OUT) && (!length $ENV{PRS_BAK} || rename $orig, $orig . $ENV{PRS_BAK})
        && rename $t, $orig;
    unless ($ok) { warn "p: cannot replace $orig: $!\n"; unlink $t }
    return $ok;
  }
  END { if ($? == 0) { commit() or $? = 2 } elsif (defined $tmp) { close OUT; unlink $tmp } }
  our $cur = "";
}
LINE: while (defined($_ = PRS::read_record())) {
{ # Keep transport captures out of the user code.
if ($ARGV ne $PRS::cur) {
  $PRS::cur = $ARGV = $PRS::name{$ARGV} // $ARGV;
  if ($ENV{PRS_IP} && $ARGV ne "-") {
    PRS::commit() or exit 2;
    my $t = "$ARGV.prs$$";
    sysopen PRS::OUT, $t, Fcntl::O_WRONLY() | Fcntl::O_CREAT() | Fcntl::O_EXCL()
        or die "p: cannot create $t: $!\n";
    # Only once created, so the END block never removes an existing file.
    ($PRS::orig, $PRS::tmp) = ($ARGV, $t);
    chmod((stat $ARGV)[2] & 07777, $t);
    select PRS::OUT;
  }
}
if ($PRS::native) {
  if ($ENV{PRS_L}) { my $o = $_; chomp; POutputSeparator::set_default(substr $o, length) }
}
elsif (s/\0(\d+)\Q$PRS::S\E\z//) {
  PInputSeparator::set_default($1 ? substr($_, -$1, $1) : undef);
  if ($ENV{PRS_L}) { chomp; POutputSeparator::set_default($/) }
}
elsif ($ENV{PRS_L}) { POutputSeparator::set_default("") }  # Final record had no separator, so nothing to put back.
}
'"$split" "${prelude_args[@]}" -e "$1" -e "$endfix" "${@:2}"
}

