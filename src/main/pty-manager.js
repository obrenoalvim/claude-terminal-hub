import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import pty from 'node-pty';
import log from 'electron-log/main';

const SHELL = process.platform === 'win32' ? 'powershell.exe' : (process.env.SHELL || 'bash');

const GIT_BASH_CANDIDATES = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
];
const GIT_BASH = GIT_BASH_CANDIDATES.find((p) => fs.existsSync(p)) || null;

// wsl.exe/cmd.exe/powershell.exe are resolved via PATH/System32, so no existsSync check;
// Git Bash is a real filesystem path and may not be installed, so it's verified above.
const SHELL_OPTIONS = {
  powershell: 'powershell.exe',
  cmd: 'cmd.exe',
  gitbash: GIT_BASH,
  wsl: 'wsl.exe',
};

export function commandLine(shell, command) {
  if (process.platform !== 'win32') return { file: SHELL, args: ['-lc', command] };
  if (shell === 'powershell') {
    const script = `${command}\nexit $LASTEXITCODE`;
    return { file: 'powershell.exe', args: ['-NoLogo', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] };
  }
  if (shell === 'gitbash') {
    if (!GIT_BASH) throw new Error('Git Bash not found');
    return { file: GIT_BASH, args: ['-lc', command] };
  }
  return { file: 'cmd.exe', args: `/d /s /c "${command}"` };
}

function resolveShell(shell) {
  if (process.platform !== 'win32') return SHELL;
  return SHELL_OPTIONS[shell] || SHELL;
}

// xterm.js renders truecolor, but a GUI-launched Electron env carries no hint of it
// (no TERM/COLORTERM/WT_SESSION on Windows), so CLIs like Claude Code fall back to no color.
let hubCommand = null;

export function useHubCommand(command) {
  hubCommand = command;
}

function ptyEnv(paneId) {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '3' };
  delete env.NO_COLOR;
  if (hubCommand) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    env[key] = `${hubCommand.bin}${path.delimiter}${env[key] ?? ''}`;
    Object.assign(env, hubCommand.env, { CLAUDE_HUB_PANE: paneId });
  }
  return env;
}

const ptys = new Map(); // paneId -> pty process

export function startPty(paneId, { cwd, cols, rows, command, shell, runOnly }, onData, onExit) {
  if (ptys.has(paneId)) return;

  const resolvedCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  let term;
  try {
    const { file, args } = runOnly ? commandLine(shell, command) : { file: resolveShell(shell), args: [] };
    term = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      cwd: resolvedCwd,
      env: ptyEnv(paneId),
    });
  } catch (err) {
    log.error(`Failed to spawn shell for pane ${paneId}`, err);
    onData(`\r\n[erro ao iniciar shell: ${err.message}]\r\n`);
    onExit();
    return;
  }

  term.onData((data) => onData(data));
  term.onExit(({ exitCode }) => {
    ptys.delete(paneId);
    onExit(exitCode);
  });

  if (command && !runOnly) term.write(command + '\r');
  ptys.set(paneId, term);
}

export function writeToPty(paneId, data) {
  ptys.get(paneId)?.write(data);
}

export function resizePty(paneId, cols, rows) {
  try {
    ptys.get(paneId)?.resize(cols, rows);
  } catch { /* pty may already be gone */ }
}

export function killPty(paneId) {
  const term = ptys.get(paneId);
  if (!term) return;
  try { term.kill(); } catch { /* already dead */ }
  ptys.delete(paneId);
}

export function killAllPtys() {
  for (const id of ptys.keys()) killPty(id);
}
