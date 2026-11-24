# Restricted GNU sed frontend, loaded by perlify-commands.pl.
use strict;
use warnings;

# GNU sed subset: requires `-E`; accepts `-n`, `-e`; s, p, d; optional single numeric or /regex/
# address and !. Regexes use ERE spelling, with shared Perl/POSIX matching semantics as an input
# precondition. Alternation, empty regex reuse, multiline/hold-space, branching, file I/O and
# execution are rejected.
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
            $char ne '[' && $char ne '\\'
                or stage_error('unsupported sed character class or trailing escape');
            $char ne '|' or stage_error('sed regex alternation is not supported');
            ++$captures if $char eq '(';
            $pattern .= $char eq '^' ? '\\A' : $char eq '$' ? '\\z' : $char;
        }
    }
    # Reject Perl-only lazy and possessive quantifiers.
    $pattern !~ /(?:[*+?]|\})[?+]/
        or stage_error('sed Perl-only regex constructs are not supported');
    my $regex = eval { local $SIG{__WARN__} = sub { die $_[0] };
        $ignore_case ? qr/$pattern/is : qr/$pattern/s };
    defined $regex or stage_error("sed pattern is not supported by Perl: $@");
    return ($pattern, $ignore_case ? 'is' : 's', $captures);
}

sub sed_delimited {
    my ($source, $delimiter, $is_regex) = @_;
    my $value = '';
    while (length $$source) {
        # A delimiter inside a bracket expression belongs to that expression (e.g. `s/[/]/X/`).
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
            elsif ($char eq 'x' && $source =~ s/^([0-9a-fA-F]{2})//)
                { $literal .= chr hex $1; next }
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
            push @scripts, $arg =~ /^--expression=(.*)$/s ? $1
                : shift @args // stage_error('sed -e needs a script');
        }
        elsif ($arg =~ /^-./) {
            my $bundle = substr $arg, 1;
            while (length $bundle) {
                my $flag = substr $bundle, 0, 1, '';
                if ($flag eq 'n') { $quiet = 1 }
                elsif ($flag eq 'E') { $extended = 1 }
                elsif ($flag eq 'e') {
                    push @scripts, length $bundle ? $bundle
                        : shift @args // stage_error('sed -e needs a script');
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
        elsif ($script =~ s{^/}{})
            { $command{address} = [sed_regex(sed_delimited(\$script, '/', 1), 0)] }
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
                !defined $1 || $1 <= $captures
                    or stage_error('sed replacement refers to a missing capture');
            }
            $command{replacement} = sed_replacement($replacement);
        }
        elsif ($op ne 'p' && $op ne 'd')
            { stage_error("unsupported sed command $op (use s, p or d)") }
        $script =~ s/^\h*//;
        !length($script) || $script =~ /^[;\n]/
            or stage_error('unsupported sed syntax or substitution flags');
        push @commands, \%command;
    }
    @{$s}{qw(commands quiet)} = (\@commands, $quiet);
    return $s;
}

sub emit_sed_stage {
    my ($s, $context) = @_;
    my @setup = ('my $sed_pending_newline = 0;', 'my $sed_line = 0;');
    my @record = ('++$sed_line;', 'my $sed_terminated = s/\n\z//;', 'utf8::decode($_);');
    # GNU sed inserts a separator before the next print when the preceding output lacked its final
    # newline.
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
            my $test = '++$occurrence '
                . ($command->{global} ? '>=' : '==') . ' ' . $command->{nth};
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

1;
