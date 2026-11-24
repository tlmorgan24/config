# Restricted awk frontend. Expressions are parsed, never evaluated as Perl source. Generated
# closures preserve awk scalar types and the relationship between `$0`/NF/fields.
use strict;
use warnings;

sub awk_error { stage_error('awk: ' . $_[0]) }

sub awk_decode {
    my $s = shift;
    my %esc = (a => "\a", b => "\b", f => "\f", n => "\n", r => "\r", t => "\t", v => "\013",
        '\\' => '\\', '"' => '"', '/' => '/');
    $s =~ s{\\([0-7]{1,3}|.)}{
        my $escape = $1;
        exists $esc{$escape} ? $esc{$escape} : $escape =~ /^[0-7]+$/ ? chr(oct($escape)) :
            awk_error("unsupported string escape \\$escape")
    }ges;
    return $s;
}

sub awk_next {
    my $p = shift;
    my $s = \$p->{source};
    $$s =~ /\G(?:[ \t\r]+|\#[^\n]*|\\\n)*/gc;
    my $at = pos($$s) // 0;
    my ($kind, $text);
    if ($at == length $$s) { ($kind, $text) = ('eof', '') }
    elsif ($$s =~ /\G(\n|;)/gc) { ($kind, $text) = ('op', ';') }
    elsif ($$s =~ /\G"((?:[^"\\\n]|\\[^\n])*)"/gc) { ($kind, $text) = ('string', awk_decode($1)) }
    elsif ($$s =~ /\G((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/gc)
        { ($kind, $text) = ('number', $1) }
    elsif ($$s =~ /\G([A-Za-z_][A-Za-z_0-9]*)/gc) { ($kind, $text) = ('name', $1) }
    elsif ($$s =~ /\G(\+\+|--|\+=|-=|\*=|\/=|%=|\^=|==|!=|<=|>=|!~|&&|\|\||[{}()\$,=<>!~+*\/%^\-])/gc) {
        ($kind, $text) = ('op', $1);
    }
    else { awk_error('unsupported syntax near ' . substr($$s, $at, 30)) }
    $p->{start} = $at;
    $p->{token} = [$kind, $text];
    return $text;
}
sub awk_is { $_[0]{token}[1] eq $_[1] }
sub awk_take {
    my ($p, $text) = @_;
    awk_is($p, $text) or awk_error("expected '$text'");
    awk_next($p);
}
sub awk_separators { awk_next($_[0]) while awk_is($_[0], ';') }

sub awk_regex {
    my $p = shift;
    my $s = \$p->{source};
    my ($raw, $closed) = ('', 0);
    while ((pos($$s) // 0) < length $$s) {
        $$s =~ /\G(.)/gcs or last;
        my $c = $1;
        $c ne "\n" or awk_error('unescaped newline in regex');
        if ($c eq '\\') {
            $$s =~ /\G(.)/gcs or awk_error('unterminated regex escape');
            $raw .= "\\$1";
        }
        elsif ($c eq '/') { $closed = 1; last }
        elsif ($c eq '[') {
            $$s =~ /\G(\^?\]?(?:(?:\[:[a-z]+:\])|[^\]\\])*\])/gc
                or awk_error('unsupported or unterminated character class');
            my $bracket = $1;
            $bracket !~ m{/} or awk_error('slashes in regex character classes are not supported');
            $raw .= '[' . $bracket;
        }
        else { $raw .= $c }
    }
    $closed or awk_error('unterminated regex');
    # Boolean matching only: no dependence on POSIX longest-match capture selection.
    $raw !~ /\(\?|(?:[*+?]|\})[?+]|\[\.|\[=/ or awk_error('unsupported regex construct');
    my $pattern = '';
    while (length $raw) {
        if ($raw =~ s/^(\[\^?\]?(?:(?:\[:[a-z]+:\])|[^\]\\])*\])//) {
            $pattern .= $1;
            next;
        }
        my $c = substr($raw, 0, 1, '');
        if ($c eq '\\') {
            my $e = substr($raw, 0, 1, '');
            if ($e =~ /[nrtfav]/) { $pattern .= quotemeta(awk_decode("\\$e")) }
            elsif ($e =~ /[^A-Za-z0-9]/) { $pattern .= quotemeta($e) }
            else { awk_error("unsupported regex escape \\$e") }
        }
        else {
            $pattern .= $c eq '^' ? '\\A' : $c eq '$' ? '\\z' : $c;
        }
    }
    my $ok = eval { local $SIG{__WARN__} = sub { die $_[0] }; qr/$pattern/s };
    defined $ok or awk_error("invalid regex: $@");
    awk_next($p);
    return ['regex', $pattern];
}

# Pratt parser. Implicit concatenation has lower precedence than arithmetic.
my %AWK_BP = ('=' => 10, '+=' => 10, '-=' => 10, '*=' => 10, '/=' => 10, '%=' => 10, '^=' => 10,
    '||' => 20, '&&' => 30, '~' => 40, '!~' => 40,
    '==' => 50, '!=' => 50, '<' => 50, '<=' => 50, '>' => 50, '>=' => 50,
    '+' => 70, '-' => 70, '*' => 80, '/' => 80, '%' => 80, '^' => 100);
my %AWK_RESERVED = map { $_ => 1 } qw(system if else while do for break continue next
    nextfile exit delete
    function return getline printf print BEGIN END BEGINFILE ENDFILE in FS RS FNR
        FILENAME ARGC ARGV ENVIRON
        OFMT CONVFMT SUBSEP RSTART RLENGTH
        IGNORECASE FIELDWIDTHS FPAT RT BINMODE LINT
        TEXTDOMAIN PROCINFO
    atan2 cos exp int log rand sin sqrt srand asort asorti gensub gsub index length
        match patsplit split
    sprintf sub substr tolower toupper close fflush strftime systime mktime);
sub awk_lvalue {
    my $n = shift;
    $n->[0] eq 'var' || $n->[0] eq 'field'
        or awk_error('assignment/increment needs a variable or field');
    $n->[0] ne 'var' || $n->[1] ne 'NR' or awk_error('assigning NR is not supported');
}
sub awk_expr {
    my ($p, $min) = @_;
    $min //= 0;
    ++$p->{depth} <= 100 or awk_error('expression nesting is too deep');
    my ($kind, $text) = @{$p->{token}};
    my $left;
    if ($kind eq 'number' || $kind eq 'string') { $left = [$kind, $text]; awk_next($p) }
    elsif ($kind eq 'name') {
        !$AWK_RESERVED{$text} && $text !~ /^_perlify_/ or awk_error("unsupported name $text");
        $left = ['var', $text];
        my $end = pos($p->{source});
        awk_next($p);
        !(awk_is($p, '(') && $p->{start} == $end) or awk_error('function calls are not supported');
    }
    elsif ($text eq '/') { $left = awk_regex($p) }
    elsif ($text eq '(') {
        local $p->{print_expr} = 0;
        awk_next($p); $left = awk_expr($p); awk_take($p, ')');
    }
    elsif ($text eq '$') {
        awk_next($p);
        # Deliberately support fixed indices and `$NF`, rather than arbitrary computed indices.
        my ($fk, $fv) = @{$p->{token}};
        ($fk eq 'number' && $fv =~ /^\d+$/) || ($fk eq 'name' && $fv eq 'NF')
            or awk_error('fields must be $0, $N or $NF');
        $left = ['field', $fv]; awk_next($p);
    }
    elsif ($text =~ /^(?:!|\+|-|\+\+|--)$/) {
        awk_next($p);
        my $arg = awk_expr($p, $text eq '!' ? 35 : $text eq '++' || $text eq '--' ? 105 : 90);
        if ($text eq '++' || $text eq '--') { awk_lvalue($arg); $left = ['inc', $arg, $text, 0] }
        else { $left = ['unary', $text, $arg] }
    }
    else { awk_error('expected an expression') }
    while (1) {
        my $op = $p->{token}[1];
        awk_error(
            'comparisons and boolean expressions in print need parentheses; redirection is not supported')
            if $p->{print_expr} && $op =~ /^(?:==|!=|<|<=|>|>=|~|!~|&&|\|\|)$/;
        if (($op eq '++' || $op eq '--') && 110 >= $min) {
            awk_lvalue($left); awk_next($p); $left = ['inc', $left, $op, 1]; next;
        }
        my $concat = $p->{token}[0] =~ /^(?:number|string|name)$/ || $op eq '$' || $op eq '(';
        my $bp = $concat ? 60 : $AWK_BP{$op};
        last unless defined $bp && $bp >= $min;
        $op = 'concat' if $concat;
        awk_next($p) unless $concat;
        my $assign = $op =~ /^(?:=|[+*\/%^\-]=)$/;
        awk_lvalue($left) if $assign;
        my $right = awk_expr($p, $bp + ($assign || $op eq '^' ? 0 : 1));
        ($op ne '~' && $op ne '!~') || $right->[0] eq 'regex'
            or awk_error('match operators require a /regex/ literal');
        $left = [$assign ? 'assign' : 'binary', $op, $left, $right];
    }
    --$p->{depth};
    return $left;
}
sub awk_block {
    my $p = shift;
    awk_take($p, '{');
    my @actions;
    awk_separators($p);
    until (awk_is($p, '}')) {
        $p->{token}[0] ne 'eof' or awk_error('unterminated action block');
        if (awk_is($p, 'print')) {
            awk_next($p);
            my @args;
            local $p->{print_expr} = 1;
            unless (awk_is($p, ';') || awk_is($p, '}')) {
                push @args, awk_expr($p);
                while (awk_is($p, ',')) { awk_next($p); push @args, awk_expr($p) }
            }
            push @actions, ['print', @args];
        }
        else {
            my $expr = awk_expr($p);
            $expr->[0] eq 'assign' || $expr->[0] eq 'inc'
                or awk_error('actions must be assignments, increments or print');
            push @actions, $expr;
        }
        awk_is($p, '}') || awk_is($p, ';') or awk_error('expected semicolon between actions');
        awk_separators($p);
    }
    awk_take($p, '}');
    return \@actions;
}
sub parse_awk_stage {
    my @args = @_;
    my $s = new_command_stage('awk');
    my $fs = ' ';
    while (@args && $args[0] =~ /^-/) {
        my $arg = shift @args;
        last if $arg eq '--';
        if ($arg eq '-F') { $fs = shift @args // awk_error('-F needs a separator') }
        elsif ($arg =~ /^-F(.+)$/s) { $fs = $1 }
        else { awk_error("unsupported option $arg") }
    }
    $fs = awk_decode($fs);
    utf8::decode($fs);
    length($fs) == 1 or awk_error('-F supports only a literal single-character separator');
    my $source = shift @args // awk_error('missing program');
    !grep { /^[A-Za-z_][A-Za-z_0-9]*=/ } @args
        or awk_error('command-line variable assignments are not supported');
    utf8::decode($source);
    my $p = { source => $source, depth => 0 };
    awk_next($p);
    my (@begin, @rules, @end);
    my ($has_begin, $has_end);
    awk_separators($p);
    while ($p->{token}[0] ne 'eof') {
        if (awk_is($p, 'BEGIN') || awk_is($p, 'END')) {
            my $where = $p->{token}[1]; awk_next($p); awk_separators($p);
            $where eq 'BEGIN' ? $has_begin = 1 : $has_end = 1;
            push @{ $where eq 'BEGIN' ? \@begin : \@end }, @{awk_block($p)};
        }
        else {
            my $condition = awk_is($p, '{') ? undef : awk_expr($p);
            my $actions = awk_is($p, '{') ? awk_block($p) : [['print']];
            push @rules, [$condition, $actions];
        }
        awk_separators($p);
    }
    $has_begin || @rules || $has_end or awk_error('empty programs are not supported');
    @{$s}{qw(fs begin rules end operands)} = ($fs, \@begin, \@rules, \@end, \@args);
    # BEGIN-only programs do not consume input. END-only programs still count records.
    $s->{awk_reads} = @rules || $has_end ? 1 : 0;
    return $s;
}

sub awk_target {
    my $n = shift;
    return "'v', " . dq($n->[1]) if $n->[0] eq 'var';
    return "'f', " . ($n->[1] eq 'NF' ? '$awk_vars{NF}[0]' : 0 + $n->[1]);
}
sub awk_emit_expr {
    my $n = shift;
    my ($kind, @a) = @$n;
    return '[' . dq($a[0]) . ', "s"]' if $kind eq 'string';
    return '[' . (0 + $a[0]) . ', "n"]' if $kind eq 'number';
    return '$awk_get->(' . awk_target($n) . ')' if $kind eq 'var' || $kind eq 'field';
    return '$awk_match->($awk_get->("f", 0), ' . dq($a[0]) . ')' if $kind eq 'regex';
    if ($kind eq 'assign') {
        return '$awk_set->(' . awk_target($a[1])
            . ', ' . dq($a[0]) . ', ' . awk_emit_expr($a[2]) . ')';
    }
    if ($kind eq 'inc') {
        return '$awk_set->(' . awk_target($a[0]) . ', ' . dq($a[1] eq '++' ? '+=' : '-=')
            . ', [1, "n"], ' . $a[2] . ')';
    }
    if ($kind eq 'unary') {
        my $arg = awk_emit_expr($a[1]);
        return '[!$awk_true->(' . $arg . ') ? 1 : 0, "n"]' if $a[0] eq '!';
        return '[' . $a[0] . '$awk_num->(' . $arg . '), "n"]';
    }
    if ($kind eq 'binary') {
        my ($op, $lhs, $rhs) = @a;
        my $l = awk_emit_expr($lhs);
        if ($op eq '~' || $op eq '!~') {
            my $match = '$awk_match->(' . $l . ', ' . dq($rhs->[1]) . ')';
            return $op eq '~' ? $match : '[!$awk_true->(' . $match . ') ? 1 : 0, "n"]';
        }
        my $r = awk_emit_expr($rhs);
        return '[($awk_true->(' . $l . ') ' . $op . ' $awk_true->(' . $r . ')) ? 1 : 0, "n"]'
            if $op eq '&&' || $op eq '||';
        return '$awk_op->(' . dq($op) . ', ' . $l . ', ' . $r . ')';
    }
    awk_error('internal expression error');
}
sub awk_emit_actions {
    my ($actions, $context) = @_;
    my @out;
    for my $a (@$actions) {
        if ($a->[0] eq 'print') {
            my @args = @$a[1..$#$a];
            @args = (['field', 0]) unless @args;
            push @out, 'do { my @values = (' . join(', ', map { awk_emit_expr($_) } @args) . ');',
                'my $bytes = join($awk_str->($awk_get->("v", "OFS")), map { $awk_str->($_) } @values) . $awk_str->($awk_get->("v", "ORS"));',
                'utf8::encode($bytes);', $context->{print} . ' $bytes;', '};';
        }
        else { push @out, awk_emit_expr($a) . ';' }
    }
    return @out;
}

sub emit_awk_stage {
    my ($s, $context) = @_;
    my $runtime = <<'RUNTIME';
# Values carry awk's number, string, numeric-input-string, or uninitialized type.
my %awk_vars = (NR => [0, 'n'], NF => [0, 'n'], OFS => [' ', 's'], ORS => ["\n", 's']);
my @awk_fields;
my $awk_record = ['', 's'];
my $awk_input = sub {
    my ($s) = @_;
    return [$s, $s =~ /\A[ \t\r\n]*[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[ \t\r\n]*\z/
        ? 'd' : 's'];
};
my $awk_num = sub {
    my ($v) = @_;
    return 0 if $v->[1] eq 'u';
    return 0 + $1
        if $v->[0] =~ /\A[ \t\r\n]*([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)/;
    return 0;
};
my $awk_str = sub {
    my ($v) = @_;
    return '' if $v->[1] eq 'u';
    return $v->[0] unless $v->[1] eq 'n';
    return $v->[0] == int($v->[0]) ? sprintf('%.0f', $v->[0]) : sprintf('%.6g', $v->[0]);
};
my $awk_true = sub {
    my ($v) = @_;
    return $v->[1] eq 'n' || $v->[1] eq 'd' ? $awk_num->($v) != 0 : length($awk_str->($v)) != 0;
};
my $awk_op = sub {
    my ($op, $a, $b) = @_;
    return [$awk_str->($a) . $awk_str->($b), 's'] if $op eq 'concat';
    if ($op =~ /\A(?:==|!=|<|<=|>|>=)\z/) {
        my $numeric = $a->[1] ne 's' && $b->[1] ne 's';
        my $cmp = $numeric ? $awk_num->($a) <=> $awk_num->($b) : $awk_str->($a) cmp $awk_str->($b);
        return [($op eq '==' ? $cmp == 0 : $op eq '!=' ? $cmp != 0 : $op eq '<' ? $cmp < 0 :
            $op eq '<=' ? $cmp <= 0 : $op eq '>' ? $cmp > 0 : $cmp >= 0) ? 1 : 0, 'n'];
    }
    my ($x, $y) = ($awk_num->($a), $awk_num->($b));
    die "awk: division by zero\n" if ($op eq '/' || $op eq '%') && !$y;
    return [$op eq '+' ? $x + $y : $op eq '-' ? $x - $y : $op eq '*' ? $x * $y :
        $op eq '/' ? $x / $y : $op eq '%' ? $x - int($x / $y) * $y : $x ** $y, 'n'];
};
my $awk_match = sub {
    my ($v, $pattern) = @_;
    return [$awk_str->($v) =~ /(?:$pattern)/s ? 1 : 0, 'n'];
};
RUNTIME
    my @setup = (split(/\n/, $runtime), 'my $awk_fs = ' . dq($s->{fs}) . ';');
    push @setup, split /\n/, <<'RUNTIME';
my $awk_split = sub {
    my ($text) = @_;
    @awk_fields = map { $awk_input->($_) }
        ($awk_fs eq ' ' ? split(/[ \t\n]+/, $text =~ s/\A[ \t\n]+//r) :
        length($text) ? split(/\Q$awk_fs\E/, $text, -1) : ());
    $awk_vars{NF} = [scalar @awk_fields, 'n'];
};
my $awk_get = sub {
    my ($kind, $key) = @_;
    return $awk_vars{$key} // ['', 'u'] if $kind eq 'v';
    return $key == 0 ? $awk_record : $awk_fields[$key - 1] // ['', 's'];
};
my $awk_set = sub {
    my ($kind, $key, $op, $value, $post) = @_;
    my $old = $awk_get->($kind, $key);
    $value = $awk_op->(substr($op, 0, 1), $old, $value) if $op ne '=';
    if ($kind eq 'v' && $key ne 'NF') { $awk_vars{$key} = $value }
    elsif ($kind eq 'f' && $key == 0) {
        $awk_record = $value;
        $awk_split->($awk_str->($value));
    }
    else {
        if ($kind eq 'v') {
            my $n = int($awk_num->($value));
            die "awk: negative NF\n" if $n < 0;
            $#awk_fields = $n - 1;
        }
        else { $awk_fields[$key - 1] = $value }
        $_ //= ['', 's'] for @awk_fields;
        $awk_vars{NF} = [scalar @awk_fields, 'n'];
        $awk_record = [join($awk_str->($awk_get->('v', 'OFS')),
            map { $awk_str->($_) } @awk_fields), 's'];
    }
    return $post ? [$awk_num->($old), 'n'] : $awk_get->($kind, $key);
};
RUNTIME
    my @record = ('$awk_vars{NR} = [$awk_vars{NR}[0] + 1, "n"];', 's/\n\z//;', 'utf8::decode($_);',
        '$awk_record = $awk_input->($_);', '$awk_split->($_);');
    for my $rule (@{$s->{rules}}) {
        push @record, 'if ($awk_true->(' . awk_emit_expr($rule->[0]) . ')) {' if $rule->[0];
        push @record, awk_emit_actions($rule->[1], $context);
        push @record, '}' if $rule->[0];
    }
    return controlled_plan(setup => \@setup, begin => [awk_emit_actions($s->{begin}, $context)],
        record => $s->{awk_reads} ? \@record : [],
            loop => $s->{awk_reads}, reads_input => $s->{awk_reads},
        end => [awk_emit_actions($s->{end}, $context)]);
}
1;
