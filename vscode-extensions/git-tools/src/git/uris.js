exports.workingUri = (uri) => {
  if (uri.scheme === 'file') return uri;
  if (uri.scheme !== 'git') return;

  try {
    // Git URIs can have a display suffix; the query holds the actual path.
    const { path } = JSON.parse(uri.query);

    if (typeof path === 'string' && path.startsWith('/')) {
      return uri.with({ scheme: 'file', path, query: '', fragment: '' });
    }
  } catch {
    // An unfamiliar URI must not open an unrelated working file.
  }
};
