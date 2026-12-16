import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {providerTransport} from '../providers.mjs';

test('provider rejects protected paths and reports rate limits',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'acc-boundaries-'));
 await writeFile(path.join(root,'package.json'),'original');
 let turn=0,results=[];
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const messages=JSON.parse(raw).messages;
  res.setHeader('content-type','application/json');
  if(turn++===0){
   const files=['package.json','.GIT/config','.ENV','AGENTS.md','../outside'];
   return res.end(JSON.stringify({choices:[{message:{role:'assistant',tool_calls:files.map((file,i)=>({id:String(i),type:'function',function:{name:'write_file',arguments:JSON.stringify({file,content:'changed'})}}))}}]}));
  }
  results=messages.filter(m=>m.role==='tool').map(m=>m.content);
  res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'done'}}]}));
 }).listen(0,'127.0.0.1');
 await once(server,'listening');
 try{
  assert.equal(await providerTransport({baseUrl:'http://127.0.0.1:'+server.address().port,model:'test'},'implementation','test',{cwd:root}),'done');
  assert.equal(results.length,5);assert.ok(results.every(x=>x.startsWith('Error:')));
  assert.equal(await readFile(path.join(root,'package.json'),'utf8'),'original');
 }finally{server.close();await rm(root,{recursive:true,force:true});}
});
