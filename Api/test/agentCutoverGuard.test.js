const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLegacyWorkerAbsent } = require('../src/services/agentCutoverGuard');

test('probe acquires and unlocks immediately on the same reserved connection', async () => {
  const calls=[];
  const client={query:async sql=>{calls.push(sql);return {rows:[sql.includes('try_')?{acquired:true}:{unlocked:true}]};},release:error=>calls.push(error?'destroy':'release')};
  const db={connect:async()=>{calls.push('connect');return client;},query:()=>assert.fail('pool.query forbidden')};
  await assertLegacyWorkerAbsent({db,workspaceId:'1'});
  assert.deepEqual(calls,['connect','SELECT pg_try_advisory_lock_shared(741007,1) AS acquired','SELECT pg_advisory_unlock_shared(741007,1) AS unlocked','release']);
});
test('busy, acquire failure and unconfirmed unlock fail closed and discard indeterminate connections', async () => {
  for(const mode of ['busy','acquire-error','unlock-error','unlock-false']) {
    const calls=[];
    const db={connect:async()=>({query:async sql=>{
      calls.push(sql);
      if(sql.includes('try_')) {if(mode==='acquire-error')throw new Error('private');return {rows:[{acquired:mode!=='busy'}]};}
      if(mode==='unlock-error')throw new Error('private');return {rows:[{unlocked:mode!=='unlock-false'}]};
    },release:error=>calls.push(error?'destroy':'release')})};
    await assert.rejects(assertLegacyWorkerAbsent({db,workspaceId:'1'}),{status:503});
    assert.equal(calls.at(-1),mode==='busy'||mode==='acquire-error' ? mode==='busy'?'release':'destroy':'destroy');
  }
  await assertLegacyWorkerAbsent({db:{connect:()=>assert.fail()},workspaceId:'9001'});
});
