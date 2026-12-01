const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {BrowserRuntime,detectChrome}=require('../../src/browser/browserRuntime');
const {LocalConfig}=require('../../src/platform/localConfig');

test('Windows installed Chrome: detect, launch CDP, connect and preserve external process',async t=>{
  assert.equal(process.platform,'win32');assert.ok(detectChrome(),'BLOCKED: Chrome not installed; this smoke has not passed');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-stage8-chrome-'));
  const config=new LocalConfig(root).load(),browser=new BrowserRuntime({directory:root,config,headless:true});
  let external;
  try {
    const connection=await browser.connection(config.search),pid=connection.browser.process().pid;
    const owned=await browser.page(config.search);await owned.page.goto('about:blank');await owned.page.setContent('<h1>Synthetic local smoke</h1>');assert.equal(await owned.page.$eval('h1',el=>el.textContent),'Synthetic local smoke');
    const driver=browser.getDriver();
    external=await driver.launch({executablePath:detectChrome(),userDataDir:path.join(root,'external-fixture'),headless:true,args:['--no-first-run','--disable-background-networking']});
    const endpoint=new URL(external.wsEndpoint());
    const connected=new BrowserRuntime({directory:root,config,puppeteer:driver,headless:true});
    // Puppeteer advertises ws://127.0.0.1 with the local debugging port.
    const attached=await connected.page({mode:'connect',profileKey:'external',port:Number(endpoint.port)});await attached.page.goto('about:blank');await connected.close();
    assert.equal(external.connected,true);assert.ok(external.process().exitCode===null);
    await browser.close();assert.equal(connection.browser.connected,false);
    assert.ok(connection.browser.process().exitCode!==null,`owned process ${pid} must terminate`);
  } finally {
    await browser.close();if(external)await external.close();
    if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('leadhunt-stage8-'))throw new Error('unsafe cleanup');
    fs.rmSync(root,{recursive:true,force:true});
  }
});
