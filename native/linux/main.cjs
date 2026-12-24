const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const { name, slug, url } = require('./channel.json');
const origin = new URL(url).origin;

app.setName(name);
app.setPath('userData', path.join(app.getPath('appData'), slug));
app.commandLine.appendSwitch('enable-unsafe-webgpu');
app.commandLine.appendSwitch('enable-features', 'Vulkan');
const offline = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
  '<body style="background:#05070c;color:white;font:20px system-ui;padding:8vw"><h1>' + name +
  '</h1><p>Unable to connect.</p><a style="color:lightblue" href="' + url + '">Retry</a></body>'
);

function allowsInApp(dest) {
  if (dest.origin === origin) return true;
  if (dest.protocol !== 'https:' || dest.username || dest.password) return false;
  if (dest.port && dest.port !== '443') return false;
  const host = dest.hostname.toLowerCase();
  return host === 'challenges.cloudflare.com'
    || host === 'static.cloudflareinsights.com'
    || (host.length > '.cloudflareaccess.com'.length && host.endsWith('.cloudflareaccess.com'));
}

function navigate(target) {
  let dest;
  try { dest = new URL(target); } catch { return false; }
  if (allowsInApp(dest)) return true;
  if (['http:', 'https:'].includes(dest.protocol)) shell.openExternal(dest.href).catch(console.error);
  return false;
}

app.whenReady().then(() => {
  const win = new BrowserWindow({ title: name, backgroundColor: '#05070c', frame: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const page = win.webContents;
  for (const event of ['will-navigate', 'will-redirect']) {
    page.on(event, (details) => {
      if (details.isMainFrame && !navigate(details.url)) details.preventDefault();
    });
  }
  page.setWindowOpenHandler(({ url }) => {
    if (navigate(url)) win.loadURL(url).catch(console.error);
    return { action: 'deny' };
  });
  page.on('did-fail-load', (_, code, message, target, main) => {
    if (main && code !== -3 && target !== offline) win.loadURL(offline).catch(console.error);
  });
  page.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
  win.maximize();
  win.loadURL(url).catch(console.error);
});
app.on('window-all-closed', () => app.quit());
