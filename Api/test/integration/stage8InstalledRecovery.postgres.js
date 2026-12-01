require('../helpers/safeTestEnvironment');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {startInstalledSmoke}=require('../helpers/stage8InstalledHarness');

for(const selection of [['a'],['b'],['c'],['a','b','c']])test('installed recovery '+selection.join(' → ')+' starts in a fresh fixture',{timeout:1600000},async t=>{
  let smoke;const lines=[];
  try{
    smoke=await startInstalledSmoke({checkpoint:'recovery',recoverySelection:selection,write:line=>{lines.push(line);if(line.startsWith('[CHECKPOINT]'))t.diagnostic(line);}});
    assert.equal((await smoke.status()).counts.empty,true);
    for(const kind of selection){const task=smoke.runRecovery(kind);assert.equal(smoke.runRecovery(kind),task);const evidence=await task;
      assert.equal(evidence.jobStatus,'completed');assert.equal(evidence.leadCount,33);assert.notEqual(evidence.oldSessionId,evidence.newSessionId);assert.notEqual(evidence.oldAttemptId,evidence.newAttemptId);
      if(kind==='c')assert.ok(Object.values(evidence.retryDelta).every(n=>n===0));
    }
    const final=await smoke.status();assert.equal(final.checkpoint,'RECOVERY_SUITE_CONFIRMED');assert.equal(final.cleanMachine,false);assert.equal(final.gateBApproved,false);
    assert.equal(final.counts.jobs,selection.length);assert.equal(final.counts.attempts,selection.length*2);assert.equal(final.counts.effects,selection.reduce((sum,k)=>sum+(k==='b'?3:2),0));
    assert.ok(fs.existsSync(smoke.root));
  }catch(error){t.diagnostic(lines.slice(-10).join('\n'));if(error.diagnostics)t.diagnostic(JSON.stringify(error.diagnostics));throw error;}
  finally{if(smoke){const root=smoke.root;await smoke.cleanup();await smoke.cleanup();assert.equal(fs.existsSync(root),false);}}
});
