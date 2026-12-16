import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

export function cliInvocation(bin, args) {
  if (/\.cjs$/i.test(bin)) return {bin:process.execPath,args:[bin,...args]};
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return {bin,args};
  const dir=path.dirname(bin), name=path.basename(bin).toLowerCase();
  const entry=name==='codex.cmd' ? 'node_modules/@openai/codex/bin/codex.js'
    : name==='claude.cmd' ? 'node_modules/@anthropic-ai/claude-code/cli.js' : null;
  const script=entry && path.join(dir,entry);
  if (!script || !existsSync(script)) throw Error('CLI-Startdatei fehlt. Installiere die native CLI oder das offizielle npm-Paket.');
  return {bin:process.execPath,args:[script,...args]};
}

export function spawnCli(bin,args,options) {
  const invocation=cliInvocation(bin,args);
  return spawn(invocation.bin,invocation.args,{...options,windowsHide:true});
}

export async function execCli(bin,args,options) {
  const invocation=cliInvocation(bin,args);
  return promisify(execFile)(invocation.bin,invocation.args,{...options,windowsHide:true});
}

export function spawnPromptCli(bin,args,options) {
  if(process.platform!=='win32') return spawnCli(bin,args,options);
  const prompt=args.at(-1), rest=args.slice(0,-1);
  if(rest.at(-1)==='--') rest.pop();
  if(rest[0]==='exec' || (rest[0]==='--ask-for-approval' && (rest[2]==='exec' || (rest[2]==='--search' && rest[3]==='exec')))) rest.push('-');
  const child=spawnCli(bin,rest,{...options,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});
  child.stdin.end(prompt);
  return child;
}
