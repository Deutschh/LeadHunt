const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, utilityProcess, safeStorage } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const { LocalConfig, validateConfig } = require('../platform/localConfig');
const { CredentialStore } = require('../platform/credentialStore');
const { LocalLogger } = require('../platform/logging');
const { LeadHuntApiClient } = require('../core/apiClient');
const { AgentSocketClient } = require('../core/socketClient');
const { AgentError, safeCode } = require('../core/errors');
const { cleanupLocal } = require('../platform/cleanup');

// Only OS plumbing reaches children. No inherited server configuration.
const environmentKeys=['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)','ProgramData','ALLUSERSPROFILE','HOMEDRIVE','HOMEPATH'];
const childEnvironment=Object.fromEntries(environmentKeys.filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
for(const key of Object.keys(process.env))if(!environmentKeys.includes(key))delete process.env[key];
const testMode=process.argv.includes('--test-mode');
let directory=path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'),'AppData','Local'),'LeadHunt','Agent');
const override=process.argv.find(arg=>arg.startsWith('--data-dir='));
if(override) {
  const target=path.resolve(override.slice('--data-dir='.length)),temporary=path.resolve(os.tmpdir());
  if(!testMode||!target.startsWith(temporary+path.sep)||!path.basename(target).startsWith('leadhunt-stage8-'))app.exit(1);
  directory=target;
}
app.setName('LeadHunt Agent');app.setAppUserModelId('com.leadhunt.agent');app.setPath('userData',directory);
let window,tray,child,config,configStore,store,logger,quitting=false,transition=false,retryTimer;
let state={connected:false,working:false,degraded:true,reason:'CREDENTIAL_REQUIRED',accountName:''};
if(!app.requestSingleInstanceLock())app.exit(0);
app.on('second-instance',(_event,args)=>{if(args.includes('--quit-for-install'))shutdown();else show();});
if(process.argv.includes('--quit-for-install'))app.exit(0);

function publish(update={}) {
  state={...state,...update};
  if(window&&!window.isDestroyed())window.webContents.send('agent:state',view());
  tray?.setToolTip(`LeadHunt Agent — ${state.working?'Trabalhando':state.degraded?'Degradado':'Pronto'}`);
}
function view() {
  return {...state,version:app.getVersion(),canOpenWeb:Boolean(config?.webOrigin),startWithWindows:app.isPackaged&&!testMode ? app.getLoginItemSettings({path:process.execPath,args:['--startup']}).executableWillLaunchAtLogin : Boolean(config?.startWithWindows)};
}
function show() {if(window&&!window.isDestroyed()){window.show();window.focus();}}
function openWeb() {if(config?.webOrigin)shell.openExternal(config.webOrigin).catch(()=>publish({reason:'LOCAL_EXECUTION_FAILED'}));}
function createWindow() {
  window=new BrowserWindow({width:420,height:430,resizable:false,show:!process.argv.includes('--startup'),title:'LeadHunt Agent',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,devTools:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());
  window.on('close',event=>{if(!quitting){event.preventDefault();window.hide();}});
  window.loadFile(path.join(__dirname,'ui','index.html'));
  ipcMain.handle('agent:view',event=>{verifySender(event);return view();});
  ipcMain.handle('agent:open',event=>{verifySender(event);openWeb();});
  ipcMain.handle('agent:restart',async event=>{verifySender(event);await restart();});
  ipcMain.handle('agent:startup',(event,enabled)=>{
    verifySender(event);if(typeof enabled!=='boolean'||!config)throw new Error('INVALID_SETTING');
    config={...config,startWithWindows:enabled};configStore.save(config);
    if(app.isPackaged&&!testMode)app.setLoginItemSettings({openAtLogin:enabled,path:process.execPath,args:['--startup'],name:'LeadHuntAgent'});
    publish();return view();
  });
  const bitmap=Buffer.alloc(16*16*4);
  for(let y=2;y<14;y++)for(let x=3;x<13;x++)if(x<6||y>10){const i=(y*16+x)*4;bitmap[i]=50;bitmap[i+1]=50;bitmap[i+2]=50;bitmap[i+3]=255;}
  tray=new Tray(nativeImage.createFromBitmap(bitmap,{width:16,height:16}));
  tray.setContextMenu(Menu.buildFromTemplate([{label:'Abrir Agent',click:show},{label:'Abrir LeadHunt',click:openWeb},{label:'Reiniciar Agent',click:()=>restart()},{type:'separator'},{label:'Encerrar Agent',click:()=>shutdown()}]));
  tray.on('double-click',show);publish();
}
function verifySender(event) {if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame)throw new Error('IPC_FORBIDDEN');}
async function startRuntime() {
  if(!config?.apiOrigin) {publish({degraded:true,reason:'CONFIG_REQUIRED'});return;}
  try {
    const credential=await store.load(config.apiOrigin);
    child=utilityProcess.fork(path.join(__dirname,'worker.js'),[],{cwd:directory,env:childEnvironment,stdio:'pipe',serviceName:'LeadHunt Agent Runtime'});
    const current=child;
    current.stdout?.resume();current.stderr?.resume();
    current.on('message',message=>{if(child===current&&message?.type==='state')publish(message.state);});
    current.on('exit',()=>{
      if(child!==current)return;child=null;
      if(!quitting&&!transition){logger.write('runtime_exited');publish({connected:false,working:false,degraded:true,reason:'LOCAL_EXECUTION_FAILED'});retryTimer=setTimeout(()=>startRuntime(),5000);}
    });
    current.postMessage({type:'start',config,directory,credential,version:app.getVersion(),testMode});
  } catch(error) {publish({connected:false,working:false,degraded:true,reason:safeCode(error)});}
}
async function stopRuntime() {
  clearTimeout(retryTimer);const current=child;if(!current)return;
  let timer;
  await new Promise(resolve=>{current.once('exit',resolve);current.postMessage({type:'stop'});timer=setTimeout(()=>{current.kill();resolve();},32000);});
  clearTimeout(timer);if(child===current)child=null;
}
async function restart() {
  if(transition||quitting)return;transition=true;
  try {await stopRuntime();config=configStore.load();await startRuntime();}
  catch(error){publish({degraded:true,reason:safeCode(error)});}
  finally{transition=false;}
}
async function shutdown() {if(quitting)return;quitting=true;await stopRuntime();tray?.destroy();app.quit();}
async function provision() {
  // Administrative credentials are never accepted. This consumes a previously
  // issued device credential over a private named pipe, never in argv.
  const pipeId=process.argv.find(arg=>arg.startsWith('--credential-pipe='))?.slice('--credential-pipe='.length);
  if(!/^[0-9a-f-]{36}$/i.test(pipeId||''))throw new AgentError('CREDENTIAL_REQUIRED');
  const input=net.connect('\\\\.\\pipe\\LeadHunt.Agent.Provision.'+pipeId);
  let data='',timer;
  const value=await new Promise((resolve,reject)=>{
    timer=setTimeout(()=>{input.destroy();reject(new AgentError('CREDENTIAL_REQUIRED'));},15000);
    input.on('data',chunk=>{data+=chunk;if(Buffer.byteLength(data)>8192){input.destroy();reject(new AgentError('CREDENTIAL_REQUIRED'));}});
    input.once('end',()=>{try{resolve(JSON.parse(data));}catch{reject(new AgentError('CREDENTIAL_REQUIRED'));}});input.once('error',()=>reject(new AgentError('CREDENTIAL_REQUIRED')));
  }).finally(()=>{clearTimeout(timer);input.destroy();});
  if(!value||Object.keys(value).some(key=>!['credential','apiOrigin','webOrigin'].includes(key)))throw new AgentError('CREDENTIAL_REQUIRED');
  const next=validateConfig({...config,apiOrigin:value.apiOrigin,webOrigin:value.webOrigin},testMode);
  const api=new LeadHuntApiClient({origin:next.apiOrigin,credential:value.credential,testMode});
  const socket=new AgentSocketClient({origin:next.apiOrigin,credential:value.credential,version:app.getVersion(),testMode,state:()=>({status:'online',runtimeState:'idle'})});
  try {
    await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(new AgentError('HTTP_TIMEOUT')),15000);
      socket.once('fatal',reject);socket.once('ready',async info=>{try{api.setSession(info.sessionId);const snapshot=await api.snapshot();if(snapshot.protocolVersion!==1)throw new AgentError('PROTOCOL_INCOMPATIBLE');resolve();}catch(error){reject(error);}});socket.start();
    });
    await store.save(value.credential,next.apiOrigin);configStore.save(next);
  } finally {clearTimeout(timer);socket.close();data='';}
}
app.whenReady().then(async()=>{
  if(process.platform!=='win32'||Number(process.versions.node.split('.')[0])<22)throw new AgentError('PROTOCOL_INCOMPATIBLE');
  fs.mkdirSync(directory,{recursive:true});if(fs.lstatSync(directory).isSymbolicLink())throw new Error('DATA_PATH_INVALID');
  if(process.argv.includes('--cleanup-local')) {
    if(!testMode)app.setLoginItemSettings({openAtLogin:false,path:process.execPath,args:['--startup'],name:'LeadHuntAgent'});
    cleanupLocal(directory,process.argv.includes('--remove-local-data'));app.exit(0);return;
  }
  logger=new LocalLogger(directory);configStore=new LocalConfig(directory,{testMode});store=new CredentialStore(directory,safeStorage,{testMode});
  try {config=configStore.load();}catch(error){state.reason=safeCode(error);}
  if(process.argv.includes('--provision-device')) {try{if(!config)throw new Error();await provision();app.exit(0);}catch(error){process.stderr.write(safeCode(error)+'\n');app.exit(1);}return;}
  if(config&&!fs.existsSync(configStore.file)){
    configStore.save(config);if(app.isPackaged&&!testMode)app.setLoginItemSettings({openAtLogin:config.startWithWindows,path:process.execPath,args:['--startup'],name:'LeadHuntAgent'});
  }
  createWindow();await startRuntime();
}).catch(error=>{logger?.write('desktop_error',{code:safeCode(error)});process.stderr.write(safeCode(error)+'\n');app.exit(1);});
app.on('before-quit',event=>{if(!quitting){event.preventDefault();shutdown();}});
app.on('window-all-closed',()=>{});
