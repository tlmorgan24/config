const aliases = { sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript',
  js: 'javascript', jsx: 'javascriptreact', ts: 'typescript', tsx: 'typescriptreact',
  py: 'python', cs: 'csharp', 'c#': 'csharp', 'c++': 'cpp', yml: 'yaml',
  javascriptjsx: 'javascriptreact', 'javascript.jsx': 'javascriptreact',
  'typescript.tsx': 'typescriptreact', text: 'plaintext' };
const languageID = id => aliases[id] || id || 'plaintext';
const markup = new Set(['html', 'xml', 'xsl', 'svg', 'vue', 'svelte', 'astro',
  'javascriptreact', 'typescriptreact', 'php', 'handlebars', 'razor']);

const known = new Set([...Object.values(aliases), ...markup, 'go', 'python', 'javascript',
  'typescript', 'json', 'jsonc', 'c', 'cpp', 'csharp', 'java', 'rust', 'swift', 'kotlin',
  'dart', 'ruby', 'perl', 'r', 'yaml', 'toml', 'dockerfile', 'powershell', 'css', 'scss',
  'less', 'sql', 'lua', 'ini', 'markdown', 'plaintext']);
module.exports = { languageID, markup, known };
