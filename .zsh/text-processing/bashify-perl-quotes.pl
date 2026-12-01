# Parse Perl without compiling or evaluating it. The exporter rewrites only real command quotes,
# leaving lookalikes in strings, regular expressions, comments, and heredocs alone.
use strict;
use warnings;
use PPI;
use JSON::PP qw(decode_json encode_json);

local $/;
my $source = decode_json(<STDIN>);
my $document = PPI::Document->new(\$source) or die "Cannot tokenize Perl source\n";
my @commands;
my $runtime = 0;
for my $token ($document->tokens) {
    my $backtick = $token->isa('PPI::Token::QuoteLike::Backtick');
    if ($backtick || $token->isa('PPI::Token::QuoteLike::Command')) {
        my $content = $token->content;
        my ($inner, $delimiter) = $backtick
            ? (substr($content, 1, -1), '`')
            : ($token->_section_content(0), substr(($token->_delimiters)[0], 0, 1));
        push @commands, { content => $content, inner => $inner, delimiter => $delimiter,
            line => $token->location->[0], column => $token->location->[1] };
    } elsif ($token->isa('PPI::Token::Word') && $token->content eq 'readpipe') {
        $runtime = 1;
    } elsif ($token->isa('PPI::Token::Regexp::Substitute') && $token->content =~ /`|\bqx\b/) {
        $runtime = 1;  # Code in an /e replacement needs Perl's runtime handling.
    } elsif ($token->isa('PPI::Token::HereDoc') && $token->content =~ /`/) {
        $runtime = 1;
    }
}
print encode_json({ commands => \@commands, runtime => $runtime });
