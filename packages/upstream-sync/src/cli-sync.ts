import { runSyncUpstream } from './sync-upstream.js';

runSyncUpstream().catch((err) => {
  console.error('[sync:upstream] Failed:', err);
  process.exit(1);
});
