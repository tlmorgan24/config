# Structured pipeline stages and composition, loaded by perlify-gen. Generated scripts do not need this file.
use strict;
use warnings;

sub stage_error { die "perlify: $_[0]\n" }

sub command_stage {
    my ($kind, @args) = @_;
    my $s = { kind => $kind, operands => [], rs => "\n", ors => undef };
    if ($kind eq 'cat') {
        shift @args if @args && $args[0] eq '--';
        stage_error('cat switches are not supported') if grep { /^-./ } @args;
        $s->{operands} = \@args;
        return $s;
    }
    if ($kind eq 'head' || $kind eq 'tail') {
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
        return $s;
    }
    stage_error("unknown command $kind") unless $kind eq 'rg';
    my ($_perlify_pattern, $pcre, $literal, $invert, $ignore_case, $word, $_perlify_line) = (undef, 0, 0, 0, 0, 0, 0);
    while (@args) {
        my $arg = shift @args;
        if ($arg eq '--') {
            $_perlify_pattern = shift @args unless defined $_perlify_pattern;
            push @{$s->{operands}}, @args;
            last;
        }
        if ($arg eq '-e' || $arg eq '--regexp' || $arg =~ /^--regexp=/) {
            stage_error('rg supports one pattern') if defined $_perlify_pattern;
            $_perlify_pattern = $arg =~ /^--regexp=(.*)$/s ? $1 : shift @args // stage_error('rg -e needs a pattern');
        }
        elsif ($arg =~ /^--/) {
            if    ($arg eq '--pcre2')       { $pcre = 1 }
            elsif ($arg eq '--fixed-strings') { $literal = 1 }
            elsif ($arg eq '--invert-match') { $invert = 1 }
            elsif ($arg eq '--ignore-case') { $ignore_case = 1 }
            elsif ($arg eq '--case-sensitive') { $ignore_case = 0 }
            elsif ($arg eq '--word-regexp') { $word = 1 }
            elsif ($arg eq '--line-regexp') { $_perlify_line = 1 }
            elsif ($arg eq '--no-heading' || $arg eq '--no-filename' || $arg eq '--no-line-number' ||
                   $arg eq '--color=never') { }
            else { stage_error("unsupported rg option $arg") }
        }
        elsif ($arg =~ /^-./) {
            my $bundle = substr $arg, 1;
            while (length $bundle) {
                my $flag = substr $bundle, 0, 1, '';
                if    ($flag eq 'P') { $pcre = 1 }
                elsif ($flag eq 'F') { $literal = 1 }
                elsif ($flag eq 'v') { $invert = 1 }
                elsif ($flag eq 'i') { $ignore_case = 1 }
                elsif ($flag eq 's') { $ignore_case = 0 }
                elsif ($flag eq 'w') { $word = 1 }
                elsif ($flag eq 'x') { $_perlify_line = 1 }
                elsif ($flag eq 'N') { }
                elsif ($flag eq 'e') {
                    stage_error('rg supports one pattern') if defined $_perlify_pattern;
                    $_perlify_pattern = length $bundle ? $bundle : shift @args // stage_error('rg -e needs a pattern');
                    $bundle = '';
                }
                else { stage_error("unsupported rg option -$flag") }
            }
        }
        elsif (!defined $_perlify_pattern) { $_perlify_pattern = $arg }
        else { push @{$s->{operands}}, $arg }
    }
    defined $_perlify_pattern or stage_error('rg needs a pattern');
    $pcre || $literal or stage_error('rg regex filtering requires -P (or -F for literal matching)');
    utf8::decode($_perlify_pattern) or stage_error('rg pattern must be valid UTF-8');
    $_perlify_pattern !~ /[\r\n]/ or stage_error('rg multiline patterns are not supported');
    $_perlify_pattern = quotemeta($_perlify_pattern) if $literal;
    $_perlify_pattern = "(?<!\\w)(?:$_perlify_pattern)(?!\\w)" if $word;
    $_perlify_pattern = "\\A(?:$_perlify_pattern)\\z" if $_perlify_line;
    # Interpolated regex compilation does not evaluate Perl source or regex code assertions.
    my $_perlify_regex = eval {
        local $SIG{__WARN__} = sub { die $_[0] };
        $ignore_case ? qr/$_perlify_pattern/i : qr/$_perlify_pattern/;
    };
    stage_error("rg pattern is not supported by Perl: $@") unless defined $_perlify_regex;
    @{$s}{qw(pattern ignore_case invert)} = ($_perlify_pattern, $ignore_case, $invert);
    return $s;
}

sub parse_stage {
    my @args = @_;
    if (@args && $args[0] eq '--command') {
        shift @args;
        my $kind = shift @args // stage_error('missing command kind');
        shift(@args) eq '--' or stage_error('missing command argument separator');
        return command_stage($kind, @args);
    }
    return perl_stage(@args);
}

sub prepare_perl_stage {
    my $s = shift;
    $s->{body} !~ /[\$\@%]_perlify_\w+/ or stage_error('variable names beginning _perlify_ are reserved in pipelines');
    defined $s->{inplace} and stage_error('in-place editing is not supported in pipelines');
    @{$s->{use}} || @{$s->{lib}} and stage_error('module and library switches are not yet supported in pipelines');
    my $doc = PPI::Document->new(\$s->{body}) or stage_error('could not parse Perl pipeline stage');
    # These restrictions apply only to composed stages. Ordinary variables live in a separate package per stage.
    for my $token ($doc->tokens) {
        my $_perlify_text = $token->content;
        if ($token->isa('PPI::Token::Word')) {
            stage_error("$_perlify_text is not supported in a Perl pipeline stage") if $_perlify_text =~ /^(?:
                exit|die|eval|require|use|no|package|sub|format|goto|return|redo|open|close|read|sysread|readline|
                syswrite|sysopen|write|select|binmode|eof|seek|tell|fileno|system|exec|fork|wait|waitpid|kill|
                unlink|rename|truncate|chdir|chroot|do|CORE|STDIN|STDOUT|STDERR|ARGV|DATA|__DATA__|__END__
            )$/x || $_perlify_text =~ /::/;
        }
        stage_error('explicit input reads are not supported in Perl pipeline stages')
            if $token->isa('PPI::Token::QuoteLike::Readline');
        stage_error('backticks are not supported in Perl pipeline stages')
            if $token->isa('PPI::Token::QuoteLike::Backtick') || $token->isa('PPI::Token::QuoteLike::Command');
        if ($token->isa('PPI::Token::Symbol')) {
            stage_error("$_perlify_text is not supported in a Perl pipeline stage")
                if $_perlify_text =~ /::/ || $_perlify_text =~ /^(?:\*[\w{]|[\$\@%](?:ARGV|ENV|SIG|INC|STDIN|STDOUT|STDERR)\b)/ ||
                   ($_perlify_text =~ /^\$\W/ && $_perlify_text !~ /^\$(?:_|\.|[1-9]|&|'|`)$/);
            if ($_perlify_text eq '$.') {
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
                if $_perlify_text =~ /(?:[\$\@%]\{["'\$]|[\$\@%](?:main::|ARGV\b|ENV\b|SIG\b)|\$(?:\{|\/|\\)\s*=)/;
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

sub rg_setup {
    my ($s, $suffix) = @_;
    my $flags = $s->{ignore_case} ? 'i' : '';
    return ('my $_perlify_pattern' . $suffix . ' = ' . dq($s->{pattern}) . ';',
            'my $_perlify_regex' . $suffix . ' = qr/$_perlify_pattern' . $suffix . '/' . $flags . ';');
}

sub rg_test {
    my ($s, $suffix) = @_;
    return '$_perlify_text ' . ($s->{invert} ? '!~' : '=~') . ' $_perlify_regex' . $suffix;
}

sub perl_loop_body {
    my $s = shift;
    my @out;
    push @out, '{ my $original_record = $_; chomp; $\ = substr $original_record, length; }' if $s->{p_chomp};
    push @out, 'chomp;' if $s->{auto_l};
    push @out, 'our @F = split ' . split_expression($s) . ';' if $s->{auto_a};
    push @out, terminated_body($s->{body});
    return @out;
}

sub terminated_body {
    my $body = shift;
    return $body . "\n;" if $body =~ /\n/;
    $body =~ s/\s+\z//;
    return $body if $body =~ /[;}]\z/;
    return $body . ($body =~ /#/ ? "\n;" : ';');
}

sub render_group {
    my ($group, $number, $direct) = @_;
    my $s = $group->[-1];
    my @filters = @$group > 1 ? @$group[0..$#$group-1] : ();
    my $kind = $s->{kind};
    my @out = $direct ? () : ('{', 'my $_perlify_output_bytes = "";', "package Perlify::Stage$number;");
    push @out, 'local $_;', 'local $. = 0;', 'local $,;', rs_stmt('local $/', $s->{rs}), rs_stmt('local $\\', $s->{ors}),
        'local $^W = ' . ($s->{warn} ? 1 : 0) . ';';
    push @out, $direct ? 'my $_perlify_input = $_perlify_source;' :
        'open my $_perlify_input, "<", \$_perlify_stream or die "Cannot open pipeline input: $!\n";';
    push @out,
        'open my $_perlify_output, ">", \$_perlify_output_bytes or die "Cannot open pipeline output: $!\n";',
        'my $_perlify_previous_output = select $_perlify_output;' unless $direct;
    push @out, '$_perlify_stage_status = 0;';
    if ($s->{feature}) {
        sprintf('%vd', $^V) =~ /^(\d+\.\d+)/;
        push @out, "use feature ':$1';";
    }
    push @out, $s->{prelude} if defined $s->{prelude};
    push @out, '$PRS::FS = ' . sq($s->{fs}) . ';' if defined $s->{p_rs} && $s->{auto_a} && length $s->{fs};
    my @searches = (@filters, $kind eq 'rg' ? $s : ());
    if (@searches) {
        if ($direct) { push @out, 'my $_perlify_first_record = 1;' }
        else {
            push @out, 'index($_perlify_stream, "\0") < 0 or die "perlify: rg stages require text without NUL bytes\n";',
                '$_perlify_stream !~ /\A(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)/ or die "perlify: rg stages do not support BOM encodings\n";';
        }
        for my $i (0..$#searches) { push @out, rg_setup($searches[$i], $i + 1) }
    }
    push @out, @{$s->{begin} || []};
    if ($kind eq 'perl' && !$s->{loop}) {
        push @out, terminated_body($s->{body});
    }
    else {
        push @out, 'my $_perlify_record_number = 0;' if @filters;
        push @out, 'my $_perlify_matched = 0;' if $kind eq 'rg';
        push @out, 'my $_perlify_remaining = ' . $s->{count} . ';' if $kind eq 'head' || $kind eq 'tail';
        my $queue = ($kind eq 'head' && $s->{sign} eq '-') || ($kind eq 'tail' && $s->{sign} ne '+');
        push @out, 'my @_perlify_last_records;' if $queue;
        my $condition = '<$_perlify_input>';
        $condition = '$_perlify_remaining > 0 && defined($_ = <$_perlify_input>)' if $kind eq 'head' && $s->{sign} ne '-';
        push @out, "LINE: while ($condition) {";
        if (@searches) {
            if ($direct) {
                push @out, 'index($_, "\0") < 0 or die "perlify: rg stages require text without NUL bytes\n";',
                    'if ($_perlify_first_record) {',
                    '/\A(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)/ and die "perlify: rg stages do not support BOM encodings\n";',
                    '$_perlify_first_record = 0;', '}';
            }
            push @out, 'my $_perlify_line = $_;', '$_perlify_line =~ s/\n\z//;',
                'my $_perlify_text = Encode::decode("UTF-8", $_perlify_line, Encode::FB_CROAK | Encode::LEAVE_SRC);';
            for my $i (0..$#searches) {
                push @out, 'next LINE unless do { ' . rg_test($searches[$i], $i + 1) . ' };';
            }
            # rg always terminates a selected output line, including an unterminated input record.
            push @out, '$_ = $_perlify_line . "\n";';
        }
        if ($kind eq 'perl') {
            push @out, 'local $. = ++$_perlify_record_number;' if @filters;
            push @out, perl_loop_body($s);
        }
        elsif ($kind eq 'rg') { push @out, 'print;', '$_perlify_matched = 1;' }
        elsif ($kind eq 'cat') { push @out, 'print;' }
        elsif ($kind eq 'head' && $s->{sign} ne '-') { push @out, 'print;', '--$_perlify_remaining;' }
        elsif ($kind eq 'tail' && $s->{sign} eq '+') {
            push @out, 'next LINE if --$_perlify_remaining > 0;', 'print;';
        }
        else {
            push @out, 'push @_perlify_last_records, $_;', ($kind eq 'head' ? 'print shift @_perlify_last_records' : 'shift @_perlify_last_records') .
                ' if @_perlify_last_records > $_perlify_remaining;';
        }
        if ($kind eq 'perl' && $s->{loop} eq 'p') {
            push @out, '} continue {', 'print or die "-p destination: $!\n";';
        }
        push @out, '}';
        push @out, '$. = $_perlify_record_number;' if @filters;
        push @out, 'print @_perlify_last_records;' if $kind eq 'tail' && $s->{sign} ne '+';
        push @out, '$_perlify_stage_status = $_perlify_matched ? 0 : 1;' if $kind eq 'rg';
    }
    push @out, '$\ = "\n";' if $s->{p_chomp};
    push @out, @{$s->{end} || []};
    push @out, 'select $_perlify_previous_output;',
        'close $_perlify_output or die "Cannot finish pipeline output: $!\n";', '$_perlify_stream = $_perlify_output_bytes;', '}' unless $direct;
    return @out;
}

sub pipeline_script {
    my ($from, @stages) = @_;
    for my $i (0..$#stages) {
        my $s = $stages[$i];
        @{$s->{operands}} <= ($i ? 0 : 1) or stage_error($i ?
            'downstream file operands would replace pipeline input; remove them' : 'pipelines support at most one original input file');
        prepare_perl_stage($s) if $s->{kind} eq 'perl';
    }
    my @groups;
    while (@stages) {
        my @group = (shift @stages);
        if ($group[0]{kind} eq 'rg') {
            my $n = 0;
            ++$n while $n < @stages && $stages[$n]{kind} eq 'rg';
            if ($n < @stages && $stages[$n]{kind} eq 'perl' && $stages[$n]{loop} eq 'n' &&
                defined $stages[$n]{rs} && $stages[$n]{rs} eq "\n") {
                push @group, splice @stages, 0, $n + 1;
            }
        }
        push @groups, \@group;
    }
    my @out = ('#!/usr/bin/env perl');
    if (defined $from) { $from =~ s/\n/\n# /g; push @out, "# Generated by perlify from: $from" }
    my $direct = @groups == 1;
    push @out, '# Pipeline boundaries buffer bytes; each stage reads those bytes using its own record separator.' unless $direct;
    push @out, 'use Encode ();' if grep { grep { $_->{kind} eq 'rg' } @$_ } @groups;
    push @out, '', '@ARGV <= 1 or die "Usage: $0 [FILE]\n";',
        'my $_perlify_source = \*STDIN;', 'if (@ARGV && $ARGV[0] ne "-") {',
        'open $_perlify_source, "<", $ARGV[0] or die "Cannot open $ARGV[0]: $!\n";', '}';
    push @out, 'my $_perlify_stream = do { local $/; <$_perlify_source> // "" };' unless $direct;
    push @out, 'my $_perlify_stage_status = 0;';
    my $number = 0;
    for my $group (@groups) {
        push @out, '', '# Stage ' . (++$number) . ': ' . join(' | ', map { $_->{kind} } @$group), render_group($group, $number, $direct);
    }
    push @out, '', 'print $_perlify_stream or die "Cannot write pipeline output: $!\n";' unless $direct;
    push @out, 'exit $_perlify_stage_status;';
    return format_script(join("\n", @out) . "\n");
}

sub generate_command {
    my @args = @_;
    my $from;
    if (@args && $args[0] eq '--from') { shift @args; $from = shift @args // stage_error('--from needs a value') }
    if (@args && $args[0] eq '--pipeline') {
        shift @args;
        my @stages;
        while (@args) {
            shift(@args) eq '--stage' or stage_error('invalid pipeline stage header');
            my $count = shift @args;
            defined $count && $count =~ /^\d+$/ && $count <= @args or stage_error('invalid pipeline stage length');
            push @stages, parse_stage(splice @args, 0, $count);
        }
        @stages or stage_error('empty pipeline');
        return pipeline_script($from, @stages);
    }
    my $s = parse_stage(@args);
    $s->{from} = $from if defined $from;
    return $s->{kind} eq 'perl' ? single_script($s) : pipeline_script($from, $s);
}

1;
