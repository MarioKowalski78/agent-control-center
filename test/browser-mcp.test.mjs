import test from 'node:test';
import assert from 'node:assert/strict';
import { browserMcp, withBrowserMcp } from '../browser-mcp.mjs';

test('browser MCP is isolated and inspection excludes interaction tools', () => {
  const inspect = browserMcp();
  const config = JSON.parse(inspect.claudeArgs[inspect.claudeArgs.indexOf('--mcp-config') + 1]);
  const { command, args } = config.mcpServers['chrome-devtools'];
  assert.equal(command, process.execPath);
  for (const flag of ['--headless', '--isolated', '--no-usage-statistics']) assert.ok(args.includes(flag));
  assert.ok(inspect.tools.includes('take_snapshot'));
  assert.ok(!inspect.tools.includes('evaluate_script'));
  assert.ok(!inspect.tools.includes('click'));
  assert.ok(browserMcp('implementation').tools.includes('click'));
  assert.ok(!browserMcp('implementation').tools.includes('upload_file'));
  assert.deepEqual(withBrowserMcp(['-p', '--', 'Frage'], 'claude').slice(-2), ['--', 'Frage']);
  const legacy = withBrowserMcp(['-p', '--output-format', 'stream-json', 'Langer Auftrag'], 'claude');
  assert.deepEqual(legacy.slice(-2), ['--', 'Langer Auftrag']);
  assert.equal(legacy.filter(arg => arg === '--').length, 1);
  assert.ok(inspect.codexArgs.includes('mcp_servers.chrome-devtools.default_tools_approval_mode="approve"'));
  assert.equal(withBrowserMcp(['exec', 'Auftrag'], 'codex').at(-1), 'Auftrag');
});
