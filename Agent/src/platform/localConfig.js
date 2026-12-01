const fs = require('node:fs');
const path = require('node:path');
const { cloudOrigin } = require('../core/apiClient');
const { AgentError } = require('../core/errors');

function exact(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) throw new AgentError('CONFIG_INVALID');
}
function profile(value) {
  exact(value, ['mode','profileKey','port']);
  if (!['launch','connect'].includes(value.mode) || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.profileKey || '')) throw new AgentError('CONFIG_INVALID');
  if (value.mode === 'connect' && (!Number.isInteger(value.port) || value.port < 1024 || value.port > 65535)) throw new AgentError('CONFIG_INVALID');
  if (value.mode === 'launch' && value.port !== undefined) throw new AgentError('CONFIG_INVALID');
}
function validateConfig(value, testMode = false) {
  exact(value, ['schemaVersion','apiOrigin','webOrigin','startWithWindows','search','automation']);
  if (value.schemaVersion !== 1 || typeof value.startWithWindows !== 'boolean') throw new AgentError('CONFIG_INVALID');
  if (value.apiOrigin !== null) cloudOrigin(value.apiOrigin,testMode);
  if (value.webOrigin !== null) cloudOrigin(value.webOrigin,testMode);
  if (value.search !== null) profile(value.search);
  exact(value.automation, Object.keys(value.automation || {}).filter(k => /^[1-9]\d{0,9}$/.test(k)));
  for (const valueProfile of Object.values(value.automation)) profile(valueProfile);
  return value;
}
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive:true });
  const temporary = file + '.tmp';
  if (fs.existsSync(temporary) && fs.lstatSync(temporary).isSymbolicLink()) throw new AgentError('CONFIG_INVALID');
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new AgentError('CONFIG_INVALID');
  fs.writeFileSync(temporary,data,{mode:0o600});fs.renameSync(temporary,file);
}
class LocalConfig {
  constructor(directory, {testMode = false} = {}) { this.file=path.join(directory,'config.json');this.testMode=testMode; }
  load() {
    if (!fs.existsSync(this.file)) return {schemaVersion:1,apiOrigin:null,webOrigin:null,startWithWindows:true,search:{mode:'launch',profileKey:'search'},automation:{}};
    try {
      if (fs.statSync(this.file).size > 16384 || fs.lstatSync(this.file).isSymbolicLink()) throw new Error();
      return validateConfig(JSON.parse(fs.readFileSync(this.file,'utf8')),this.testMode);
    } catch { throw new AgentError('CONFIG_INVALID'); }
  }
  save(value) { validateConfig(value,this.testMode);atomicWrite(this.file,JSON.stringify(value,null,2)); }
}
module.exports = { LocalConfig, validateConfig, atomicWrite };
