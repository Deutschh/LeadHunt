// Test-only transport isolation. Fixed loopback destination; no proxy fallback.
const http=require('node:http');
const net=require('node:net');

function fixedUpstream(value){
  const url=new URL(value);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('INVALID_FIXTURE_UPSTREAM');
  return {host:'127.0.0.1',port:Number(url.port)};
}
function allowedPath(value){
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||/[\r\n\\]/.test(value))return false;
  const url=new URL(value,'http://127.0.0.1');
  if(url.pathname!==value.split('?')[0])return false;
  const keys=url.pathname==='/socket.io/'?['EIO','transport','sid','t','b64']:['attemptId'];
  if([...url.searchParams.keys()].some(key=>!keys.includes(key)))return false;
  const id='[0-9a-f-]{36}';
  return url.pathname==='/socket.io/'||url.pathname==='/api/agent/runtime'||url.pathname==='/api/agent/jobs/claim'||new RegExp('^/api/agent/jobs/'+id+'(?:/(?:context|start|renew|complete|fail|search-batches/[0-7]|effects/[0-7]/(?:begin|ack)))?$').test(url.pathname);
}
async function startFaultGateway(upstreamOrigin){
  const upstream=fixedUpstream(upstreamOrigin),clients=new Set(),backends=new Set(),requests=new Set();
  const stats={httpForwarded:0,upgradesForwarded:0,blockedHttp:0,blockedUpgrades:0,cuts:0};
  let mode='open',closing;
  const server=http.createServer();
  server.on('connection',socket=>{clients.add(socket);socket.on('error',()=>{});socket.once('close',()=>clients.delete(socket));});
  const track=socket=>{backends.add(socket);socket.on('error',()=>{});socket.once('close',()=>backends.delete(socket));return socket;};
  function headers(req){
    const result={...req.headers,host:`127.0.0.1:${upstream.port}`};
    for(const name of ['proxy-authorization','proxy-connection'])delete result[name];
    return result;
  }
  function admit(req){return mode==='open'&&['GET','POST'].includes(req.method)&&allowedPath(req.url)&&!req.headers.cookie&&!req.headers['proxy-authorization'];}
  server.on('request',(req,res)=>{
    if(!admit(req)){stats.blockedHttp++;if(mode!=='open')req.socket.destroy();else res.writeHead(400).end();return;}
    stats.httpForwarded++;
    const outgoing=http.request({hostname:upstream.host,port:upstream.port,path:req.url,method:req.method,headers:headers(req),agent:false},reply=>{
      if(mode!=='open'){reply.destroy();res.destroy();return;}
      res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
    });
    requests.add(outgoing);outgoing.once('close',()=>requests.delete(outgoing));outgoing.on('socket',track);
    outgoing.on('error',()=>res.destroy());req.on('error',()=>outgoing.destroy());res.on('close',()=>outgoing.destroy());req.pipe(outgoing);
  });
  server.on('upgrade',(req,client,head)=>{
    if(!admit(req)||new URL(req.url,'http://127.0.0.1').pathname!=='/socket.io/'){stats.blockedUpgrades++;client.destroy();return;}
    const backend=track(net.connect(upstream));
    client.once('close',()=>backend.destroy());backend.once('close',()=>client.destroy());
    backend.once('connect',()=>{
      if(mode!=='open'){backend.destroy();client.destroy();return;}
      stats.upgradesForwarded++;
      const lines=Object.entries(headers(req)).flatMap(([key,value])=>Array.isArray(value)?value.map(item=>`${key}: ${item}`):[`${key}: ${value}`]);
      backend.write(`GET ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if(head.length)backend.write(head);backend.pipe(client);client.pipe(backend);
    });
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  function cut(){if(mode!=='stopping')mode='closed';stats.cuts++;for(const req of requests)req.destroy();for(const socket of clients)socket.destroy();for(const socket of backends)socket.destroy();}
  return {origin:`http://127.0.0.1:${server.address().port}`,cut,
    restore(){if(mode==='stopping')throw new Error('GATEWAY_STOPPING');mode='open';},
    status(){return {mode,...stats,clientTransports:clients.size,upstreamTransports:backends.size};},
    close(){if(!closing){mode='stopping';cut();closing=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}return closing;}
  };
}
module.exports={startFaultGateway,fixedUpstream,allowedPath};
