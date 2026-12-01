const test=require('node:test');
const assert=require('node:assert/strict');
const {createExecutors}=require('../src/core/executors');
const {AgentError}=require('../src/core/errors');
async function scenario({count=300,limit=1,duplicates=()=>true,loseReply=false,large=false}={}){
  let examined=0,processed=0,saved=0,lost=false;const receipts=new Map(),calls=[];
  const api={batch:async(job,ordinal,items)=>{
    assert.ok(Buffer.byteLength(JSON.stringify({attemptId:job.attemptId,candidates:items}))<=32768);assert.ok(items.length<=32);assert.ok(ordinal<8);
    calls.push({ordinal,items:JSON.stringify(items)});
    if(receipts.has(ordinal)){assert.equal(receipts.get(ordinal).items,JSON.stringify(items));return receipts.get(ordinal).reply;}
    for(const item of items){processed++;if(!duplicates(item.index)&&saved<limit)saved++;}
    assert.ok(processed<=250);const reply={progress:{processedCount:processed,savedCount:saved,nextBatchOrdinal:ordinal+1}};
    receipts.set(ordinal,{items:JSON.stringify(items),reply});
    if(loseReply&&!lost){lost=true;throw new AgentError('HTTP_TIMEOUT');}return reply;
  }};
  const browser={async *search(){for(let index=0;index<count;index++){examined++;yield {index,...(large?{name:'x'.repeat(2000)}:{})};}}};
  const result=await createExecutors({api,browser}).search({attemptId:'fixture'}, {search:{limit},progress:{processedCount:0,savedCount:0,nextBatchOrdinal:0}},()=>{});
  return {examined,processed,saved,receipts,calls,result};
}
test('limit=1 reaches the ninth candidate after eight duplicates',async()=>{const r=await scenario({count:9,duplicates:n=>n<8});assert.equal(r.saved,1);assert.equal(r.processed,9);assert.equal(r.receipts.size,1);});
test('all duplicates stop at the absolute 250 candidate/eight batch ceiling',async()=>{const r=await scenario();assert.equal(r.saved,0);assert.equal(r.examined,250);assert.equal(r.processed,250);assert.equal(r.receipts.size,8);});
test('mixed candidates respect the useful limit reached mid-batch',async()=>{const r=await scenario({limit:3,duplicates:n=>n%2===0});assert.equal(r.saved,3);assert.equal(r.processed,32);assert.equal(r.examined,32);assert.equal(r.result.savedCount,3);assert.equal(r.result.requestedLimit,3);});
test('source exhaustion completes below target without looping',async()=>{const r=await scenario({count:13,limit:10,duplicates:n=>n!==12});assert.equal(r.saved,1);assert.equal(r.processed,13);});
test('lost reply replays the identical batch without duplicating accepted results',async()=>{const r=await scenario({count:9,duplicates:n=>n<8,loseReply:true});assert.equal(r.saved,1);assert.equal(r.receipts.size,1);assert.deepEqual(r.calls[0],r.calls[1]);});
test('byte limit can exhaust batch budget before the candidate ceiling',async()=>{const r=await scenario({large:true});assert.equal(r.receipts.size,8);assert.ok(r.processed<250);assert.ok(r.examined<=250);});
