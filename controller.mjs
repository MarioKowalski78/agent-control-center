import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMachine, createActor } from 'xstate';
import { EventType } from '@ag-ui/core';
import { randomUUID } from 'node:crypto';
import { createDockerTests } from './docker-tests.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const port=Number(process.env.ACC_CONTROLLER_PORT || 4418);
const upstream=process.env.ACC_UPSTREAM || 'http://127.0.0.1:4417';
const store=path.join(process.env.ACC_CONTROLLER_DATA || path.join(root,'data','controller'),'queue.json');
const tests=createDockerTests({root,dataDir:process.env.ACC_DATA_DIR || path.join(root,'data')});
let toolRunning=false;
const machine=createMachine({initial:'waiting',states:{
  waiting:{on:{START:'running',CANCEL:'cancelled'}},
  running:{on:{DONE:'done',PAUSE:'paused',FAIL:'failed'}},
  paused:{on:{RETRY:'waiting',CANCEL:'cancelled'}},
  failed:{on:{RETRY:'waiting',CANCEL:'cancelled'}},
  done:{},cancelled:{}
}});
let jobs=[], events=[], seq=0, busy=false, writes=Promise.resolve(), activityOffset=0;
const observed=new Map();
const boot=randomUUID();
try { const data=JSON.parse(await fs.readFile(store,'utf8')); jobs=data.jobs; events=data.events||[]; seq=data.sequence||0; activityOffset=data.activityOffset||0; } catch(e){if(e.code!=='ENOENT')throw e;}
function persist(){
 const snapshot=JSON.stringify({jobs,events,sequence:seq,activityOffset},null,2);
 writes=writes.then(async()=>{await fs.mkdir(path.dirname(store),{recursive:true,mode:0o700}); await fs.writeFile(store+'.tmp',snapshot,{mode:0o600});await fs.rename(store+'.tmp',store);});
 return writes;
}
function emit(job,type,detail){
 const payload=type===EventType.STATE_SNAPSHOT?{snapshot:detail}:
  type===EventType.ACTIVITY_SNAPSHOT?{messageId:job.id,activityType:'agent-status',content:detail}:{rawEvent:detail};
 events.push({type,threadId:job.id,runId:job.attempt||job.id,timestamp:Date.now(),sequence:++seq,...payload});
 if(events.length>500)events.shift();
}
function move(job,type){
 const actor=createActor(machine,{snapshot:machine.resolveState({value:job.status,context:{}})}).start();
 actor.send({type}); job.status=actor.getSnapshot().value; actor.stop();
 job.updatedAt=new Date().toISOString();
 emit(job,EventType.STATE_SNAPSHOT,{status:job.status});
}
async function api(url,body){
 const r=await fetch(upstream+url,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json',Origin:upstream},body:JSON.stringify(body)});
 const data=await r.json(); if(!r.ok)throw Error(data.error||'HTTP '+r.status); return data;
}
async function tick(){
 if(busy)return; busy=true;
 try{
  const activityFile=path.join(process.env.ACC_DATA_DIR || path.join(root,'data'),'tool-activity.jsonl');
  try{
   const handle=await fs.open(activityFile,'r');
   try{
    const size=(await handle.stat()).size;
    if(activityOffset>size)activityOffset=0;
    const length=Math.min(size-activityOffset,65536);
    if(length>0){
     const buf=Buffer.alloc(length);await handle.read(buf,0,length,activityOffset);
     const end=buf.lastIndexOf(10);
     if(end>=0){
      for(const line of buf.subarray(0,end).toString().split('\n')){
       try{const a=JSON.parse(line);
        emit({id:a.taskId,attempt:a.taskId},EventType.ACTIVITY_SNAPSHOT,{
         taskId:a.taskId,actor:a.actor,phase:a.phase,tool:a.tool,status:a.status,at:a.at
        });
       }catch{}
      }
      activityOffset+=end+1;
     }
    }
   }finally{await handle.close();}
  }catch(e){if(e.code!=='ENOENT')console.error('Aktivitäten:',e.message);}
  const tasks=await api('/api/tasks');
  for(const task of tasks){
   const p=task.pilot;
   const fingerprint=JSON.stringify([p?.status,p?.phase,p?.revision,p?.pendingTest?.name,p?.failure?.kind]);
   if(observed.get(task.id)!==fingerprint){
    observed.set(task.id,fingerprint);
    emit({id:task.id,attempt:task.id},EventType.ACTIVITY_SNAPSHOT,{
      taskId:task.id,status:p?.status||task.status,phase:p?.phase||null,
      role:p?.roles?.[p?.phase]||null,tool:p?.pendingTest?.name||null,
      reason:p?.failure?.kind||null
    });
   }
  }
  for(const job of jobs.filter(j=>j.status==='running')){
   const task=tasks.find(t=>t.id===job.taskId);
   if(!task){move(job,'FAIL');job.reason='Auftrag fehlt';continue;}
   const p=task.pilot;
   if(p?.status==='done' && p.revision>job.revision){move(job,'DONE');}
   else if(p?.status==='paused'||p?.status==='decision'){move(job,'PAUSE');job.reason=p.failure?.message||p.status;}
   else if(!p && task.status==='Fertig')move(job,'DONE');
  }
  for(const job of jobs.filter(j=>j.status==='waiting')){
   if(job.dependsOn && jobs.find(j=>j.id===job.dependsOn)?.status!=='done')continue;
   const task=tasks.find(t=>t.id===job.taskId);
   if(!task) {move(job,'CANCEL');job.reason='Auftrag fehlt';continue;}
   if(task.pilot?.status==='running' || tasks.some(t=>t.projectPath===task.projectPath && t.pilot?.status==='running'))continue;
   // Persist admission before sending. On restart a running job is reconciled, never blindly resent.
   job.revision=task.pilot?.revision||0; job.attempt=randomUUID(); move(job,'START'); await persist();
   try{
    await api('/api/tasks/'+encodeURIComponent(job.taskId)+'/chat',{message:'Starte Behebung: '+job.message,messageId:job.attempt,model:'codex'});
   }catch(e){move(job,'FAIL');job.reason=e.message;}
  }
  await persist();
 }catch(e){console.error('Controller:',e.message);}finally{busy=false;}
}
const json=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
const server=http.createServer(async(req,res)=>{
 try{
  if(req.headers.host!=='127.0.0.1:'+port) return json(res,403,{error:'Local access only'});
  const u=new URL(req.url,'http://127.0.0.1');
  if(req.method==='POST' && req.headers.origin && req.headers.origin!== 'http://127.0.0.1:'+port) return json(res,403,{error:'Origin'});
  if(u.pathname==='/controller/tools/run' && req.method==='POST'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>1000)return json(res,413,{error:'Zu lang'});}
   const {taskId,name}=JSON.parse(body);
   const tasks=await api('/api/tasks');const task=tasks.find(t=>t.id===taskId);
   if(!task)return json(res,404,{error:'Auftrag fehlt'});
   if(toolRunning || task.pilot?.status==='running')return json(res,409,{error:'Auftrag oder Werkzeug arbeitet bereits'});
   const allowed=await tests.commandsFor(task.projectPath,task);
   if(!Object.hasOwn(allowed,name))return json(res,403,{error:'Werkzeug für dieses Projekt nicht eingerichtet'});
   toolRunning=true;
   const run={id:randomUUID(),attempt:randomUUID()};
   emit(run,EventType.ACTIVITY_SNAPSHOT,{taskId,tool:name,status:'running'});await persist();
   void tests({task,name,signal:new AbortController().signal}).then(async result=>{
    emit(run,EventType.ACTIVITY_SNAPSHOT,{taskId,tool:name,status:result.status,log:result.log});
    await persist();
   }).catch(async e=>{emit(run,EventType.ACTIVITY_SNAPSHOT,{taskId,tool:name,status:'failed'});await persist();})
   .finally(()=>{toolRunning=false;});
   return json(res,202,{runId:run.attempt});
  }
  if(u.pathname==='/controller/tools'){
   const tasks=await api('/api/tasks');
   const task=tasks.find(t=>t.id===u.searchParams.get('taskId'));
   const names=task?Object.keys(await tests.commandsFor(task.projectPath,task)):[];
   return json(res,200,{names});
  }
  if(u.pathname==='/controller/state')return json(res,200,{jobs,events,sequence:seq,boot,instanceId:process.env.ACC_INSTANCE_ID || null});
  if(u.pathname==='/controller/events'){
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive'});
   let last=Number(req.headers['last-event-id']||0);
   const send=()=>{for(const e of events.filter(e=>e.sequence>last)){res.write('id: '+e.sequence+'\ndata: '+JSON.stringify(e)+'\n\n');last=e.sequence;}};
   send();const timer=setInterval(send,1000);req.on('close',()=>clearInterval(timer));return;
  }
  const action=u.pathname.match(/^\/controller\/jobs\/([a-z0-9-]+)\/(cancel|retry)$/);
  if(action && req.method==='POST'){
   const job=jobs.find(j=>j.id===action[1]);if(!job)return json(res,404,{error:'Auftrag fehlt'});
   const previous=job.status;move(job,action[2]==='cancel'?'CANCEL':'RETRY');
   if(job.status===previous)return json(res,409,{error:'Aktion für diesen Zustand nicht verfügbar'});
   delete job.reason;await persist();return json(res,200,job);
  }
  if(u.pathname==='/controller/jobs' && req.method==='POST'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>24000)return json(res,413,{error:'Zu lang'});}
   const input=JSON.parse(body);
   if(!/^[a-zA-Z0-9-]+$/.test(input.taskId)||typeof input.message!=='string'||!input.message.trim()||input.message.length>20000)return json(res,400,{error:'Ungültiger Auftrag'});
   if(input.dependsOn&&!jobs.some(j=>j.id===input.dependsOn))return json(res,400,{error:'Abhängigkeit fehlt'});
   const job={id:randomUUID(),taskId:input.taskId,message:input.message.trim(),dependsOn:input.dependsOn||null,status:'waiting',updatedAt:new Date().toISOString()};
   jobs.push(job);emit(job,EventType.STATE_SNAPSHOT,{status:job.status});await persist();return json(res,201,job);
  }
  if(u.pathname.startsWith('/controller/'))return json(res,404,{error:'Unbekannt'});
  if(u.pathname==='/controller-ui.js'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(await fs.readFile(path.join(root,'controller-ui.js')));}
  const headers={...req.headers};delete headers.host; if(headers.origin)headers.origin=upstream;
  const reply=await fetch(upstream+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:req,duplex:'half',redirect:'manual'});
  const type=reply.headers.get('content-type')||'application/octet-stream';
  if(u.pathname==='/' && type.includes('text/html')){
   const html=(await reply.text()).replace('</body>','<script src="/controller-ui.js"></script></body>');
   res.writeHead(reply.status,{'content-type':type});return res.end(html);
  }
  res.writeHead(reply.status,{'content-type':type});res.end(Buffer.from(await reply.arrayBuffer()));
 }catch(e){if(!res.headersSent)json(res,502,{error:e.message});else res.end();}
});
server.listen(port,'127.0.0.1',()=>{ process.send?.('listening'); setInterval(tick,5000).unref(); void tick(); });
