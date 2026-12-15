import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

test('clean startup and a supervised restart preserve the queue and switch server PID', async () => {
  const reserve = async () => {
    const s = net.createServer().listen(0,'127.0.0.1');
    await once(s, 'listening');
    return s;
  };
  const servers = await Promise.all([reserve(),reserve()]);
  const [port,control] = servers.map(s => s.address().port);
  const base = 'http://127.0.0.1:' + control;
  const dir = await mkdtemp(path.join(tmpdir(), 'acc-boot-'));
  for (const s of servers) s.close();
  const app = spawn(process.execPath,['start.mjs'],{stdio:'inherit',env:{...process.env,
    PORT:String(port), ACC_CONTROLLER_PORT:String(control), ACC_DATA_DIR:dir,
    ACC_CONTROLLER_DATA:path.join(dir,'controller'), ACC_CHECK_RELEASES:'0'}});
  const exit = once(app, 'exit');
  async function ready(previous) {
    for(let i=0;i<100;i++){
      const health = await fetch(base+'/api/health').then(r=>r.json()).catch(()=>null);
      if (health?.ok && health.pid!==previous) return health;
      if (app.exitCode!==null) break;
      await wait(100);
    }
    assert.fail('service not ready');
  }
  try {
    const first = await ready();
    assert.equal(first.tasks,0);
    const state = () => fetch(base+'/controller/state').then(r=>r.json());
    const boot = (await state()).boot;
    assert.ok(boot);
    assert.equal((await fetch(base+'/api/restart',{method:'POST',headers:{origin:base}})).status,202);
    assert.equal((await ready(first.pid)).tasks,0);
    assert.equal((await state()).boot,boot);
  } finally {
    app.kill();
    await exit;
    await rm(dir,{recursive:true,force:true});
  }
});
