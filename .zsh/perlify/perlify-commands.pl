# Command translators loaded by perlify-gen; generated scripts do not depend on this file.
#
# Adding a command:
#   1. Add its _perlify_<name> shell helper, setting PL_GEN=(--command NAME -- "$@").
#   2. Register a parser and emitter below. Keep executable checks in the shell helper.
#   3. Add differential cases to perlify-test.
#
# Parsers return data: kind, operands, rs/ors, command options, and optional capabilities.
# Registry prepare callbacks validate composed stages; standalone callbacks optionally retain a dedicated single-stage path.
# Emitters return arrays of source fragments in setup, begin, state, record, continue, finish, end, dependencies.
# setup precedes BEGIN; state precedes the loop; finish follows the loop; end implements END.
# loop defaults to true; condition defaults to reading the next record. A non-loop stage runs record once.
# dependencies are top-level module loads; package imports and lexical pragmas belong in setup.
# The composer owns handles, buffering, namespaces, separators, lifecycle ordering, and dependency deduplication.
# Emitter context: direct (no boundary), filtered (upstream filters fused), suffix (unique within this group),
# last (the pipeline's final stage), and read_record (the input expression for a custom loop condition).
# Record hooks operate on $_. An optional exit_status expression preserves a command's success/no-match result.
# Default I/O state and the supported text-input preconditions need no generated checks or declarations.
# Plans may opt out of namespace/local_topic/local_line_number isolation (conservative defaults are true).
# explicit_output means prints use context->{print}; changes_ors requests localized output separator state.
# reads_input may be false for a non-loop stage that ignores its input entirely.
# preserves_io_defaults promises not to change I/O globals beyond the stage's declared settings.
# context->{read_record} names the actual input; context->{print} targets the actual output.
#
# Fusion is opt-in: record_filter/output_records describe a zero-or-one-record step's output contract;
# accepts_filters/input_records describe a consumer accepting that contract. A filter must register emit_filter,
# must emit no lifecycle output, and must isolate matcher captures. Setup may initialize counters or queues.
# Its record hook may skip via next LINE or stop via last, and
# must leave exactly the bytes downstream would read in $_. Omitted capabilities always keep a byte boundary.
# A filter emitter supplies only setup, record, and dependencies. Consumers must tolerate skipped records reaching
# the loop's continue block; Perl -p therefore does not advertise accepts_filters.
# byte_identity means exact byte passthrough with zero success status; such steps need no generated code.
use strict;
use warnings;
require 'perlify-awk.pl';

my %STAGE_COMMANDS = (
    awk  => { parse => \&parse_awk_stage, emit => \&emit_awk_stage },
    cat  => { parse => \&parse_cat_stage,  emit => \&emit_cat_stage, emit_filter => \&emit_cat_filter },
    head => { parse => \&parse_head_stage, emit => \&emit_head_stage, emit_filter => \&emit_head_filter },
    tail => { parse => \&parse_tail_stage, emit => \&emit_tail_stage, emit_filter => \&emit_tail_filter },
    grep => { parse => \&parse_grep_stage, emit => \&emit_rg_stage, emit_filter => \&emit_rg_filter },
    sed  => { parse => \&parse_sed_stage, emit => \&emit_sed_stage },
    rg   => { parse => \&parse_rg_stage,   emit => \&emit_rg_stage, emit_filter => \&emit_rg_filter },
    perl => { parse => \&parse_perl_command, emit => \&emit_perl_stage,
              prepare => \&prepare_perl_stage, standalone => \&single_script },
);

sub stage_error { die "perlify: $_[0]\n" }

sub command_definition {
    my $kind = shift;
    return $STAGE_COMMANDS{$kind} // stage_error("unknown command $kind");
}

sub register_command {
    my ($kind, $definition) = @_;
    ref($definition->{parse}) eq 'CODE' && ref($definition->{emit}) eq 'CODE'
        or stage_error("$kind needs a parser and emitter");
    exists $STAGE_COMMANDS{$kind} and stage_error("command $kind is already registered");
    $STAGE_COMMANDS{$kind} = $definition;
}

sub new_command_stage {
    return { kind => $_[0], operands => [], rs => "\n", ors => undef, capabilities => {} };
}

sub parse_stage {
    my @args = @_;
    my $kind = 'perl';
    if (@args && $args[0] eq '--command') {
        shift @args;
        $kind = shift @args // stage_error('missing command kind');
        @args && shift(@args) eq '--' or stage_error('missing command argument separator');
    }
    return command_definition($kind)->{parse}->(@args);
}

sub parse_cat_stage {
    my @args = @_;
    my $s = new_command_stage('cat');
    shift @args if @args && $args[0] eq '--';
    stage_error('cat switches are not supported') if grep { /^-./ } @args;
    $s->{operands} = \@args;
    $s->{capabilities} = { record_filter => 1, input_records => 'lf', output_records => 'lf', byte_identity => 1 };
    return $s;
}

sub parse_line_count {
    my ($kind, @args) = @_;
    my $s = new_command_stage($kind);
    my $count = '10';
    while (@args) {
        my $arg = shift @args;
        if ($arg eq '--') { push @{$s->{operands}}, @args; last }
        if ($arg eq '-n' || $arg eq '--lines') {
            $count = shift @args // stage_error("$kind $arg needs a count");
        }
        elsif ($arg =~ /^(?:-n|--lines=)(.+)$/) { $count = $1 }
        elsif ($arg =~ /^-(\d+)$/) { $count = $1 }
        elsif ($arg =~ /^-./) { stage_error("unsupported $kind option $arg (use -n N)") }
        else { push @{$s->{operands}}, $arg }
    }
    $count =~ /^([+-]?)(\d{1,9})$/ or stage_error("$kind count must be an integer of at most nine digits");
    @{$s}{qw(sign count)} = ($1, 0 + $2);
    $s->{capabilities} = { accepts_filters => 1, input_records => 'lf' };
    if ($kind eq 'head' || $s->{sign} eq '+') {
        $s->{capabilities}{record_filter} = 1;
        $s->{capabilities}{output_records} = 'lf';
    }
    return $s;
}

sub parse_head_stage { return parse_line_count('head', @_) }
sub parse_tail_stage { return parse_line_count('tail', @_) }

sub parse_rg_stage { return parse_search_stage('rg', @_) }
sub parse_grep_stage { return parse_search_stage('grep', @_) }

sub parse_search_stage {
    my ($kind, @args) = @_;
    my $s = new_command_stage($kind);
    my (@patterns, @operands);
    my ($pcre, $literal, $invert, $ignore_case, $word, $line) = (0, 0, 0, 0, 0, 0);
    while (@args) {
        my $arg = shift @args;
        if ($arg eq '--') {
            push @operands, @args;
            last;
        }
        if ($arg eq '-e' || $arg eq '--regexp' || $arg =~ /^--regexp=/) {
            push @patterns, $arg =~ /^--regexp=(.*)$/s ? $1 : shift @args // stage_error("$kind -e needs a pattern");
        }
        elsif ($arg =~ /^--/) {
            if    (($arg eq '--pcre2' && $kind eq 'rg') || ($arg eq '--perl-regexp' && $kind eq 'grep'))       { $pcre = 1 }
            elsif ($arg eq '--fixed-strings') { $literal = 1 }
            elsif ($arg eq '--invert-match') { $invert = 1 }
            elsif ($arg eq '--ignore-case') { $ignore_case = 1 }
            elsif ($arg eq '--word-regexp') { $word = 1 }
            elsif ($arg eq '--line-regexp') { $line = 1 }
            elsif (($kind eq 'rg' && ($arg eq '--no-heading' || $arg eq '--no-line-number')) || $arg eq '--no-filename' ||
                   $arg eq '--color=never') { }
            else { stage_error("unsupported $kind option $arg") }
        }
        elsif ($arg =~ /^-./) {
            my $bundle = substr $arg, 1;
            while (length $bundle) {
                my $flag = substr $bundle, 0, 1, '';
                if    ($flag eq 'P') { $pcre = 1 }
                elsif ($flag eq 'F') { $literal = 1 }
                elsif ($flag eq 'v') { $invert = 1 }
                elsif ($flag eq 'i') { $ignore_case = 1 }
                elsif ($flag eq 'w') { $word = 1 }
                elsif ($flag eq 'x') { $line = 1 }
                elsif (($kind eq 'rg' && ($flag eq 'N' || $flag eq 'I')) || ($flag eq 'h' && $kind eq 'grep')) { }
                elsif ($flag eq 'e') {
                    push @patterns, length $bundle ? $bundle : shift @args // stage_error("$kind -e needs a pattern");
                    $bundle = '';
                }
                else { stage_error("unsupported $kind option -$flag") }
            }
        }
        else { push @operands, $arg }
    }
    push @patterns, shift @operands if !@patterns && @operands;
    @patterns or stage_error("$kind needs a pattern");
    $s->{operands} = \@operands;
    $pcre || $literal or stage_error("$kind regex filtering requires -P (or -F for literal matching)");
    stage_error('grep -P and -F are conflicting matchers') if $kind eq 'grep' && $pcre && $literal;
    stage_error('grep -P supports one pattern') if $kind eq 'grep' && $pcre && @patterns > 1;
    for my $pattern (@patterns) {
        utf8::decode($pattern) or stage_error("$kind pattern must be valid UTF-8");
        $pattern !~ /[\r\n]/ or stage_error("$kind multiline patterns are not supported");
        if ($kind eq 'grep' && !$literal) {
            # Preserve escaped backslashes; reject the uncommon complement inside a class.
            my $in_class = 0;
            $pattern =~ s{(\\Q.*?(?:\\E|\z)|\[:[a-z]+:\]|\\.|\[|\])}{
                my $token = $1;
                if ($token eq '[') { $in_class = 1 }
                if ($token eq ']') { $in_class = 0 }
                stage_error('grep \\D inside a class is not supported') if $in_class && $token eq '\\D';
                $token eq '\\d' ? ($in_class ? '0-9' : '[0-9]') : $token eq '\\D' ? '[^0-9]' : $token;
            }gex;
        }
        $pattern = quotemeta($pattern) if $literal;
    }
    # rg combines patterns in noncapturing branches: capture numbering spans all patterns.
    my $pattern = @patterns == 1 ? $patterns[0] : join '|', map { "(?:$_)" } @patterns;
    $pattern = "(?<!\\w)(?:$pattern)(?!\\w)" if $word;
    $pattern = "\\A(?:$pattern)\\z" if $line;
    # Interpolated regex compilation does not evaluate Perl source or regex code assertions.
    my $regex = eval {
        local $SIG{__WARN__} = sub { die $_[0] };
        $ignore_case ? qr/$pattern/i : qr/$pattern/;
    };
    stage_error("$kind pattern is not supported by Perl: $@") unless defined $regex;
    @{$s}{qw(pattern ignore_case invert)} = ($pattern, $ignore_case, $invert);
    $s->{capabilities} = { record_filter => 1, input_records => "lf", output_records => "lf" };
    return $s;
}

# GNU sed subset: requires -E; accepts -n, -e; s, p, d; optional single numeric or /regex/ address and !.
# Regexes use ERE spelling, with shared Perl/POSIX matching semantics as an input precondition.
# Alternation, empty regex reuse, multiline/hold-space, branching, file I/O and execution are rejected.
sub sed_regex {
    my ($source, $ignore_case) = @_;
    length $source or stage_error('sed empty regex reuse is not supported');
    my $pattern = '';
    my $captures = 0;
    while (length $source) {
        if ($source =~ s/^(\[\^?\]?(?:(?:\[:[a-z]+:\])|[^\]\\])*\])//) {
            my $class = $1;
            $class !~ /\[\.|\[=/ or stage_error('sed collating elements are not supported');
            $pattern .= $class;
        }
        elsif ($source =~ s/^\\x([0-9a-fA-F]{2})//) { $pattern .= quotemeta(chr hex $1) }
        elsif ($source =~ s/^\\(.)//s) {
            my $char = $1;
            if ($char =~ /[1-9nrtfabBwWsS]/) { $pattern .= "\\$char" }
            elsif ($char eq '<') { $pattern .= '(?<!\\w)(?=\\w)' }
            elsif ($char eq '>') { $pattern .= '(?<=\\w)(?!\\w)' }
            elsif ($char eq '`' || $char eq "'") { $pattern .= $char eq '`' ? '\\A' : '\\z' }
            elsif ($char =~ /[^a-zA-Z0-9]/) { $pattern .= quotemeta($char) }
            else { stage_error("unsupported sed regex escape \\$char") }
        }
        else {
            my $char = substr $source, 0, 1, '';
            $char ne '[' && $char ne '\\' or stage_error('unsupported sed character class or trailing escape');
            $char ne '|' or stage_error('sed regex alternation is not supported');
            ++$captures if $char eq '(';
            $pattern .= $char eq '^' ? '\\A' : $char eq '$' ? '\\z' : $char;
        }
    }
    # Reject Perl-only lazy and possessive quantifiers.
    $pattern !~ /(?:[*+?]|\})[?+]/ or stage_error('sed Perl-only regex constructs are not supported');
    my $regex = eval { local $SIG{__WARN__} = sub { die $_[0] }; $ignore_case ? qr/$pattern/is : qr/$pattern/s };
    defined $regex or stage_error("sed pattern is not supported by Perl: $@");
    return ($pattern, $ignore_case ? 'is' : 's', $captures);
}

sub sed_delimited {
    my ($source, $delimiter, $is_regex) = @_;
    my $value = '';
    while (length $$source) {
        # A delimiter inside a bracket expression belongs to that expression (e.g. s/[/]/X/).
        if ($is_regex && $delimiter ne '[' &&
            $$source =~ s/^(\[\^?\]?(?:(?:\[:[a-z]+:\])|[^\]\\])*\])//) {
            $value .= $1;
            next;
        }
        my $char = substr $$source, 0, 1, '';
        $char ne "\n" or stage_error('unescaped newline in sed expression');
        return $value if $char eq $delimiter;
        if ($char eq '\\') {
            length $$source or stage_error('unterminated sed escape');
            my $next = substr $$source, 0, 1, '';
            $value .= $next eq $delimiter ? sprintf('\\x%02x', ord $next) : "\\$next";
        }
        else { $value .= $char }
    }
    stage_error('unterminated sed expression');
}

sub sed_replacement {
    my $source = shift;
    my (@parts, $literal);
    $literal = '';
    while (length $source) {
        my $char = substr $source, 0, 1, '';
        my $capture;
        if ($char eq '&') { $capture = 0 }
        elsif ($char eq '\\') {
            length $source or stage_error('unterminated sed replacement escape');
            $char = substr $source, 0, 1, '';
            if ($char =~ /[1-9]/) { $capture = 0 + $char }
            elsif ($char eq 'x' && $source =~ s/^([0-9a-fA-F]{2})//) { $literal .= chr hex $1; next }
            elsif ($char =~ /[nrtfa]/) {
                my %escapes = (n => "\n", r => "\r", t => "\t", f => "\f", a => "\a");
                $literal .= $escapes{$char}; next;
            }
            elsif ($char eq '\\' || $char eq '&') { $literal .= $char; next }
            else { stage_error("unsupported sed replacement escape \\$char") }
        }
        if (defined $capture) {
            push @parts, dq($literal) if length $literal;
            $literal = '';
            push @parts, $capture ? '(defined($' . $capture . ') ? $' . $capture . ' : "")' : '$&';
        }
        else { $literal .= $char }
    }
    push @parts, dq($literal) if length $literal;
    return @parts ? join(' . ', @parts) : '""';
}

sub parse_sed_stage {
    my @args = @_;
    my $s = new_command_stage('sed');
    my (@scripts, $extended, $quiet);
    while (@args) {
        my $arg = shift @args;
        if ($arg eq '--') { last }
        if ($arg eq '--quiet' || $arg eq '--silent') { $quiet = 1 }
        elsif ($arg eq '--expression' || $arg =~ /^--expression=/) {
            push @scripts, $arg =~ /^--expression=(.*)$/s ? $1 : shift @args // stage_error('sed -e needs a script');
        }
        elsif ($arg =~ /^-./) {
            my $bundle = substr $arg, 1;
            while (length $bundle) {
                my $flag = substr $bundle, 0, 1, '';
                if ($flag eq 'n') { $quiet = 1 }
                elsif ($flag eq 'E') { $extended = 1 }
                elsif ($flag eq 'e') {
                    push @scripts, length $bundle ? $bundle : shift @args // stage_error('sed -e needs a script');
                    $bundle = '';
                }
                else { stage_error("unsupported sed option -$flag") }
            }
        }
        else { unshift @args, $arg; last }
    }
    $extended or stage_error('sed requires -E; BRE is not supported');
    push @scripts, shift @args // stage_error('sed needs a script') unless @scripts;
    $s->{operands} = \@args;
    my $script = join "\n", @scripts;
    utf8::decode($script) or stage_error('sed script must be valid UTF-8');
    my @commands;
    while (length $script) {
        $script =~ s/^[;\s]+//;
        last unless length $script;
        my %command;
        if ($script =~ s/^([1-9][0-9]{0,8})//) { $command{line} = 0 + $1 }
        elsif ($script =~ s{^/}{}) { $command{address} = [sed_regex(sed_delimited(\$script, '/', 1), 0)] }
        $script =~ s/^\h*//;
        $command{invert} = 1 if $script =~ s/^!\h*//;
        my $op = substr $script, 0, 1, '';
        $command{op} = $op;
        if ($op eq 's') {
            my $delimiter = substr $script, 0, 1, '';
            $delimiter =~ /^[^\w\\\s]$/ or stage_error('unsupported sed substitution delimiter');
            my $pattern = sed_delimited(\$script, $delimiter, 1);
            my $replacement = sed_delimited(\$script, $delimiter);
            $script =~ s/^([gpIi0-9]*)//;
            my $flags = $1;
            (scalar(() = $flags =~ /g/g) <= 1 && scalar(() = $flags =~ /p/g) <= 1)
                or stage_error('duplicate sed substitution flag');
            my @numbers = $flags =~ /([0-9]+)/g;
            @numbers <= 1 && (!@numbers || $numbers[0] =~ /^[1-9][0-9]{0,8}$/)
                or stage_error('unsupported sed occurrence flag');
            $command{nth} = @numbers ? 0 + $numbers[0] : 1;
            $command{global} = $flags =~ /g/;
            $command{print} = $flags =~ /p/;
            $command{regex} = [sed_regex($pattern, $flags =~ /[Ii]/)];
            my $translated = $command{regex}[0];
            if (($command{global} || $command{nth} > 1) && '' =~ /$translated/ &&
                $translated !~ /^(?:\\A|\\z|\\A\\z)$/) {
                stage_error('sed repeated empty matches are supported only for line anchors');
            }
            my $captures = $command{regex}[2];
            while ($replacement =~ /\\([1-9])|\\./g) {
                !defined $1 || $1 <= $captures or stage_error('sed replacement refers to a missing capture');
            }
            $command{replacement} = sed_replacement($replacement);
        }
        elsif ($op ne 'p' && $op ne 'd') { stage_error("unsupported sed command $op (use s, p or d)") }
        $script =~ s/^\h*//;
        !length($script) || $script =~ /^[;\n]/ or stage_error('unsupported sed syntax or substitution flags');
        push @commands, \%command;
    }
    @{$s}{qw(commands quiet)} = (\@commands, $quiet);
    return $s;
}

sub emit_sed_stage {
    my ($s, $context) = @_;
    my @setup = ('my $sed_pending_newline = 0;', 'my $sed_line = 0;');
    my @record = ('++$sed_line;', 'my $sed_terminated = s/\n\z//;', 'utf8::decode($_);');
    # GNU sed inserts a separator before the next print when the preceding output lacked its final newline.
    my $print = 'do { my $bytes = $_; utf8::encode($bytes); ' . $context->{print} .
        ' join("", ($sed_pending_newline ? "\n" : ""), $bytes, ($sed_terminated ? "\n" : "")); $sed_pending_newline = !$sed_terminated; };';
    my $index = 0;
    for my $command (@{$s->{commands}}) {
        ++$index;
        my $condition = defined $command->{line} ? '$sed_line == ' . $command->{line} : undef;
        if ($command->{address}) {
            my ($pattern, $flags) = @{$command->{address}};
            push @setup, 'my $sed_address' . $index . ' = ' . dq($pattern) . ';';
            $condition = ' /$sed_address' . $index . '/' . $flags;
        }
        $condition = '!(' . ($condition // '1') . ')' if $command->{invert};
        push @record, "if ($condition) {" if defined $condition;
        if ($command->{op} eq 's') {
            my ($pattern, $flags) = @{$command->{regex}};
            my $name = '$sed_regex' . $index;
            push @setup, "my $name = " . dq($pattern) . ';';
            my $replacement = '$sed_replacement' . $index;
            push @setup, "my $replacement = sub { $command->{replacement} };";
            push @record, 'do { my $occurrence = 0; my $changed = 0;';
            my $test = '++$occurrence ' . ($command->{global} ? '>=' : '==') . ' ' . $command->{nth};
            push @record, 's/' . $name . '/(' . $test . ') ? do { $changed = 1; ' .
                $replacement . '->() } : $&/ge' . $flags . ';';
            push @record, "if (\$changed) { $print }" if $command->{print};
            push @record, '};';
        }
        elsif ($command->{op} eq 'p') { push @record, $print }
        else { push @record, 'next;' }
        push @record, '}' if defined $condition;
    }
    push @record, $print unless $s->{quiet};
    return controlled_plan(setup => \@setup, record => \@record);
}

sub parse_perl_command {
    my $s = perl_stage(@_);
    $s->{capabilities} = {
        accepts_filters => $s->{loop} eq 'n' && defined $s->{rs} && $s->{rs} eq "\n",
        input_records => 'lf',
    };
    return $s;
}

sub prepare_perl_stage {
    my $s = shift;
    $s->{body} !~ /[\$\@%]_perlify_\w+/ or stage_error('variable names beginning _perlify_ are reserved in pipelines');
    defined $s->{inplace} and stage_error('in-place editing is not supported in pipelines');
    @{$s->{use}} || @{$s->{lib}} and stage_error('module and library switches are not yet supported in pipelines');
    my $doc = PPI::Document->new(\$s->{body}) or stage_error('could not parse Perl pipeline stage');
    # These restrictions apply only to composed stages. Ordinary variables live in a separate package per stage.
    for my $token ($doc->tokens) {
        my $text = $token->content;
        if ($token->isa('PPI::Token::Word')) {
            stage_error("$text is not supported in a Perl pipeline stage") if $text =~ /^(?:
                exit|die|eval|require|use|no|package|sub|format|goto|return|redo|open|close|read|sysread|readline|
                syswrite|sysopen|write|select|binmode|eof|seek|tell|fileno|system|exec|fork|wait|waitpid|kill|
                unlink|rename|truncate|chdir|chroot|do|CORE|STDIN|STDOUT|STDERR|ARGV|DATA|__DATA__|__END__
            )$/x || $text =~ /::/;
        }
        stage_error('explicit input reads are not supported in Perl pipeline stages')
            if $token->isa('PPI::Token::QuoteLike::Readline');
        stage_error('backticks are not supported in Perl pipeline stages')
            if $token->isa('PPI::Token::QuoteLike::Backtick') || $token->isa('PPI::Token::QuoteLike::Command');
        if ($token->isa('PPI::Token::Symbol')) {
            stage_error("$text is not supported in a Perl pipeline stage")
                if $text =~ /::/ || $text =~ /^(?:\*[\w{]|[\$\@%](?:ARGV|ENV|SIG|INC|STDIN|STDOUT|STDERR)\b)/ ||
                   ($text =~ /^\$\W/ && $text !~ /^\$(?:_|\.|[1-9]|&|'|`)$/);
            if ($text eq '$.') {
                my $next = $token->snext_sibling;
                my $prev = $token->sprevious_sibling;
                stage_error('$. may be read but must not be modified in pipelines')
                    if ($next && $next->content =~ /^(?:=(?!=|~)|[+*\/%&|^-]?=|\+\+|--)$/) ||
                       ($prev && $prev->content =~ /^(?:\+\+|--|local|undef)$/);
            }
        }
        # Dynamic symbols can bypass stage isolation, including through interpolated strings.
        if (!$token->isa('PPI::Token::Comment') && !$token->isa('PPI::Token::Quote::Single') &&
            !$token->isa('PPI::Token::Quote::Literal')) {
            stage_error('dynamic symbols and explicit process globals are not supported in pipelines')
                if $text =~ /(?:[\$\@%]\{["'\$]|[\$\@%](?:main::|ARGV\b|ENV\b|SIG\b)|\$(?:\{|\/|\\)\s*=)/;
        }
    }
    my (@begin, @end);
    my $scheduled = $doc->find('PPI::Statement::Scheduled') || [];
    for my $statement (@$scheduled) {
        $statement->parent == $doc or stage_error('BEGIN/END must be at the top level of a pipeline stage');
        my $kind = $statement->schild(0)->content;
        $kind eq 'BEGIN' || $kind eq 'END' or stage_error("$kind is not supported in pipelines");
        my $block = $statement->schild(1);
        $block && $block->isa('PPI::Structure::Block') or stage_error("invalid $kind block");
        push @{ $kind eq 'BEGIN' ? \@begin : \@end }, "# $kind (stage lifecycle)\ndo " . $block->content . ';';
        $statement->delete;
    }
    $s->{body} = $doc->serialize;
    $s->{begin} = \@begin;
    $s->{end} = [reverse @end];
}

sub split_expression {
    my $s = shift;
    my $fs = $s->{fs};
    return "' '" unless defined $fs && length $fs;
    return '/$PRS::FS/' if defined $s->{p_rs};
    return "/$1/" if $fs =~ m{^/(.*)/$}s;
    return dq($1) if $fs =~ /^"(.*)"$/s;
    return sq($1) if $fs =~ /^'(.*)'$/s;
    return sq($fs);
}

sub terminated_body {
    my $body = shift;
    return $body . "\n;" if $body =~ /\n/;
    $body =~ s/\s+\z//;
    return $body if $body =~ /[;}]\z/;
    return $body . ($body =~ /#/ ? "\n;" : ';');
}

sub controlled_plan {
    return { namespace => 0, local_topic => 0, local_line_number => 0,
        explicit_output => 1, preserves_io_defaults => 1, @_ };
}

sub emit_cat_stage { return controlled_plan(record => [$_[1]{print} . ' $_;']) }
sub emit_cat_filter { return controlled_plan() }

sub emit_head_filter {
    my ($s, $context) = @_;
    if ($s->{sign} eq '-') {
        my $queue = '@_perlify_last_records' . $context->{suffix};
        return controlled_plan(
            setup => ["my $queue;"],
            record => ["push $queue, \$_;", "next unless $queue > $s->{count};", "\$_ = shift $queue;"],
        );
    }
    my $remaining = '$_perlify_remaining' . $context->{suffix};
    return controlled_plan(
        setup => ["my $remaining = $s->{count};"],
        record => ["last if $remaining-- <= 0;"],
    );
}

sub emit_tail_filter {
    my ($s, $context) = @_;
    # Only tail +N emits records during input; tail N needs its final queue emitted after EOF.
    my $skip = '$_perlify_skip' . $context->{suffix};
    my $count = $s->{count} ? $s->{count} - 1 : 0;
    return controlled_plan(setup => ["my $skip = $count;"], record => ["next if $skip-- > 0;"]);
}

sub emit_head_stage {
    my ($s, $context) = @_;
    return emit_record_queue($s, 0, $context) if $s->{sign} eq '-';
    return controlled_plan(
        state => ['my $remaining = ' . $s->{count} . ';'],
        condition => '$remaining > 0 && defined($_ = ' . $context->{read_record} . ')',
        record => ["$context->{print} \$_;", '--$remaining;'],
    );
}

sub emit_tail_stage {
    my ($s, $context) = @_;
    return emit_record_queue($s, 1, $context) unless $s->{sign} eq '+';
    return controlled_plan(
        state => ['my $remaining = ' . $s->{count} . ';'],
        record => ['next if --$remaining > 0;', "$context->{print} \$_;"],
    );
}

# Retain the last N records, either printing records as they leave the queue or printing the queue at EOF.
sub emit_record_queue {
    my ($s, $keep_tail, $context) = @_;
    return controlled_plan(
        state => ['my $remaining = ' . $s->{count} . ';', 'my @last_records;'],
        record => ['push @last_records, $_;', ($keep_tail ? '' : "$context->{print} ") .
            'shift @last_records if @last_records > $remaining;'],
        finish => $keep_tail ? ["$context->{print} \@last_records;"] : [],
    );
}

# Prefer a literal regex. Use a quoted pattern for interpolation-sensitive source, Unicode, extended-mode comments,
# or exhausted delimiters. Compilation in parse_rg_stage has already rejected regex code assertions.
sub rg_match {
    my ($s, $context) = @_;
    my $pattern = $s->{pattern};
    my $flags = $s->{ignore_case} ? 'i' : '';
    my $unescaped = $pattern;
    $unescaped =~ s/\\.//gs;
    my $needs_variable = $unescaped =~ /\@|\$(?!\z)/ || $pattern =~ /[^\x00-\x7f]|\(\?(?:#|[a-z-]*x)/;
    # ASCII literals, anchors and grouping do not need character decoding. Dots, classes, escapes, Unicode and
    # embedded regex flags are conservatively matched as characters, then returned to bytes for the next stage.
    my $unicode = $s->{ignore_case} || $pattern =~ /[^\x00-\x7f]|[.\\\[]|\(\?/;
    my (@setup, $match);
    my ($delimiter) = grep { index($pattern, $_) < 0 } ('/', '!', '~', '#', '%');
    if (!$needs_variable && defined $delimiter) {
        $match = ($delimiter eq '/' ? '' : 'm') . $delimiter . $pattern . $delimiter . $flags;
    }
    else {
        my $name = '$_perlify_pattern' . $context->{suffix};
        push @setup, "my $name = " . dq($pattern) . ';';
        $match = "/$name/$flags";
    }
    return (\@setup, $match, $unicode);
}

sub emit_rg_filter {
    my ($s, $context) = @_;
    my ($setup, $match, $unicode) = rg_match($s, $context);
    my @record = ('chomp;');
    push @record, 'utf8::decode($_);' if $unicode;
    # Only patterns that might capture need a scope to keep $1, etc. out of the downstream Perl body.
    my $test = index($s->{pattern}, '(') >= 0 ? "do { $match }" : $match;
    push @record, 'next ' . ($s->{invert} ? 'if' : 'unless') . " $test;";
    push @record, 'utf8::encode($_);' if $unicode;
    push @record, '$_ .= "\n";';
    return controlled_plan(setup => $setup, record => \@record);
}

sub emit_rg_stage {
    my ($s, $context) = @_;
    my ($setup, $match, $unicode) = rg_match($s, $context);
    my @record = ('chomp;');
    push @record, 'utf8::decode($_);' if $unicode;
    my $print = ($context->{last} ? '$matched += ' : '') . $context->{print} . ' "$_\n"';
    my $condition = $s->{invert} ? 'unless' : 'if';
    if ($unicode) {
        push @record, "$condition ($match) {", 'utf8::encode($_);', "$print;", '}';
    }
    else {
        push @record, "$print $condition $match;";
    }
    return controlled_plan(
        setup => $setup, record => \@record,
        state => $context->{last} ? ['my $matched = 0;'] : [],
        exit_status => $context->{last} ? '!$matched' : undef,
    );
}

sub emit_perl_stage {
    my ($s, $context) = @_;
    my (@setup, @state, @record, @finish, @end);
    if ($s->{feature}) {
        sprintf('%vd', $^V) =~ /^(\d+\.\d+)/;
        push @setup, "use feature ':$1';";
    }
    push @setup, $s->{prelude} if defined $s->{prelude};
    push @setup, '$PRS::FS = ' . sq($s->{fs}) . ';' if defined $s->{p_rs} && $s->{auto_a} && length $s->{fs};
    if ($s->{loop}) {
        push @record, '{ my $original_record = $_; chomp; $\ = substr $original_record, length; }' if $s->{p_chomp};
        push @record, 'chomp;' if $s->{auto_l};
    }
    my $end_source = join '\n', @{$s->{end} || []};
    my $source = $s->{body} . $end_source;
    if ($context->{filtered} && $source =~ /\$\.|\$\{\.\}/) {
        my $counter = $source =~ /\brecord_number\b/ ? '$_perlify_record_number' : '$record_number';
        push @state, "my $counter = 0;";
        push @record, "local \$. = ++$counter;";
        push @finish, "\$. = $counter;" if $end_source =~ /\$\.|\$\{\.\}/;
    }
    if ($s->{loop}) {
        push @record, 'our @F = split ' . split_expression($s) . ';' if $s->{auto_a};
    }
    push @record, terminated_body($s->{body});
    push @end, '$\ = "\n";' if $s->{p_chomp};
    push @end, @{$s->{end} || []};
    return {
        # Ordinary symbols may occur inside strings and regexes too. Conservatively keep a namespace
        # whenever source mentions a named symbol, even when it might be lexical or literal text.
        namespace => !!(join('', @setup, @{$s->{begin} || []}, $source, @record) =~
            /(?:\$\s*(?:\{\s*)?(?!_\b)[A-Za-z_]|[\@%]\s*(?:\{\s*)?[A-Za-z_]|[^\x00-\x7f])/),
        # BEGIN may read the topic implicitly (print, length, etc.) before the loop initializes it.
        local_topic => !$s->{loop} || !!@{$s->{begin} || []},
        local_line_number => !!(join('', @{$s->{begin} || []}, $s->{loop} ? '' : $source) =~ /\$(?:\.|\{\.\})/),
        changes_ors => !!$s->{p_chomp},
        reads_input => !!$s->{loop},
        preserves_io_defaults => 1,
        loop => !!$s->{loop}, setup => \@setup, begin => $s->{begin}, state => \@state, record => \@record,
        continue => $s->{loop} eq 'p' ? ['print or die "-p destination: $!\n";'] : [],
        finish => \@finish, end => \@end,
    };
}

1;

