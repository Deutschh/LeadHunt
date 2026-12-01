const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const http=require('node:http');
const {createAgentBodyParser}=require('../src/routes/jobRoutes');
test('Agent parser enforces wire size and sanitizes parse errors before the generic parser',async t=>{
  const app=express();app.use('/api/agent',createAgentBodyParser());app.use(express.json());app.post('/api/agent/check',(_req,res)=>res.json({ok:true}));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  for(const [body,status,code] of [['{',400,'INVALID_RUNTIME_INPUT'],[JSON.stringify({huge:'x'.repeat(33000)}),413,'PAYLOAD_TOO_LARGE']]) {
    const response=await fetch(`http://127.0.0.1:${server.address().port}/api/agent/check`,{method:'POST',headers:{'Content-Type':'application/json'},body});assert.equal(response.status,status);const value=await response.json();assert.equal(value.code,code);assert.doesNotMatch(JSON.stringify(value),/stack|SyntaxError|huge/);
  }
});
