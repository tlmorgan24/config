# Shared, conservative decoder for the byte-oriented record readers in p and shellify.
# Recognise syntax rather than evaluating source. Unknown or context-sensitive constructs keep
# their regex meaning; a successful decode supplies the actual bytes for Perl's native $/.
package RecordSeparator;
use strict;
use warnings;

sub parse {
    my ($pattern) = @_;
    $pattern =~ s{^/(.*)/$}{$1}s;
    return { kind => 'slurp', pattern => $pattern } unless length $pattern;
    my $source = $pattern;
    my $literal = sequence(\$source, 0);
    return defined $literal && !length($source) && length($literal)
        ? { kind => 'fixed', pattern => $pattern, literal => $literal }
        : { kind => 'regex', pattern => $pattern };
}

sub character {
    my ($source, $class) = @_;
    return undef unless length $$source;
    if ($$source =~ s/^\\([^a-zA-Z0-9])//s) { return $1 }
    if ($$source =~ s/^\\([nrtfae])//) {
        my %escape = (n => "\n", r => "\r", t => "\t", f => "\f", a => "\a", e => "\e");
        return $escape{$1};
    }
    if ($$source =~ s/^\\x\{([0-9a-fA-F]+)\}// || $$source =~ s/^\\x([0-9a-fA-F]{2})//) {
        return hex($1) <= 255 ? chr(hex($1)) : undef;
    }
    if ($$source =~ s/^\\o\{([0-7]+)\}// || $$source =~ s/^\\(0[0-7]{0,2})//) {
        return oct($1) <= 255 ? chr(oct($1)) : undef;
    }
    my $char = substr($$source, 0, 1);
    return undef if $char eq '\\' || ($class ? $char =~ /[\[\]\^\-]/ : $char =~ /[][\^\$.|?*+(){}]/);
    substr($$source, 0, 1) = '';
    return $char;
}

sub sequence {
    my ($source, $depth) = @_;
    return undef if $depth > 64;
    my $literal = '';
    while (length $$source && !($depth && substr($$source, 0, 1) eq ')')) {
        if ($$source =~ s/^\(\?://) {
            my $part = sequence($source, $depth + 1);
            return undef unless defined $part && $$source =~ s/^\)//;
            $literal .= $part;
        }
        elsif ($$source =~ s/^\[//) {
            my $only;
            while (length $$source && substr($$source, 0, 1) ne ']') {
                my $char = character($source, 1);
                return undef unless defined $char;
                return undef if defined $only && $only ne $char;
                $only = $char;
            }
            return undef unless defined $only && $$source =~ s/^\]//;
            $literal .= $only;
        }
        else {
            my $char = character($source, 0);
            return undef unless defined $char;
            $literal .= $char;
        }
    }
    return $literal;
}

# Shell callers need only the kind; the reader decodes the original argument in its own process.
print parse($ARGV[0])->{kind} unless caller;

1;
