# Keep ordinary searches native. The helper distinguishes --prose from option values and paths.
typeset -g _RG_PROSE_DIR=${${(%):-%x}:A:h}
function rg {
  local arg
  for arg in "$@"; do
    if [[ $arg == --prose ]]; then
      command python3 "$_RG_PROSE_DIR/rg-prose.py" "$@"
      return
    fi
  done
  command rg "$@"
}
