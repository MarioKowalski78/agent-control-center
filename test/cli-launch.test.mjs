import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cliInvocation,spawnCli,execCli,spawnPromptCli} from '../cli-launch.mjs';

// Simuliert eine Plattform nur für die Dauer von fn; process.platform wird in
// cli-launch.mjs zur Aufrufzeit gelesen, daher laufen die Windows-Zweige auf jedem OS.
async function withPlatform(platform,fn) {
  const original=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...original,value:platform});
  try { return await fn(); }
  finally { Object.defineProperty(process,'platform',original); }
}

async function tempDir(t) {
  const dir=await mkdtemp(path.join(tmpdir(),'acc-cli-launch-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

async function touch(file,content='') {
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,content);
  return file;
}

// Kleines Node-Skript, das argv und stdin als JSON ausgibt.
async function echoScript(dir) {
  return touch(path.join(dir,'echo.cjs'),`
let input='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',d=>input+=d);
process.stdin.on('end',()=>process.stdout.write(JSON.stringify({argv:process.argv.slice(2),stdin:input,cwd:process.cwd()})));
if(process.stdin.isTTY) process.stdin.emit('end');
`);
}

async function collect(child) {
  let stdout='', stderr='';
  child.stdout.setEncoding('utf8').on('data',d=>stdout+=d);
  child.stderr.setEncoding('utf8').on('data',d=>stderr+=d);
  const [code]=await once(child,'close');
  return {code,stdout,stderr};
}

test('cliInvocation leaves binaries untouched outside Windows',async()=>{
  for (const platform of ['linux','darwin']) await withPlatform(platform,()=>{
    for (const bin of ['/usr/local/bin/codex','C:\\tools\\codex.cmd','claude.bat']) {
      const args=['exec','--json','prompt'];
      assert.deepEqual(cliInvocation(bin,args),{bin,args},`${platform}: ${bin}`);
    }
  });
});

test('cliInvocation leaves non-cmd binaries untouched on Windows',async()=>{
  await withPlatform('win32',()=>{
    for (const bin of ['C:\\tools\\codex.exe','codex','/opt/claude','C:\\tools\\codex.cmd.exe']) {
      assert.deepEqual(cliInvocation(bin,['a']),{bin,args:['a']},bin);
    }
  });
});

test('cliInvocation runs .cjs entry points with the current Node on every platform',async()=>{
  for (const platform of ['linux','darwin','win32']) await withPlatform(platform,()=>{
    for (const bin of ['/opt/tools/fake-cli.cjs','C:\\tools\\Fake.CJS']) {
      assert.deepEqual(cliInvocation(bin,['--version']),{bin:process.execPath,args:[bin,'--version']},`${platform}: ${bin}`);
    }
  });
});

test('cliInvocation resolves codex.cmd to the npm entry script via the current Node',async t=>{
  const dir=await tempDir(t);
  const script=await touch(path.join(dir,'node_modules/@openai/codex/bin/codex.js'));
  await withPlatform('win32',()=>{
    const result=cliInvocation(path.join(dir,'codex.cmd'),['exec','--json','hi there']);
    assert.deepEqual(result,{bin:process.execPath,args:[script,'exec','--json','hi there']});
  });
});

test('cliInvocation resolves claude.cmd and ignores a planted node.exe next to the shim',async t=>{
  const dir=await tempDir(t);
  const script=await touch(path.join(dir,'node_modules/@anthropic-ai/claude-code/cli.js'));
  await touch(path.join(dir,'node.exe'));
  await withPlatform('win32',()=>{
    assert.deepEqual(cliInvocation(path.join(dir,'claude.cmd'),['-p']),{bin:process.execPath,args:[script,'-p']});
  });
});

test('spawnCli executes a .cjs CLI end-to-end',async t=>{
  const dir=await tempDir(t);
  const script=await echoScript(dir);
  const {code,stdout,stderr}=await collect(spawnCli(script,['--flag','wert mit leerzeichen'],{cwd:dir,stdio:['ignore','pipe','pipe']}));
  assert.equal(code,0,stderr);
  assert.deepEqual(JSON.parse(stdout).argv,['--flag','wert mit leerzeichen']);
});

test('cliInvocation matches shim names and extensions case-insensitively, including .bat',async t=>{
  const dir=await tempDir(t);
  const codex=await touch(path.join(dir,'node_modules/@openai/codex/bin/codex.js'));
  const claude=await touch(path.join(dir,'node_modules/@anthropic-ai/claude-code/cli.js'));
  await withPlatform('win32',()=>{
    assert.deepEqual(cliInvocation(path.join(dir,'CODEX.CMD'),[]).args,[codex]);
    assert.deepEqual(cliInvocation(path.join(dir,'Claude.Cmd'),[]).args,[claude]);
    // .bat wird als Shim erkannt, aber nur codex.cmd/claude.cmd haben bekannte Einstiegspunkte.
    assert.throws(()=>cliInvocation(path.join(dir,'codex.bat'),[]),/CLI-Startdatei fehlt/);
  });
});

test('cliInvocation refuses unknown or incomplete cmd shims instead of using a shell',async t=>{
  const dir=await tempDir(t);
  await withPlatform('win32',()=>{
    assert.throws(()=>cliInvocation(path.join(dir,'codex.cmd'),[]),/CLI-Startdatei fehlt/);
    assert.throws(()=>cliInvocation(path.join(dir,'claude.cmd'),[]),/CLI-Startdatei fehlt/);
    assert.throws(()=>cliInvocation(path.join(dir,'evil.cmd'),[]),/CLI-Startdatei fehlt/);
    assert.throws(()=>cliInvocation(path.join(dir,'gemini.bat'),[]),/CLI-Startdatei fehlt/);
  });
});

test('cliInvocation does not mutate the caller argument array',async t=>{
  const dir=await tempDir(t);
  await touch(path.join(dir,'node_modules/@openai/codex/bin/codex.js'));
  const args=['exec','x'];
  await withPlatform('win32',()=>cliInvocation(path.join(dir,'codex.cmd'),args));
  assert.deepEqual(args,['exec','x']);
});

test('spawnCli passes arguments verbatim without shell interpretation',async t=>{
  const dir=await tempDir(t);
  const script=await echoScript(dir);
  const tricky=['a b','"quoted"','$HOME','%PATH%','&& echo pwned','ümlaut'];
  const child=spawnCli(process.execPath,[script,...tricky],{cwd:dir,stdio:['ignore','pipe','pipe']});
  const {code,stdout,stderr}=await collect(child);
  assert.equal(code,0,stderr);
  const out=JSON.parse(stdout);
  assert.deepEqual(out.argv,tricky);
});

test('execCli resolves stdout and honours options',async t=>{
  const dir=await tempDir(t);
  const script=await touch(path.join(dir,'env.cjs'),'process.stdout.write(process.env.ACC_CLI_LAUNCH_TEST+"|"+process.argv.slice(2).join(","))');
  const {stdout}=await execCli(process.execPath,[script,'x','y'],{cwd:dir,env:{...process.env,ACC_CLI_LAUNCH_TEST:'ok'}});
  assert.equal(stdout,'ok|x,y');
});

test('execCli rejects on non-zero exit and on timeout',async t=>{
  const dir=await tempDir(t);
  const fail=await touch(path.join(dir,'fail.cjs'),'process.stderr.write("boom");process.exit(3)');
  await assert.rejects(execCli(process.execPath,[fail],{}),err=>err.code===3 && /boom/.test(err.stderr));
  const hang=await touch(path.join(dir,'hang.cjs'),'setInterval(()=>{},1000)');
  await assert.rejects(execCli(process.execPath,[hang],{timeout:200}),err=>err.killed===true);
});

test('execCli surfaces missing Windows shim entry as rejection',async t=>{
  const dir=await tempDir(t);
  await withPlatform('win32',()=>assert.rejects(execCli(path.join(dir,'codex.cmd'),['login','status'],{}),/CLI-Startdatei fehlt/));
});

test('spawnPromptCli keeps the prompt as argument outside Windows',async t=>{
  const dir=await tempDir(t);
  const script=await echoScript(dir);
  await withPlatform(process.platform==='win32'?'linux':process.platform,async()=>{
    const child=spawnPromptCli(process.execPath,[script,'x','exec','--','mein Prompt'],{cwd:dir,stdio:['ignore','pipe','pipe']});
    const {code,stdout,stderr}=await collect(child);
    assert.equal(code,0,stderr);
    const out=JSON.parse(stdout);
    assert.deepEqual(out.argv,['x','exec','--','mein Prompt']);
    assert.equal(out.stdin,'');
  });
});

test('spawnPromptCli on Windows sends the prompt via stdin and adds "-" for exec',async t=>{
  const dir=await tempDir(t);
  const script=await echoScript(dir);
  const prompt='Mehrzeiliger\nPrompt mit "Quotes" & %VAR% und ümlauten '+'x'.repeat(40_000);
  await withPlatform('win32',async()=>{
    // rest = [script,'x','exec'] -> rest[2]==='exec' -> '-' wird angehängt, '--' entfernt.
    const child=spawnPromptCli(process.execPath,[script,'x','exec','--',prompt],{cwd:dir,stdio:['ignore','ignore','ignore']});
    const {code,stdout,stderr}=await collect(child);
    assert.equal(code,0,stderr);
    const out=JSON.parse(stdout);
    assert.deepEqual(out.argv,['x','exec','-']);
    assert.equal(out.stdin,prompt);
  });
});

test('spawnPromptCli on Windows does not add "-" when exec is not the subcommand position',async t=>{
  const dir=await tempDir(t);
  const script=await echoScript(dir);
  await withPlatform('win32',async()=>{
    // Ein Argument namens "exec" an anderer Stelle (z. B. als Wert) darf kein "-" auslösen.
    const child=spawnPromptCli(process.execPath,[script,'-p','--tag','exec','hallo'],{cwd:dir});
    const {code,stdout,stderr}=await collect(child);
    assert.equal(code,0,stderr);
    const out=JSON.parse(stdout);
    assert.deepEqual(out.argv,['-p','--tag','exec']);
    assert.equal(out.stdin,'hallo');
  });
});

test('spawnPromptCli on Windows tolerates a child that exits without reading stdin',async t=>{
  const dir=await tempDir(t);
  const script=await touch(path.join(dir,'quit.cjs'),'process.exit(0)');
  await withPlatform('win32',async()=>{
    const child=spawnPromptCli(process.execPath,[script,'y'.repeat(1_000_000)],{cwd:dir});
    const {code}=await collect(child);
    assert.equal(code,0);
  });
});
