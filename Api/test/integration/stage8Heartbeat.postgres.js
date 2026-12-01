require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const {io}=require('socket.io-client');
const {startStage8Cloud}=require('../helpers/stage8CloudFixture');
const {LeadHuntApiClient}=require('../../../Agent/src/core/apiClient');
const {until}=require('../helpers/stage8InstalledHarness');

test('observed real runtime:ready, heartbeat and HTTP correlate without creating work; revocation fails closed',async t=>{
  const cloud=await startStage8Cloud();t.after(()=>cloud.close());
  assert.equal((await fetch(cloud.origin+'/api/agent/runtime')).status,401);
  const {credential,deviceId}=await cloud.issueDevice();const sockets=[];
  t.after(()=>{for(const socket of sockets)socket.disconnect();});
  async function connect(token=credential){
    const socket=io(cloud.origin+'/agent',{auth:{deviceToken:token,agentVersion:'0.1.0'},transports:['websocket'],reconnection:false,autoConnect:false});sockets.push(socket);
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.disconnect();reject(new Error('fixture timeout'));},5000);socket.once('runtime:ready',info=>{clearTimeout(timer);resolve({socket,info});});socket.once('connect_error',error=>{clearTimeout(timer);reject(error);});socket.connect();});
  }
  const first=await connect();
  assert.equal(cloud.observer.evidence(deviceId,first.info.sessionId).runtimeReadyObserved,true,'observe actual emitted event, not inferred heartbeat');
  assert.equal(cloud.observer.checkpoint(deviceId,first.info.sessionId),false);
  await new Promise((resolve,reject)=>first.socket.timeout(3000).emit('runtime:heartbeat',{agentVersion:'0.1.0',status:'degraded',runtimeState:'idle'},(error,reply)=>error?reject(error):reply.ok?resolve():reject(new Error('heartbeat rejected'))));
  assert.equal(cloud.observer.checkpoint(deviceId,first.info.sessionId),false,'authenticated snapshot still missing');
  const api=new LeadHuntApiClient({origin:cloud.origin,credential,testMode:true});api.setSession(first.info.sessionId);
  assert.equal((await api.snapshot()).protocolVersion,1);
  await until(()=>cloud.observer.checkpoint(deviceId,first.info.sessionId));
  const facts=JSON.stringify(cloud.observer.evidence(deviceId,first.info.sessionId));assert.ok(!facts.includes(credential));
  await assert.rejects(connect(),{message:'DEVICE_SESSION_CONFLICT'});
  await assert.rejects(connect('x'.repeat(43)),{message:'INVALID_DEVICE'});
  assert.deepEqual(await cloud.noWork(),{jobs:0,attempts:0,effects:0,empty:true});
  await cloud.revokeDevice(deviceId);await assert.rejects(api.snapshot(),{status:401});
  first.socket.disconnect();await until(()=>!cloud.observer.evidence(deviceId,first.info.sessionId).agentAuthenticated);
  await assert.rejects(connect(),{message:'INVALID_DEVICE'});
});
