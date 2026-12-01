const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {AgentRuntime}=require('../src/core/runtime');
const {AgentError,SenderResourceError,failureReport}=require('../src/core/errors');
async function until(fn){const end=Date.now()+3000;while(Date.now()<end){if(fn())return;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail('runtime timeout');}
function setup({snapshot,claim,action,browser}={}) {
  const socket=new EventEmitter();socket.sessionId=null;socket.start=()=>{socket.sessionId='session';socket.emit('ready',{sessionId:'session'});};socket.close=()=>{socket.sessionId=null;socket.emit('offline');};
  const api={sessionId:null,setSession(id){this.sessionId=id;},snapshot:snapshot||(async()=>({protocolVersion:1,accountName:'Fixture',active:[]})),claim:claim||(async()=>({job:null})),action:action||(async()=>{}),context:async()=>({search:{limit:1},progress:{savedCount:0,processedCount:0,nextBatchOrdinal:0}})};
  return {socket,api,runtime:new AgentRuntime({socket,api,browser:browser||{health:async()=>({lanes:['search']}),async *search(){},close:async()=>{}},pollMs:10000,renewMs:10})};
}

test('only an explicit sender resource failure is eligible for sender health',()=>{
  for(const code of ['CANCEL_REQUESTED','STALE_LEASE','EXECUTION_TIMEOUT','STALE_SESSION','HTTP_TIMEOUT','HTTP_UNAVAILABLE','RATE_LIMITED','OBSOLETE','INVALID_RUNTIME_INPUT','EFFECT_CONFLICT','RESULT_RECONCILIATION_REQUIRED','BROWSER_CLOSED','LOCAL_EXECUTION_FAILED','SENDER_UNAVAILABLE']) {
    assert.equal('localFailure' in failureReport(new AgentError(code,409)),false,code);
  }
  for(const status of [401,403,404,409,429,503])assert.equal('localFailure' in failureReport(new AgentError('BROWSER_CLOSED',status)),false);
  assert.equal('localFailure' in failureReport(new Error('browser timeout')),false);
  assert.deepEqual(failureReport(new SenderResourceError('BROWSER_CLOSED')),{code:'TRANSIENT',localFailure:'BROWSER_CLOSED'});
});

test('real runtime reports cancellations, Cloud 409 and network errors without sender penalties',async t=>{
  const cases=[new AgentError('CANCEL_REQUESTED',409),new AgentError('STALE_LEASE',409),new AgentError('CLOUD_CONFLICT',409),new AgentError('HTTP_UNAVAILABLE'),new AgentError('HTTP_TIMEOUT'),new SenderResourceError('CHROME_UNAVAILABLE')];
  for(const error of cases) await t.test(`${error.code}:${error.source}`,async()=>{
    let report;
    const pair=setup({action:async(_job,action,body)=>{
      if(action==='fail'){report=body;return {job:{status:'queued'}};}
      return {job:{status:'running',updated_at:'2020-01-01T00:00:00Z',leasedUntil:'2020-01-01T00:01:30Z'}};
    }});
    pair.runtime.executors.search=async()=>{throw error;};
    await pair.runtime.start();await until(()=>pair.runtime.online);
    pair.runtime.launch({id:'fixture',attemptId:'attempt',lane:'search',type:'search'});
    await until(()=>pair.runtime.active.size===0);
    assert.ok(report);
    assert.equal(report.localFailure,error instanceof SenderResourceError?'CHROME_UNAVAILABLE':undefined);
    await pair.runtime.stop();
  });
});
test('failed initial snapshot retries while socket stays online; unsupported protocol fails closed',async()=>{
  let snapshots=0;
  const first=setup({snapshot:async()=>{if(++snapshots===1)throw new AgentError('HTTP_TIMEOUT');return {protocolVersion:1,active:[]};}});
  await first.runtime.start();await until(()=>first.runtime.needsSnapshot);first.runtime.poll();await until(()=>first.runtime.online);await first.runtime.stop();
  const second=setup({snapshot:async()=>({protocolVersion:2})});await second.runtime.start();await until(()=>second.runtime.reason==='PROTOCOL_INCOMPATIBLE');assert.equal(second.runtime.online,false);assert.equal(second.socket.sessionId,null);await second.runtime.stop();
});
test('lost claim is reconciled from Cloud before another claim, using the same valid attempt',async()=>{
  let claims=0,complete=false,snapshots=0;
  const job={id:'fixture',attemptId:'attempt',lane:'search',type:'search',currentSession:true};
  const pair=setup({claim:async()=>{claims++;throw new AgentError('HTTP_TIMEOUT');},snapshot:async()=>({protocolVersion:1,active:++snapshots===1?[]:[job]}),action:async(_job,kind)=>{
    if(kind==='complete')complete=true;
    return {job:{status:kind==='complete'?'completed':'running',updated_at:'2020-01-01T00:00:00Z',leasedUntil:'2020-01-01T00:01:30Z'}};
  }});
  await pair.runtime.start();await until(()=>pair.runtime.needsSnapshot);pair.runtime.poll();await until(()=>complete);
  assert.equal(claims,1);await pair.runtime.stop();
});
test('disconnect fences active work and browser failure never invokes a second effect',async()=>{
  let release,failures=0;
  const pair=setup({claim:async()=>({job:null}),action:async(_job,kind)=>{if(kind==='fail')failures++;return {job:{status:'running',updated_at:'2020-01-01T00:00:00Z',leasedUntil:'2020-01-01T00:01:30Z'}};},browser:{health:async()=>({lanes:['search']}),async *search(_context,{live}){await new Promise(resolve=>{release=resolve;});live();},close:async()=>{}}});
  await pair.runtime.start();await until(()=>pair.runtime.online);pair.runtime.launch({id:'fixture',attemptId:'attempt',lane:'search',type:'search'});await until(()=>release);pair.socket.close();release();await until(()=>pair.runtime.active.size===0);assert.equal(failures,0);await pair.runtime.stop();
});
test('start replay uses current Cloud time and refuses a nearly expired lease before browser work',async()=>{
  let executions=0,failures=0;
  const pair=setup({action:async(_job,kind)=>{if(kind==='fail')failures++;return {job:{status:'running',updated_at:'2020-01-01T00:00:00Z',serverTime:'2020-01-01T00:01:29.500Z',leasedUntil:'2020-01-01T00:01:30Z'}};},browser:{health:async()=>({lanes:['search']}),async *search(){executions++;},close:async()=>{}}});
  await pair.runtime.start();await until(()=>pair.runtime.online);pair.runtime.launch({id:'fixture',attemptId:'attempt',lane:'search',type:'search'});await until(()=>failures===1);assert.equal(executions,0);await pair.runtime.stop();
});
