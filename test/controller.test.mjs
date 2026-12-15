import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
const close=s=>new Promise(r=>s.close(r));
test('queue waits for dependency and submits once',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'acc-controller-test-'));
 const tasks=[{id:'one',projectPath:'/one',pilot:{status:'running',revision:1}},{id:'two',projectPath:'/two',pilot:{status:'done',revision:1}}];
 const calls=[];
 const upstream=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.method==='GET')return res.end(JSON.stringify(tasks));
  let body='';for await(const chunk of req)body+=chunk;
  calls.push({url:req.url,body:JSON.parse(body)});
  const t=tasks.find(t=>req.url.includes('/'+t.id+'/'));t.pilot.status='running';t.pilot.revision++;
  res.end('{}');
 });
 const upstreamPort=await listen(upstream);
 const reservation=http.createServer();const port=await listen(reservation);await close(reservation);
 const child=spawn(process.execPath,['controller.mjs'],{env:{...process.env,ACC_CONTROLLER_PORT:String(port),ACC_UPSTREAM:'http://127.0.0.1:'+upstreamPort,ACC_CONTROLLER_DATA:dir},stdio:'ignore'});
 const base='http://127.0.0.1:'+port;
 const wait=async fn=>{for(let i=0;i<100;i++){try{if(await fn())return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('timeout');};
 const post=(url,data)=>fetch(base+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}).then(r=>r.json());
 try{
  await wait(()=>fetch(base+'/controller/state').then(r=>r.ok));
  const first=await post('/controller/jobs',{taskId:'one',message:'Erster Auftrag'});
  await post('/controller/jobs',{taskId:'two',message:'Folgeauftrag',dependsOn:first.id});
  assert.equal(calls.length,0);
  tasks[0].pilot.status='done';tasks[0].pilot.revision=2;
  await wait(()=>calls.length===1);
  assert.match(calls[0].url,/one/);
  tasks[0].pilot.status='done';tasks[0].pilot.revision=3;
  await wait(()=>calls.length===2);
  assert.match(calls[1].url,/two/);
  tasks[1].pilot.status='done';tasks[1].pilot.revision++;
  assert.equal((await fetch(base+'/controller/state').then(r=>r.json())).jobs.length,2);
 }finally{child.kill();await new Promise(r=>child.once('exit',r));await close(upstream);await fs.rm(dir,{recursive:true,force:true});}
});
