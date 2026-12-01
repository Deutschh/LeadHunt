require('../helpers/safeTestEnvironment');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {startInstalledSmoke}=require('../helpers/stage8InstalledHarness');

test('installed approved candidate: real search, extended lease, incremental receipts and eight duplicates before ninth new candidate',async t=>{
  let smoke;const lines=[];
  try{
    smoke=await startInstalledSmoke({checkpoint:'search',write:line=>lines.push(line)});
    assert.equal((await smoke.status()).counts.empty,true);
    assert.throws(()=>smoke.runSearch('search-duplicates'),/SEARCH_PRIMARY_REQUIRED/);
    const flight=smoke.runSearch('search');assert.equal(smoke.runSearch('search'),flight);
    const primary=await flight;
    assert.equal(primary.savedCount,33);assert.equal(primary.receipts.length,2);assert.ok(primary.renewals.length>=1);
    assert.equal(primary.complete.sessionId,primary.sessionId);assert.equal(primary.complete.attemptId,primary.attemptId);
    const duplicates=await smoke.runSearch('search-duplicates');
    assert.equal(duplicates.savedCount,1);assert.equal(duplicates.processedCount,9);
    assert.deepEqual(duplicates.examinedOrder,Array.from({length:9},(_,i)=>'fixture-search-duplicates-'+(i+1)));
    assert.deepEqual(duplicates.acceptedIds,['fixture-search-duplicates-9']);assert.equal(duplicates.duplicateIds.length,8);
    const final=await smoke.status();assert.equal(final.checkpoint,'SEARCH_SUITE_CONFIRMED');
    assert.deepEqual(final.counts,{jobs:2,attempts:2,effects:3,empty:false});
    assert.equal(final.cleanMachine,false);assert.equal(final.gateBApproved,false);
    assert.ok(fs.existsSync(smoke.root));await smoke.focus();
    assert.equal((await smoke.runSearch('search')).jobId,primary.jobId);
    assert.deepEqual((await smoke.status()).counts,final.counts);
    t.diagnostic(JSON.stringify({primary,duplicates,testType:final.testType,cleanMachine:false,gateBApproved:false}));
  }catch(error){t.diagnostic(lines.slice(-8).join('\n'));if(error.diagnostics)t.diagnostic(JSON.stringify(error.diagnostics));throw error;}
  finally{if(smoke){const root=smoke.root;await smoke.cleanup();await smoke.cleanup();assert.equal(fs.existsSync(root),false);}}
});
