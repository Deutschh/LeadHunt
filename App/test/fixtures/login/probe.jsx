import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import axios from 'axios';
import {AuthProvider,useAuth} from '../../../src/auth/AuthProvider.jsx';
import AuthRoutes from '../../../src/auth/AuthRoutes.jsx';
import {AdminProvider} from '../../../src/admin/AdminProvider.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=(value,code)=>{if(!value)throw new Error(code);};
let latest,resolveLogin,rejectLogin,loginCalls=0;
const identity={user:{id:'1',name:'Fixture',email:'user@example.test'},membership:{userId:'1',workspaceId:'1',role:'owner'},session:{id:'s'.repeat(43),authVersion:0},workspace:{id:'1',name:'Fixture',accountStatus:'pending',isActive:true,timezone:'America/Sao_Paulo',releaseChannel:'stable',minProfiles:2,maxProfiles:2}};
const httpError=(status,code)=>Object.assign(new Error(code),{isAxiosError:true,response:{status,data:{code,error:code}}});
axios.defaults.adapter=async config=>{
  if(config.url==='/auth/refresh')throw httpError(401,'INVALID_SESSION');
  if(config.url==='/auth/login'){loginCalls++;return new Promise((resolve,reject)=>{resolveLogin=()=>resolve({data:{accessToken:'fixture-session',tokenType:'Bearer',expiresIn:600},status:200,config,headers:{}});rejectLogin=()=>reject(httpError(401,'INVALID_CREDENTIALS'));});}
  if(config.url==='/auth/me')return {data:identity,status:200,config,headers:{}};
  throw httpError(403,'ADMIN_ACCESS_DENIED');
};
function Probe(){latest=useAuth();return null;}
const root=createRoot(document.getElementById('root'));
const render=()=>root.render(<MemoryRouter initialEntries={['/login']}><AuthProvider><Probe/><AdminProvider><AuthRoutes operationalElement={<div>Private</div>}/></AdminProvider></AuthProvider></MemoryRouter>);
async function settle(predicate){for(let n=0;n<100;n++){await act(async()=>{await wait(10);});if(predicate())return;}throw new Error('DOM_TIMEOUT');}
function setInput(input,value){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}
window.loginProbe=(async()=>{
  await act(async()=>render());await settle(()=>latest.status==='anonymous'&&document.querySelector('form'));
  const form=document.querySelector('form'),email=document.getElementById('login-email'),password=document.getElementById('login-password');
  await act(async()=>{setInput(email,'user@example.test');setInput(password,'wrong password');password.focus();});
  const version=latest.sessionVersion;
  await act(async()=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  await settle(()=>loginCalls===1);
  check(latest.sessionVersion>version,'SESSION_VERSION_DID_NOT_CHANGE');
  check(document.querySelector('form')===form,'FORM_REMOUNTED_DURING_REQUEST');
  check(document.activeElement===password,'FOCUS_LOST');
  check(form.querySelector('button[type="submit"]').disabled,'LOADING_LOST');
  await act(async()=>rejectLogin());await settle(()=>!form.querySelector('button[type="submit"]').disabled);
  check(document.querySelector('form')===form,'FORM_REMOUNTED_AFTER_FAILURE');
  check(email.value==='user@example.test'&&password.value==='wrong password','FIELDS_LOST');
  check(document.body.textContent.includes('E-mail ou senha inválidos.'),'ERROR_NOT_VISIBLE');
  await act(async()=>{setInput(password,'valid fixture password');});
  await act(async()=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  await settle(()=>loginCalls===2);check(document.querySelector('form')===form,'VALID_LOGIN_REMOUNTED_DURING_REQUEST');
  await act(async()=>resolveLogin());await settle(()=>latest.status==='authenticated');
  check(!document.querySelector('form'),'VALID_LOGIN_DID_NOT_NAVIGATE');
  await act(async()=>root.unmount());return {passed:true,cases:5};
})().catch(error=>({passed:false,code:error.message}));
