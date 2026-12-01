require('../helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const net=require('node:net');
const {startSyntheticCdp}=require('../helpers/syntheticCdp');
const {startStage8Cloud}=require('../helpers/stage8CloudFixture');

async function eventually(fn,timeout=20000){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,100));}assert.fail('packaged Agent condition timeout');}
test('packaged Electron Agent: provisioning pipe, DPAPI, real utilityProcess, socket, synthetic CDP and restart',async t=>{
  const executable=path.resolve(__dirname,'../../../Agent/dist/win-unpacked/LeadHunt Agent.exe');
  assert.ok(fs.existsSync(executable),'BLOCKED: build the final Agent artifact before this smoke');
  const cloud=await startStage8Cloud(),{db,runtime,service,origin}=cloud,cdp=await startSyntheticCdp();
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-stage8-packaged-'));
  const processes=[];
  t.after(async()=>{
    for(const child of processes)if(child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
    await cdp.close();await cloud.close();
    if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('leadhunt-stage8-'))throw new Error('unsafe cleanup');
    fs.rmSync(directory,{recursive:true,force:true});
  });
  const {credential,deviceId:device}=await cloud.issueDevice();
  const env=Object.fromEntries(['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  function launch(extra=[]){const child=spawn(executable,['--test-mode','--data-dir='+directory,...extra],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});child.stdout.resume();child.safeErrors=[];child.stderr.on('data',chunk=>{for(const line of chunk.toString().split(/\r?\n/))if(/^[A-Z_]{1,64}$/.test(line))child.safeErrors.push(line);});processes.push(child);return child;}
  const exit=child=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(new Error('packaged process timeout'));},35000);child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);resolve(code);});});
  const pipeId=randomUUID(),pipe=net.createServer(connection=>{connection.end(JSON.stringify({credential,apiOrigin:origin,webOrigin:origin}));});
  await new Promise(resolve=>pipe.listen('\\\\.\\pipe\\LeadHunt.Agent.Provision.'+pipeId,resolve));
  const provision=launch(['--provision-device','--credential-pipe='+pipeId]);
  try {assert.equal(await exit(provision),0,provision.safeErrors.join(','));}finally{await new Promise(resolve=>pipe.close(resolve));}
  assert.ok(!fs.readFileSync(path.join(directory,'device.bin')).includes(Buffer.from(credential)));
  const configFile=path.join(directory,'config.json'),config=JSON.parse(fs.readFileSync(configFile));config.startWithWindows=false;config.search={mode:'connect',profileKey:'synthetic',port:cdp.port};fs.writeFileSync(configFile,JSON.stringify(config));
  await eventually(async()=> !(await db.query('SELECT connected FROM worker_heartbeats WHERE device_id=$1',[device])).rows[0]?.connected);
  const agent=launch(['--startup']);
  await eventually(async()=> (await runtime.presence('1')).some(row=>row.device_id===device&&row.status==='degraded'));
  const job=await service.create({workspaceId:'1'},{type:'search',payload:{niche:'Synthetic',location:'Synthetic',limit:1,minRating:0,minReviews:0,websiteFilter:'any'},idempotencyKey:randomUUID()});
  await eventually(async()=> (await service.read({workspaceId:'1'},job.id)).status==='completed').catch(async error=>{
    const state=await service.read({workspaceId:'1'},job.id);
    t.diagnostic(JSON.stringify({status:state.status,errorCode:state.last_error_code,methods:cdp.methods.slice(-45)}));
    const log=path.join(directory,'logs','agent.log');if(fs.existsSync(log))t.diagnostic(fs.readFileSync(log,'utf8'));
    throw error;
  });
  assert.ok(cdp.methods.includes('Target.createTarget'));assert.ok(cdp.methods.includes('Page.navigate'));assert.ok(cdp.methods.includes('Target.closeTarget'));
  const count=(await db.query('SELECT count(*)::int AS n FROM leads')).rows[0].n;assert.equal(count,0);
  const duplicate=launch(['--startup']);assert.equal(await exit(duplicate),0);assert.equal(agent.exitCode,null);
  const firstSession=(await db.query('SELECT session_id FROM worker_heartbeats WHERE device_id=$1',[device])).rows[0].session_id;
  const quit=launch(['--quit-for-install']);assert.equal(await exit(quit),0);await eventually(()=>agent.exitCode===0);
  await eventually(async()=> !(await db.query('SELECT connected FROM worker_heartbeats WHERE device_id=$1',[device])).rows[0].connected);
  const restarted=launch(['--startup']);await eventually(async()=>{const row=(await db.query('SELECT session_id,connected,last_seen_at FROM worker_heartbeats WHERE device_id=$1',[device])).rows[0];return row.connected&&row.last_seen_at&&row.session_id!==firstSession;});
  const quitAgain=launch(['--quit-for-install']);assert.equal(await exit(quitAgain),0);await eventually(()=>restarted.exitCode===0);
  const cleanup=launch(['--cleanup-local']);assert.equal(await exit(cleanup),0);assert.equal(fs.existsSync(path.join(directory,'device.bin')),false);assert.equal(fs.existsSync(configFile),true);
  const agentVersion=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../Agent/package.json'),'utf8')).version;
  fs.writeFileSync(path.resolve(__dirname,'../../../Agent/dist/packaged-smoke.json'),JSON.stringify({passed:true,agentVersion,cleanMachine:false,syntheticCdp:true,provisioning:true,singleInstance:true,restart:true,credentialCleanup:true},null,2));
});
