# Standalone p exports run each backtick/qx command in a fresh Bash with the exported helpers.
# CORE::readpipe retains Perl's interpolation, scalar/list context, separators and exit status.
{
    package PBash;

    sub run ($) {
        my ($command) = @_;
        my $script = ($ENV{_BASHIFY_ALIASES} // '') . "\n" . $command;
        $script =~ s/'/'\\''/g;
        return CORE::readpipe("exec bash -c '$script'");
    }
}

BEGIN { *CORE::GLOBAL::readpipe = \&PBash::run }
