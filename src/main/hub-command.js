import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cli from './hub-cli.cjs?raw';
import skill from './hub-skill.md?raw';

const CMD = '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%CLAUDE_HUB_NODE%" "%CLAUDE_HUB_CLI%" %*\r\nexit /b %ERRORLEVEL%\r\n';
const SH = '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 MSYS_NO_PATHCONV=1 exec "$CLAUDE_HUB_NODE" "$CLAUDE_HUB_CLI" "$@"\n';

export function installCommand(userData, { pipe, token }) {
  const bin = path.join(userData, 'bin');
  const script = path.join(userData, 'hub-cli.cjs');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(script, cli);
  fs.writeFileSync(path.join(bin, 'hub.cmd'), CMD);
  fs.writeFileSync(path.join(bin, 'hub'), SH, { mode: 0o755 });
  return {
    bin,
    env: { CLAUDE_HUB_PIPE: pipe, CLAUDE_HUB_TOKEN: token, CLAUDE_HUB_NODE: process.execPath, CLAUDE_HUB_CLI: script },
  };
}

const SKILL_DIR = path.join(os.homedir(), '.claude', 'skills', 'terminal-hub');

export const hasSkill = () => fs.existsSync(path.join(SKILL_DIR, 'SKILL.md'));

export function setSkill(on) {
  if (on) {
    fs.mkdirSync(SKILL_DIR, { recursive: true });
    fs.writeFileSync(path.join(SKILL_DIR, 'SKILL.md'), skill);
  } else {
    fs.rmSync(path.join(SKILL_DIR, 'SKILL.md'), { force: true });
    if (fs.existsSync(SKILL_DIR) && !fs.readdirSync(SKILL_DIR).length) fs.rmdirSync(SKILL_DIR);
  }
  return hasSkill();
}
