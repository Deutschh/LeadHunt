const {app,BrowserWindow,session}=require('electron');
const path=require('node:path');
const root=process.argv.find(arg=>arg.startsWith('--probe-root=')).slice('--probe-root='.length);
app.setPath('userData',path.join(root,'electron-data'));
app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest((request,callback)=>callback({cancel:!request.url.startsWith('file:')}));
  const window=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
  const errors=[];window.webContents.on('console-message',(...args)=>{const detail=args.find(arg=>arg&&typeof arg.message==='string');if(detail)errors.push(detail.message.slice(0,200));});
  await window.loadFile(path.join(root,'build','index.html'));
  const result=await window.webContents.executeJavaScript('new Promise((resolve)=>{let n=0;const timer=setInterval(()=>{if(window.loginProbe){clearInterval(timer);resolve(window.loginProbe);}else if(++n>100){clearInterval(timer);resolve({passed:false,code:"PROBE_NOT_LOADED"});}},20);})');
  if(!result.passed&&errors.length)result.code+=' '+errors.join(' | ');
  process.stdout.write(JSON.stringify(result)+'\n');app.exit(result.passed?0:1);
}).catch(error=>{process.stdout.write(JSON.stringify({passed:false,code:String(error.message).slice(0,200)})+'\n');app.exit(1);});
