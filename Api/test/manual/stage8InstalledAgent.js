require('../helpers/safeTestEnvironment');
const readline=require('node:readline');
const {SmokeError,validateSmokeArgs,startInstalledSmoke}=require('../helpers/stage8InstalledHarness');

async function main(){
  const checkpoint=validateSmokeArgs(process.argv.slice(2));
  const cancellation=new AbortController();let stop=()=>cancellation.abort();
  const signalHandler=()=>stop();
  process.on('SIGINT',signalHandler);process.on('SIGTERM',signalHandler);
  let smoke;
  try{smoke=await startInstalledSmoke({signal:cancellation.signal,checkpoint});}
  catch(error){process.off('SIGINT',signalHandler);process.off('SIGTERM',signalHandler);throw error;}
  const input=readline.createInterface({input:process.stdin,output:process.stdout});
  let serial=Promise.resolve(),closing=false;
  async function close(){if(closing)return;closing=true;try{await smoke.cleanup();input.close();}catch{console.error('[BLOCKED] CLEANUP_INCOMPLETE; resources preserved: '+smoke.root);process.exitCode=1;input.close();}finally{process.off('SIGINT',signalHandler);process.off('SIGTERM',signalHandler);}}
  smoke.onStop(blocked=>{if(blocked)process.exitCode=1;input.close();});
  stop=()=>{cancellation.abort();void close();};
  input.on('close',()=>{if(!closing)void close();});
  input.on('line',line=>{
    serial=serial.then(async()=>{
      switch(line.trim()){
        case 'status':console.log(JSON.stringify(await smoke.status(),null,2));break;
        case 'focus':await smoke.focus();break;
        case 'search':case 'search-duplicates':{
          if(checkpoint!=='search'){console.log('[TEST MODE] SEARCH_MODE_REQUIRED');break;}
          try{const flight=smoke.runSearch(line.trim());void flight.catch(error=>{process.exitCode=1;console.error('[BLOCKED] '+(/^[A-Z_]+$/.test(error.message)?error.message:'SEARCH_FAILED'));void close();});}
          catch(error){console.log('[TEST MODE] '+(/^[A-Z_]+$/.test(error.message)?error.message:'SEARCH_COMMAND_REFUSED'));}
          break;
        }
        case 'cleanup':await close();break;
        case 'recovery-a':case 'recovery-b':case 'recovery-c':{
          if(checkpoint!=='recovery'){console.log('[TEST MODE] RECOVERY_MODE_REQUIRED');break;}
          try{void smoke.runRecovery(line.trim().slice(-1)).catch(error=>{process.exitCode=1;console.error('[BLOCKED] '+(/^[A-Z_]+$/.test(error.message)?error.message:'RECOVERY_FAILED'));void close();});}
          catch(error){console.log('[TEST MODE] '+(/^[A-Z_]+$/.test(error.message)?error.message:'RECOVERY_COMMAND_REFUSED'));}break;
        }
        default:console.log('[TEST MODE] Allowed commands: status | focus | '+(checkpoint==='search'?'search | search-duplicates | ':checkpoint==='recovery'?'recovery-a | recovery-b | recovery-c | ':'')+'cleanup');
      }
    }).catch(error=>{console.error('[BLOCKED] '+(error instanceof SmokeError?error.code:'HARNESS_OPERATION_FAILED'));void close();});
  });
}
main().catch(error=>{console.error('[BLOCKED] '+(error instanceof SmokeError?error.code:'HARNESS_START_FAILED'));process.exitCode=1;});
