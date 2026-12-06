const fs = require('node:fs');
const path = require('node:path');

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function createSignals(directory) {
  return {
    send(name) {
      fs.writeFileSync(path.join(directory, name), 'ready');
    },

    async wait(name, timeout = 90000) {
      const deadline = Date.now() + timeout;

      while (!fs.existsSync(path.join(directory, name))) {
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for ${name}`);
        }
        await pause(20);
      }
    },
  };
}

module.exports = { createSignals, pause };
