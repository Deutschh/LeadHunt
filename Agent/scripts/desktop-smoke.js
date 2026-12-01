const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const root=path.resolve(__dirname,'..');
const keys=['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)'];
const env=Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-stage8-desktop-'));
try {
  const result=execFileSync(require('electron'),[path.join(__dirname,'desktop-probe.js'),'--probe-dir='+directory],{cwd:root,env,windowsHide:true,timeout:45000,encoding:'utf8'});
  console.log(result.trim());
  if(!fs.existsSync(path.join(root,'dist','desktop-smoke.json')))throw new Error('Desktop evidence missing');
} finally {
  if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('leadhunt-stage8-'))throw new Error('unsafe cleanup');
  fs.rmSync(directory,{recursive:true,force:true});
}
