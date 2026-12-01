require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startStage8Cloud}=require('../helpers/stage8CloudFixture');
const {AgentSocketClient}=require('../../../Agent/src/core/socketClient');
const {LeadHuntApiClient}=require('../../../Agent/src/core/apiClient');
const {createExecutors}=require('../../../Agent/src/core/executors');
const {AgentError}=require('../../../Agent/src/core/errors');
const P=require('../../src/services/jobPolicy');
test('P2 lane admission and bounded useful search with authoritative PostgreSQL receipts',async t=>{
  const cloud=await startStage8Cloud(),{db,service}=cloud;let socket;
  t.after(async()=>{socket?.close();await cloud.close();});
  const device=await cloud.issueDevice(),api=new LeadHuntApiClient({origin:cloud.origin,credential:device.credential,testMode:true});
  socket=new AgentSocketClient({origin:cloud.origin,credential:device.credential,version:'0.1.0',testMode:true,state:()=>({status:'online',runtimeState:'idle'})});
  const info=await new Promise((resolve,reject)=>{socket.once('ready',resolve);socket.once('fatal',reject);socket.start();});api.setSession(info.sessionId);
  const ctx={workspaceId:'1'};
  await db.query("INSERT INTO automation_settings(workspace_id,is_active,start_hour,end_hour,min_interval_minutes,max_interval_minutes,daily_limit) VALUES(1,true,'00:00','00:00',1,1,1000)");
  const sender=(await db.query("INSERT INTO sending_numbers(workspace_id,label,phone_number,is_active,status,health_status,daily_limit,last_reset_at) VALUES(1,'Fixture','5511000000000',true,'active','healthy',1000,clock_timestamp()) RETURNING id")).rows[0];
  async function make(segments=2){
    const lead=(await db.query("INSERT INTO leads(workspace_id,name,phone,status,is_verified,is_ai_ready,custom_message) VALUES(1,'Fixture',$1,'pending',true,true,'fixture') RETURNING id",[randomUUID()])).rows[0];
    await service.setPaused(ctx,'automation',false);
    await service.create(ctx,{type:'send_message',payload:{leadId:lead.id,sendingNumberId:sender.id,messageHash:P.fingerprint('fixture'),segmentCount:segments},idempotencyKey:randomUUID()});
    await db.query("UPDATE workspace_job_runtime SET next_dispatch_at=clock_timestamp()-interval '1 second' WHERE workspace_id=1 AND lane='automation'");
    return {job:(await api.claim('automation')).job,lead};
  }
  await t.test('claim → pause → start denied; unpause; pause drains renew/ACK and replays but forbids fresh begins',async()=>{
    const {job,lead}=await make();await service.setPaused(ctx,'automation',true);
    await assert.rejects(api.action(job,'start'),{status:409,code:'LANE_PAUSED'});
    assert.equal((await service.read(ctx,job.id)).status,'leased');
    await service.setPaused(ctx,'automation',false);await api.action(job,'start');await service.setPaused(ctx,'automation',true);
    await assert.rejects(api.effect(job,0,'begin'),{code:'LANE_PAUSED'});
    assert.equal((await api.action(job,'renew')).job.status,'running');
    await service.setPaused(ctx,'automation',false);assert.equal((await api.effect(job,0,'begin')).execute,true);
    await service.setPaused(ctx,'automation',true);
    assert.equal((await api.effect(job,0,'begin')).execute,false);
    const ack=await api.effect(job,0,'ack',{result:{outcome:'applied'}});
    assert.deepEqual(await api.effect(job,0,'ack',{result:{outcome:'applied'}}),ack);
    assert.equal((await api.effect(job,0,'begin')).status,'acknowledged');
    await assert.rejects(api.effect(job,1,'begin'),{code:'LANE_PAUSED'});
    await service.setPaused(ctx,'automation',false);await api.effect(job,1,'begin');await service.setPaused(ctx,'automation',true);
    await api.effect(job,1,'ack',{result:{outcome:'applied'}});await api.action(job,'complete',{result:{outcome:'applied'}});
    assert.equal((await service.read(ctx,job.id)).status,'completed');
    assert.equal((await db.query('SELECT 1 FROM lead_events WHERE lead_id=$1',[lead.id])).rowCount,1);
    assert.equal((await db.query('SELECT sent_today,consecutive_failures FROM sending_numbers WHERE id=$1',[sender.id])).rows[0].sent_today,1);
  });
  await t.test('pause races with start/begin under the same lane lock; no sender penalty',async()=>{
    for(const action of ['start','begin']){
      const {job}=await make(1);if(action==='begin')await api.action(job,'start');
      const results=await Promise.allSettled([service.setPaused(ctx,'automation',true),action==='start'?api.action(job,'start'):api.effect(job,0,'begin')]);
      assert.equal(results[0].status,'fulfilled');
      if(results[1].status==='rejected')assert.equal(results[1].reason.code,'LANE_PAUSED');
      const current=await service.read(ctx,job.id);
      if(current.status==='running'){
        if(action==='begin'&&results[1].status==='fulfilled'){
          await api.effect(job,0,'ack',{result:{outcome:'applied'}});await api.action(job,'complete',{result:{outcome:'applied'}});continue;
        }
        await assert.rejects(api.effect(job,0,'begin'),{code:'LANE_PAUSED'});
      }
      await api.action(job,'fail',{code:'DEFINITIVE',localFailure:'BROWSER_CLOSED'});
    }
    assert.equal((await db.query('SELECT consecutive_failures FROM sending_numbers WHERE id=$1',[sender.id])).rows[0].consecutive_failures,0);
  });
  await t.test('limit=1, eight duplicates then new candidate, lost reply and replay persist exactly once',async()=>{
    await service.setPaused(ctx,'search',false);
    const base=Date.now()%10000000;
    const items=Array.from({length:12},(_,n)=>({name:'Synthetic',phone:'55119'+String(base+n).padStart(8,'0'),niche:'Fixture',neighborhood:'Fixture',hasWebsite:false,rating:4,reviewsCount:1}));
    for(const item of items.slice(0,8))await db.query("INSERT INTO leads(workspace_id,name,phone) VALUES(1,'Duplicate',$1)",[item.phone]);
    await service.create(ctx,{type:'search',payload:{niche:'Fixture',location:'Fixture',limit:1,minRating:0,minReviews:0,websiteFilter:'any'},idempotencyKey:randomUUID()});
    const job=(await api.claim('search')).job;await api.action(job,'start');const context=await api.context(job);
    const original=api.batch.bind(api),calls=[];let lost=false;
    api.batch=async(...args)=>{calls.push(JSON.stringify(args));const reply=await original(...args);if(!lost){lost=true;throw new AgentError('HTTP_TIMEOUT');}return reply;};
    try{await createExecutors({api,browser:{async *search(){yield* items;}}}).search(job,context,()=>{});}finally{api.batch=original;}
    assert.equal(calls[0],calls[1]);
    const done=await api.action(job,'complete',{result:{savedCount:999}});assert.equal(done.job.result_summary.savedCount,1);assert.equal(done.job.result_summary.processedCount,12);
    assert.equal((await db.query('SELECT 1 FROM leads WHERE phone=$1',[items[8].phone])).rowCount,1);
    assert.equal((await db.query('SELECT 1 FROM leads WHERE phone=$1',[items[9].phone])).rowCount,0);
    assert.equal((await db.query('SELECT 1 FROM job_effects WHERE job_id=$1',[job.id])).rowCount,1);
  });
});
