# p's backticks share one lazily started zsh, with the same worker setup as IPython.
# shellify instead uses native commands or fresh shells with standalone exported helpers.
package PZsh;
use strict;
use warnings;
use Cwd ();
use File::Basename ();
use File::Temp ();
use Fcntl qw(F_GETFD F_SETFD FD_CLOEXEC);
use IO::Handle ();
use POSIX ();
use Time::HiRes ();
use vars ();

my ($pid, $owner, $requests, $responses, $directory, $dead, $shell_directory);
my %environment;
my (%changes, $have_snapshot);
my $changes_path = $ENV{_CONFIG_P_CHANGES};
my $here = File::Basename::dirname(__FILE__);

sub install {
    # Install during BEGIN, before Perl compiles the user's qx/backtick expressions.
    no warnings qw(redefine once);
    *CORE::GLOBAL::readpipe = \&run;
    my @imported;
    for my $name (keys %ENV) {
        next unless $name =~ /\A[A-Za-z_][A-Za-z0-9_]*\z/;
        next if $name =~ /\A(?:_ipy_|_p_|_P_|_config_|_CONFIG_)/ || $name eq '_';
        next if $name =~ /\A(?:P_SHELL_LIB|CONFIG_(?:IPYTHON|P)_RC)\z/;
        next if $name =~ /\A(?:ARGV|INC|ENV|SIG|STDIN|STDOUT|STDERR)\z/;
        no strict 'refs';
        next if defined ${"main::$name"};
        push @imported, $name;
        ${"main::$name"} = $ENV{$name};
    }
    { package main; vars->import(map { '$' . $_ } @imported) }
}

sub quote_shell {
    my $s = shift;
    $s =~ s/'/'\\''/g;
    return "'$s'";
}

sub send_command {
    local $SIG{PIPE} = 'IGNORE';
    my ($text, $offset) = ($_[0], 0);
    utf8::encode($text) if utf8::is_utf8($text);
    while ($offset < length $text) {
        my $n = syswrite($requests, $text, length($text) - $offset, $offset);
        next if !defined($n) && $!{EINTR};
        die "p: persistent zsh has exited\n" unless $n;
        $offset += $n;
    }
}

sub snapshot {
    # sysread avoids changing $/: p's record reader tracks explicit writes to it.
    my @fields;
    my $field = '';
    while (1) {
        my $n = sysread($responses, my $byte, 1);
        next if !defined($n) && $!{EINTR};
        die "p: reading zsh snapshot: $!\n" unless defined $n;
        if (!$n) {
            waitpid($pid, 0);
            $dead = 1;
            die "p: persistent zsh has exited\n";
        }
        if ($byte eq "\0") {
            last if @fields >= 2 && @fields % 2 == 0 && $field eq '';
            push @fields, $field;
            $field = '';
        } else {
            $field .= $byte;
        }
    }
    my ($status, $cwd, %env) = @fields;
    if ($have_snapshot && defined $changes_path) {
        # Compare worker snapshots, so Perl assignments and direct %ENV edits
        # cannot become shell writeback. Keep the latest value of every change.
        for my $name (keys %environment, keys %env) {
            if (exists($environment{$name}) != exists($env{$name})
                    || (exists($env{$name}) && $environment{$name} ne $env{$name})) {
                $changes{$name} = $env{$name};
            }
        }
        open my $file, '>:raw', "$changes_path.tmp" or die "p: shell changes: $!\n";
        for my $name (sort keys %changes) {
            my $value = $changes{$name};
            my $action = defined($value) ? 'set' : 'unset';
            # syswrite avoids Perl's user-configurable print separators.
            my $record = join("\0", $action, $name, $value // '') . "\0";
            my $offset = 0;
            while ($offset < length $record) {
                my $n = syswrite($file, $record, length($record) - $offset, $offset);
                next if !defined($n) && $!{EINTR};
                die "p: writing shell changes: $!\n" unless $n;
                $offset += $n;
            }
        }
        close $file or die "p: closing shell changes: $!\n";
        rename "$changes_path.tmp", $changes_path or die "p: saving shell changes: $!\n";
    }
    $have_snapshot = 1;
    delete @ENV{grep { !exists $env{$_} } keys %environment};
    @ENV{keys %env} = values %env;
    %environment = %env;
    chdir $cwd or die "p: cannot follow zsh directory $cwd: $!\n";
    $shell_directory = $cwd;
    return $status << 8;
}

sub start {
    $owner = $$;
    $directory = File::Temp->newdir('p-zsh-XXXXXXXX', TMPDIR => 1);
    pipe(my $input, $requests) or die "p: zsh request pipe: $!\n";
    pipe($responses, my $output) or die "p: zsh snapshot pipe: $!\n";
    my $out = fileno($output);
    $pid = fork();
    die "p: cannot start zsh: $!\n" unless defined $pid;
    if (!$pid) {
        POSIX::setsid() >= 0 or POSIX::_exit(127);
        close $requests;
        close $responses;
        open STDIN, '<&', $input or POSIX::_exit(127);
        close $input;
        # Startup output belongs on stderr. Each user command redirects stdout to
        # its capture file; the separate snapshot pipe cannot be confused by output.
        open STDOUT, '>&', \*STDERR or POSIX::_exit(127);
        my $flags = fcntl($output, F_GETFD, 0);
        defined($flags) && fcntl($output, F_SETFD, $flags & ~FD_CLOEXEC)
            or POSIX::_exit(127);
        delete @ENV{grep { /^CMDLOG_/ } keys %ENV};
        @ENV{qw(PS1 PS2 RPS1 RPS2)} = ('') x 4;
        $ENV{_CONFIG_SHELL_WORKER} = 1;
        exec('zsh', '-f', '+m', '-o', 'nopromptcr', '-o', 'nopromptsp', '-o', 'nozle', '-i')
            or POSIX::_exit(127);
    }
    close $input;
    close $output;
    $requests->autoflush(1);
    my $rc = $ENV{CONFIG_P_RC} // "$here/../../../.zshrc";
    send_command('source ' . quote_shell("$here/../../shell-worker.zsh") . ' '
        . quote_shell($rc) . " $out\n");
    snapshot();
    # Interactive zsh initializes a few defaults after its first input command.
    $have_snapshot = 0;
    send_command("\\_config_shell_snapshot 0\n");
    snapshot();
}

sub run ($) {
    my ($command) = @_;
    local $.;  # Internal readline must not change p's input line counter.
    my $old_interrupt = $SIG{INT};
    local $SIG{INT} = defined($old_interrupt) && $old_interrupt eq 'IGNORE' ? 'IGNORE' : sub {
        kill 'INT', -$pid if defined($pid) && $pid > 0 && $owner == $$;
        if (ref($old_interrupt) eq 'CODE') {
            $old_interrupt->(@_);
            return;
        }
        stop();
        undef $directory;
        $SIG{INT} = 'DEFAULT';
        kill 'INT', $$;
        POSIX::_exit(130);
    };
    die "p: persistent zsh cannot be shared after fork\n"
        if defined($owner) && $owner != $$;
    die "p: persistent zsh has exited\n" if $dead;
    die "p: shell command contains a NUL byte\n" if index($command, "\0") >= 0;
    die "p: background shell commands are not supported\n" if $command =~ /&\s*\z/;
    # Match native backticks' output flushing before running an external command.
    STDOUT->flush();
    STDERR->flush();
    IO::Handle::flush(select());
    start() unless defined $pid;
    my $cwd = Cwd::getcwd();
    if ($cwd ne $shell_directory) {
        send_command('builtin cd -- ' . quote_shell($cwd) . "\n\\_config_shell_snapshot \$?\n");
        snapshot();
    }
    # Commands cannot consume the interactive shell's instruction stream. Like
    # IPython's !commands, they use empty stdin unless explicitly redirected.
    send_command('builtin eval ' . quote_shell($command) . ' </dev/null >|'
        . quote_shell("$directory/output") . "\n\\_config_shell_snapshot \$?\n");
    my $status = snapshot();
    open my $capture, '<:raw', "$directory/output" or die "p: command output: $!\n";
    my $result = '';
    while (1) {
        my $n = read($capture, my $bytes, 65536);
        next if !defined($n) && $!{EINTR};
        die "p: reading command output: $!\n" unless defined $n;
        last unless $n;
        $result .= $bytes;
    }
    close $capture;
    if (wantarray) {
        open my $lines, '<', \$result or die "p: reading captured lines: $!\n";
        my @lines = <$lines>;
        close $lines;
        $? = $status;
        return @lines;
    }
    $? = $status;
    return $result;
}

sub stop {
    local $?;
    if (defined($owner) && $owner == $$ && defined $pid) {
        close $requests;
        close $responses;
        unless ($dead) {
            kill 'TERM', -$pid;
            my $deadline = Time::HiRes::time() + 1;
            my $result;
            while (($result = waitpid($pid, POSIX::WNOHANG())) == 0
                    && Time::HiRes::time() < $deadline) {
                Time::HiRes::sleep(0.01);
            }
            if ($result == 0) {
                kill 'KILL', -$pid;
                waitpid($pid, 0);
            }
            $dead = 1;
        }
    }
}

END { stop() }
# File::Temp removes the private directory and capture file on destruction.

1;
