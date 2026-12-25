const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desklite', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (payload) => ipcRenderer.invoke('settings:save', payload),
  clearApiKey: () => ipcRenderer.invoke('settings:clear-key'),
  testApiKey: (payload) => ipcRenderer.invoke('settings:test-key', payload),
  sendTask: (payload) => ipcRenderer.invoke('agent:run', payload),
  stopTask: () => ipcRenderer.invoke('agent:stop'),
  replyConfirm: (approvalId, approved) => ipcRenderer.invoke('agent:confirm', { approvalId, approved }),
  onEvent: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('agent:event', listener);
    return () => ipcRenderer.removeListener('agent:event', listener);
  },
});
