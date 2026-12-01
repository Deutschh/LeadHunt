require('./safeTestEnvironment');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {randomUUID,createHash}=require('node:crypto');
const {startStage8Cloud}=require('./stage8CloudFixture');
const {startSyntheticCdp}=require('./syntheticCdp');
const {createSearchScenarios}=require('./stage8SearchScenario');
const {createRecoveryScenarios}=require('./stage8RecoveryScenario');
const {LocalConfig}=require('../../../Agent/src/platform/localConfig');
const runFile=promisify(execFile);
const APPROVED_ASAR='b40590248206158c47427fc00df1074b83558c6482ea24aa66bc8d30423c014f';
const APPROVED_INSTALLER='d914b0efc6f0f6aa6abf161c78f92c98d3576d977f53858a91e2f5971d5db32f';
const ENV_KEYS=['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)'];
const CHILD_CODES=new Set(['CREDENTIAL_REQUIRED','CREDENTIAL_UNAVAILABLE','CONFIG_INVALID','CONFIG_REQUIRED','INVALID_DEVICE','PROTOCOL_INCOMPATIBLE','HTTP_TIMEOUT','HTTP_UNAVAILABLE','LOCAL_EXECUTION_FAILED','DEVICE_SESSION_CONFLICT','CUTOVER_UNAVAILABLE']);
class SmokeError extends Error{constructor(code){super(code);this.code=code;}}
function assertSafeEvidence(value){
  if(typeof value==='string'&&(/^[A-Za-z0-9_-]{43}$/.test(value)||/Bearer\s/i.test(value)))throw new SmokeError('UNSAFE_EVIDENCE');
  if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
    if(['credential','devicetoken','authorization','headers','payload','candidates','phone'].includes(key.toLowerCase()))throw new SmokeError('UNSAFE_EVIDENCE');
    assertSafeEvidence(item);
  }
}
function validateSmokeArgs(args,env=process.env){
  // npm.ps1 can consume PowerShell's -- separator and pass --checkpoint as an
  // npm_config flag. Accept only the same explicit checkpoint invocation.
  const mode=args.at(-1);
  const direct=['heartbeat','search','recovery'].includes(mode)&&JSON.stringify(args)===JSON.stringify(['--checkpoint',mode]);
  const powershellNpm=['heartbeat','search','recovery'].includes(mode)&&args.length===1&&env.npm_lifecycle_event==='smoke:stage8:installed'&&env.npm_config_checkpoint==='true';
  if(!direct&&!powershellNpm)throw new SmokeError('USAGE_CHECKPOINT_HEARTBEAT_REQUIRED');
  return mode;
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,{timeout=20000,code='CHECKPOINT_TIMEOUT',interval=100}={}){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){if(await check())return;await sleep(interval);}
  throw new SmokeError(code);
}
function safeRoot(root){
  const temporary=path.resolve(os.tmpdir()),target=path.resolve(root);
  if(path.dirname(target)!==temporary||!/^leadhunt-stage8-installed-[0-9a-f-]{36}$/.test(path.basename(target))||fs.lstatSync(target).isSymbolicLink()||
    fs.realpathSync(target).toLowerCase()!==path.join(fs.realpathSync(temporary),path.basename(target)).toLowerCase())throw new SmokeError('UNSAFE_SMOKE_ROOT');
  return target;
}
function removeRoot(root){safeRoot(root);fs.rmSync(root,{recursive:true,force:true});}
function installedExecutable(){
  if(process.platform!=='win32')throw new SmokeError('WINDOWS_REQUIRED');
  const executable=path.join(process.env.LOCALAPPDATA,'Programs','LeadHunt Agent','LeadHunt Agent.exe');
  const archive=path.join(path.dirname(executable),'resources','app.asar');
  if(!fs.existsSync(executable)||!fs.existsSync(archive))throw new SmokeError('INSTALLED_AGENT_MISSING');
  if(createHash('sha256').update(fs.readFileSync(archive)).digest('hex')!==APPROVED_ASAR)throw new SmokeError('INSTALLED_AGENT_MISMATCH');
  return executable;
}
function windowsDriver(executable,directory){
  const testChildren=new Set();
  const env=Object.fromEntries(ENV_KEYS.filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
  const envForQuery={...env,LEADHUNT_SMOKE_EXECUTABLE:executable};
  async function powershell(script,extra={}){
    return (await runFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...envForQuery,...extra},windowsHide:true,timeout:10000,maxBuffer:65536})).stdout.trim();
  }
  function launch(extra=[],normal=false){
    const args=normal?[]:['--test-mode','--data-dir='+directory,...extra];
    const child=spawn(executable,args,{env,windowsHide:normal,stdio:['ignore','pipe','pipe']});
    if(!normal)testChildren.add(child);
    child.once('exit',()=>testChildren.delete(child));
    child.safeCodes=[];child.launchError=false;child.on('error',()=>{child.launchError=true;});
    child.stdout.resume();child.stderr.on('data',chunk=>{
      for(const code of chunk.toString().split(/\r?\n/))if(CHILD_CODES.has(code)&&child.safeCodes.length<8)child.safeCodes.push(code);
    });return child;
  }
  const alive=child=>Boolean(child&&!child.launchError&&child.exitCode===null&&child.signalCode===null);
  async function exited(child,code='AGENT_EXIT_TIMEOUT',timeout=15000){
    await until(()=>!alive(child),{timeout,code});
    if(child.launchError||child.exitCode!==0)throw new SmokeError('AGENT_EXIT_FAILED');
  }
  async function normalPids(){
    const text=await powershell("@(Get-CimInstance Win32_Process -Filter \"Name='LeadHunt Agent.exe'\" | Where-Object { $_.ExecutablePath -eq $env:LEADHUNT_SMOKE_EXECUTABLE -and $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '--data-dir=' } | ForEach-Object { [int]$_.ProcessId }) | ConvertTo-Json -Compress");
    const value=text?JSON.parse(text):[];return (Array.isArray(value)?value:[value]).sort((a,b)=>a-b);
  }
  async function visible(child){
    if(!alive(child))return false;
    const text=await powershell("$p=Get-Process -Id ([int]$env:LEADHUNT_SMOKE_PID) -ErrorAction SilentlyContinue; if($p -and $p.MainWindowHandle -ne 0){'VISIBLE'}",{LEADHUNT_SMOKE_PID:String(child.pid)});
    return text==='VISIBLE';
  }
  async function shutdown(){
    const active=[...testChildren].filter(alive);if(!active.length)return;
    const quit=launch(['--quit-for-install']);await exited(quit,'TEST_QUIT_TIMEOUT',10000);
    await Promise.all(active.map(child=>exited(child,'TEST_AGENT_STILL_RUNNING',35000)));
  }
  return {launch,alive,exited,normalPids,visible,shutdown};
}

async function singleInstancePreflight(driver,setOwned=()=>{}){
  const normal=await driver.normalPids();if(normal.length!==1)throw new SmokeError('OPEN_ONE_NORMAL_AGENT_FIRST');
  let temporary;
  async function unchanged(){const current=await driver.normalPids();if(current.length!==normal.length||current.some((pid,i)=>pid!==normal[i]))throw new SmokeError('NORMAL_INSTANCE_CHANGED');}
  try {
    temporary=driver.launch();setOwned(temporary);
    await until(()=>driver.visible(temporary),{code:'NORMAL_TEST_COEXISTENCE_BLOCKED',interval:300,timeout:20000});await unchanged();
    const normalDuplicate=driver.launch([],true);
    await driver.exited(normalDuplicate,'NORMAL_SINGLE_INSTANCE_BLOCKED',10000);await unchanged();
    const testDuplicate=driver.launch();await driver.exited(testDuplicate,'TEST_SINGLE_INSTANCE_BLOCKED',10000);
    if(!driver.alive(temporary))throw new SmokeError('TEST_INSTANCE_REPLACED');await unchanged();
    await driver.shutdown(temporary);setOwned(null);
    return {normalPid:normal[0],coexistence:true,normalDuplicateBlocked:true,testDuplicateBlocked:true};
  }catch(error){
    if(error instanceof SmokeError)error.diagnostics={temporaryAlive:Boolean(temporary&&driver.alive(temporary)),exitCode:temporary?.exitCode??null,safeCodes:temporary?.safeCodes||[]};
    if(temporary)await driver.shutdown(temporary);
    throw error;
  }
}

async function provisionPipe(driver,{credential,origin},setOwned=()=>{}){
  const id=randomUUID(),connections=new Set();let deliveries=0,child;
  const pipe=net.createServer(connection=>{
    connections.add(connection);connection.on('error',()=>{});connection.on('close',()=>connections.delete(connection));
    if(deliveries++){connection.destroy();return;}
    connection.end(JSON.stringify({credential,apiOrigin:origin,webOrigin:null}));
  });
  try {
    await new Promise((resolve,reject)=>{pipe.once('error',reject);pipe.listen('\\\\.\\pipe\\LeadHunt.Agent.Provision.'+id,resolve);});
    child=driver.launch(['--provision-device','--credential-pipe='+id]);setOwned(child);
    try {await driver.exited(child,'PROVISION_TIMEOUT',20000);}catch{throw new SmokeError('PROVISION_FAILED');}
    if(deliveries!==1)throw new SmokeError('PIPE_DELIVERY_FAILED');setOwned(null);
  }finally{
    credential=null;
    for(const connection of connections)connection.destroy();
    if(pipe.listening)await new Promise(resolve=>pipe.close(resolve));
  }
}

async function startInstalledSmoke({write=console.log,signal,checkpoint='heartbeat',recoverySelection=['a','b','c']}={}){
  if(!['heartbeat','search','recovery'].includes(checkpoint))throw new SmokeError('INVALID_CHECKPOINT');
  const checkAbort=()=>{if(signal?.aborted)throw new SmokeError('SMOKE_CANCELLED');};
  checkAbort();
  const executable=installedExecutable();
  const root=path.join(os.tmpdir(),'leadhunt-stage8-installed-'+randomUUID());fs.mkdirSync(root);safeRoot(root);
  const directory=path.join(root,'leadhunt-stage8-agent');fs.mkdirSync(directory);
  const config=new LocalConfig(directory,{testMode:true});config.save({schemaVersion:1,apiOrigin:null,webOrigin:null,startWithWindows:false,search:null,automation:{}});
  const driver=windowsDriver(executable,directory);let owned,cloud,device,sessionId,peer,searches,recoveries,stopping=false,blocked=false,cleanupFlight,monitor,expiryTimer;
  const base={testType:'installed-development-host',cleanMachine:false,gateBApproved:false,candidateVersion:'0.1.2',checkpoint:'WAITING',executable,profileDirectory:directory,approvedInstallerSha256:APPROVED_INSTALLER,installedAsarSha256:APPROVED_ASAR};
  let evidence={...base};const statusFlights=new Set();
  const persist=()=>{safeRoot(root);assertSafeEvidence(evidence);fs.writeFileSync(path.join(root,'evidence.json'),JSON.stringify(evidence,null,2));};
  let onStop=()=>{};
  async function cleanup(){
    if(cleanupFlight)return cleanupFlight;
    cleanupFlight=(async()=>{
      stopping=true;clearInterval(monitor);clearTimeout(expiryTimer);
      let failed=false;
      cloud?.gateway?.cut();
      try{if(cloud&&device)await cloud.revokeDevice(device.deviceId);}catch{failed=true;}
      // Do not destroy services if instrumented calls cannot be drained.
      if(recoveries){try{await recoveries.stop();}catch{throw new SmokeError('CLEANUP_INCOMPLETE');}}
      await Promise.allSettled([...statusFlights]);
      try{if(searches)await searches.stop();}catch{failed=true;}
      try{if(owned)await driver.shutdown(owned);owned=null;}catch{failed=true;}
      try{if(peer)await peer.close();}catch{failed=true;}
      try{if(cloud)await cloud.close();}catch{failed=true;}
      if(failed)throw new SmokeError('CLEANUP_INCOMPLETE');
      removeRoot(root);
      write('[TEST MODE] Cleanup complete; normal profile preserved');onStop(blocked);
    })();
    return cleanupFlight;
  }
  async function snapshotStatus(){
    if(stopping)return {checkpoint:'STOPPING'};
    const row=(await cloud.db.query('SELECT session_id,connected,last_seen_at FROM public.worker_heartbeats WHERE workspace_id=1 AND device_id=$1',[device.deviceId])).rows[0];
    const currentSession=recoveries?.sessionId()||sessionId;
    const correlated=row?.session_id===currentSession&&row.connected;
    const facts=cloud.observer.evidence(device.deviceId,currentSession),counts=await cloud.noWork();
    if(stopping)return {checkpoint:'STOPPING'};
    const workValid=recoveries?await recoveries.allowedWork():searches?await searches.allowedWork():counts.empty;
    if(stopping)return {checkpoint:'STOPPING'};
    const ready=correlated&&driver.alive(owned)&&cloud.observer.checkpoint(device.deviceId,currentSession)&&workValid;
    const searchState=searches?.status();
    const recoveryState=recoveries?.status();
    const current=searchState?.suiteConfirmed?'SEARCH_SUITE_CONFIRMED':searchState?.active?'SEARCH_RUNNING':searchState?.scenarios.some(s=>s.status==='passed')?'SEARCH_COMPLETED':'HEARTBEAT_CONFIRMED';
    const recoveryPhase=recoveryState?.scenarios.find(s=>s.kind===recoveryState.active)?.phase;
    evidence={...evidence,...facts,deviceId:device.deviceId,sessionId:currentSession,sessionCorrelated:Boolean(correlated),agentPid:owned?.pid,counts,
      ...(searchState?{search:searchState}:{}),...(recoveryState?{recovery:recoveryState}:{}),
      checkpoint:recoveryState?.active?recoveryPhase:ready?(recoveryState?.suiteConfirmed?'RECOVERY_SUITE_CONFIRMED':current):'WAITING'};persist();return evidence;
  }
  function status(){const flight=snapshotStatus();statusFlights.add(flight);flight.then(()=>statusFlights.delete(flight),()=>statusFlights.delete(flight));return flight;}
  async function focus(){if(!driver.alive(owned))throw new SmokeError('TEST_AGENT_NOT_RUNNING');const focused=driver.launch();await driver.exited(focused,'FOCUS_TIMEOUT',10000);}
  try {
    write('[TEST MODE] Installed executable verified: '+executable);
    write('[TEST MODE] Temporary profile: '+directory);
    evidence.singleInstance=await singleInstancePreflight(driver,child=>{owned=child;});persist();
    checkAbort();
    write('[TEST MODE] Single-instance: coexistence and both duplicate checks passed');
    cloud=await startStage8Cloud({parentDirectory:root,accountName:'TEST MODE — Etapa 8 / '+path.basename(root).slice(-8),recovery:checkpoint==='recovery'});
    if(['search','recovery'].includes(checkpoint)){
      peer=await startSyntheticCdp();
      config.save({...config.load(),search:{mode:'connect',profileKey:'synthetic',port:peer.port}});
    }
    checkAbort();
    write('[TEST MODE] Disposable Cloud: '+cloud.origin);
    const unauthenticated=await fetch(cloud.origin+'/api/agent/runtime',{signal:AbortSignal.timeout(5000)});
    if(unauthenticated.status!==401)throw new SmokeError('AUTH_GATE_MISSING');
    device=await cloud.issueDevice();
    checkAbort();
    await provisionPipe(driver,{credential:device.credential,origin:cloud.origin},child=>{owned=child;});
    checkAbort();
    if(!fs.existsSync(path.join(directory,'device.bin'))||fs.readFileSync(path.join(directory,'device.bin')).includes(Buffer.from(device.credential)))throw new SmokeError('PROTECTED_CREDENTIAL_MISSING');
    device.credential=null;
    await until(async()=>{
      checkAbort();
      const row=(await cloud.db.query('SELECT session_id,connected FROM public.worker_heartbeats WHERE workspace_id=1 AND device_id=$1',[device.deviceId])).rows[0];
      if(!row||row.connected)return false;evidence.provisioningSessionId=row.session_id;return true;
    },{timeout:10000,code:'PROVISION_SESSION_STILL_CONNECTED'});
    write('[TEST MODE] Device provisioned through named pipe and real DPAPI');
    owned=driver.launch();
    await until(async()=>{
      checkAbort();
      if(!driver.alive(owned))throw new SmokeError('TEST_RUNTIME_EXITED');
      const row=(await cloud.db.query('SELECT session_id FROM public.worker_heartbeats WHERE workspace_id=1 AND device_id=$1 AND connected',[device.deviceId])).rows[0];
      if(!row||row.session_id===evidence.provisioningSessionId)return false;
      sessionId=row.session_id;return cloud.observer.checkpoint(device.deviceId,sessionId);
    },{timeout:45000});
    const heartbeatEvidence=await status();if(heartbeatEvidence.checkpoint!=='HEARTBEAT_CONFIRMED')throw new SmokeError('CHECKPOINT_NOT_CORRELATED');
    write('[CHECKPOINT] HEARTBEAT_CONFIRMED');write(JSON.stringify(heartbeatEvidence,null,2));
    if(checkpoint==='search')searches=createSearchScenarios({cloud,peer,deviceId:device.deviceId,sessionId,write,assertLive(){checkAbort();if(stopping||!driver.alive(owned))throw new SmokeError('TEST_RUNTIME_EXITED');if(!cloud.observer.checkpoint(device.deviceId,sessionId))throw new SmokeError('CHECKPOINT_NOT_CORRELATED');}});
    if(checkpoint==='recovery')recoveries=createRecoveryScenarios({cloud,peer,deviceId:device.deviceId,sessionId,selection:recoverySelection,signal,write,
      assertProcess(){checkAbort();if(stopping||!driver.alive(owned))throw new SmokeError('TEST_RUNTIME_EXITED');},
      async restartTest(){
        const protectedBefore=fs.readFileSync(path.join(directory,'device.bin')),configBefore=fs.readFileSync(config.file),oldPid=owned.pid;
        await driver.shutdown();owned=null;checkAbort();owned=driver.launch();
        if(!protectedBefore.equals(fs.readFileSync(path.join(directory,'device.bin')))||!configBefore.equals(fs.readFileSync(config.file)))throw new SmokeError('RESTART_CHANGED_LOCAL_STATE');
        return {oldPid,newPid:owned.pid,protectedStoreUnchanged:true,configUnchanged:true};
      }});
    write('[WAITING] No jobs created. Commands: status | focus | '+(searches?'search | search-duplicates | ':recoveries?'recovery-a | recovery-b | recovery-c | ':'')+'cleanup. Keep this terminal open.');
    if(Date.parse(device.expiresAt)<=Date.now())throw new SmokeError('FIXTURE_CREDENTIAL_EXPIRED');
    expiryTimer=setTimeout(()=>{write('[TEST MODE] Credential lifetime ended; cleaning up');cleanup().catch(()=>write('[BLOCKED] CLEANUP_INCOMPLETE'));},Date.parse(device.expiresAt)-Date.now());
    monitor=setInterval(()=>{
      status().then(value=>{if(!stopping&&!searches&&!recoveries&&!value.counts.empty){blocked=true;write('[BLOCKED] UNEXPECTED_WORK');return cleanup();}}).catch(()=>{if(!stopping){blocked=true;write('[BLOCKED] MONITOR_FAILED');cleanup().catch(()=>write('[BLOCKED] CLEANUP_INCOMPLETE'));}});
    },5000);
    return {status,focus,cleanup,runSearch(kind){if(!searches)throw new SmokeError('SEARCH_MODE_REQUIRED');return searches.run(kind);},
      runRecovery(kind){if(!recoveries)throw new SmokeError('RECOVERY_MODE_REQUIRED');if(!recoveries.status().scenarios.some(s=>s.kind===kind)&&Date.parse(device.expiresAt)-Date.now()<480000)throw new SmokeError('FIXTURE_CREDENTIAL_TOO_SHORT');return recoveries.run(kind);},
      onStop(callback){onStop=callback;},root};
  }catch(error){
    try{await cleanup();}catch{write('[BLOCKED] CLEANUP_INCOMPLETE; temporary resources preserved: '+root);}
    throw error;
  }
}
module.exports={SmokeError,validateSmokeArgs,assertSafeEvidence,until,safeRoot,removeRoot,installedExecutable,windowsDriver,singleInstancePreflight,provisionPipe,startInstalledSmoke,APPROVED_ASAR};
