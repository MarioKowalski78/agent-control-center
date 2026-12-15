import test from 'node:test';
import assert from 'node:assert/strict';
import {validateProvider,providerTransport,listModels} from '../providers.mjs';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('reject unsafe endpoint and file traversal',async()=>{
  assert.throws(()=>validateProvider({baseUrl:'http://example.com/v1',model:'x'}));
  assert.throws(()=>validateProvider({baseUrl:'https://user:pass@example.com',model:'x'}));
  assert.throws(()=>validateProvider({baseUrl:'https://example.com',model:'x',keyEnv:'GITHUB_TOKEN'}));
  assert.equal(validateProvider({baseUrl:'https://example.com',model:'x',keyEnv:'ACC_PROVIDER_TEST'}).keyEnv,'ACC_PROVIDER_TEST');
});
test('compatible provider lists models and edits only within project',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'acc-provider-'));
  let turns=0;
  const server=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/v1/models') return res.end(JSON.stringify({data:[{id:'test'}]}));
    let body='';for await(const chunk of req)body+=chunk;
    const messages=JSON.parse(body).messages;
    if(turns++===0)return res.end(JSON.stringify({choices:[{message:{role:'assistant',tool_calls:[
      {id:'1',type:'function',function:{name:'write_file',arguments:JSON.stringify({file:'a.txt',content:'ok'})}},
      {id:'2',type:'function',function:{name:'write_file',arguments:JSON.stringify({file:'../outside',content:'bad'})}}
    ]}}]}));
    assert.match(messages.at(-1).content,/Error/);
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'done'}}]}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const p={baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'test'};
    assert.deepEqual(await listModels(p),['test']);
    assert.equal(await providerTransport(p,'implementation','write',{cwd:dir}),'done');
    assert.equal(await readFile(path.join(dir,'a.txt'),'utf8'),'ok');
  }finally{server.close();await rm(dir,{recursive:true,force:true});}
});
