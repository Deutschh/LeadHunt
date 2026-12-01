const { EventEmitter } = require('node:events');
const { AgentError, failureReport, safeCode } = require('./errors');
const { createExecutors, replaySafe } = require('./executors');

class AgentRuntime extends EventEmitter {
  constructor({ api, socket, browser, logger = { write() {} }, pollMs = 5000, renewMs = 20000 }) {
    super(); Object.assign(this, { api, socket, browser, logger, pollMs, renewMs });
    this.running = false; this.online = false; this.generation = 0; this.active = new Map(); this.pending = new Set(); this.reason = null;
    this.executors = createExecutors({ api, browser });
  }
  state() { return { status: this.reason ? 'degraded' : 'online', runtimeState: this.running ? this.active.size ? 'busy' : 'idle' : 'paused' }; }
  publish() { this.emit('state', { connected: this.online, working: this.active.size > 0, degraded: Boolean(this.reason), reason: this.reason, accountName: this.accountName || '' }); }
  async start() {
    if (this.running) return;
    this.running = true;
    this.socket.on('ready', info => {
      const task = this.ready(info).catch(error => this.fault(error));
      this.pending.add(task); task.finally(() => this.pending.delete(task));
    });
    this.socket.on('offline', () => this.offline());
    this.socket.on('fatal', error => { this.fault(error); this.running = false; });
    this.socket.on('available', () => this.poll());
    this.reason = (await this.browser.health()).reason || null;
    this.socket.start();
    this.pollTimer = setInterval(() => this.poll(), this.pollMs + Math.floor(Math.random() * 1000));
    this.publish();
  }
  async ready(info) {
    if (this.api.sessionId !== info.sessionId) this.generation++;
    this.api.setSession(info.sessionId); const generation = this.generation;
    const snapshot = await this.api.snapshot();
    if (snapshot.protocolVersion !== 1) throw new AgentError('PROTOCOL_INCOMPATIBLE');
    if (generation !== this.generation || !this.running || this.socket.sessionId !== info.sessionId) return;
    this.online = true; this.needsSnapshot = false; this.accountName = snapshot.accountName;
    for (const job of snapshot.active || []) if (job.currentSession && !this.active.has(job.lane)) this.launch(job);
    this.publish(); this.poll();
  }
  offline() {
    this.online = false; this.generation++; this.api.setSession(null);
    if (this.running && !this.reason) this.reason = 'HTTP_UNAVAILABLE';
    for (const entry of this.active.values()) entry.controller.abort();
    this.publish();
  }
  fault(error) {
    if (['HTTP_TIMEOUT','HTTP_UNAVAILABLE'].includes(error.code)) this.needsSnapshot = true;
    this.reason = safeCode(error); this.logger.write('runtime_error', { code: this.reason });
    if (error.status === 401 || error.code === 'PROTOCOL_INCOMPATIBLE') { this.online = false; this.socket.close(); this.api.setSession(null); }
    this.publish();
  }
  poll() {
    if (!this.running || !this.socket.sessionId || this.polling) return;
    this.polling = true;
    const task = (async () => {
      if (!this.online || this.needsSnapshot) await this.ready({sessionId:this.socket.sessionId});
      const health = await this.browser.health(); this.reason = health.reason || null; this.publish();
      for (const lane of ['search','automation']) {
        if (!this.running || !this.online || this.active.has(lane) || !health.lanes.includes(lane)) continue;
        const generation = this.generation;
        const { job } = await this.api.claim(lane);
        if (generation !== this.generation || !this.online || !this.running) break;
        if (job) this.launch({ ...job, lane });
      }
    })().catch(error => this.fault(error)).finally(() => { this.polling = false; this.pending.delete(task); });
    this.pending.add(task);
  }
  launch(job) {
    if (this.active.has(job.lane)) return;
    const entry = { controller: new AbortController(), generation: this.generation };
    this.active.set(job.lane, entry); this.publish();
    entry.promise = this.execute(job, entry).finally(() => { this.active.delete(job.lane); this.publish(); });
  }
  async execute(job, entry) {
    let renewTimer, renewing = false, lost = false;
    const session = this.api.sessionId;
    const live = () => {
      if (lost || entry.controller.signal.aborted || !this.online || entry.generation !== this.generation || session !== this.api.sessionId) throw new AgentError('STALE_LEASE', 409);
    };
    try {
      live();
      const startRequestAt = performance.now();
      const started = await replaySafe(() => this.api.action(job, 'start'), live);
      if (started.job.status !== 'running') return;
      const leaseBudget = value => Math.min(90000, Date.parse(value.leasedUntil) - Date.parse(value.serverTime || value.updated_at));
      let deadline = startRequestAt + leaseBudget(started.job);
      const checkedLive = () => { live(); if (!Number.isFinite(deadline) || performance.now() >= deadline - 1000) throw new AgentError('STALE_LEASE', 409); };
      renewTimer = setInterval(async () => {
        if (renewing || lost) return;
        renewing = true;
        try { checkedLive(); const requestAt=performance.now();const response = await this.api.action(job, 'renew', {}, { timeoutMs: 10000 }); deadline = requestAt + leaseBudget(response.job); if (response.job.cancel_requested_at) entry.cancelRequested = true; }
        catch { lost = true; entry.controller.abort(); }
        finally { renewing = false; }
      }, this.renewMs);
      const context = await this.api.context(job); checkedLive();
      const admit = () => { checkedLive(); if (!this.running || entry.cancelRequested) throw new AgentError('CANCEL_REQUESTED', 409); };
      const searchLive = () => {checkedLive();if(entry.cancelRequested)throw new AgentError('CANCEL_REQUESTED',409);};
      const result = job.type === 'search' ? await this.executors.search(job, context, searchLive, entry.controller.signal) : await this.executors.automation(job, context, checkedLive, entry.controller.signal, admit);
      checkedLive();
      const completion = await replaySafe(() => this.api.action(job, 'complete', { result: { outcome: result?.observation ? 'no_change' : 'applied' }, ...(result?.observation ? { observation: result.observation } : {}) }), checkedLive);
      if (completion.job.status !== 'completed') throw new AgentError('RESULT_RECONCILIATION_REQUIRED',409);
      this.logger.write('job_completed', { jobId: job.id, attemptId: job.attemptId });
    } catch (error) {
      this.fault(error);
      if (this.online && entry.generation === this.generation && !lost && !entry.controller.signal.aborted) {
        try {
          const report=failureReport(error);
          if (!this.running || entry.cancelRequested) delete report.localFailure;
          await this.api.action(job, 'fail', report);
        } catch { /* Cloud owns recovery. */ }
      }
    } finally { clearInterval(renewTimer); }
  }
  async stop({ timeoutMs = 30000 } = {}) {
    this.running = false; clearInterval(this.pollTimer);
    let timer;
    await Promise.race([Promise.allSettled([...this.pending, ...[...this.active.values()].map(e => e.promise)]), new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
    clearTimeout(timer);
    for (const entry of this.active.values()) entry.controller.abort();
    this.socket.close(); this.offline(); await this.browser.close();
  }
}
module.exports = { AgentRuntime };
