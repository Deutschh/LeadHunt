const { RuntimeError, workspace } = require('./jobPolicy');

// A checked-out connection owns the complete session-lock probe. Never use
// pool.query here: even an indeterminate acquire must be cleaned up/destroyed.
async function assertLegacyWorkerAbsent({ db, workspaceId }) {
  workspace(workspaceId);
  if (workspaceId !== '1') return;
  let client, acquired = false, uncertain = false, failure;
  try {
    client = await db.connect();
    uncertain = true;
    // Shared probes may overlap each other; the legacy runner holds the
    // conflicting exclusive lock. A Cloud probe must not look like a Worker.
    acquired = (await client.query('SELECT pg_try_advisory_lock_shared(741007,1) AS acquired')).rows[0]?.acquired === true;
    uncertain = false;
    if (!acquired) throw new RuntimeError('LEGACY_WORKER_ACTIVE', 503);
  } catch (error) {
    failure = error instanceof RuntimeError ? error : new RuntimeError('CUTOVER_UNAVAILABLE', 503);
  } finally {
    if (client) {
      if (acquired || uncertain) {
        try {
          const unlocked = (await client.query('SELECT pg_advisory_unlock_shared(741007,1) AS unlocked')).rows[0]?.unlocked;
          if (unlocked !== true && acquired) throw new Error('unlock not confirmed');
        } catch {
          uncertain = true;
          failure = new RuntimeError('CUTOVER_UNAVAILABLE', 503);
        }
      }
      client.release(uncertain ? new Error('Discard indeterminate lock connection') : undefined);
    }
  }
  if (failure) throw failure;
}

module.exports = { assertLegacyWorkerAbsent };
