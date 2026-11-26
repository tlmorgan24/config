# zcalc is a REPL calculator which removes the need for `echo $((...))`, whilst still being able to
# work with the shell's variables, command substitution etc. Can use variables without prefixing
# with `$`, and can use `ans` to mean previous result. Ctrl+D to exit.
autoload -U zcalc
alias calc='zcalc -f' #`-f` to make everything a float (prevent `3/4 = 0` etc).

zmodload zsh/mathfunc
# zsh/mathfunc already has a range of maths functions, e.g. log(...), sqrt(...), which zcalc loads.
# Here I define a few more (they can only be used inside zcalc or (( )), not as standalone zsh
# commands). `functions -M` uses the last arithmetic evaluation as the result, so keep it last in
# each calculation (an explicit `return 0` would replace the numeric result with zero).

# Each function takes one or more numbers, e.g. `sum(1,2,3,4)`.
sum() {
  (( $# )) || { print -u2 "sum: no data"; return 1 }
  local -F total=0
  local x
  for x in "$@"; do
    (( total += x ))
  done
  (( REPLY = total ))
}
functions -M sum 1 -1 sum

prod() {
  (( $# )) || { print -u2 "prod: no data"; return 1 }
  local -F total=1
  local x
  for x in "$@"; do
    (( total *= x ))
  done
  (( REPLY = total ))
}
functions -M prod 1 -1 prod

min() {
  (( $# )) || { print -u2 "min: no data"; return 1 }
  local -F result=$1
  local x
  for x in "$@"; do
    (( x < result )) && (( result = x ))
  done
  (( REPLY = result ))
}
functions -M min 1 -1 min

max() {
  (( $# )) || { print -u2 "max: no data"; return 1 }
  local -F result=$1
  local x
  for x in "$@"; do
    (( x > result )) && (( result = x ))
  done
  (( REPLY = result ))
}
functions -M max 1 -1 max

# Usage: `mean(1,2,3,4)`.
mean() {
  (( $# )) || { print -u2 "mean: no data"; return 1 }
  sum "$@"
  (( REPLY = REPLY / float($#) ))
}
functions -M mean 1 -1 mean # math name, min args = 1, max = -1 (no limit)

# Welford's algorithm avoids subtracting large, nearly equal squared values. `$1` is the
# degrees-of-freedom correction: 1 for sample variance, 0 for population variance.
_math_variance() {
  local -i correction=$1 n=0
  shift
  (( $# > correction )) || { print -u2 "variance: insufficient data"; return 1 }
  local -F average=0 m2=0 delta=0
  local x
  for x in "$@"; do
    (( n++ ))
    (( delta = x - average ))
    (( average += delta / n ))
    (( m2 += delta * (x - average) ))
  done
  (( REPLY = m2 / (n - correction) ))
}

# Sample variance and standard deviation require at least two observations (divide by n-1).
var() { _math_variance 1 "$@" }
functions -M var 2 -1 var
stdev() {
  var "$@" || return
  (( REPLY = sqrt(REPLY) ))
}
functions -M stdev 2 -1 stdev

# Population variants divide by n; a single observation has variance and stdev zero.
varp() { _math_variance 0 "$@" }
functions -M varp 1 -1 varp
stdevp() {
  varp "$@" || return
  (( REPLY = sqrt(REPLY) ))
}
functions -M stdevp 1 -1 stdevp

# Most frequent number; ties (including all-unique data) return the smallest number.
mode() {
  (( $# )) || { print -u2 "mode: no data"; return 1 }
  local -a sorted=( ${(f)"$(printf '%s\n' "$@" | sort -g)"} )
  local -F previous=$sorted[1] result=$sorted[1]
  local -i count=0 best=0
  local x
  for x in "${sorted[@]}"; do
    if (( x == previous )); then
      (( count++ ))
    else
      count=1
      (( previous = x ))
    fi
    if (( count > best )); then
      best=$count
      (( result = x ))
    fi
  done
  (( REPLY = result ))
}
functions -M mode 1 -1 mode

# Usage: `percentile(p,1,2,3)`, where p is such that the function returns the pth percentile of the
# remaining arguments, using the interpolation method.
percentile() {
  local -F p=$1
  shift
  (( p >= 0 && p <= 100 )) || { print -u2 "percentile: p must be 0-100"; return 1 }
  (( $# )) || { print -u2 "percentile: no data"; return 1 }

  local -a s=( ${(f)"$(printf '%s\n' "$@" | sort -g)"} )
  local -F i=$(( p / 100 * ($# - 1) + 1 ))
  local -i lo=$(( int(i) ))
  local -i hi=$(( lo < $# ? lo + 1 : lo ))
  local -F frac=$(( i - lo ))
  (( REPLY = s[lo] + frac * (s[hi] - s[lo]) )) # zsh arrays are 1-based
}
functions -M percentile 2 -1 percentile

# As with percentile, but uses the exact-rank mathod (returns data value at sorted position
# ceil(p*n/100)).
percentile_rank() {
  local -F p=$1
  shift
  (( p > 0 && p <= 100 )) || {
    print -u2 "percentile_rank: p must be greater than 0 and at most 100"
    return 1
  }
  (( $# )) || { print -u2 "percentile_rank: no data"; return 1 }

  local -a s=( ${(f)"$(printf '%s\n' "$@" | sort -g)"} )
  # Multiply before dividing to avoid rounding e.g. 7/100*100 just above 7.
  local -i rank=$(( ceil(p * $# / 100.0) ))
  (( REPLY = float(s[rank]) ))
}
functions -M percentile_rank 2 -1 percentile_rank

p99() { percentile 99 "$@" }
functions -M p99 1 -1 p99
p95() { percentile 95 "$@" }
functions -M p95 1 -1 p95
p90() { percentile 90 "$@" }
functions -M p90 1 -1 p90
p75() { percentile 75 "$@" }
functions -M p75 1 -1 p75
p50() { percentile 50 "$@" }
functions -M p50 1 -1 p50
p25() { percentile 25 "$@" }
functions -M p25 1 -1 p25
p10() { percentile 10 "$@" }
functions -M p10 1 -1 p10
p5() { percentile 5 "$@" }
functions -M p5 1 -1 p5
p1() { percentile 1 "$@" }
functions -M p1 1 -1 p1

q3() { p75 "$@" }
functions -M q3 1 -1 q3
q2() { p50 "$@" }
functions -M q2 1 -1 q2
q1() { p25 "$@" }
functions -M q1 1 -1 q1

median() { p50 "$@" }
functions -M median 1 -1 median
