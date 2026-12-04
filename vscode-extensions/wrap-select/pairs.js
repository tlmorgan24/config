// copy.sh bundles the canonical parser into the VSIX; source checkouts use it directly.
const fs = require('node:fs');
module.exports = require(fs.existsSync(`${__dirname}/shared/pairs.js`)
  ? './shared/pairs' : '../../.local/share/text-editing/pairs');
