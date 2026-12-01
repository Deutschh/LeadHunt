const { EventEmitter } = require('node:events');
const { AgentError } = require('./errors');
const { cloudOrigin } = require('./apiClient');

class AgentSocketClient extends EventEmitter {
  constructor({ origin, credential, version, state, testMode = false, socketFactory, heartbeatMs = 15000 }) {
    super(); this.origin = cloudOrigin(origin, testMode); this.credential = credential; this.version = version;
    this.state = state; this.factory = socketFactory; this.interval = heartbeatMs; this.sessionId = null;
    this.closed = true; this.retries = 0; this.retryTimer = null;
  }
  start() {
    this.closed = false;
    const factory = this.factory || require('socket.io-client').io;
    this.socket = factory(this.origin + '/agent', { auth: { deviceToken: this.credential, agentVersion: this.version }, transports: ['websocket'], reconnection: false, autoConnect: false, forceNew: true, timeout: 10000 });
    this.socket.on('runtime:ready', async info => {
      if (!info || !/^[0-9a-f-]{36}$/i.test(info.sessionId) || info.heartbeatIntervalMs !== 15000 || info.leaseDurationMs !== 90000) return this.fatal(new AgentError('PROTOCOL_INCOMPATIBLE'));
      this.sessionId = info.sessionId;
      try {
        await this.heartbeat();
        if (this.closed || this.sessionId !== info.sessionId) return;
        this.retries = 0; this.emit('ready', info);
        clearInterval(this.timer); this.timer = setInterval(() => this.heartbeat().catch(() => this.offline()), this.interval);
      } catch { this.offline(); }
    });
    this.socket.on('jobs:available', () => { if (this.sessionId) this.emit('available'); });
    this.socket.on('disconnect', () => this.offline());
    this.socket.on('connect_error', error => {
      if (error.message === 'INVALID_DEVICE') return this.fatal(new AgentError('INVALID_DEVICE', 401));
      this.offline();
    });
    this.socket.connect();
  }
  heartbeat() {
    if (!this.sessionId || this.closed) return Promise.reject(new AgentError('DEVICE_OFFLINE'));
    return new Promise((resolve, reject) => this.socket.timeout(5000).emit('runtime:heartbeat', { agentVersion: this.version, ...this.state() }, (error, reply) => {
      if (error || !reply?.ok) reject(new AgentError(reply?.code === 'INVALID_DEVICE' ? 'INVALID_DEVICE' : 'DEVICE_OFFLINE', reply?.code === 'INVALID_DEVICE' ? 401 : 409)); else resolve();
    }));
  }
  offline() {
    clearInterval(this.timer); this.sessionId = null; this.emit('offline');
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; if (!this.closed) this.socket.connect(); }, Math.min(30000, 1000 * 2 ** Math.min(this.retries++, 5)) + Math.floor(Math.random() * 500));
    this.socket.disconnect();
  }
  fatal(error) { this.close(); this.emit('fatal', error); }
  close() { this.closed = true; clearTimeout(this.retryTimer); this.retryTimer = null; clearInterval(this.timer); this.sessionId = null; this.socket?.disconnect(); }
}
module.exports = { AgentSocketClient };
