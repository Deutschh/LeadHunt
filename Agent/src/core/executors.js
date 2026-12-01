const { AgentError } = require('./errors');

async function replaySafe(operation, live, attempts = 3) {
  for (let i = 0; ; i++) {
    live();
    try { return await operation(); } catch (error) {
      if (i >= attempts - 1 || !['HTTP_TIMEOUT','HTTP_UNAVAILABLE'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 200 * 2 ** i));
    }
  }
}

function createExecutors({ api, browser }) {
  return {
    async search(job, context, live, signal) {
      let state = context.progress;
      if (state.savedCount >= context.search.limit || state.processedCount >= 250 || state.nextBatchOrdinal >= 8) return;
      // Accepted/persisted totals come only from Cloud receipts. Examined and
      // submitted candidates are separate budgets; duplicates consume neither
      // the useful-result limit nor one ordinal per requested result.
      let batch = [], examined = 0, submitted = state.processedCount;
      const flush = async () => {
        if (!batch.length) return;
        const items = batch;
        const response = await replaySafe(() => api.batch(job, state.nextBatchOrdinal, items), live);
        state = response.progress; submitted = state.processedCount; batch = [];
      };
      try {
        for await (const item of browser.search(context, { signal, live })) {
          live(); examined++;
          const payloadBytes=items=>Buffer.byteLength(JSON.stringify({attemptId:job.attemptId,candidates:items}),'utf8');
          if (payloadBytes([item])>32768) throw new AgentError('PAYLOAD_TOO_LARGE',413);
          if (payloadBytes([...batch,item])>32768) await flush();
          if (state.savedCount>=context.search.limit || state.processedCount>=250 || state.nextBatchOrdinal>=8) break;
          batch.push(item);
          if (batch.length === 32 || submitted + batch.length >= 250) await flush();
          if (state.savedCount >= context.search.limit || state.processedCount >= 250 || state.nextBatchOrdinal >= 8) break;
        }
        await flush();
        return {examinedCount:examined,submittedCount:submitted,savedCount:state.savedCount,requestedLimit:context.search.limit};
      } finally { batch = []; }
    },
    async automation(job, context, live, signal, admit = live) {
      const conversation = await browser.conversation(context, { signal, live });
      try {
        live();
        const observation = await conversation.observe();
        if (observation) {
          if (!['reply_detected','invalid_number'].includes(observation)) throw new AgentError('WHATSAPP_UNAVAILABLE');
          return { observation };
        }
        for (let ordinal = 0; ordinal < context.segments.length; ordinal++) {
          admit();
          // begin is deliberately NOT automatically retried. A lost permit
          // leaves an uncertain receipt; it never authorizes another send.
          const permit = await api.effect(job, ordinal, 'begin');
          if (!permit.execute) {
            if (permit.status === 'acknowledged') continue;
            throw new AgentError('LOCAL_EXECUTION_FAILED');
          }
          admit(); await conversation.send(context.segments[ordinal], admit);
          await replaySafe(() => api.effect(job, ordinal, 'ack', { result: { outcome: 'applied' } }), live);
        }
      } finally { await conversation.close(); }
    },
  };
}
module.exports = { createExecutors, replaySafe };
