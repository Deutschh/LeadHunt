require('../helpers/safeTestEnvironment');
const test=require('node:test'),assert=require('node:assert/strict');
const {Pool}=require('pg');
const {startLocalPostgres}=require('../helpers/localPostgres');
const {createAuthCryptoService}=require('../../src/services/authCryptoService');
const {createAccountPasswordService}=require('../../src/services/accountPasswordService');
const {createPasswordRecoveryService}=require('../../src/services/passwordRecoveryService');
const {createAuthSessionService}=require('../../src/services/authSessionService');
const {createAuthIdentityService}=require('../../src/services/authIdentityService');
const {createAuthService}=require('../../src/services/authService');

test('password changes invalidate previous recovery authority atomically on disposable PostgreSQL',{timeout:90000},async t=>{
  const local=await startLocalPostgres(),db=new Pool({...local.config,max:12});
  t.after(async()=>{await db.end();await local.stop();});
  const config={otpHmacSecret:'h'.repeat(32),devEmailBypassEnabled:false,passwordResetTtlMinutes:30,
    refreshTokenTtlSeconds:86400,otpExpiresInMinutes:10,otpMaxAttempts:5,resendCooldownSeconds:60,maxChallengesPerHour:5};
  const cryptoService=createAuthCryptoService(config),deliveries=[];let sequence=0;
  const accounts=database=>createAccountPasswordService({db:database,cryptoService});
  const recovery=database=>createPasswordRecoveryService({db:database,cryptoService,config,
    emailService:{sendPasswordResetEmail:async value=>deliveries.push(value)},logger:{error(){}}});
  const sessions=createAuthSessionService({db,cryptoService,config,accessTokenService:{issue:()=> 'fixture-access'},logger:{warn(){}}});
  async function fixture(verified=true){
    const email=`recovery-${++sequence}@example.test`,password='original fixture password';
    const user=(await db.query(`INSERT INTO public.users(name,email,password_hash,email_verified_at,auth_version)
      VALUES('Recovery Fixture',$1,$2,CASE WHEN $3 THEN clock_timestamp() END,3) RETURNING id`,[email,await cryptoService.hashPassword(password),verified])).rows[0];
    if(verified)await db.query("INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES(1,$1,'member')",[user.id]);
    return {...user,email,password};
  }
  const user=f=>db.query('SELECT password_hash,auth_version FROM public.users WHERE id=$1',[f.id]).then(r=>r.rows[0]);
  const tokens=f=>db.query('SELECT consumed_at,invalidated_at FROM public.password_reset_tokens WHERE user_id=$1 ORDER BY id',[f.id]).then(r=>r.rows);
  async function issue(f,database=db){await recovery(database).forgot({email:f.email});return deliveries.at(-1).token;}
  async function invalid(token){await assert.rejects(recovery(db).reset({token,password:'rejected fixture password'}),{code:'INVALID_RESET_TOKEN',status:400,publicMessage:'Token de recuperação inválido ou expirado.'});}
  async function changed(f,password,oldRefresh,version=4){
    const current=await user(f);assert.equal(current.auth_version,version);
    assert.equal(await cryptoService.verifyPassword(f.password,current.password_hash),false);
    assert.equal(await cryptoService.verifyPassword(password,current.password_hash),true);
    if(oldRefresh)await assert.rejects(sessions.refresh(oldRefresh),{code:'INVALID_SESSION'});
    await assert.rejects(createAuthIdentityService({db}).resolve({userId:f.id,authVersion:3}),{code:'INVALID_ACCESS_TOKEN'});
  }

  // Test-only barriers retain the real transaction/user lock. No DB timestamps
  // or credential states are rewritten to simulate races.
  function instrument({holdMarker,failAfter}={}){
    let entered,release;const reached=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    const result={pid:null,reached,release,db:{query:db.query.bind(db),async connect(){
      const client=await db.connect();result.pid=client.processID;let held=false;
      return {release:()=>client.release(),async query(sql,params){
        const value=await client.query(sql,params);
        if(failAfter&&sql.includes(failAfter))throw new Error('INJECTED_INVALIDATION_FAILURE');
        if(holdMarker&&!held&&(sql===holdMarker||sql.includes('/* '+holdMarker+' */'))){held=true;entered();await gate;}
        return value;
      }};
    }}};return result;
  }
  async function until(predicate){const end=Date.now()+5000;while(Date.now()<end){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('LOCK_NOT_OBSERVED');}
  async function blocked(other){await until(async()=>other.pid&&(await db.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'",[other.pid])).rowCount===1);}
  const outcome=promise=>promise.then(value=>({value}),error=>({error}));

  for(const kind of ['change','maintenance'])await t.test(`issued token is rejected after ${kind}; other user stays valid`,async()=>{
    const f=await fixture(),other=await fixture(),token=await issue(f),otherToken=await issue(other);
    const login=await sessions.login({email:f.email,password:f.password}),password='new fixture password';
    if(kind==='change')await accounts(db).changePassword({userId:f.id,currentPassword:f.password,newPassword:password});
    else await accounts(db).resetPasswordByEmail({email:f.email,newPassword:password});
    await invalid(token);await changed(f,password,login.refreshToken);
    assert.ok((await tokens(f))[0].invalidated_at);assert.equal((await tokens(f))[0].consumed_at,null);
    await recovery(db).reset({token:otherToken,password:'other fixture password'});
  });

  await t.test('only one recovery may be open; reset consumes A, rejects older B and replay; new C remains valid',async()=>{
    const f=await fixture(),tokenB=await issue(f),tokenA=await issue(f),login=await sessions.login({email:f.email,password:f.password});
    assert.equal((await tokens(f)).filter(r=>!r.invalidated_at&&!r.consumed_at).length,1);
    await recovery(db).reset({token:tokenA,password:'first recovered fixture password'});
    await invalid(tokenB);await invalid(tokenA);await changed(f,'first recovered fixture password',login.refreshToken);
    assert.equal((await tokens(f)).filter(r=>!r.invalidated_at&&!r.consumed_at).length,0);
    const tokenC=await issue(f);await recovery(db).reset({token:tokenC,password:'second recovered fixture password'});
    await changed(f,'second recovered fixture password',null,5);
  });

  for(const first of ['change','reset'])await t.test(`old reset versus authenticated change: ${first} owns the user lock first`,async()=>{
    const f=await fixture(),token=await issue(f),gate=instrument({holdMarker:first==='change'?'account-password:lock-user':'auth-password:lock-reset-user'}),other=instrument();
    let a,b;
    try{
      a=outcome(first==='change'?accounts(gate.db).changePassword({userId:f.id,currentPassword:f.password,newPassword:'changed fixture password'}):recovery(gate.db).reset({token,password:'recovered fixture password'}));
      await gate.reached;
      b=outcome(first==='change'?recovery(other.db).reset({token,password:'stale overwrite fixture password'}):accounts(other.db).changePassword({userId:f.id,currentPassword:f.password,newPassword:'changed fixture password'}));
      await blocked(other);gate.release();assert.equal((await a).error,undefined);
      assert.equal((await b).error?.code,first==='change'?'INVALID_RESET_TOKEN':'CURRENT_PASSWORD_INVALID');
      await changed(f,first==='change'?'changed fixture password':'recovered fixture password');await invalid(token);
    }finally{gate.release();await Promise.all([a,b].filter(Boolean));}
  });

  await t.test('reset first then administrative reset serializes and preserves the final administrative password',async()=>{
    const f=await fixture(),token=await issue(f),gate=instrument({holdMarker:'auth-password:lock-reset-user'}),other=instrument();let a,b;
    try{
      a=outcome(recovery(gate.db).reset({token,password:'recovered fixture password'}));await gate.reached;
      b=outcome(accounts(other.db).resetPasswordByEmail({email:f.email,newPassword:'admin fixture password'}));
      await blocked(other);gate.release();assert.equal((await a).error,undefined);assert.equal((await b).error,undefined);
      await invalid(token);await changed(f,'admin fixture password',null,5);
    }finally{gate.release();await Promise.all([a,b].filter(Boolean));}
  });

  await t.test('forgot queued behind password change issues C under the new state and C is usable',async()=>{
    const f=await fixture(),old=await issue(f),gate=instrument({holdMarker:'account-password:lock-user'}),other=instrument();let a,b;
    try{
      a=outcome(accounts(gate.db).changePassword({userId:f.id,currentPassword:f.password,newPassword:'changed fixture password'}));await gate.reached;
      b=outcome(issue(f,other.db));await blocked(other);gate.release();assert.equal((await a).error,undefined);
      const issued=await b;assert.equal(issued.error,undefined);await invalid(old);
      await recovery(db).reset({token:issued.value,password:'after change fixture password'});await changed(f,'after change fixture password',null,5);
    }finally{gate.release();await Promise.all([a,b].filter(Boolean));}
  });

  await t.test('transaction starting before token issuance still invalidates it without timestamp constraint failure',async()=>{
    const f=await fixture(),gate=instrument({holdMarker:'BEGIN'});let pending;
    try{
      pending=outcome(accounts(gate.db).changePassword({userId:f.id,currentPassword:f.password,newPassword:'changed fixture password'}));await gate.reached;
      const token=await issue(f);gate.release();assert.equal((await pending).error,undefined);
      await invalid(token);await changed(f,'changed fixture password');
    }finally{gate.release();if(pending)await pending;}
  });

  for(const kind of ['change','maintenance','reset'])await t.test(`invalidation failure rolls back password/version/refresh/recovery: ${kind}`,async()=>{
    const f=await fixture(),token=await issue(f),login=await sessions.login({email:f.email,password:f.password}),before=await user(f);
    const failing=instrument({failAfter:kind==='change'?'/* account-password:invalidate-reset-tokens */':kind==='maintenance'?'/* account-password:maintenance-invalidate-reset-tokens */':'/* auth-password:invalidate-user-reset-tokens */'});
    const call=kind==='change'?accounts(failing.db).changePassword({userId:f.id,currentPassword:f.password,newPassword:'rolled back fixture password'}):kind==='maintenance'?accounts(failing.db).resetPasswordByEmail({email:f.email,newPassword:'rolled back fixture password'}):recovery(failing.db).reset({token,password:'rolled back fixture password'});
    await assert.rejects(call,/INJECTED_INVALIDATION_FAILURE/);const after=await user(f);
    assert.ok(after.password_hash===before.password_hash&&after.auth_version===before.auth_version);
    assert.ok((await tokens(f)).every(r=>r.invalidated_at===null&&r.consumed_at===null));assert.ok((await sessions.refresh(login.refreshToken)).accessToken);
    await recovery(db).reset({token,password:'recovery after rollback password'});
  });

  await t.test('pending registration password replacement also advances version and clears legacy recovery',async()=>{
    const f=await fixture(false),token=cryptoService.generatePasswordResetToken();
    await db.query("INSERT INTO public.password_reset_tokens(user_id,token_digest,expires_at) VALUES($1,$2,clock_timestamp()+interval '30 minutes')",[f.id,cryptoService.createPasswordResetTokenDigest(token)]);
    const auth=createAuthService({db,cryptoService,config,emailService:{sendVerificationEmail:async()=>{}},logger:{error(){},warn(){}}});
    await auth.register({name:'Recovery Fixture',email:f.email,password:'pending replacement password',termsVersion:'v1',privacyPolicyVersion:'v1'});
    const current=await user(f);assert.equal(current.auth_version,4);assert.ok(await cryptoService.verifyPassword('pending replacement password',current.password_hash));assert.ok((await tokens(f))[0].invalidated_at);
  });
});
