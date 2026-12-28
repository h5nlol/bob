const { contextBridge, ipcRenderer } = require('electron');

const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const sub = (ch) => (cb) => {
  const h = (_e, d) => cb(d);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('bob', {
  getSettings: inv('getSettings'),
  saveSettings: inv('saveSettings'),
  restartModel: inv('restartModel'),
  modelStatus: inv('modelStatus'),
  onModelStatus: sub('modelStatus:event'),
  systemInfo: inv('systemInfo'),
  listConversations: inv('listConversations'),
  loadConversation: inv('loadConversation'),
  deleteConversation: inv('deleteConversation'),
  send: inv('send'),
  stop: inv('stop'),
  approve: inv('approve'),
  pickFolder: inv('pickFolder'),
  getMemory: inv('getMemory'),
  setMemory: inv('setMemory'),
  listSkills: inv('listSkills'),
  agyModels: inv('agyModels'),
  onEvent: sub('event'),
});
