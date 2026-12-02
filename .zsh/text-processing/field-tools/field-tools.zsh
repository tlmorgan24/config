# --fields activates shuffle-compatible key selection. Without it, native options retain
# their meanings and are passed through unchanged. uniq also accepts -g/--global without --fields.
typeset -g _FIELD_TOOLS_DIR=${${(%):-%x}:A:h}
# Only look for possible wrapper options here; Python handles operands and `--` precisely.
# This keeps ordinary calls native without duplicating the option parser in Zsh.
sort() {
  local arg
  for arg in "$@"; do
    case $arg in
      --fields|--fields=*)
        command python3 "$_FIELD_TOOLS_DIR/field-tools.py" sort "$@"
        return ;;
    esac
  done
  command sort "$@"
}
uniq() {
  local arg
  for arg in "$@"; do
    case $arg in
      --fields|--fields=*|--global|--global=*|-g*|-[^-]*g*)
        command python3 "$_FIELD_TOOLS_DIR/field-tools.py" uniq "$@"
        return ;;
    esac
  done
  command uniq "$@"
}
