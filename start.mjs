import { spawn } from 'node:child_process';
import { once } from 'node:events';

const port = process.env.PORT || '4417';
const control = process.env.ACC_CONTROLLER_PORT || '4418';
const upstream = 'http://127.0.0.1:' + port;
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => stop(0));

function launch(file, env, ready) {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, ...env }, stdio: ['ignore','inherit','inherit','ipc']
  });
  children.add(child);
  child.once('error', error => { console.error(error.message); stop(1); });
  child.once('exit', code => {
    children.delete(child);
    if (stopping) return;
    if (file === 'server.mjs' && code === 75) startServer();
    else stop(1);
  });
  once(child, 'message').then(([message]) => {
    if (message === 'listening' && !stopping) ready();
  }).catch(() => stop(1));
}

let controllerStarted = false;
function startServer() {
  launch('server.mjs', { PORT: port }, () => {
    if (controllerStarted) return;
    controllerStarted = true;
    launch('controller.mjs', {ACC_UPSTREAM:upstream, ACC_CONTROLLER_PORT:control}, () =>
      console.log('Agent Control Center • http://127.0.0.1:' + control));
  });
}
startServer();
