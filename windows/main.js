// Duet 윈도우 앱: 웹앱을 창으로 띄우고, 창을 닫아도 트레이에 남아 알림을 보냄
const { app, BrowserWindow, Tray, Menu, Notification, shell, ipcMain, session, nativeImage } = require('electron');
const path = require('path');

const URL = 'https://slow-cosmos.github.io/duet/?src=win';
const ALLOWED = ['slow-cosmos.github.io', 'accounts.google.com', 'haeyahallae.firebaseapp.com', 'apis.google.com', 'www.gstatic.com'];

let win = null, tray = null, quitting = false;
const startHidden = process.argv.includes('--hidden');

// 하나만 실행
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => showWindow());

app.setAppUserModelId('io.github.slowcosmos.duet'); // 윈도우 알림에 Duet 이름·아이콘

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

// Google 로그인이 막히지 않도록 일반 Chrome처럼 보이게
function chromeUA() {
  return session.defaultSession.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*duet\/\S+/i, '');
}

function createWindow() {
  win = new BrowserWindow({
    width: 460, height: 860, minWidth: 360, minHeight: 520,
    title: 'Duet', backgroundColor: '#ffffff', show: !startHidden, autoHideMenuBar: true,
    icon: path.join(__dirname, 'tray.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false, contextIsolation: true },
  });
  win.removeMenu();
  win.loadURL(URL, { userAgent: chromeUA() });

  // 로그인 팝업은 앱 안에서, 그 밖의 링크는 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const host = new globalThis.URL(url).hostname;
      if (ALLOWED.some(h => host === h || host.endsWith('.' + h)) || url === 'about:blank') {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 480, height: 640, autoHideMenuBar: true, parent: win } };
      }
    } catch (e) {}
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', child => { child.webContents.setUserAgent(chromeUA()); child.removeMenu(); });

  // 닫기 = 트레이로 숨기기 (종료는 트레이 메뉴에서)
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

function autoStart() { return app.getLoginItemSettings().openAtLogin; }
function setAutoStart(on) { app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] }); }

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')));
  tray.setToolTip('Duet');
  const menu = () => Menu.buildFromTemplate([
    { label: 'Duet 열기', click: showWindow },
    { label: '메모 (개인)', click: () => openMemo('personal') },
    { label: '메모 (업무)', click: () => openMemo('work') },
    { label: '새로고침', click: () => { win && win.webContents.reload(); Object.values(memoWins).forEach(w => !w.isDestroyed() && w.webContents.reload()); } },
    { type: 'separator' },
    { label: '윈도우 시작할 때 자동 실행', type: 'checkbox', checked: autoStart(), click: i => { setAutoStart(i.checked); tray.setContextMenu(menu()); } },
    { type: 'separator' },
    { label: '종료 (알림도 꺼짐)', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu());
  tray.on('click', showWindow);
}

// ---------- 메모 창: 메인 창과 따로 움직이는 창, 크기·위치는 개인/업무 각각 기억 ----------
const memoWins = {};
const boundsFile = () => path.join(app.getPath('userData'), 'memo-bounds.json');
function readBounds() { try { return JSON.parse(require('fs').readFileSync(boundsFile(), 'utf8')); } catch (e) { return {}; } }
function saveBounds(sp, w) {
  if (!w || w.isDestroyed() || w.isMinimized() || w.isMaximized()) return;
  const all = readBounds(); all[sp] = w.getBounds();
  try { require('fs').writeFileSync(boundsFile(), JSON.stringify(all)); } catch (e) {}
}
// 저장된 위치가 지금 모니터 안에 있을 때만 사용 (모니터를 뺐을 때 화면 밖에 뜨지 않게)
function onScreen(b) {
  const { screen } = require('electron');
  return b && screen.getAllDisplays().some(d => { const a = d.workArea; return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y >= a.y - 10 && b.y < a.y + a.height - 40; });
}
function openMemo(sp) {
  const old = memoWins[sp];
  if (old && !old.isDestroyed()) { if (old.isMinimized()) old.restore(); old.show(); old.focus(); return; }
  const b = readBounds()[sp];
  const w = new BrowserWindow({
    ...(onScreen(b) ? b : { width: 420, height: 560 }), minWidth: 280, minHeight: 200,
    title: 'Duet 메모 · ' + (sp === 'work' ? '업무' : '개인'), backgroundColor: '#ffffff', autoHideMenuBar: true,
    icon: path.join(__dirname, 'tray.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  w.removeMenu();
  w.loadURL(URL + '&memo=' + sp, { userAgent: chromeUA() });
  w.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  let t = null; const later = () => { clearTimeout(t); t = setTimeout(() => saveBounds(sp, w), 400); };
  w.on('move', later); w.on('resize', later);
  w.on('close', () => saveBounds(sp, w));
  w.on('closed', () => { delete memoWins[sp]; });
  memoWins[sp] = w;
}
ipcMain.on('duet-memo', (_e, sp) => openMemo(sp === 'work' ? 'work' : 'personal'));

// 웹앱이 보내는 알림 → 윈도우 알림, 누르면 창 열기
ipcMain.on('duet-notify', (_e, { title, body }) => {
  const t = String(title || 'Duet'), b = String(body || '');
  // 실패하면 트레이 말풍선으로 한 번 더
  const balloon = () => { try { tray && tray.displayBalloon({ title: t, content: b || ' ', iconType: 'info' }); } catch (e) {} };
  if (!Notification.isSupported()) return balloon();
  const n = new Notification({ title: t, body: b, icon: path.join(__dirname, 'tray.png') });
  n.on('click', showWindow);
  n.on('failed', balloon);
  n.show();
});

app.whenReady().then(() => {
  // 처음 설치하면 자동 실행 켜기 (트레이 메뉴에서 끌 수 있음)
  if (!require('fs').existsSync(path.join(app.getPath('userData'), '.autostart-set'))) {
    setAutoStart(true);
    try { require('fs').writeFileSync(path.join(app.getPath('userData'), '.autostart-set'), '1'); } catch (e) {}
  }
  createWindow();
  createTray();
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', e => { /* 트레이에 남음 */ });
