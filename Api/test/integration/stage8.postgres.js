require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const http=require('node:http');
const express=require('express');
const {Pool}=require('pg');
const {io}=require('socket.io-client');
const {startLocalPostgres}=require('../helpers/localPostgres');
const {createRuntimeRepository}=require('../../src/repositories/runtimeRepository');
const {createJobService}=require('../../src/services/jobService');
const {createAgentJobRouter,createAgentRuntimeRouter}=require('../../src/routes/jobRoutes');
const {createRequireDeviceContext}=require('../../src/middleware/requireDeviceContext');
const {attachRuntimeSocketServer}=require('../../src/socket/runtimeSocketServer');
const {assertLegacyWorkerAbsent}=require('../../src/services/agentCutoverGuard');
const {LeadHuntApiClient}=require('../../../Agent/src/core/apiClient');
const {AgentSocketClient}=require('../../../Agent/src/core/socketClient');
const {AgentRuntime}=require('../../../Agent/src/core/runtime');
const P=require('../../src/services/jobPolicy');
const payload={niche:'Fixture',location:'Fixture City',limit:10,minRating:0,minReviews:0,websiteFilter:'any'};
const item=(suffix='01')=>({name:'Synthetic fixture',phone:`55119999999${suffix}`,hasWebsite:false,niche:'Fixture',rating:4,neighborhood:'Fixture',reviewsCount:10});
async function eventually(fn,timeout=6000) {const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,25));}assert.fail('condition timeout');}

test('Stage 8 API-only contracts and real Agent runtime against disposable Cloud',async t=>{
  const local=await startLocalPostgres();const db=new Pool({...local.config,max:20});
  t.after(async()=>{await db.end();await local.stop();});
  await db.query("INSERT INTO workspaces(id,slug,name,account_status) VALUES(9001,'stage8-b','Synthetic B','active')");
  const runtime=createRuntimeRepository({db}),tokens=[],contexts=[];
  for(const ws of ['1','9001']) {
    const token=randomBytes(32).toString('base64url');tokens.push(token);
    await db.query("INSERT INTO devices(id,workspace_id,token_digest,token_expires_at) VALUES($1,$2,$3,clock_timestamp()+interval '1 hour')",[randomUUID(),ws,createHash('sha256').update(token).digest()]);
  }
  const app=express();app.use(express.json({limit:'32kb'}));const server=http.createServer(app);
  const socketServer=attachRuntimeSocketServer({httpServer:server,runtime,logger:{info(){}}});assert.equal(await socketServer.ready,true);
  const service=createJobService({db,authorizeConsumer:runtime.authorizeConsumer,onEvent:socketServer.notify,logger:{info(){}}});
  const authenticate=createRequireDeviceContext({runtime});
  app.use('/api/agent/jobs',createAgentJobRouter({service,authenticate,requestLimit:2000}));
  app.use('/api/agent',createAgentRuntimeRouter({service,authenticate}));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
  const sockets=[];
  t.after(async()=>{for(const socket of sockets)socket.disconnect();await socketServer.close();});
  const clients=[];
  for(let i=0;i<2;i++) {
    const socket=io(origin+'/agent',{auth:{deviceToken:tokens[i],agentVersion:'0.1.0'},transports:['websocket'],reconnection:false,autoConnect:false});sockets.push(socket);
    const info=await new Promise((resolve,reject)=>{socket.once('runtime:ready',resolve);socket.once('connect_error',reject);socket.connect();});
    await new Promise((resolve,reject)=>socket.timeout(2000).emit('runtime:heartbeat',{agentVersion:'0.1.0',status:'online',runtimeState:'idle'},(e,r)=>e?reject(e):r.ok?resolve():reject(new Error('heartbeat failed'))));
    contexts.push({...await runtime.authenticate(tokens[i]),sessionId:info.sessionId});
    const client=new LeadHuntApiClient({origin,credential:tokens[i],testMode:true});client.setSession(info.sessionId);clients.push(client);
  }
  const [a,b]=clients,[ca,cb]=contexts;
  const make=(ctx=ca,type='search',p=payload)=>service.create(ctx,{type,payload:p,idempotencyKey:randomUUID()});
  const dispatch=()=>db.query("UPDATE workspace_job_runtime SET next_dispatch_at=clock_timestamp()-interval '1 second',is_paused=false");
  await t.test('C1-C4 ownership, ingest receipt replay, forged identity, atomic rollback and completion',async()=>{
    const snapshot=await a.snapshot();assert.equal(snapshot.protocolVersion,1);assert.ok(snapshot.accountName);
    const job=await make();const foreign=await make(cb);await dispatch();
    const claim=(await a.claim('search')).job;assert.equal(claim.id,job.id);
    await a.action(claim,'start');const context=await a.context(claim);assert.equal(context.progress.nextBatchOrdinal,0);
    for(const operation of [()=>b.context(claim),()=>b.status(claim),()=>b.batch(claim,0,[item()]),()=>b.action(claim,'complete',{result:{}})]) await assert.rejects(operation(),{status:404});
    await assert.rejects(a.request('POST','/jobs/claim',{lane:'search',workspaceId:'9001'}),{status:400});
    await assert.rejects(a.batch(claim,1,[item()]),{status:409});
    const first=await a.batch(claim,0,[item()]);assert.equal(first.receipt.savedCount,1);
    assert.deepEqual(await a.batch(claim,0,[item()]),first);
    await assert.rejects(a.batch(claim,0,[item('02')]),{status:409});
    // Force the second write of a transaction to fail, after the lead insert.
    await db.query(`CREATE FUNCTION stage8_reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.ordinal=1 THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$`);
    await db.query('CREATE TRIGGER stage8_failure BEFORE INSERT ON job_effects FOR EACH ROW EXECUTE FUNCTION stage8_reject_receipt()');
    await assert.rejects(a.batch(claim,1,[item('02')]),{status:500});
    assert.equal((await db.query('SELECT 1 FROM leads WHERE workspace_id=1 AND phone=$1',[item('02').phone])).rowCount,0);
    await db.query('DROP TRIGGER stage8_failure ON job_effects');await db.query('DROP FUNCTION stage8_reject_receipt()');
    const second=await a.batch(claim,1,[item(),item('02')]);assert.equal(second.receipt.savedCount,1);
    const done=await a.action(claim,'complete',{result:{savedCount:999}});assert.equal(done.job.result_summary.savedCount,2);
    assert.equal((await a.action(claim,'complete',{result:{savedCount:999}})).job.status,'completed');
    assert.equal((await a.status(claim)).receipts.length,2);
    await assert.rejects(a.batch(claim,2,[item('03')]),{status:409});
    await service.cancel(cb,foreign.id);
  });
  await t.test('stale fencing, partial search recovery, per-workspace dedup and bounded input',async()=>{
    await dispatch();const created=await make();const job=(await a.claim('search')).job;assert.equal(job.id,created.id);await a.action(job,'start');
    await a.batch(job,0,[item('03')]);
    const replayed=await a.action(job,'start');assert.ok(Date.parse(replayed.job.serverTime)>Date.parse(replayed.job.updated_at));
    assert.ok(Date.parse(replayed.job.leasedUntil)-Date.parse(replayed.job.serverTime)<90000);
    await assert.rejects(a.batch(job,1,[{...item('04'),workspace_id:'9001'}]),{status:400});
    await assert.rejects(a.batch(job,1,Array.from({length:33},()=>item())),{status:400});
    await db.query("UPDATE jobs SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);
    await assert.rejects(a.batch(job,1,[item('04')]),{status:409});await service.recover();
    await db.query("UPDATE jobs SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);await dispatch();
    const retry=(await a.claim('search')).job;assert.notEqual(retry.attemptId,job.attemptId);await a.action(retry,'start');
    assert.equal((await a.context(retry)).progress.savedCount,1);
    await a.batch(retry,1,[item('04')]);await a.action(retry,'complete',{result:{}});
    await dispatch();await make(cb);const other=(await b.claim('search')).job;await b.action(other,'start');assert.equal((await b.batch(other,0,[item('03')])).receipt.savedCount,1);await b.action(other,'complete',{result:{}});
  });
  await t.test('C5/C6 observations, transactional activities and failures cannot duplicate',async()=>{
    await db.query("INSERT INTO automation_settings(workspace_id,is_active,start_hour,end_hour,min_interval_minutes,max_interval_minutes,daily_limit) VALUES(1,true,'00:00','00:00',1,1,1000)");
    const sender=(await db.query("INSERT INTO sending_numbers(workspace_id,label,phone_number,is_active,status,health_status,daily_limit,last_reset_at) VALUES(1,'Fixture','5511000000000',true,'active','healthy',1000,clock_timestamp()) RETURNING id")).rows[0];
    const makeSend=async()=>{
      const lead=(await db.query("INSERT INTO leads(workspace_id,name,phone,status,is_verified,is_ai_ready,custom_message,ai_prompt_angle) VALUES(1,'Fixture',$1,'pending',true,true,'synthetic message','human_consultative:test') RETURNING id",[randomUUID()])).rows[0];
      await make(ca,'send_message',{leadId:lead.id,sendingNumberId:sender.id,messageHash:P.fingerprint('synthetic message'),segmentCount:1});await dispatch();const job=(await a.claim('automation')).job;await a.action(job,'start');return {lead,job};
    };
    let {lead,job}=await makeSend();assert.deepEqual((await a.context(job)).segments,['synthetic message']);
    await a.action(job,'complete',{result:{outcome:'no_change'},observation:'reply_detected'});await a.action(job,'complete',{result:{outcome:'no_change'},observation:'reply_detected'});
    assert.equal((await db.query('SELECT status FROM leads WHERE id=$1',[lead.id])).rows[0].status,'responded');
    assert.equal((await db.query('SELECT 1 FROM lead_activities WHERE lead_id=$1',[lead.id])).rowCount,1);
    assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[sender.id])).rows[0].sent_today,0);
    ({lead,job}=await makeSend());await a.effect(job,0,'begin');
    await assert.rejects(a.action(job,'complete',{result:{},observation:'invalid_number'}),{status:409});
    await a.effect(job,0,'ack',{result:{outcome:'applied'}});await a.action(job,'complete',{result:{outcome:'applied'}});
    assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[sender.id])).rows[0].sent_today,1);
    ({lead,job}=await makeSend());await a.action(job,'fail',{code:'DEFINITIVE',localFailure:'CHROME_UNAVAILABLE'});
    await assert.rejects(a.action(job,'fail',{code:'DEFINITIVE',localFailure:'CHROME_UNAVAILABLE'}),{status:409});
    assert.equal((await db.query('SELECT consecutive_failures FROM sending_numbers WHERE id=$1',[sender.id])).rows[0].consecutive_failures,1);
  });
  await t.test('all eight receipts and 250 candidates are bounded and filters roll back the whole batch',async()=>{
    await dispatch();const made=await make(ca,'search',{...payload,limit:250});const job=(await a.claim('search')).job;assert.equal(job.id,made.id);await a.action(job,'start');
    let index=0;
    for(let ordinal=0;ordinal<8;ordinal++) {
      const candidates=Array.from({length:ordinal===7?26:32},()=>({...item(),phone:'55119'+String(++index).padStart(8,'0')}));
      const batch=await a.batch(job,ordinal,candidates);assert.equal(batch.progress.nextBatchOrdinal,ordinal+1);
    }
    assert.equal(index,250);await assert.rejects(a.batch(job,8,[item()]),{status:400});
    const done=await a.action(job,'complete',{result:{}});assert.equal(done.job.result_summary.processedCount,250);assert.equal(done.job.result_summary.savedCount,250);
    await dispatch();await make(ca,'search',{...payload,minRating:5});const filtered=(await a.claim('search')).job;await a.action(filtered,'start');
    const phone='5511988888888';await assert.rejects(a.batch(filtered,0,[{...item(),phone,rating:5},item()]),{status:400});
    assert.equal((await db.query('SELECT 1 FROM leads WHERE workspace_id=1 AND phone=$1',[phone])).rowCount,0);
    await a.action(filtered,'fail',{code:'DEFINITIVE'});
  });
  await t.test('legacy lock is refused and a successful probe leaves no session lock behind',async()=>{
    const reserved=await db.connect();
    try {await reserved.query('SELECT pg_advisory_lock(741007,1)');await assert.rejects(a.claim('search'),{status:503});await assert.rejects(runtime.authenticate(tokens[0]),{status:503});}
    finally {await reserved.query('SELECT pg_advisory_unlock(741007,1)');reserved.release();}
    await assertLegacyWorkerAbsent({db,workspaceId:'1'});
    assert.equal((await db.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=741007 AND objid=1")).rowCount,0);
  });
  await t.test('real Agent starts degraded without browser, stays online, then processes synthetic job and renews',async()=>{
    // A third test-only device in B avoids weakening the one-session rule.
    const token=randomBytes(32).toString('base64url'),device=randomUUID();
    await db.query("INSERT INTO devices(id,workspace_id,token_digest,token_expires_at) VALUES($1,9001,$2,clock_timestamp()+interval '1 hour')",[device,createHash('sha256').update(token).digest()]);
    const api=new LeadHuntApiClient({origin,credential:token,testMode:true});let agent;
    const socket=new AgentSocketClient({origin,credential:token,version:'0.1.0',testMode:true,socketFactory:io,state:()=>agent.state()});
    let browserReady=false,renewed=false;
    const originalAction=api.action.bind(api);api.action=async(...args)=>{if(args[1]==='renew')renewed=true;return originalAction(...args);};
    const browser={health:async()=>browserReady?{lanes:['search']}:{lanes:[],reason:'CHROME_UNAVAILABLE'},async *search(){await new Promise(r=>setTimeout(r,150));yield item('05');},close:async()=>{}};
    agent=new AgentRuntime({api,socket,browser,pollMs:30,renewMs:40});
    await agent.start();
    try {
      await eventually(()=>agent.online);assert.equal(agent.state().status,'degraded');
      const j=await make(cb);await dispatch();await new Promise(r=>setTimeout(r,100));assert.equal((await service.read(cb,j.id)).status,'queued');
      browserReady=true;agent.poll();await eventually(async()=> (await service.read(cb,j.id)).status==='completed');assert.equal(renewed,true);
      assert.equal((await service.read(cb,j.id)).result_summary.savedCount,1);
    } finally {await agent.stop({timeoutMs:1000});}
    await eventually(async()=> (await db.query('SELECT connected FROM worker_heartbeats WHERE device_id=$1',[device])).rows[0].connected===false);
  });
});
