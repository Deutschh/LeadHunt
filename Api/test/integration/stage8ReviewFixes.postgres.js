require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {startLocalPostgres}=require('../helpers/localPostgres');
const {createJobService}=require('../../src/services/jobService');
const P=require('../../src/services/jobPolicy');

test('Stage 8 receipt reconciliation and sender health regressions on disposable PostgreSQL',async t=>{
  const local=await startLocalPostgres(),db=new Pool({...local.config,max:20});
  t.after(async()=>{await db.end();await local.stop();});
  const ctx={workspaceId:'1',deviceId:randomUUID(),sessionId:randomUUID()};
  await db.query("INSERT INTO devices(id,workspace_id,token_digest,token_expires_at) VALUES($1,1,$2,clock_timestamp()+interval '1 day')",[ctx.deviceId,createHash('sha256').update(randomUUID()).digest()]);
  let connected=true;
  const authorizeConsumer=async(_client,c)=>{if(!connected || c.sessionId!==ctx.sessionId)P.reject('STALE_SESSION');};
  const freshService=()=>createJobService({db,authorizeConsumer,logger:{info(){}},random:()=>0});
  let service=freshService();
  await db.query("INSERT INTO automation_settings(workspace_id,is_active,start_hour,end_hour,min_interval_minutes,max_interval_minutes,daily_limit,followup_enabled,followup_max_count,followup_gap_seconds,followups_per_cycle) VALUES(1,true,'00:00','00:00',1,1,10000,true,2,1,10)");
  const dispatch=()=>db.query("UPDATE workspace_job_runtime SET next_dispatch_at=clock_timestamp()-interval '1 second'");
  async function make(type='send_message',segments=3,senderId) {
    const sender=senderId?(await db.query('SELECT * FROM sending_numbers WHERE id=$1',[senderId])).rows[0]:(await db.query("INSERT INTO sending_numbers(workspace_id,label,phone_number,is_active,status,health_status,daily_limit,last_reset_at) VALUES(1,'Fixture',$1,true,'active','healthy',1000,clock_timestamp()) RETURNING *",[randomUUID()])).rows[0];
    const dueAt=new Date(Date.now()-86400000).toISOString();
    const lead=(await db.query("INSERT INTO leads(workspace_id,name,phone,status,is_verified,is_ai_ready,custom_message,assigned_number,followup_count,next_followup_at) VALUES(1,'Fixture',$1,$2,true,true,'fixture message',$3,0,$4) RETURNING *",[randomUUID(),type==='followup'?'contacted':'pending',sender.phone_number,dueAt])).rows[0];
    const job=await service.create(ctx,{type,payload:{leadId:lead.id,sendingNumberId:sender.id,messageHash:P.fingerprint('fixture message'),segmentCount:segments,...(type==='followup'?{followupCount:1,dueAt:lead.next_followup_at.toISOString()}:{})},idempotencyKey:randomUUID()});
    await dispatch();const claim=await service.claim(ctx,{lane:'automation'});assert.equal(claim.id,job.id);
    const input={attemptId:claim.current_attempt_id};await service.mutate(ctx,job.id,'start',input);
    return {job,lead,sender,input,type,segments};
  }
  async function beginThroughLast(f) {
    for(let n=0;n<f.segments;n++) {
      await service.effect(ctx,f.job.id,n,'begin',f.input);
      if(n<f.segments-1)await service.effect(ctx,f.job.id,n,'ack',{...f.input,result:{outcome:'applied'}});
    }
  }
  const ack=f=>service.effect(ctx,f.job.id,f.segments-1,'ack',{...f.input,result:{outcome:'applied'}});
  const expire=f=>db.query("UPDATE jobs SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1 AND status IN ('leased','running')",[f.job.id]);
  async function exactlyOnce(f) {
    assert.equal((await service.read(ctx,f.job.id)).status,'completed');
    const lead=(await db.query('SELECT * FROM leads WHERE id=$1',[f.lead.id])).rows[0];
    assert.equal(lead.status,'contacted');assert.ok(lead.last_contact);assert.ok(lead.next_followup_at);
    assert.equal(lead.followup_count,f.type==='followup'?1:0);
    assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[f.sender.id])).rows[0].sent_today,1);
    assert.equal((await db.query("SELECT 1 FROM lead_events WHERE lead_id=$1 AND metadata->>'job_id'=$2",[f.lead.id,f.job.id])).rowCount,1);
    assert.equal((await db.query('SELECT 1 FROM lead_activities WHERE lead_id=$1',[f.lead.id])).rowCount,1);
  }
  for(const type of ['send_message','followup']) await t.test(`${type}: last ACK × fail/cancel/expiry/disconnect, restart and concurrent replay`,async()=>{
    for(const scenario of ['fail','cancel','expiry','disconnect','restart']) {
      connected=true;const f=await make(type);await beginThroughLast(f);
      // Serialize the winning ACK, then race all terminal/recovery paths. The
      // converse order is covered below without inventing a missing ACK.
      await ack(f);
      if(scenario==='fail') {
        await db.query('UPDATE jobs SET max_attempts=attempt_count WHERE id=$1',[f.job.id]);
        const results=await Promise.allSettled([service.mutate(ctx,f.job.id,'fail',{...f.input,code:'DEFINITIVE',localFailure:'BROWSER_CLOSED'}),service.cancel(ctx,f.job.id)]);
        assert.ok(results.some(r=>r.status==='fulfilled'));
      } else if(scenario==='cancel') await service.cancel(ctx,f.job.id);
      else {
        if(scenario==='disconnect') {connected=false;await assert.rejects(service.mutate(ctx,f.job.id,'fail',{...f.input,code:'TRANSIENT'}),{code:'STALE_SESSION'});}
        if(scenario==='restart')service=freshService();
        await expire(f);await Promise.all([service.recover(),freshService().recover()]);
      }
      connected=true;
      await Promise.all([service.cancel(ctx,f.job.id),service.recover(),freshService().recover()]);
      await exactlyOnce(f);
      assert.equal((await db.query('SELECT consecutive_failures FROM sending_numbers WHERE id=$1',[f.sender.id])).rows[0].consecutive_failures,0);
      await assert.rejects(service.effect(ctx,f.job.id,f.segments-1,'ack',{...f.input,result:{outcome:'applied'}}),{code:'STALE_LEASE'});
    }
  });
  await t.test('cancel before final ACK preserves the fact; partial/uncertain effects never pretend completion',async()=>{
    const f=await make();await beginThroughLast(f);
    await Promise.all([service.cancel(ctx,f.job.id),ack(f)]);
    await expire(f);await service.recover();await exactlyOnce(f);
    const partial=await make();await beginThroughLast(partial);
    await service.mutate(ctx,partial.job.id,'fail',{...partial.input,code:'DEFINITIVE'});
    await assert.rejects(ack(partial),{code:'STALE_LEASE'});
    const job=await service.read(ctx,partial.job.id);assert.equal(job.status,'failed');assert.equal(job.last_error_code,'EFFECT_OUTCOME_UNKNOWN');
    assert.equal((await db.query("SELECT 1 FROM job_effects WHERE job_id=$1 AND status='acknowledged'",[partial.job.id])).rowCount,2);
    assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[partial.sender.id])).rows[0].sent_today,0);
  });
  await t.test('business write failure rolls back the whole reconciliation and restart retries exactly once',async()=>{
    const f=await make();await beginThroughLast(f);await ack(f);
    await db.query(`CREATE FUNCTION reject_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$`);
    await db.query('CREATE TRIGGER reject_reconciliation BEFORE INSERT ON lead_events FOR EACH ROW EXECUTE FUNCTION reject_reconciliation()');
    await assert.rejects(service.mutate(ctx,f.job.id,'fail',{...f.input,code:'DEFINITIVE'}),{code:'P0001'});
    assert.equal((await service.read(ctx,f.job.id)).status,'running');
    assert.equal((await db.query('SELECT status FROM leads WHERE id=$1',[f.lead.id])).rows[0].status,'pending');
    assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[f.sender.id])).rows[0].sent_today,0);
    await db.query('DROP TRIGGER reject_reconciliation ON lead_events');await db.query('DROP FUNCTION reject_reconciliation()');
    service=freshService();await expire(f);await Promise.all([service.recover(),freshService().recover()]);await exactlyOnce(f);
  });
  await t.test('competing final ACK × fail/expiry/disconnect never duplicates or invents completion',async()=>{
    for(const scenario of ['fail','expiry','disconnect']) {
      connected=true;const f=await make();await beginThroughLast(f);
      const finalAck=ack(f);
      const competing=scenario==='fail'
        ? service.mutate(ctx,f.job.id,'fail',{...f.input,code:'DEFINITIVE'})
        : scenario==='expiry' ? expire(f).then(()=>service.recover())
        : Promise.resolve().then(()=>{connected=false;});
      const outcomes=await Promise.allSettled([finalAck,competing]);connected=true;
      await expire(f);await Promise.all([service.recover(),freshService().recover()]);
      const acknowledged=outcomes[0].status==='fulfilled';
      if(acknowledged)await exactlyOnce(f);
      else {
        assert.notEqual((await service.read(ctx,f.job.id)).status,'completed');
        assert.equal((await db.query('SELECT sent_today FROM sending_numbers WHERE id=$1',[f.sender.id])).rows[0].sent_today,0);
      }
    }
  });
  await t.test('legacy failed/cancelled full receipts are reconciled server-side after restart',async()=>{
    for(const status of ['failed','cancelled']) {
      const f=await make();await beginThroughLast(f);await ack(f);
      await db.query("UPDATE jobs SET status=$2,leased_by=NULL,leased_until=NULL,cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() ELSE NULL END WHERE id=$1",[f.job.id,status]);
      await db.query("UPDATE job_attempts SET status=$2,finished_at=clock_timestamp() WHERE id=$1",[f.input.attemptId,status]);
      await freshService().recover();await exactlyOnce(f);
    }
  });
  await t.test('control/Cloud errors and invalid recipients do not penalize; three allowed local failures pause',async()=>{
    const first=await make('send_message',1),sender=first.sender.id;
    await assert.rejects(service.mutate(ctx,first.job.id,'fail',{...first.input,code:'TRANSIENT',localFailure:'LOCAL_EXECUTION_FAILED'}),{code:'INVALID_RUNTIME_INPUT'});
    await service.cancel(ctx,first.job.id);
    await service.mutate(ctx,first.job.id,'fail',{...first.input,code:'TRANSIENT',localFailure:'BROWSER_CLOSED'});
    for(let n=0;n<4;n++) {
      const f=await make('send_message',1,sender);
      if(n===0)await service.mutate(ctx,f.job.id,'complete',{...f.input,result:{outcome:'no_change'},observation:'invalid_number'});
      else await service.mutate(ctx,f.job.id,'fail',{...f.input,code:'DEFINITIVE'});
    }
    assert.equal((await db.query('SELECT consecutive_failures FROM sending_numbers WHERE id=$1',[sender])).rows[0].consecutive_failures,0);
    for(let n=1;n<=3;n++) {
      const f=await make('send_message',1,sender);
      await service.mutate(ctx,f.job.id,'fail',{...f.input,code:'DEFINITIVE',localFailure:'BROWSER_CLOSED'});
      const health=(await db.query('SELECT * FROM sending_numbers WHERE id=$1',[sender])).rows[0];
      assert.equal(health.consecutive_failures,n);assert.equal(health.health_status,n===3?'paused':'warning');
      if(n===3)assert.ok(new Date(health.paused_until)-Date.now()>29*60000);
    }
  });
  await t.test('reconciling queued ACKs during claim preserves pacing before the next job',async()=>{
    const f=await make();await beginThroughLast(f);await ack(f);
    await db.query("UPDATE jobs SET status='queued',leased_by=NULL,leased_until=NULL,available_at=clock_timestamp()-interval '1 second' WHERE id=$1",[f.job.id]);
    await db.query("UPDATE job_attempts SET status='failed',finished_at=clock_timestamp() WHERE id=$1",[f.input.attemptId]);
    const lead=(await db.query("INSERT INTO leads(workspace_id,name,phone,status,is_verified,is_ai_ready,custom_message) VALUES(1,'Fixture',$1,'pending',true,true,'fixture message') RETURNING id",[randomUUID()])).rows[0];
    const next=await service.create(ctx,{type:'send_message',payload:{leadId:lead.id,sendingNumberId:f.sender.id,messageHash:P.fingerprint('fixture message'),segmentCount:1},idempotencyKey:randomUUID()});
    await dispatch();assert.equal(await service.claim(ctx,{lane:'automation'}),null);await exactlyOnce(f);
    assert.equal((await service.read(ctx,next.id)).status,'queued');
    assert.equal(await service.claim(ctx,{lane:'automation'}),null);
    await dispatch();const claim=await service.claim(ctx,{lane:'automation'});assert.equal(claim.id,next.id);
    await service.mutate(ctx,next.id,'fail',{attemptId:claim.current_attempt_id,code:'DEFINITIVE'});
  });
});
