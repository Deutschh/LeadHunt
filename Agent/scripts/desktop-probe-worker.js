const {BrowserRuntime}=require('../src/browser/browserRuntime');
const {LocalConfig}=require('../src/platform/localConfig');
process.parentPort.on('message',async({data})=>{
  const browser=new BrowserRuntime({directory:data.directory,config:new LocalConfig(data.directory).load(),detector:()=>null});
  browser.getDriver();
  process.parentPort.postMessage({node:process.versions.node,noChrome:await browser.health()});
  await browser.close();process.exit(0);
});
