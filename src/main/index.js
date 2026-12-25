import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import log from 'electron-log/main';
import { listSessions, deleteSession, renameSession, pinSession } from './sessions.js';
import { getStore } from './search/store';
import { startPty, writeToPty, resizePty, killPty, killAllPtys, useHubCommand } from './pty-manager.js';
import { createAgents, serveAgents } from './agents.js';
import { hasSkill, installCommand, setSkill } from './hub-command.js';
import { translate, DEFAULT_LANG } from '../shared/i18n.js';

log.errorHandler.startCatching();

const isDev = !app.isPackaged;
const updatesFromGitHub = app.isPackaged && import.meta.env.MAIN_VITE_UPDATES === 'github';
const noUpdates = () => ({ ok: false, reason: app.isPackaged ? 'local' : 'dev' });
const iconPath = join(__dirname, '../../build/icon.ico');
let currentLang = DEFAULT_LANG;
let mainWindow = null;
let autoInstallFlow = false;

const ASK_TIMEOUT_MS = 10_000;
const pending = new Map();
let askSeq = 0;

function askRenderer(type, payload) {
  return new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) return reject(new Error('The Hub window is closed.'));
    const id = ++askSeq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('The Hub window did not answer.'));
    }, ASK_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    mainWindow.webContents.send('agent:request', { id, type, payload });
  });
}

const agents = createAgents((type, payload) => {
  if (type === 'type') return writeToPty(payload.paneId, payload.data);
  return askRenderer(type, payload);
});

function sendUpdateStatus(state, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:status', { state, ...payload });
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0b0c10',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  ipcMain.handle('sessions:list', () => listSessions());
  ipcMain.handle('sessions:delete', (event, id) => deleteSession(id));
  ipcMain.handle('sessions:rename', (event, id, name) => renameSession(id, name));
  ipcMain.handle('sessions:pin', (event, id, pinned) => pinSession(id, pinned));
  ipcMain.handle('sessions:search', (event, query) =>
    getStore().search(typeof query === 'string' ? query : '', { limit: 12 })
  );
  ipcMain.on('renderer:error', (event, message) => log.error('[renderer]', message));
  ipcMain.on('settings:language', (event, lang) => { currentLang = lang; });
  ipcMain.handle('update:check', () => {
    if (!updatesFromGitHub) return noUpdates();
    autoInstallFlow = false;
    autoUpdater.checkForUpdates();
    return { ok: true };
  });
  ipcMain.handle('update:runAll', () => {
    if (!updatesFromGitHub) return noUpdates();
    autoInstallFlow = true;
    autoUpdater.checkForUpdates();
    return { ok: true };
  });
  ipcMain.handle('dialog:selectFolder', async (event, defaultPath) => {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      defaultPath: defaultPath || undefined,
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.on('agent:reply', (event, { id, value, error }) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    if (error) request.reject(new Error(error));
    else request.resolve(value);
  });
  ipcMain.handle('skill:get', () => hasSkill());
  ipcMain.handle('skill:set', (event, on) => setSkill(on === true));

  ipcMain.on('pty:start', (event, { paneId, cwd, cols, rows, command, shell }) => {
    const agent = agents.launch(paneId);
    startPty(
      paneId,
      agent ? { cwd: agent.cwd, cols, rows, command: agent.command, shell: agent.shell, runOnly: Boolean(agent.command) } : { cwd, cols, rows, command, shell },
      (data) => {
        agents.output(paneId);
        if (!win.isDestroyed()) win.webContents.send(`pty:data:${paneId}`, data);
      },
      (exitCode) => {
        agents.exited(paneId, exitCode);
        if (!win.isDestroyed()) win.webContents.send(`pty:exit:${paneId}`);
      }
    );
  });
  ipcMain.on('pty:input', (event, { paneId, data }) => writeToPty(paneId, data));
  ipcMain.on('pty:resize', (event, { paneId, cols, rows }) => resizePty(paneId, cols, rows));
  ipcMain.on('pty:kill', (event, { paneId }) => {
    agents.closed(paneId);
    killPty(paneId);
  });

  win.on('close', killAllPtys);
}

autoUpdater.autoDownload = false;

autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));

autoUpdater.on('update-available', (info) => {
  sendUpdateStatus('available', { version: info.version });
  if (autoInstallFlow) {
    autoUpdater.downloadUpdate();
    return;
  }
  dialog
    .showMessageBox({
      type: 'info',
      title: translate(currentLang, 'update.available.title'),
      message: translate(currentLang, 'update.available.message', { version: info.version }),
      buttons: [translate(currentLang, 'update.available.now'), translate(currentLang, 'update.available.later')],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) autoUpdater.downloadUpdate();
    });
});

autoUpdater.on('update-not-available', () => {
  sendUpdateStatus('not-available');
  autoInstallFlow = false;
});

autoUpdater.on('download-progress', (progress) => {
  sendUpdateStatus('downloading', { percent: progress.percent });
});

autoUpdater.on('update-downloaded', (info) => {
  sendUpdateStatus('downloaded', { version: info.version });
  if (autoInstallFlow) {
    autoInstallFlow = false;
    autoUpdater.quitAndInstall();
    return;
  }
  dialog
    .showMessageBox({
      type: 'info',
      title: translate(currentLang, 'update.downloaded.title'),
      message: translate(currentLang, 'update.downloaded.message', { version: info.version }),
      buttons: [translate(currentLang, 'update.downloaded.now'), translate(currentLang, 'update.downloaded.later')],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall();
    });
});

autoUpdater.on('error', (err) => {
  log.error('[autoUpdater]', err);
  sendUpdateStatus('error', { message: err?.message || String(err) });
  autoInstallFlow = false;
});

const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

app.whenReady().then(() => {
  log.info(`Claude Terminal Hub ${app.getVersion()} starting`);
  getStore().refresh(true).catch((err) => log.error('[search] initial index failed', err));
  try {
    const pipe = process.platform === 'win32'
      ? `\\\\.\\pipe\\claude-terminal-hub-${process.pid}`
      : join(app.getPath('userData'), `hub-${process.pid}.sock`);
    const { token } = serveAgents(agents, pipe, (err) => log.error('[hub command]', err));
    useHubCommand(installCommand(app.getPath('userData'), { pipe, token }));
  } catch (err) {
    log.error('[hub command] setup failed', err);
  }
  createWindow();
  if (updatesFromGitHub) {
    autoUpdater.checkForUpdates();
    setInterval(() => autoUpdater.checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
  }
});

app.on('window-all-closed', () => {
  killAllPtys();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
