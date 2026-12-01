const { randomUUID } = require('node:crypto');
const P = require('./jobPolicy');
const { FOLLOWUP_RULES } = require('./followupService');

function bounded(value, max) {
  if (Buffer.byteLength(JSON.stringify(value)) > max) P.reject('PAYLOAD_TOO_LARGE', 413);
  return value;
}

function candidate(value) {
  P.exact(value, ['name', 'phone', 'hasWebsite', 'niche', 'rating', 'neighborhood', 'reviewsCount']);
  P.text(value.name, 200); P.text(value.niche, 200); P.text(value.neighborhood, 200);
  if (typeof value.phone !== 'string' || !/^55\d{2}9\d{8}$/.test(value.phone) || typeof value.hasWebsite !== 'boolean') P.reject();
  if (!Number.isFinite(value.rating) || value.rating < 0 || value.rating > 5) P.reject();
  P.integer(value.reviewsCount, 0, 1000000);
  return value;
}

function createAgentExecutionService({ transaction, authorizeConsumer, lockedJob, attempt }) {
  async function receipts(client, job) {
    return (await client.query('SELECT * FROM public.job_effects WHERE workspace_id=$1 AND job_id=$2 ORDER BY ordinal FOR UPDATE', [job.workspace_id, job.id])).rows;
  }
  function progress(job, rows) {
    if (rows.some((r, i) => r.ordinal !== i || r.status !== 'acknowledged' || r.effect_key !== `search:${job.id}:batch:${i}`)) P.reject('SEARCH_RECEIPT_CONFLICT');
    return { nextBatchOrdinal: rows.length, processedCount: rows.reduce((n, r) => n + r.result_summary.processedCount, 0), savedCount: rows.reduce((n, r) => n + r.result_summary.savedCount, 0) };
  }
  async function runtimeSnapshot(ctx) {
    return transaction(ctx.workspaceId, async (client, w) => {
      await authorizeConsumer(client, ctx, { allowPaused: true });
      const rows = (await client.query(`SELECT j.id,j.type,j.status,j.lane,j.current_attempt_id,j.leased_until,a.consumer_session_id
        FROM public.jobs j JOIN public.job_attempts a ON a.workspace_id=j.workspace_id AND a.job_id=j.id AND a.id=j.current_attempt_id
        WHERE j.workspace_id=$1 AND j.leased_by=$2 AND j.status IN ('leased','running') ORDER BY j.id LIMIT 2`, [ctx.workspaceId, ctx.deviceId])).rows;
      return { protocolVersion: 1, accountName: w.name.slice(0, 200), active: rows.map(r => ({ id: r.id, type: r.type, status: r.status, lane: r.lane, attemptId: r.current_attempt_id, leasedUntil: r.leased_until, currentSession: r.consumer_session_id === ctx.sessionId })) };
    });
  }
  async function agentRead(ctx, id, input, context = false) {
    P.exact(input, ['attemptId']); P.uuid(input.attemptId);
    return transaction(ctx.workspaceId, async (client, w) => {
      await authorizeConsumer(client, ctx, { allowPaused: true });
      const job = await lockedJob(client, ctx, id);
      const owner = (await client.query('SELECT device_id,consumer_session_id FROM public.job_attempts WHERE workspace_id=$1 AND job_id=$2 AND id=$3', [ctx.workspaceId, id, input.attemptId])).rows[0];
      if (!owner || owner.device_id !== ctx.deviceId) P.reject('NOT_FOUND', 404);
      const rows = await receipts(client, job);
      if (!context) return { id, status: job.status, currentAttempt: job.current_attempt_id === input.attemptId, cancelRequested: Boolean(job.cancel_requested_at), result: job.result_summary, receipts: rows.map(r => ({ ordinal: r.ordinal, status: r.status, result: r.result_summary })) };
      await attempt(client, ctx, job, input.attemptId, true);
      if (job.cancel_requested_at) P.reject('CANCEL_REQUESTED');
      if (job.type === 'search') {
        const config = (await client.query("SELECT tags FROM public.scraper_config WHERE selector_type='business_name' LIMIT 1")).rows[0];
        const selectors = String(config?.tags || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 32);
        if (selectors.some(s => s.length > 128)) P.reject('EXECUTION_CONTEXT_UNAVAILABLE');
        return bounded({ type: job.type, search: job.payload, selectors, progress: progress(job, rows) }, 16384);
      }
      const lead = (await client.query('SELECT phone,custom_message,ai_prompt_angle,last_reply_at,last_contact,last_followup_at FROM public.leads WHERE workspace_id=$1 AND id=$2 FOR SHARE', [ctx.workspaceId, job.payload.leadId])).rows[0];
      const sender = (await client.query('SELECT id FROM public.sending_numbers WHERE workspace_id=$1 AND id=$2', [ctx.workspaceId, job.payload.sendingNumberId])).rows[0];
      if (!lead || !sender) P.reject('NOT_FOUND', 404);
      const message = job.type === 'followup' ? FOLLOWUP_RULES[Math.min(job.payload.followupCount - 1, FOLLOWUP_RULES.length - 1)].message : lead.custom_message;
      if (!message || P.fingerprint(message) !== job.payload.messageHash) P.reject('MESSAGE_CHANGED');
      const segments = job.type === 'followup' ? [message] : message.split('---').map(s => s.trim()).filter(Boolean);
      if (job.type === 'send_message' && !/^(velaris_consultant:|human_consultative:)/.test(lead.ai_prompt_angle || '')) {
        const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: w.timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(job.scheduled_at)));
        segments.unshift(`${hour >= 5 && hour < 12 ? 'Bom dia' : hour >= 12 && hour < 18 ? 'Boa tarde' : 'Boa noite'}! Tudo bem?`);
      }
      if (segments.length !== job.payload.segmentCount) P.reject('SEGMENT_COUNT_MISMATCH');
      return bounded({ type: job.type, phone: lead.phone, sendingNumberId: sender.id, segments, referenceAt: lead.last_followup_at || lead.last_contact, replied: Boolean(lead.last_reply_at) }, 16384);
    });
  }
  async function searchBatch(ctx, id, ordinal, input) {
    P.integer(ordinal, 0, 7); P.exact(input, ['attemptId', 'candidates']); P.uuid(input.attemptId); bounded(input, 32768);
    if (!Array.isArray(input.candidates) || input.candidates.length < 1 || input.candidates.length > 32) P.reject();
    const candidates = input.candidates.map(candidate), hash = P.fingerprint(candidates);
    return transaction(ctx.workspaceId, async client => {
      await authorizeConsumer(client, ctx);
      const job = await lockedJob(client, ctx, id);
      const { time } = await attempt(client, ctx, job, input.attemptId);
      if (job.type !== 'search') P.reject();
      if (job.cancel_requested_at) P.reject('CANCEL_REQUESTED');
      const rows = await receipts(client, job), state = progress(job, rows), previous = rows[ordinal];
      if (previous) {
        if (previous.input_fingerprint !== hash) P.reject('IDEMPOTENCY_CONFLICT');
        return { receipt: previous.result_summary, progress: state };
      }
      if (ordinal !== state.nextBatchOrdinal || state.processedCount + candidates.length > 250) P.reject('SEARCH_BATCH_ORDER');
      let savedCount = 0;
      const p = job.payload;
      for (const c of candidates) {
        if (c.rating < p.minRating || c.reviewsCount < p.minReviews || (p.websiteFilter === 'with' && !c.hasWebsite) || (p.websiteFilter === 'without' && c.hasWebsite)) P.reject('SEARCH_FILTER_MISMATCH', 400);
        if (state.savedCount + savedCount >= p.limit) continue;
        savedCount += (await client.query(`INSERT INTO public.leads(workspace_id,name,phone,has_website,status,niche,rating,neighborhood,reviews_count,interest_level,lead_category,lead_city)
          VALUES($1,$2,$3,$4,'pending',$5,$6,$7,$8,0,$9,$10) ON CONFLICT(workspace_id,phone) DO NOTHING`,
        [ctx.workspaceId,c.name,c.phone,c.hasWebsite,c.niche,c.rating,c.neighborhood,c.reviewsCount,p.niche,p.location.split(',')[0].trim()])).rowCount;
      }
      const receipt = { processedCount: candidates.length, savedCount, outcome: 'applied' };
      await client.query(`INSERT INTO public.job_effects(id,workspace_id,job_id,attempt_id,effect_key,ordinal,input_fingerprint,status,acknowledged_at,result_summary)
        VALUES($1,$2,$3,$4,$5,$6,$7,'acknowledged',$8,$9)`, [randomUUID(),ctx.workspaceId,id,input.attemptId,`search:${id}:batch:${ordinal}`,ordinal,hash,time,receipt]);
      return { receipt, progress: { nextBatchOrdinal: ordinal + 1, processedCount: state.processedCount + candidates.length, savedCount: state.savedCount + savedCount } };
    });
  }
  async function observation(client, job, kind, time) {
    if (job.type === 'search') P.reject();
    const replied = kind === 'reply_detected';
    const updated = await client.query(`UPDATE public.leads SET status=$3,pipeline_stage=$3,next_followup_at=NULL,
      last_reply_at=CASE WHEN $4 THEN $5::timestamptz ELSE last_reply_at END,
      responded_at=CASE WHEN $4 THEN COALESCE(responded_at,$5::timestamptz) ELSE responded_at END,
      is_invalid_number=CASE WHEN $4 THEN is_invalid_number ELSE true END,
      lost_reason=CASE WHEN $4 THEN lost_reason ELSE 'invalid_number' END
      WHERE workspace_id=$1 AND id=$2 AND status IN ('pending','contacted') AND is_archived=false AND last_reply_at IS NULL`,
    [job.workspace_id,job.payload.leadId,replied ? 'responded':'lost',replied,time]);
    if (!updated.rowCount) return;
    await activity(client, job, replied ? 'reply_detected':'invalid_number');
    await client.query(`INSERT INTO public.lead_events(workspace_id,lead_id,event_type,source,metadata)
      SELECT workspace_id,id,$3,'agent',$4::jsonb FROM public.leads WHERE workspace_id=$1 AND id=$2`,
    [job.workspace_id,job.payload.leadId,replied ? 'lead_replied_detected':'invalid_number_detected',JSON.stringify({job_id:job.id})]);
    // A recipient's invalid phone says nothing about the sending resource.
    if (replied) await senderHealth(client, job, true);
  }
  return { runtimeSnapshot, agentRead, searchBatch, searchProgress: progress, observation };
}

async function activity(client, job, type) {
  const descriptions = { contact: 'Abordagem inicial enviada.', followup: 'Follow-up enviado.', reply_detected: 'Resposta detectada. Follow-up interrompido.', invalid_number: 'Número inválido confirmado.', local_failure: 'Falha local de execução.' };
  await client.query(`INSERT INTO public.lead_activities(workspace_id,lead_id,description,type)
    SELECT workspace_id,id,$3,$4 FROM public.leads WHERE workspace_id=$1 AND id=$2`, [job.workspace_id,job.payload.leadId,descriptions[type],type]);
}

async function senderHealth(client, job, healthy) {
  if (job.type === 'search') return;
  if (healthy) {
    await client.query(`UPDATE public.sending_numbers SET health_status='healthy',last_health_check_at=clock_timestamp(),last_error=NULL,consecutive_failures=0
      WHERE workspace_id=$1 AND id=$2 AND (paused_until IS NULL OR paused_until<=clock_timestamp())`, [job.workspace_id,job.payload.sendingNumberId]);
  } else {
    await client.query(`UPDATE public.sending_numbers SET consecutive_failures=COALESCE(consecutive_failures,0)+1,
      health_status=CASE WHEN COALESCE(consecutive_failures,0)+1>=3 THEN 'paused' ELSE 'warning' END,
      paused_until=CASE WHEN COALESCE(consecutive_failures,0)+1>=3 THEN clock_timestamp()+interval '30 minutes' ELSE paused_until END,
      last_error='LOCAL_EXECUTION_FAILED',last_health_check_at=clock_timestamp()
      WHERE workspace_id=$1 AND id=$2 AND (paused_until IS NULL OR paused_until<=clock_timestamp())`, [job.workspace_id,job.payload.sendingNumberId]);
  }
}

module.exports = { createAgentExecutionService, activity, senderHealth };
