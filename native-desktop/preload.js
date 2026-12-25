import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('desklite', {
  sendTask: (payload) => ipcRenderer.invoke('agent:run', payload),
  stopTask: () => ipcRenderer.invoke('agent:stop'),
  replyConfirm: (approvalId, approved) =>
    ipcRenderer.invoke('agent:confirm', { approvalId, approved }),
  onEvent: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('agent:event', listener);
    return () => ipcRenderer.removeListener('agent:event', listener);
  },
});
