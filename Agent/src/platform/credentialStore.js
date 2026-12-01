const fs = require('node:fs');
const path = require('node:path');
const { AgentError } = require('../core/errors');
const { cloudOrigin } = require('../core/apiClient');
const { atomicWrite } = require('./localConfig');

class CredentialStore {
  constructor(directory, safeStorage, {testMode = false} = {}) { this.file=path.join(directory,'device.bin');this.storage=safeStorage;this.testMode=testMode; }
  async ready() {
    if (!await this.storage.isAsyncEncryptionAvailable()) throw new AgentError('CREDENTIAL_UNAVAILABLE');
  }
  async save(credential, origin) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(credential || '')) throw new AgentError('CREDENTIAL_REQUIRED');
    const apiOrigin=cloudOrigin(origin,this.testMode);await this.ready();
    atomicWrite(this.file,await this.storage.encryptStringAsync(JSON.stringify({credential,apiOrigin})));
  }
  async load(origin) {
    if (!fs.existsSync(this.file)) throw new AgentError('CREDENTIAL_REQUIRED');
    try {
      await this.ready();
      if (fs.statSync(this.file).size > 8192 || fs.lstatSync(this.file).isSymbolicLink()) throw new Error();
      const decrypted=await this.storage.decryptStringAsync(fs.readFileSync(this.file));
      const value=JSON.parse(decrypted.result);
      if (!/^[A-Za-z0-9_-]{43}$/.test(value.credential || '') || value.apiOrigin !== cloudOrigin(origin,this.testMode)) throw new Error();
      if (decrypted.shouldReEncrypt) await this.save(value.credential,value.apiOrigin);
      return value.credential;
    } catch { throw new AgentError('CREDENTIAL_UNAVAILABLE'); }
  }
  clear() { if (fs.existsSync(this.file)) fs.unlinkSync(this.file); }
}
module.exports = { CredentialStore };
