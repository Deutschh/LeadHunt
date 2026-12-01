import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
test('real React DOM preserves login form, focus, fields, loading and errors across sessionVersion changes; valid login navigates',async()=>{
  const appRoot=fileURLToPath(new URL('..',import.meta.url)),directory=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-app-login-'));
  try{
    await build({root:path.join(appRoot,'test/fixtures/login'),configFile:false,envFile:false,logLevel:'silent',base:'./',define:{'process.env.NODE_ENV':'"development"','import.meta.env.VITE_API_URL':'"https://fixture.invalid"'},esbuild:{jsx:'automatic'},build:{outDir:path.join(directory,'build'),emptyOutDir:true}});
    const executable=path.resolve(appRoot,'../Agent/node_modules/electron/dist/electron.exe');
    const env=Object.fromEntries(['SystemRoot','WINDIR','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','COMSPEC'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
    const {stdout}=await promisify(execFile)(executable,[path.join(appRoot,'test/helpers/loginProbe.cjs'),'--probe-root='+directory],{env,windowsHide:true,timeout:45000,maxBuffer:65536});
    const result=JSON.parse(stdout.trim().split(/\r?\n/).at(-1));assert.equal(result.passed,true,result.code);assert.equal(result.cases,5);
  }catch(error){if(error.stdout){const result=JSON.parse(error.stdout.trim().split(/\r?\n/).at(-1));assert.fail(result.code);}throw error;}
  finally{if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('leadhunt-app-login-'))throw new Error('UNSAFE_TEST_CLEANUP');fs.rmSync(directory,{recursive:true,force:true});}
});
