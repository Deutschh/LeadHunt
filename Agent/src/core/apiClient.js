const { AgentError } = require('./errors');

function cloudOrigin(value, testMode = false) {
  let url;
  try { url = new URL(value); } catch { throw new AgentError('INVALID_API_ORIGIN'); }
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(testMode === true && loopback && url.protocol === 'http:'))) throw new AgentError('INVALID_API_ORIGIN');
  return url.origin;
}

class LeadHuntApiClient {
  constructor({ origin, credential, testMode = false, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
    this.origin = cloudOrigin(origin, testMode);
    if (typeof credential !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(credential)) throw new AgentError('CREDENTIAL_REQUIRED');
    this.credential = credential; this.fetch = fetchImpl; this.timeoutMs = timeoutMs; this.sessionId = null;
  }
  setSession(id) { this.sessionId = id; }
  async request(method, path, body, { timeoutMs = this.timeoutMs, signal } = {}) {
    if (!this.sessionId) throw new AgentError('DEVICE_OFFLINE', 409);
    if (this.notBefore > performance.now()) { const error=new AgentError('RATE_LIMITED',429);error.retryAfterMs=this.notBefore-performance.now();throw error; }
    const controller = new AbortController();
    const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const serialized = body === undefined ? undefined : JSON.stringify(body);
      if (serialized && Buffer.byteLength(serialized) > 32768) throw new AgentError('PAYLOAD_TOO_LARGE', 413);
      const response = await this.fetch(this.origin + '/api/agent' + path, {
        method, redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${this.credential}`, 'X-LeadHunt-Runtime-Session': this.sessionId, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: serialized,
      });
      let size = 0; const chunks = [];
      if (!response.body || !response.headers.get('content-type')?.includes('application/json')) throw new AgentError('INVALID_RESPONSE');
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 65536) { controller.abort(); throw new AgentError('INVALID_RESPONSE'); }
        chunks.push(Buffer.from(chunk));
      }
      let result;
      try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AgentError('INVALID_RESPONSE'); }
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new AgentError('INVALID_RESPONSE');
      if (!response.ok) {
        const code = typeof result.code === 'string' && /^[A-Z_]{1,64}$/.test(result.code) ? result.code : 'HTTP_UNAVAILABLE';
        const error = new AgentError(code, response.status);
        if (response.status === 429) {
          const seconds=Number(response.headers.get('retry-after') || 60);
          error.retryAfterMs=Number.isFinite(seconds)?Math.min(900000,Math.max(1000,seconds*1000)):60000;
          this.notBefore=performance.now()+error.retryAfterMs;
        }
        throw error;
      }
      return result;
    } catch (error) {
      if (error instanceof AgentError) throw error;
      throw new AgentError(timedOut ? 'HTTP_TIMEOUT' : 'HTTP_UNAVAILABLE');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  snapshot() { return this.request('GET', '/runtime'); }
  claim(lane) { return this.request('POST', '/jobs/claim', { lane }); }
  status(job) { return this.request('GET', `/jobs/${encodeURIComponent(job.id)}?attemptId=${encodeURIComponent(job.attemptId)}`); }
  context(job) { return this.request('GET', `/jobs/${encodeURIComponent(job.id)}/context?attemptId=${encodeURIComponent(job.attemptId)}`); }
  action(job, action, fields = {}, options) {
    if (!['start','renew','complete','fail'].includes(action)) throw new AgentError('INVALID_ACTION');
    return this.request('POST', `/jobs/${encodeURIComponent(job.id)}/${action}`, { attemptId: job.attemptId, ...fields }, options);
  }
  effect(job, ordinal, action, fields = {}) {
    if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal > 7 || !['begin','ack'].includes(action)) throw new AgentError('INVALID_ACTION');
    return this.request('POST', `/jobs/${encodeURIComponent(job.id)}/effects/${ordinal}/${action}`, { attemptId: job.attemptId, ...fields });
  }
  batch(job, ordinal, candidates) { return this.request('POST', `/jobs/${encodeURIComponent(job.id)}/search-batches/${ordinal}`, { attemptId: job.attemptId, candidates }); }
}
module.exports = { LeadHuntApiClient, cloudOrigin };
