// Turns Kiro tool calls into short, plain text.
const path = require('path');

const base = (p) => (typeof p === 'string' && p ? path.win32.basename(p.replace(/[\\/]+$/, '')) || p : '');
const oneLine = (s, max = 60) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const pathOf = (input) => {
  const i = input || {};
  const v = i.path ?? i.file_path ?? i.filePath ?? i.targetFile ?? i.target_file;
  return typeof v === 'string' ? v : '';
};

const isShell = (tool) => /^execute_|shell|^run_command/i.test(tool || '');
const isWrite = (tool) => /^(fs_write|fs_append|str_replace|delete_file|edit_|write_|create_file|smart_relocate|semantic_rename)/i.test(tool || '');

function activity(tool, input) {
  const file = base(pathOf(input));
  if (isShell(tool)) return { icon: 'terminal', text: `Running ${oneLine(input?.command || 'a command', 44)}` };
  if (/^delete_file/i.test(tool)) return { icon: 'pencil', text: `Deleting ${file || 'a file'}` };
  if (isWrite(tool)) return { icon: 'pencil', text: `Editing ${file || 'a file'}` };
  if (/^(read|fs_read|list_dir|open_)/i.test(tool)) return { icon: 'search', text: file ? `Reading ${file}` : 'Reading files' };
  if (/search|grep|glob/i.test(tool) && !/web/i.test(tool)) return { icon: 'search', text: 'Searching the project' };
  if (/web|fetch/i.test(tool)) return { icon: 'search', text: 'Looking something up online' };
  if (/^mcp_/i.test(tool)) return { icon: 'plug', text: `Using ${oneLine(tool.replace(/^mcp_/, '').replace(/_/g, ' '), 40)}` };
  return { icon: 'dots', text: `Using ${oneLine(String(tool || 'a tool').replace(/_/g, ' '), 40)}` };
}

// Paths where Kiro always asks in its own window, whatever a hook answers.
const PROTECTED = /(^|[\\/])(\.git|\.vscode)([\\/]|$)|\.code-workspace$|(^|[\\/])\.kiro[\\/](agents|hooks|workflows|powers|settings)([\\/]|$)/i;
function needsKiro(payload) {
  if (isShell(payload.tool_name)) return false;
  const perm = payload.permission || {};
  const capability = String(perm.capability || '');
  if (capability ? capability !== 'fs_write' : !isWrite(payload.tool_name)) return false;
  const paths = [].concat(perm.paths || [], perm.resource || [], pathOf(payload.tool_input) || []);
  return paths.some((p) => typeof p === 'string' && PROTECTED.test(p));
}

function approval(payload) {
  const tool = String(payload.tool_name || 'unknown tool');
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : { input: payload.tool_input };
  const perm = payload.permission || {};
  const shell = isShell(tool) || perm.capability === 'shell';
  let heading = `Kiro wants to use ${oneLine(tool.replace(/_/g, ' '), 40)}`;
  if (shell) heading = 'Kiro wants to run a command';
  else if (/^delete_file/i.test(tool)) heading = 'Kiro wants to delete a file';
  else if (isWrite(tool) || perm.capability === 'fs_write') heading = 'Kiro wants to change a file';
  else if (perm.capability === 'mcp' || /^mcp_/i.test(tool)) heading = 'Kiro wants to use a connected tool';

  const command = typeof input.command === 'string' ? input.command : typeof perm.command === 'string' ? perm.command : '';
  const paths = (Array.isArray(perm.paths) ? perm.paths : []).filter((p) => typeof p === 'string');
  const subject = (shell && command) || paths.join('\n') || pathOf(input) || (typeof perm.resource === 'string' && perm.resource) || tool;
  const shown = shell && command ? new Set(['command', 'description']) : new Set(['description']);
  const details = [['Folder', String(payload.cwd || 'unknown')], ['Tool', tool]];
  for (const [k, v] of Object.entries(input)) {
    if (!shown.has(k)) details.push([k, typeof v === 'string' ? v : JSON.stringify(v, null, 2)]);
  }
  return {
    icon: shell ? 'terminal' : /^mcp_/i.test(tool) || perm.capability === 'mcp' ? 'plug' : 'pencil',
    heading,
    description: typeof input.description === 'string' ? input.description : '',
    subject,
    details,
    // A command is fully visible already. For anything else the input matters, so open it.
    openDetails: !(shell && command),
  };
}

module.exports = { activity, approval, needsKiro, isShell, isWrite, base, oneLine };
