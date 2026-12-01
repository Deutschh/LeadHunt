const P=require('../../src/services/jobPolicy');

// Retain only real calls at the Cloud boundary. Cancellation never invokes the
// delegate. No credentials/headers/body are copied into evidence.
class HeldCalls{
  constructor(){this.entries=[];this.pending=new Set();this.closing=false;this.flight=null;}
  arm(action,match,{timeoutMs=120000}={}){
    if(this.closing)throw new Error('INSTRUMENTATION_STOPPING');
    let enter,failEnter,releaseGate,finish;
    const entered=new Promise((resolve,reject)=>{enter=resolve;failEnter=reject;});entered.catch(()=>{});
    const gate=new Promise(resolve=>{releaseGate=resolve;});
    const settled=new Promise(resolve=>{finish=resolve;});
    const row={action,...match,state:'armed',errorCode:null};
    const entry={row,entered,settled,match,enter,failEnter,gate,releaseGate,finish};this.entries.push(entry);
    const terminal=state=>{clearTimeout(entry.timer);row.state=state;finish({...row});};entry.terminal=terminal;
    function cancel(code='HARNESS_CALL_CANCELLED'){
      if(['armed','held','released'].includes(row.state)){row.errorCode=code;const wasArmed=row.state==='armed';row.state='cancelled';if(wasArmed)failEnter(new Error(code));releaseGate(false);terminal('cancelled');}
    }
    entry.cancel=cancel;entry.timer=setTimeout(()=>cancel('HARNESS_HOLD_TIMEOUT'),timeoutMs);
    return {entered,settled,release(){if(row.state!=='held')throw new Error('CALL_NOT_HELD');row.state='released';releaseGate(true);},cancel};
  }
  async run(action,ctx,fields,delegate){
    if(this.closing)throw new P.RuntimeError('HARNESS_CALL_CANCELLED',503);
    const identity={action,deviceId:ctx.deviceId,sessionId:ctx.sessionId,...fields};
    if(this.entries.some(e=>['held','released','running'].includes(e.row.state)&&e.row.action===action&&Object.entries(e.match).every(([key,value])=>identity[key]===value)))throw new P.RuntimeError('HARNESS_CALL_HELD',503);
    const entry=this.entries.find(e=>e.row.state==='armed'&&e.row.action===action&&Object.entries(e.match).every(([key,value])=>identity[key]===value));
    const operation=(async()=>{
      if(entry){
        Object.assign(entry.row,identity,{state:'held',enteredAt:Date.now()});entry.enter({...entry.row});
        const permitted=await entry.gate;
        if(!permitted||this.closing){entry.terminal('cancelled');throw new P.RuntimeError(entry.row.errorCode||'HARNESS_CALL_CANCELLED',503);}
        clearTimeout(entry.timer);entry.row.state='running';
      }
      try{const result=await delegate();if(entry)entry.terminal('fulfilled');return result;}
      catch(error){if(entry){entry.row.errorCode=/^[A-Z_]+$/.test(error.code||'')?error.code:'CALL_REJECTED';entry.terminal('rejected');}throw error;}
    })();
    this.pending.add(operation);operation.then(()=>this.pending.delete(operation),()=>this.pending.delete(operation));
    return operation;
  }
  evidence(){return this.entries.map(e=>({...e.row}));}
  drain(){
    if(!this.flight)this.flight=(async()=>{this.closing=true;for(const e of this.entries)e.cancel();while(this.pending.size)await Promise.allSettled([...this.pending]);await Promise.all(this.entries.map(e=>e.settled));if(this.pending.size||this.entries.some(e=>['armed','held','released','running'].includes(e.row.state)))throw new Error('INSTRUMENTATION_NOT_DRAINED');})();
    return this.flight;
  }
}

const loops=new WeakMap();
function ensureRecoveryLoop(service,{ready=async()=>true,schedule=setInterval,unschedule=clearInterval}={}){
  if(loops.has(service))return loops.get(service);
  const stats={starts:1,ticks:0,overlapSkips:0,inFlight:0,maxInFlight:0,failures:0};
  let stopped=false,pending=null,stopFlight;
  const tick=()=>{
    if(stopped)return;
    if(pending){stats.overlapSkips++;return;}
    stats.inFlight=1;stats.maxInFlight=1;
    pending=Promise.resolve().then(async()=>{try{if(await ready()){stats.ticks++;await service.recover();}}catch{stats.failures++;}finally{stats.inFlight=0;pending=null;}});
  };
  const timer=schedule(tick,5000);timer?.unref?.();
  const controller={status:()=>({...stats,stopped}),stop(){if(!stopFlight)stopFlight=(async()=>{stopped=true;unschedule(timer);if(pending)await pending;})();return stopFlight;}};
  loops.set(service,controller);return controller;
}
module.exports={HeldCalls,ensureRecoveryLoop};
