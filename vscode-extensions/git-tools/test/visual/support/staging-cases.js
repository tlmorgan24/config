const cases = [];

for (const baseline of [
  ...(process.env.HUNK_COMMAND_CHECK ? ['normal'] : []),
  'index', 'empty-index', 'head', 'latest-commit', 'historical-commit', 'historical-ref',
]) {
  for (const inline of [false, true]) {
    for (const action of ['Stage', 'Revert']) {
      for (const selection of [false, true]) {
        const scope = selection ? 'Selection' : 'Block';
        cases.push({
          baseline, inline, action, selection,
          name: `${baseline}-${inline ? 'inline' : 'split'}-${action.toLowerCase()}-${scope.toLowerCase()}`,
          label: `${action} ${scope}`,
        });
      }
    }
  }
}

module.exports = cases;
