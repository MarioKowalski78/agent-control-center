import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const entry = path.join(path.dirname(require.resolve('chrome-devtools-mcp/package.json')),
  'out/Default/gen/src/bin/chrome-devtools-mcp.js');

// Review and planning can inspect pages. Implementation can also interact with them.
const inspect = ['list_pages', 'new_page', 'navigate_page', 'select_page', 'close_page',
  'take_snapshot', 'take_screenshot', 'list_console_messages', 'get_console_message',
  'list_network_requests', 'get_network_request', 'get_css_styles', 'wait_for'];
const interact = ['click', 'drag', 'emulate', 'evaluate_script', 'fill', 'fill_form', 'hover',
  'press_key', 'resize_page', 'type_text', 'handle_dialog', 'performance_start_trace',
  'performance_stop_trace', 'performance_analyze_insight', 'lighthouse_audit'];

export function browserMcp(phase = 'inspect') {
  const tools = ['implementation', 'verification'].includes(phase) ? [...inspect, ...interact] : [...inspect];
  const args = [entry, '--headless', '--isolated', '--no-usage-statistics', '--no-performance-crux'];
  const command = process.execPath;
  const config = { mcpServers: { 'chrome-devtools': { command, args } } };
  return {
    claudeArgs: ['--strict-mcp-config', '--mcp-config', JSON.stringify(config)],
    claudeTools: tools.map(tool => `mcp__chrome-devtools__${tool}`).join(','),
    codexArgs: ['-c', `mcp_servers.chrome-devtools.command=${JSON.stringify(command)}`,
      '-c', `mcp_servers.chrome-devtools.args=${JSON.stringify(args)}`,
      '-c', `mcp_servers.chrome-devtools.enabled_tools=${JSON.stringify(tools)}`,
      '-c', 'mcp_servers.chrome-devtools.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.chrome-devtools.startup_timeout_sec=30'],
    tools
  };
}

export function withBrowserMcp(args, provider, phase = 'inspect') {
  const mcp = browserMcp(phase);
  const flags = provider === 'claude'
    ? [...mcp.claudeArgs, '--allowedTools', mcp.claudeTools]
    : mcp.codexArgs;
  const at = args.includes('--') ? args.indexOf('--') : args.length - 1;
  return [...args.slice(0, at), ...flags,
    ...(provider === 'claude' && !args.includes('--') ? ['--'] : []), ...args.slice(at)];
}
