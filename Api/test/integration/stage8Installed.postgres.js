require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {startInstalledSmoke}=require('../helpers/stage8InstalledHarness');

test('installed executable: normal/test coexistence, both duplicate locks, DPAPI and zero-job heartbeat checkpoint',async t=>{
  const lines=[];let smoke;
  try {
    smoke=await startInstalledSmoke({write:line=>lines.push(line)});
    const evidence=await smoke.status();
    assert.equal(evidence.checkpoint,'HEARTBEAT_CONFIRMED');
    assert.equal(evidence.testType,'installed-development-host');assert.equal(evidence.cleanMachine,false);assert.equal(evidence.gateBApproved,false);
    assert.ok(evidence.singleInstance.coexistence&&evidence.singleInstance.normalDuplicateBlocked&&evidence.singleInstance.testDuplicateBlocked);
    assert.notEqual(evidence.sessionId,evidence.provisioningSessionId);
    assert.ok(evidence.runtimeReadyObserved&&evidence.readyConfirmedByClient&&evidence.heartbeatPersisted&&evidence.snapshotHttp200);
    assert.equal(evidence.counts.empty,true);
    await smoke.focus();
  }catch(error){if(error.diagnostics)t.diagnostic(JSON.stringify(error.diagnostics));throw error;}
  finally{if(smoke){const root=smoke.root;await smoke.cleanup();assert.equal(fs.existsSync(root),false);}}
});
