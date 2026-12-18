'use strict';
const { app, BrowserWindow, ipcMain, clipboard, shell } = require('electron');
const path = require('path');
const { runNetworkTest } = require('./net');
const { runBenchmark, systemInfo } = require('./bench');
const { lagMap } = require('./net/trace');

const BG = '#0d0e0e';
let win = null;
let busy = false;

function createWindow() {
  const mac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 1000,
    height: 740,
    minWidth: 720,
    minHeight: 560,
    title: 'Pulse Test',
    backgroundColor: BG,
    show: false,
    titleBarStyle: mac ? 'hiddenInset' : 'hidden',
    titleBarOverlay: mac ? false : { color: BG, symbolColor: '#8a918f', height: 44 },
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

async function exclusive(fn) {
  if (busy) return { error: 'busy' };
  busy = true;
  try { return await fn(); }
  catch (e) { return { error: String(e && e.message || e) }; }
  finally { busy = false; }
}

ipcMain.handle('app:meta', () => ({ locale: app.getLocale(), platform: process.platform, version: app.getVersion() }));
ipcMain.handle('sys:info', () => systemInfo());
ipcMain.handle('net:run', (e) => exclusive(() => runNetworkTest((p) => !e.sender.isDestroyed() && e.sender.send('net:progress', p))));
ipcMain.handle('bench:run', (e) => exclusive(() => runBenchmark((p) => !e.sender.isDestroyed() && e.sender.send('bench:progress', p))));
ipcMain.handle('trace:run', (e, target) => exclusive(() => lagMap(target, (p) => !e.sender.isDestroyed() && e.sender.send('trace:progress', p))));
ipcMain.handle('clip:write', (_e, text) => { clipboard.writeText(String(text).slice(0, 20000)); return true; });
ipcMain.handle('open:url', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
