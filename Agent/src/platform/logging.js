const fs = require('node:fs');
const path = require('node:path');
const { safeCode } = require('../core/errors');
const events = new Set(['runtime_error','job_completed','runtime_started','runtime_stopped','desktop_error','runtime_exited']);
class LocalLogger {
  constructor(directory, {maxBytes=5*1024*1024,files=5,retentionMs=7*86400000} = {}) {
    this.directory=path.join(directory,'logs');this.maxBytes=maxBytes;this.files=files;this.retentionMs=retentionMs;
    fs.mkdirSync(this.directory,{recursive:true});this.expire();
  }
  expire() {
    for(const entry of fs.readdirSync(this.directory)) if (/^agent(?:\.[1-4])?\.log$/.test(entry)) {
      const file=path.join(this.directory,entry),stat=fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('LOG_PATH_INVALID');
      if(Date.now()-stat.mtimeMs>this.retentionMs)fs.unlinkSync(file);
    }
  }
  write(event, fields = {}) {
    if(!events.has(event))return;
    try {
      this.expire();
      const value={at:new Date().toISOString(),event};
      if(fields.code)value.code=safeCode({code:fields.code});
      for(const key of ['jobId','attemptId']) if(/^[0-9a-f-]{36}$/i.test(fields[key] || ''))value[key]=fields[key];
      const line=JSON.stringify(value)+'\n',file=path.join(this.directory,'agent.log');
      if(fs.existsSync(file)&&fs.statSync(file).size+Buffer.byteLength(line)>this.maxBytes) {
        for(let i=this.files-1;i>=1;i--) {
          const target=path.join(this.directory,`agent.${i}.log`),source=path.join(this.directory,i===1?'agent.log':`agent.${i-1}.log`);
          if(fs.existsSync(target))fs.unlinkSync(target);if(fs.existsSync(source))fs.renameSync(source,target);
        }
      }
      fs.appendFileSync(file,line,{mode:0o600});
    } catch { /* Support logging cannot authorize or fail a job. */ }
  }
}
module.exports = { LocalLogger };
