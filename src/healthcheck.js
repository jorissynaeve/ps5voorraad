'use strict';
// Docker healthcheck: de hoofdlus schrijft na elke controle een heartbeat-bestand.
const fs = require('fs');
const interval = Math.max(0, Number(process.env.CHECK_INTERVAL_SECONDS) || 0);
const file = process.env.HEARTBEAT_FILE || '/data/heartbeat';
try {
  const age = Date.now() - fs.statSync(file).mtimeMs;
  process.exit(age < (interval * 3 + 300) * 1000 ? 0 : 1);
} catch {
  process.exit(1);
}
