# Capture helpers for a fresh command in the interpreter running this export.
_shellify_newline='
'
if [ -n "${ZSH_VERSION-}" ] && (builtin emulate zsh) >/dev/null 2>&1; then
  export _SHELLIFY_SHELL=zsh _SHELLIFY_SHELL_KIND=zsh
  export _SHELLIFY_CONTEXT="$(functions)$_shellify_newline$(alias -L)$_shellify_newline$(alias -Ls)"
elif [ -n "${BASH_VERSION-}" ] && (builtin declare -p BASH_VERSION) >/dev/null 2>&1; then
  export _SHELLIFY_SHELL="$BASH" _SHELLIFY_SHELL_KIND=bash
  export _SHELLIFY_CONTEXT="shopt -s expand_aliases$_shellify_newline$(declare -f)$_shellify_newline$(alias -p)"
else
  export _SHELLIFY_SHELL=/bin/sh _SHELLIFY_SHELL_KIND=sh
  export _SHELLIFY_CONTEXT="${_SHELLIFY_STATIC_CONTEXT-}"
fi
unset _shellify_newline
