const test=require('node:test'),assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

test('conversation composer: real local DOM, BrowserRuntime and executor, no commercial network',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-stage8-composer-'));
  const keys=['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)'];
  const env=Object.fromEntries(keys.filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
  try{
    const {stdout}=await promisify(execFile)(require('electron'),[path.join(__dirname,'helpers/conversationProbe.cjs'),'--probe-dir='+directory],{env,windowsHide:true,timeout:45000,maxBuffer:65536});
    const report=JSON.parse(stdout.trim());assert.equal(report.passed,true);assert.equal(report.externalRequests,0);
    for(const scenario of report.scenarios)await t.test(scenario.name,()=>assert.equal(scenario.passed,true));
  }catch(error){if(error.stdout)t.diagnostic(error.stdout.trim());throw error;}
  finally{
    if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('leadhunt-stage8-composer-'))throw new Error('UNSAFE_TEST_DIRECTORY');
    fs.rmSync(directory,{recursive:true,force:true});
  }
});
