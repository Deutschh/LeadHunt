require('./safeTestEnvironment');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const http=require('node:http');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const express=require('express');
const {Pool}=require('pg');
const socketIo=require('socket.io');
const {startLocalPostgres}=require('./localPostgres');
const {createRuntimeRepository}=require('../../src/repositories/runtimeRepository');
const {createJobService}=require('../../src/services/jobService');
const {createAgentBodyParser,createAgentJobRouter,createAgentRuntimeRouter}=require('../../src/routes/jobRoutes');
const {createRequireDeviceContext}=require('../../src/middleware/requireDeviceContext');
const {startFaultGateway}=require('./stage8FaultGateway');
const {HeldCalls,ensureRecoveryLoop}=require('./stage8RecoveryControl');

class CheckpointObserver {
  constructor(){this.sessions=new Map();this.operations=[];this.available=[];this.events=[];this.snapshots=[];this.pending=new Set();this.observationFailed=false;}
  session(ctx) {
    if(!ctx?.deviceId||!ctx?.sessionId) return null;
    let row=this.sessions.get(ctx.sessionId);
    if(!row){row={deviceId:ctx.deviceId,sessionId:ctx.sessionId,connected:false,readyObserved:false,heartbeats:0,http200:0};this.sessions.set(ctx.sessionId,row);}
    return row.deviceId===ctx.deviceId ? row:null;
  }
  connected(ctx){const row=this.session(ctx);if(row)row.connected=true;}
  outgoing(ctx,event,payload){const row=this.session(ctx);if(row&&event==='runtime:ready'&&payload?.sessionId===ctx.sessionId)row.readyObserved=true;if(row&&event==='jobs:available')this.available.push({deviceId:ctx.deviceId,sessionId:ctx.sessionId,at:Date.now()});}
  async settled(){await Promise.all([...this.pending]);if(this.observationFailed)throw new Error('HTTP_OBSERVATION_FAILED');}
  heartbeat(ctx,persisted){const row=this.session(ctx);if(row&&row.connected&&persisted.device_id===ctx.deviceId&&persisted.session_id===ctx.sessionId&&persisted.last_seen_at){row.heartbeats++;row.lastHeartbeat=new Date(persisted.last_seen_at).toISOString();}}
  http(ctx,status){const row=this.session(ctx);if(row&&status===200)row.http200++;}
  disconnected(ctx){const row=this.session(ctx);if(row)row.connected=false;}
  evidence(deviceId,sessionId){
    const row=this.sessions.get(sessionId);
    const matched=row?.deviceId===deviceId;
    const fresh=matched&&Date.now()-Date.parse(row.lastHeartbeat)<45000;
    return {agentAuthenticated:Boolean(matched&&row.connected),runtimeReadyObserved:Boolean(matched&&row.readyObserved),
      readyConfirmedByClient:Boolean(matched&&row.readyObserved&&row.heartbeats>0&&row.http200>0),
      heartbeatPersisted:Boolean(fresh),snapshotHttp200:Boolean(matched&&row.http200>0),sameDeviceSession:Boolean(matched),
      heartbeatCount:matched?row.heartbeats:0,lastHeartbeat:matched?row.lastHeartbeat||null:null};
  }
  checkpoint(deviceId,sessionId){const e=this.evidence(deviceId,sessionId);return e.agentAuthenticated&&e.runtimeReadyObserved&&e.readyConfirmedByClient&&e.heartbeatPersisted&&e.snapshotHttp200&&e.sameDeviceSession;}
}

// Load an isolated copy of the unchanged production module. Only its Socket.io
// constructor is decorated; the real Server, authentication, delivery and ACKs
// are retained. No global prototype/cache mutation and no extra consumer socket.
function observedSocketServer(options,observer) {
  class ObservedServer extends socketIo.Server {
    constructor(...args){
      super(...args);
      this.of('/agent').prependListener('connection',socket=>{
        const ctx=socket.data.context;observer.connected(ctx);
        socket.onAnyOutgoing((event,payload)=>observer.outgoing(ctx,event,payload));
        socket.on('disconnect',()=>observer.disconnected(ctx));
      });
    }
  }
  const filename=require.resolve('../../src/socket/runtimeSocketServer');
  const isolated=new Module(filename,module);isolated.filename=filename;isolated.paths=Module._nodeModulePaths(path.dirname(filename));
  const originalRequire=Module.createRequire(filename);
  isolated.require=name=>name==='socket.io'?{...socketIo,Server:ObservedServer}:originalRequire(name);
  isolated._compile(fs.readFileSync(filename,'utf8'),filename);
  return isolated.exports.attachRuntimeSocketServer(options);
}

async function startStage8Cloud({parentDirectory,accountName,recovery=false}={}) {
  const observer=new CheckpointObserver(),faults=new HeldCalls();let local,db,sockets,server,gateway,recoveryLoop,closeFlight;
  function close(){
    if(!closeFlight)closeFlight=(async()=>{
      gateway?.cut();await recoveryLoop?.stop();await faults.drain();
      if(gateway)await gateway.close();
      if(sockets)await sockets.close();
      else if(server?.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
      await observer.settled();if(db)await db.end();if(local)await local.stop();
    })();return closeFlight;
  }
  try {
    local=await startLocalPostgres({parentDirectory});
    db=new Pool({...local.config,max:20,connectionTimeoutMillis:5000,query_timeout:10000});
    if(accountName)await db.query('UPDATE public.workspaces SET name=$2 WHERE id=$1',['1',accountName]);
    const realRuntime=createRuntimeRepository({db});
    const runtime={...realRuntime,heartbeat:async(ctx,input)=>{
      const operation=()=>realRuntime.heartbeat(ctx,input);
      const row=await (recovery?faults.run('heartbeat',ctx,{},operation):operation());observer.heartbeat(ctx,row);return row;
    }};
    const app=express();server=http.createServer(app);
    sockets=observedSocketServer({httpServer:server,runtime,logger:{info(){}}},observer);
    if(!await sockets.ready)throw new Error('FIXTURE_RUNTIME_UNAVAILABLE');
    const realService=createJobService({db,authorizeConsumer:runtime.authorizeConsumer,onEvent:async(name,fields)=>{observer.events.push({name,...fields,at:Date.now()});await sockets.notify(name,fields);},logger:{info(){}}});
    const service=recovery?Object.freeze({...realService,mutate:(ctx,id,action,input)=>faults.run(action,ctx,{jobId:id,attemptId:input.attemptId},()=>realService.mutate(ctx,id,action,input))}):realService;
    const authenticate=createRequireDeviceContext({runtime});
    app.use((req,res,next)=>{
      if(req.method==='GET'&&req.path==='/api/agent/runtime')res.once('finish',()=>observer.http(req.deviceContext,res.statusCode));
      next();
    });
    app.use('/api/agent',createAgentBodyParser());
    app.use('/api/agent',(req,res,next)=>{
      if(req.method==='GET'&&req.path==='/runtime'){
        const json=res.json;res.json=function(value){if(req.deviceContext&&res.statusCode===200)observer.snapshots.push({deviceId:req.deviceContext.deviceId,sessionId:req.deviceContext.sessionId,at:Date.now(),active:structuredClone(value.active)});return json.call(this,value);};
      }next();
    });
    // Observe the real router response, after authentication/transaction. Never
    // send a request, substitute a response or retain headers/credentials.
    app.use('/api/agent/jobs',(req,res,next)=>{
      const json=res.json;
      res.json=function(value){
        const ctx=req.deviceContext,match=/^\/([^/]+)\/(start|renew|complete|fail|context|search-batches\/([0-7]))$/.exec(req.path);
        const action=req.path==='/claim'?'claim':match?.[2];
        if(ctx&&action){
          const job=value?.job;
          const record={action,deviceId:ctx.deviceId,sessionId:ctx.sessionId,jobId:job?.id||match?.[1],attemptId:job?.attemptId||req.body?.attemptId||req.query?.attemptId,
            status:res.statusCode,at:Date.now(),monotonicMs:performance.now(),leasedUntil:job?.leasedUntil||null,jobStatus:job?.status,errorCode:value?.code,
            ...(action==='context'?{contextProgress:value?.progress}:{}),
            ...(action.startsWith('search-batches/')?{ordinal:Number(match[3]),candidateIds:(req.body?.candidates||[]).map(c=>c.name),bytes:Buffer.byteLength(JSON.stringify(req.body)),receipt:value?.receipt,progress:value?.progress}:{})};
          observer.operations.push(record);
          if(action==='renew'&&res.statusCode===200){
            const pending=db.query('SELECT leased_until FROM public.jobs WHERE workspace_id=$1 AND id=$2',[ctx.workspaceId,record.jobId]).then(result=>{record.persistedLease=result.rows[0]?.leased_until?.toISOString()||null;}).catch(()=>{observer.observationFailed=true;});
            observer.pending.add(pending);pending.finally(()=>observer.pending.delete(pending));
          }
        }
        return json.call(this,value);
      };next();
    });
    app.use('/api/agent/jobs',createAgentJobRouter({service,authenticate}));
    app.use('/api/agent',createAgentRuntimeRouter({service,authenticate}));
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const upstreamOrigin=`http://127.0.0.1:${server.address().port}`;
    if(recovery){gateway=await startFaultGateway(upstreamOrigin);recoveryLoop=ensureRecoveryLoop(service,{ready:()=>sockets.ready});}
    const origin=gateway?.origin||upstreamOrigin;
    async function issueDevice(){
      const credential=randomBytes(32).toString('base64url'),deviceId=randomUUID();
      const row=(await db.query("INSERT INTO public.devices(id,workspace_id,token_digest,token_expires_at) VALUES($1,1,$2,clock_timestamp()+interval '1 hour') RETURNING token_expires_at",[deviceId,createHash('sha256').update(credential).digest()])).rows[0];
      return {credential,deviceId,expiresAt:new Date(row.token_expires_at).toISOString()};
    }
    const revokeDevice=deviceId=>db.query('UPDATE public.devices SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE workspace_id=1 AND id=$1',[deviceId]);
    async function noWork(){
      const row=(await db.query('SELECT (SELECT count(*)::int FROM public.jobs) AS jobs,(SELECT count(*)::int FROM public.job_attempts) AS attempts,(SELECT count(*)::int FROM public.job_effects) AS effects')).rows[0];
      return {...row,empty:row.jobs===0&&row.attempts===0&&row.effects===0};
    }
    return {db,runtime,service,origin,observer,issueDevice,revokeDevice,noWork,close,gateway,faults,recoveryLoop,
      ensureRecovery(){if(!recovery)throw new Error('RECOVERY_NOT_ENABLED');return ensureRecoveryLoop(service,{ready:()=>sockets.ready});}};
  }catch(error){await close();throw error;}
}
module.exports={CheckpointObserver,observedSocketServer,startStage8Cloud};
