class AgentError extends Error {
  constructor(code, status = 0) { super(code); this.code = code; this.status = status; this.source = 'runtime'; }
}
const SENDER_FAILURES = new Set(['CHROME_UNAVAILABLE','BROWSER_CLOSED','WHATSAPP_UNAVAILABLE']);
class SenderResourceError extends AgentError {
  constructor(code) {
    if (!SENDER_FAILURES.has(code)) throw new TypeError('INVALID_SENDER_FAILURE');
    super(code); this.source = 'sender';
  }
}
function failureReport(error) {
  return {
    code: error?.status === 400 || error?.status === 404 ? 'DEFINITIVE' : 'TRANSIENT',
    ...(error instanceof SenderResourceError && error.source === 'sender' && error.status === 0 && SENDER_FAILURES.has(error.code) ? {localFailure:error.code} : {}),
  };
}
function safeCode(error) {
  const allowed = new Set(['INVALID_DEVICE','DEVICE_OFFLINE','STALE_SESSION','STALE_LEASE','EXECUTION_TIMEOUT','CANCEL_REQUESTED','JOB_NOT_ELIGIBLE','MESSAGE_CHANGED','CHROME_UNAVAILABLE','BROWSER_CLOSED','WHATSAPP_UNAVAILABLE','LOCAL_EXECUTION_FAILED','SENDER_UNAVAILABLE','CREDENTIAL_REQUIRED','CREDENTIAL_UNAVAILABLE','CONFIG_REQUIRED','CONFIG_INVALID','PROTOCOL_INCOMPATIBLE','HTTP_TIMEOUT','HTTP_UNAVAILABLE','INVALID_RESPONSE','LEGACY_WORKER_ACTIVE','CUTOVER_UNAVAILABLE','DEVICE_SESSION_CONFLICT','RUNTIME_UNAVAILABLE']);
  allowed.add('RESULT_RECONCILIATION_REQUIRED');
  allowed.add('LANE_PAUSED');
  return allowed.has(error?.code) ? error.code : 'LOCAL_EXECUTION_FAILED';
}
module.exports = { AgentError, SenderResourceError, failureReport, safeCode };
