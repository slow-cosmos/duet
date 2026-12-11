// 웹앱에 "윈도우 앱 안에서 열렸다"는 표시와 알림 보내기 기능만 열어 줌
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('duetDesktop', {
  notify: (title, body) => ipcRenderer.send('duet-notify', { title, body }),
  openMemo: space => ipcRenderer.send('duet-memo', space === 'work' ? 'work' : 'personal'),
});
