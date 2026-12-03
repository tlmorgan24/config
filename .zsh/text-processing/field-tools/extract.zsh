# Private byte-safe transport of shuffle's selected fields, original body, and separator.
emulate -L zsh
source "${${(%):-%x}:A:h}/../p/p.zsh"
source "${${(%):-%x}:A:h}/../shuffle/shuffle.zsh"
local mode=error trim=0 code rs
local -a files=()
local -x SH_ORDER SH_MODE SH_TRIM SH_F SH_S SH_E SH_FO SH_SO SH_EO SH_RO
local -x SH_HAS_FO SH_HAS_SO SH_HAS_EO SH_HAS_RO
if [[ $1 == --shuffle ]]; then
  shift
  local -x SH_HAS_SORT=0 SH_HAS_UNIQ=0 SH_SORT= SH_UNIQ=
  _shuffle_prepare_combined "$@" || exit
else
  _shuffle_prepare_keys "$@" || exit
fi
# Generated extraction code needs the reader, with no interactive shell state or temp files.
local _p_portable=1
_p_run -l -R"$rs" -- "$code" -- "${files[@]}"
