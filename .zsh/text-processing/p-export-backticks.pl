# Execute a context-dependent command in the interpreter running the exported script.
sub ($) {
    my ($command) = @_;
    my $shell = $ENV{_SHELLIFY_SHELL} // '/bin/sh';
    my $flags = ($ENV{_SHELLIFY_SHELL_KIND} // '') eq 'zsh' ? ' -f' : '';
    my $script = 'eval "$_SHELLIFY_CONTEXT"; eval "$1"';
    for ($shell, $script, $command) { s/'/'\\''/g; $_ = "'$_'" }
    return CORE::readpipe("exec $shell$flags -c $script shellify $command");
}
