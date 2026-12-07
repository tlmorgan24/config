exports.resolve = (vscode) => {
  const layout = vscode.workspace.getConfiguration('gitTools').get('blameLayout', 'inline');
  return layout === 'gutter' ? 'gutter' : 'inline';
};
