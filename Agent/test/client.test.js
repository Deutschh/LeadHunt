const test = require('node:test');
const assert = require('node:assert/strict');
const { LeadHuntApiClient, cloudOrigin } = require('../src/core/apiClient');
const { createExecutors } = require('../src/core/executors');
const { safeCode, AgentError } = require('../src/core/errors');
const credential = require('node:crypto').randomBytes(32).toString('base64url');
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('TLS is mandatory; explicit test permits only exact loopback HTTP origins', () => {
  assert.equal(cloudOrigin('https://example.test'), 'https://example.test');
  for (const value of ['http://example.test','http://127.0.0.1','https://user:pass@example.test','https://example.test/path','https://example.test?x=1','file:///a']) assert.throws(() => cloudOrigin(value));
  assert.equal(cloudOrigin('http://127.0.0.1:3001', true), 'http://127.0.0.1:3001');
  assert.throws(() => cloudOrigin('http://127.0.0.1.evil.test', true));
  assert.throws(() => new LeadHuntApiClient({ origin: 'https://example.test' }));
});

test('client authenticates session, serializes, forbids redirects and bounds responses', async () => {
  let request;
  const api = new LeadHuntApiClient({ origin:'https://example.test', credential, fetchImpl: async (url, input) => { request = {url,input}; return json({job:null}); } });
  await assert.rejects(api.claim('search'), { code:'DEVICE_OFFLINE' }); api.setSession('session');
  assert.deepEqual(await api.claim('search'), {job:null});
  assert.equal(request.url,'https://example.test/api/agent/jobs/claim');
  assert.equal(request.input.headers.Authorization,`Bearer ${credential}`);
  assert.equal(request.input.headers['X-LeadHunt-Runtime-Session'],'session');
  assert.equal(request.input.redirect,'error'); assert.equal(request.input.body,'{"lane":"search"}');
  api.fetch = async () => json({ giant:'x'.repeat(70000) }); await assert.rejects(api.snapshot(), {code:'INVALID_RESPONSE'});
  api.fetch = async () => new Response('private browser error'); await assert.rejects(api.snapshot(), {code:'INVALID_RESPONSE'});
});

test('client never retries HTTP mutations blindly; status errors and timeouts are sanitized', async () => {
  const api = new LeadHuntApiClient({origin:'https://example.test',credential}); api.setSession('session');
  for (const status of [401,403,404,409,413,429,503]) {
    api.notBefore=0;
    let calls = 0; api.fetch = async () => { calls++; return json({code:'CONTROLLED_ERROR',error:'private'},status); };
    await assert.rejects(api.claim('search'), {status,code:'CONTROLLED_ERROR'}); assert.equal(calls,1);
  }
  api.notBefore=0;
  api.fetch = async (_url, {signal}) => new Promise((_resolve,reject) => signal.addEventListener('abort', () => reject(new Error('private')), {once:true}));
  await assert.rejects(api.request('GET','/runtime',undefined,{timeoutMs:5}), {code:'HTTP_TIMEOUT'});
  assert.equal(safeCode(new Error('private text')),'LOCAL_EXECUTION_FAILED');
});
test('429 honors Retry-After without issuing another request',async()=>{
  let calls=0;
  const api=new LeadHuntApiClient({origin:'https://example.test',credential,fetchImpl:async()=>{calls++;return new Response(JSON.stringify({code:'RATE_LIMITED'}),{status:429,headers:{'Content-Type':'application/json','Retry-After':'10'}});}});api.setSession('session');
  await assert.rejects(api.snapshot(),{status:429});await assert.rejects(api.snapshot(),{status:429});assert.equal(calls,1);
});

test('lost begin never sends, acknowledged segments skip, ack retries without another send', async () => {
  const calls=[]; let ackCalls=0;
  const browser={conversation:async()=>({observe:async()=>null,send:async()=>calls.push('send'),close:async()=>calls.push('close')})};
  const api={effect:async(_job,_ordinal,action)=>{calls.push(action); if(action==='begin')throw new AgentError('HTTP_TIMEOUT');}};
  const execute=createExecutors({api,browser}).automation;
  await assert.rejects(execute({}, {segments:['private']},()=>{}));
  assert.deepEqual(calls,['begin','close']); calls.length=0;
  api.effect=async(_job,ordinal,action)=>{
    calls.push(action);
    if(action==='begin')return ordinal===0 ? {execute:false,status:'acknowledged'} : {execute:true};
    if(++ackCalls===1)throw new AgentError('HTTP_TIMEOUT'); return {status:'acknowledged'};
  };
  await execute({}, {segments:['old','new']},()=>{});
  assert.equal(calls.filter(c=>c==='send').length,1); assert.equal(ackCalls,2);
});

test('search resumes at Cloud ordinal, replays exact lost batch and respects limits', async () => {
  let calls=0; const bodies=[];
  const api={batch:async(_job,ordinal,items)=>{calls++;bodies.push(JSON.stringify({ordinal,items}));if(calls===1)throw new AgentError('HTTP_TIMEOUT');return {progress:{nextBatchOrdinal:ordinal+1,processedCount:33,savedCount:2}};}};
  const browser={async *search(){yield {name:'fixture'};}};
  await createExecutors({api,browser}).search({}, {search:{limit:2},progress:{nextBatchOrdinal:1,processedCount:32,savedCount:1}},()=>{});
  assert.equal(calls,2); assert.equal(bodies[0],bodies[1]); assert.equal(JSON.parse(bodies[0]).ordinal,1);
});
