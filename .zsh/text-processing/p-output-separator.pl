# Shared by p and embedded into shellify output. Keep wrapper defaults separate from user writes.
{
    package POutputSeparator;
    our $internal;

    sub TIESCALAR { bless { value => $_[1], explicit => 0 }, $_[0] }
    sub FETCH { $_[0]{value} }
    sub STORE {
        $_[0]{explicit} = 1 unless $internal;
        $_[0]{value} = $_[1];
    }
    sub install { tie $\, __PACKAGE__, $\ }
    sub set_default {
        my $separator = tied $\;
        return if $separator->{explicit};
        # Assign the special variable too: print uses Perl's cached separator, not FETCH.
        local $internal = 1;
        $\ = $_[0];
    }
}
1;
