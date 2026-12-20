# Keep ordinary curl invocations native; the helper parses option/value boundaries before
# recognising --wf/--waterfall. Resolve paths relative to this file so the checkout works before installation.
typeset -g _CURL_WATERFALL_DIR=${${(%):-%x}:A:h}/../.local/share/waterfall
curl() {
  local arg
  for arg in "$@"; do
    if [[ $arg == --wf || $arg == --waterfall ]]; then
      command python3 "$_CURL_WATERFALL_DIR/curl_waterfall.py" "$@"
      return
    fi
  done
  command curl "$@"
}
