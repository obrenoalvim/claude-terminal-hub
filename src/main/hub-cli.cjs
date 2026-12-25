const http = require('node:http');
const path = require('node:path');
const { parseArgs } = require('node:util');

const HELP = `hub: open terminals next to this one, in Claude Terminal Hub. The user sees the same terminal.

  hub open ["<command>"] --name <name> [--cwd <folder>] [--shell cmd|powershell|gitbash]
  hub list
  hub read <name> [--lines 80] [--new]
  hub wait <name> [--for "<regex>"] [--new] [--timeout <seconds>]
  hub type <name> "<text>" [--no-enter]
  hub close <name>

open without a command is a plain terminal, like the New terminal button. Send commands to it with "type".
--new looks only at what came after your last "type" or "wait" on that terminal.
wait ends when the text shows up, the process exits, the user closes the terminal or time runs out (default 600).
Exit codes of wait: 0 found, or the process code without --for; 1 exited before the text; 2 closed; 3 timeout.
`;

const POLL_MS = 400;
const TAIL = 40;
const { CLAUDE_HUB_PIPE: pipe, CLAUDE_HUB_TOKEN: token } = process.env;

function call(action, args) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: pipe, path: '/', method: 'POST', headers: { authorization: `Bearer ${token}` } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          const data = JSON.parse(body);
          if (res.statusCode === 200) resolve(data);
          else reject(new Error(data.error));
        });
      }
    );
    req.on('error', () => reject(new Error('Claude Terminal Hub is not answering.')));
    req.end(JSON.stringify({ action, args }));
  });
}

const say = (text) => process.stdout.write(`${text}\n`);
const tail = (text) => text.split('\n').slice(-TAIL).join('\n');
const describe = (a) => {
  if (a.state === 'exited') return `exited with code ${a.exitCode}`;
  return a.state === 'closed' ? `closed by ${a.closedBy}` : 'running';
};

async function wait(name, { for: pattern, new: onlyNew, timeout }) {
  const seconds = Number(timeout ?? 600);
  if (!(seconds > 0)) throw new Error('--timeout must be a number of seconds.');
  const regex = pattern === undefined ? null : new RegExp(pattern, 'i');
  const deadline = Date.now() + seconds * 1000;
  let seen = -1;
  let text = '';
  for (;;) {
    const status = await call('status', { name });
    if (status.state === 'closed') {
      say(`"${name}" was closed by ${status.closedBy}.`);
      return 2;
    }
    const now = await call('read', { name, onlyNew, seen });
    seen = now.seq;
    text = now.text ?? text;
    const hit = regex && text.split('\n').find((line) => regex.test(line));
    if (hit) {
      await call('mark', { name });
      say(`Found: ${hit.trim()}\n\n${tail(text)}`);
      return 0;
    }
    if (now.state === 'exited') {
      say(`"${name}" exited with code ${now.exitCode}.\n\n${tail(text)}`);
      return regex ? 1 : now.exitCode;
    }
    if (Date.now() >= deadline) {
      await call('mark', { name });
      say(`Still running after ${seconds}s${regex ? `, "${pattern}" did not show up` : ''}.\n\n${tail(text)}`);
      return 3;
    }
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      cwd: { type: 'string' },
      shell: { type: 'string' },
      lines: { type: 'string' },
      for: { type: 'string' },
      timeout: { type: 'string' },
      new: { type: 'boolean', default: false },
      'no-enter': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [action, target, text] = positionals;
  if (!action || values.help) return say(HELP);
  if (!pipe) throw new Error('This only works in a terminal opened by Claude Terminal Hub.');

  if (action === 'list') {
    const all = await call('list', {});
    return say(all.length ? all.map((a) => `${a.name}  ${describe(a)}  ${a.command ?? a.shell}  (${a.cwd})`).join('\n') : 'No terminals opened by Claude.');
  }
  if (!target && action !== 'open') throw new Error(`Missing argument.\n\n${HELP}`);
  switch (action) {
    case 'open': {
      const pane = await call('open', { name: values.name, command: target, cwd: path.resolve(values.cwd ?? '.'), shell: values.shell, beside: process.env.CLAUDE_HUB_PANE });
      return say(pane.hidden
        ? `Opened "${pane.name}" in the background: the grid is full. The user can bring it up from the bar above the terminals.`
        : `Opened "${pane.name}" next to this terminal.`);
    }
    case 'read': {
      const lines = Number(values.lines ?? 80);
      if (!Number.isInteger(lines) || lines < 1) throw new Error('--lines must be a positive number.');
      const pane = await call('read', { name: target, lines, onlyNew: values.new });
      return say(`[${describe(pane)}]\n${pane.text}`);
    }
    case 'wait':
      process.exitCode = await wait(target, values);
      return undefined;
    case 'type':
      await call('type', { name: target, text, enter: !values['no-enter'] });
      return say(`Sent to "${target}".`);
    case 'close':
      await call('close', { name: target });
      return say(`Closed "${target}".`);
    default:
      throw new Error(`Unknown action "${action}".\n\n${HELP}`);
  }
}

main().catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 4;
});
