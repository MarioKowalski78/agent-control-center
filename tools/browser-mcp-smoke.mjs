import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { browserMcp } from '../browser-mcp.mjs';

const web = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<title>ACC Browser Test</title><h1>ACC MCP Probe</h1><script>console.log("ACC console probe")</script>');
});
await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
const config = JSON.parse(browserMcp().claudeArgs.at(-1)).mcpServers['chrome-devtools'];
const child = spawn(config.command, config.args, { stdio: ['pipe', 'pipe', 'pipe'] });
child.stderr.resume();
const pending = new Map();
const lines = createInterface({ input: child.stdout });
let id = 0;
lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  clearTimeout(waiter.timer);
  if (message.error) waiter.reject(Error(message.error.message)); else waiter.resolve(message.result);
});
const send = data => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
function request(method, params) {
  const key = ++id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(key); reject(Error(`${method} timeout`)); }, 45000);
    pending.set(key, { resolve, reject, timer });
    send({ id: key, method, params });
  });
}
try {
  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'acc-smoke', version: '1' } });
  send({ method: 'notifications/initialized' });
  const list = await request('tools/list');
  assert.ok(list.tools.some(tool => tool.name === 'take_snapshot'));
  const call = (name, args) => request('tools/call', { name, arguments: args });
  const page = await call('new_page', { url: `http://127.0.0.1:${web.address().port}/` });
  assert.ok(!page.isError, JSON.stringify(page));
  const pages = await call('list_pages', {});
  const selected = JSON.stringify(pages).match(/(\d+):[^\\]*\[selected\]/i);
  assert.ok(selected, JSON.stringify(pages));
  const snapshot = await call('take_snapshot', { pageId: Number(selected[1]) });
  assert.match(JSON.stringify(snapshot), /ACC MCP Probe/);
  const console = await call('list_console_messages', { pageId: Number(selected[1]) });
  assert.match(JSON.stringify(console), /ACC console probe/);
  process.stdout.write('Chrome MCP: Seite, Snapshot und Konsole geprüft.\n');
} finally {
  child.stdin.end();
  child.kill('SIGTERM');
  lines.close();
  web.close();
}
