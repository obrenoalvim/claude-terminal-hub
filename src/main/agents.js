import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import http from 'node:http';

export const MAX_AGENT_PANES = 8;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u;
const SHELLS = ['cmd', 'powershell', 'gitbash'];

const fail = (message) => { throw Object.assign(new Error(message), { expected: true }); };
const isFolder = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export function createAgents(ask) {
  const byName = new Map();
  let seq = 0;

  const byPane = (paneId) => [...byName.values()].find((a) => a.paneId === paneId);
  const get = (name) => byName.get(name) ?? fail(`No terminal named "${name}". Run "hub list".`);
  const onScreen = (name) => {
    const agent = get(name);
    if (agent.state === 'closed') fail(`"${name}" was closed by ${agent.closedBy}.`);
    return agent;
  };
  const running = (name) => {
    const agent = onScreen(name);
    if (agent.state === 'exited') fail(`"${name}" already exited with code ${agent.exitCode}.`);
    return agent;
  };
  const view = ({ name, command, shell, cwd, state, exitCode, closedBy, seq: output }) =>
    ({ name, command, shell, cwd, state, exitCode, closedBy, seq: output });

  const actions = {
    async open({ name, command = null, cwd, shell = command ? 'cmd' : 'powershell', beside = null }) {
      if (!NAME.test(name ?? '')) fail('Invalid name: use up to 40 letters, numbers, ".", "_" or "-".');
      if (command !== null && (typeof command !== 'string' || !command.trim())) fail('Empty command.');
      if (!SHELLS.includes(shell)) fail(`Unknown shell "${shell}". Use ${SHELLS.join(', ')}.`);
      if (!isFolder(cwd)) fail(`Folder not found: ${cwd}`);
      const previous = byName.get(name);
      if (previous?.state === 'running') fail(`"${name}" is already running. Close it first or pick another name.`);
      const alive = [...byName.values()].filter((a) => a.state === 'running').length;
      if (alive >= MAX_AGENT_PANES) fail(`Limit of ${MAX_AGENT_PANES} running terminals reached. Close one first.`);

      const agent = { name, command, cwd, shell, paneId: `agent-${++seq}`, state: 'running', exitCode: null, closedBy: null, seq: 0 };
      byName.set(name, agent);
      const { hidden } = await ask('open', { paneId: agent.paneId, title: command ? `${name}: ${command}` : name, cwd, beside, replaces: previous?.paneId ?? null });
      return { ...view(agent), hidden };
    },
    list: () => [...byName.values()].map(view),
    async read({ name, lines, onlyNew, seen }) {
      const agent = onScreen(name);
      const current = view(agent);
      if (seen === agent.seq && agent.state === 'running') return { ...current, text: null };
      return { ...current, text: await ask('read', { paneId: agent.paneId, lines, onlyNew }) };
    },
    async mark({ name }) {
      await ask('mark', { paneId: onScreen(name).paneId });
      return {};
    },
    status: ({ name }) => view(get(name)),
    async type({ name, text, enter }) {
      const agent = running(name);
      if (typeof text !== 'string') fail('Missing text.');
      await ask('mark', { paneId: agent.paneId });
      await ask('type', { paneId: agent.paneId, data: text + (enter ? '\r' : '') });
      return {};
    },
    async close({ name }) {
      const agent = onScreen(name);
      agent.state = 'closed';
      agent.closedBy = 'Claude';
      await ask('close', { paneId: agent.paneId });
      return {};
    },
  };

  return {
    run: (action, args) => (Object.hasOwn(actions, action) ? actions[action](args) : fail(`Unknown action "${action}".`)),
    launch: (paneId) => byPane(paneId),
    output(paneId) {
      const agent = byPane(paneId);
      if (agent) agent.seq += 1;
    },
    exited(paneId, exitCode) {
      const agent = byPane(paneId);
      if (agent?.state === 'running') Object.assign(agent, { state: 'exited', exitCode: exitCode ?? 1 });
    },
    closed(paneId) {
      const agent = byPane(paneId);
      if (agent && agent.state !== 'closed') Object.assign(agent, { state: 'closed', closedBy: 'the user' });
    },
  };
}

export function serveAgents(agents, pipe, onError) {
  const token = randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'Unauthorized.' });
    try {
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) {
        body += chunk;
        if (body.length > 1_000_000) return reply(413, { error: 'Request too large.' });
      }
      const { action, args } = JSON.parse(body);
      reply(200, await agents.run(action, args ?? {}));
    } catch (err) {
      if (!err.expected) onError(err);
      reply(400, { error: err.message });
    }
  });
  server.on('error', onError);
  server.listen(pipe);
  return { token, server };
}
