const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('leadHunt',{
  view:()=>ipcRenderer.invoke('agent:view'),
  open:()=>ipcRenderer.invoke('agent:open'),
  restart:()=>ipcRenderer.invoke('agent:restart'),
  startup:enabled=>ipcRenderer.invoke('agent:startup',enabled),
  subscribe:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('agent:state',listener);return ()=>ipcRenderer.removeListener('agent:state',listener);},
});
