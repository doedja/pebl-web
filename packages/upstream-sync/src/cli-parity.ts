import { runCheckParity } from './check-parity.js';

runCheckParity()
  .then((report) => {
    if (report.summary.total === 0 || report.summary.missing > 0) {
      process.exitCode = 1;
    }
  })
  .catch((err) => {
    console.error('[check:parity] Failed:', err);
    process.exit(1);
  });
