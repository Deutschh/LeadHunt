const { LeadHuntApiClient } = require('../core/apiClient');
const { AgentSocketClient } = require('../core/socketClient');
const { AgentRuntime } = require('../core/runtime');
const { BrowserRuntime } = require('../browser/browserRuntime');
const { LocalLogger } = require('../platform/logging');
const { safeCode } = require('../core/errors');

let runtime, logger, initialized=false,queue=Promise.resolve();
async function command(data){
  try {
    if(data?.type==='start'&&!initialized) {
      initialized=true;const {config,directory,credential,version,testMode}=data;
      logger=new LocalLogger(directory);
      const api=new LeadHuntApiClient({origin:config.apiOrigin,credential,testMode});
      const browser=new BrowserRuntime({directory,config});
      const socket=new AgentSocketClient({origin:config.apiOrigin,credential,version,testMode,state:()=>runtime.state()});
      runtime=new AgentRuntime({api,socket,browser,logger});
      runtime.on('state',state=>process.parentPort.postMessage({type:'state',state}));
      await runtime.start();logger.write('runtime_started');
    } else if(data?.type==='stop') {
      await runtime?.stop();logger?.write('runtime_stopped');process.parentPort.postMessage({type:'stopped'});process.exit(0);
    }
  } catch(error) {
    logger?.write('runtime_error',{code:safeCode(error)});
    process.parentPort.postMessage({type:'state',state:{connected:false,working:false,degraded:true,reason:safeCode(error),accountName:''}});
  }
}
process.parentPort.on('message',({data})=>{queue=queue.then(()=>command(data));});
process.on('uncaughtException',()=>{logger?.write('runtime_error',{code:'LOCAL_EXECUTION_FAILED'});process.exit(1);});
process.on('unhandledRejection',()=>{logger?.write('runtime_error',{code:'LOCAL_EXECUTION_FAILED'});process.exit(1);});
