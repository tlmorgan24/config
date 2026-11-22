# Pipeline planning and stream/lifecycle composition, loaded by perlify-gen.
# Command parsing and source fragments belong in perlify-commands.pl. This file does not name commands.
use strict;
use warnings;

# A missing capability means a boundary. Compatible zero-or-one-record steps share a loop, optionally ending
# in another consumer accepting their record contract. The last step keeps its normal output and exit status.
sub plan_pipeline {
    my @stages = @_;
    my @groups;
    while (@stages) {
        my @group = (shift @stages);
        my $cap = $group[0]{capabilities} || {};
        if ($cap->{record_filter} && defined $cap->{input_records}) {
            my $profile = $cap->{input_records};
            my @candidates = ($group[0], @stages);
            my $n = 0;
            while ($n < @candidates) {
                my $next = $candidates[$n]{capabilities} || {};
                last unless $next->{record_filter} && defined $next->{input_records} && defined $next->{output_records} &&
                    $next->{input_records} eq $profile && $next->{output_records} eq $profile;
                command_definition($candidates[$n]{kind})->{emit_filter}
                    or stage_error("$candidates[$n]{kind} advertises filtering without a filter emitter");
                ++$n;
            }
            my $take = $n ? $n - 1 : 0;
            if ($n < @candidates) {
                my $consumer = $candidates[$n]{capabilities} || {};
                if ($n && $consumer->{accepts_filters} && defined $consumer->{input_records} &&
                    $consumer->{input_records} eq $profile) {
                    $take = $n;
                }
            }
            push @group, splice @stages, 0, $take if $take;
        }
        push @groups, \@group;
    }
    return @groups;
}

sub fragments {
    my ($plan, $hook) = @_;
    return @{$plan->{$hook} || []};
}

sub emit_group {
    my ($group, $direct, $last) = @_;
    my (@setup, @records, @dependencies);
    for my $i (0..$#$group-1) {
        my $stage = $group->[$i];
        my $filter = command_definition($stage->{kind})->{emit_filter}->($stage,
            { direct => $direct, suffix => $i + 1 });
        push @setup, fragments($filter, 'setup');
        push @records, fragments($filter, 'record');
        push @dependencies, fragments($filter, 'dependencies');
    }
    my $stage = $group->[-1];
    my $plan = command_definition($stage->{kind})->{emit}->($stage,
        { direct => $direct, filtered => @$group > 1, suffix => scalar @$group,
          last => $last, read_record => $direct ? '<>' : '<$_perlify_input>' });
    # Appending a newline only to chomp it again is an identity. Remove adapters that become redundant on fusion.
    my @record;
    for my $fragment (@records, fragments($plan, 'record')) {
        if (defined $stage->{rs} && $stage->{rs} eq "\n" && $fragment eq 'chomp;' &&
            @record && $record[-1] eq '$_ .= "\n";') {
            pop @record;
        }
        else { push @record, $fragment }
    }
    return {
        %$plan,
        setup => [@setup, fragments($plan, 'setup')],
        record => \@record,
        dependencies => [@dependencies, fragments($plan, 'dependencies')],
    };
}

sub render_group {
    my ($group, $number, $direct, $plan) = @_;
    my $s = $group->[-1];
    my @out = $direct ? () : ('{', 'my $_perlify_output_bytes = "";', "package Perlify::Stage$number;");
    if ($direct) {
        push @out, rs_stmt('$/', $s->{rs}) if !defined $s->{rs} || $s->{rs} ne "\n";
        push @out, rs_stmt('$\\', $s->{ors}) if defined $s->{ors};
        push @out, '$^W = 1;' if $s->{warn};
    }
    else {
        push @out, 'local $_;', 'local $. = 0;', 'local $,;', rs_stmt('local $/', $s->{rs}), rs_stmt('local $\\', $s->{ors}),
            'local $^W = ' . ($s->{warn} ? 1 : 0) . ';',
            'open my $_perlify_input, "<", \$_perlify_stream or die "Cannot open pipeline input: $!\n";',
            'open my $_perlify_output, ">", \$_perlify_output_bytes or die "Cannot open pipeline output: $!\n";',
            'my $_perlify_previous_output = select $_perlify_output;';
    }
    push @out, fragments($plan, 'setup'), fragments($plan, 'begin'), fragments($plan, 'state');
    if ($plan->{loop} // 1) {
        my $condition = $plan->{condition} // ($direct ? '<>' : '<$_perlify_input>');
        my $label = join('', fragments($plan, 'record'), fragments($plan, 'continue')) =~ /\b(?:next|last|redo)\s+LINE\b/
            ? 'LINE: ' : '';
        push @out, "${label}while ($condition) {", fragments($plan, 'record');
        my @continue = fragments($plan, 'continue');
        push @out, '} continue {', @continue if @continue;
        push @out, '}';
    }
    else {
        push @out, fragments($plan, 'record');
    }
    push @out, fragments($plan, 'finish'), fragments($plan, 'end');
    if (defined $plan->{exit_status}) {
        push @out, $direct ? "exit $plan->{exit_status};" : "\$_perlify_stage_status = $plan->{exit_status};";
    }
    push @out, 'select $_perlify_previous_output;',
        'close $_perlify_output or die "Cannot finish pipeline output: $!\n";', '$_perlify_stream = $_perlify_output_bytes;', '}' unless $direct;
    return @out;
}

sub pipeline_script {
    my ($from, @stages) = @_;
    # Preparation may extract lifecycle blocks; leave callers' parsed descriptions reusable.
    @stages = map { +{%$_} } @stages;
    for my $i (0..$#stages) {
        my $s = $stages[$i];
        @{$s->{operands}} <= ($i ? 0 : 1) or stage_error($i ?
            'downstream file operands would replace pipeline input; remove them' : 'pipelines support at most one original input file');
        my $prepare = command_definition($s->{kind})->{prepare};
        $prepare->($s) if $prepare;
    }
    # A byte-for-byte identity needs no loop or boundary, even if its neighbors use different record readers.
    # A trailing identity still owns the pipeline's zero exit status; do not expose an upstream no-match status.
    my $last_identity = $stages[-1]{capabilities}{byte_identity};
    my @effective = grep { !$_->{capabilities}{byte_identity} } @stages;
    @stages = @effective ? @effective : ($stages[0]);
    my @groups = plan_pipeline(@stages);
    my $direct = @groups == 1;
    my @plans = map { emit_group($groups[$_], $direct, $_ == $#groups && !$last_identity) } 0..$#groups;
    my @out = ('#!/usr/bin/env perl');
    if (defined $from) { $from =~ s/\n/\n# /g; push @out, "# Generated by perlify from: $from" }
    push @out, '# Pipeline boundaries buffer bytes; each stage reads those bytes using its own record separator.' unless $direct;
    my %seen;
    push @out, grep { !$seen{$_}++ } map { fragments($_, 'dependencies') } @plans;
    unless ($direct) {
        push @out, '', '@ARGV <= 1 or die "Usage: $0 [FILE]\n";',
            'my $_perlify_source = \*STDIN;', 'if (@ARGV && $ARGV[0] ne "-") {',
            'open $_perlify_source, "<", $ARGV[0] or die "Cannot open $ARGV[0]: $!\n";', '}',
            'my $_perlify_stream = do { local $/; <$_perlify_source> // "" };';
        push @out, 'my $_perlify_stage_status;' if defined $plans[-1]{exit_status};
    }
    for my $i (0..$#groups) {
        my $group = $groups[$i];
        push @out, '';
        push @out, '# Stage ' . ($i + 1) . ': ' . join(' | ', map { $_->{kind} } @$group) unless $direct;
        push @out, render_group($group, $i + 1, $direct, $plans[$i]);
    }
    push @out, '', 'print $_perlify_stream or die "Cannot write pipeline output: $!\n";' unless $direct;
    push @out, 'exit $_perlify_stage_status;' if !$direct && defined $plans[-1]{exit_status};
    return format_script(join("\n", @out) . "\n", { keep_modifiers => 1 });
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
    my $standalone = command_definition($s->{kind})->{standalone};
    return $standalone ? $standalone->($s) : pipeline_script($from, $s);
}

1;
