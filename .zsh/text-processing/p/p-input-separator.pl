# The regex transport uses a private separator only while reading. User writes select native
# record reading permanently; wrapper writes update the exposed match without selecting it.
{
    package PInputSeparator;
    our ($internal, $cache);

    sub TIESCALAR { bless { value => undef, explicit => 0 }, $_[0] }
    sub FETCH { $internal ? $cache : $_[0]{value} }
    sub STORE {
        return if $internal;
        $_[0]{explicit} = 1;
        $_[0]{value} = $_[1];
    }
    sub install { tie $/, __PACKAGE__ }
    sub set_default {
        my $separator = tied $/;
        return if $separator->{explicit};
        $separator->{value} = $_[0];
        local $internal = 1;
        local $cache = $_[0];
        $/ = $_[0];
    }
}

{
    package PRS;
    use open IN => ':via(PRS)';
    our $native;
    sub read_record {
        # Each regex FILL supplies exactly one frame, so native readline has no transport bytes
        # left over when a user assignment switches the layer to supplying raw input.
        my $separator = tied $/;
        $native = $separator->{explicit};
        local $PInputSeparator::internal = 1;
        local $PInputSeparator::cache = $native ? $separator->{value} : $PRS::S;
        local $/ = $PInputSeparator::cache;
        return scalar <>;
    }
}
1;
