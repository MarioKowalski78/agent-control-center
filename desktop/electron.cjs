const {app, BrowserWindow, dialog, shell} = require('electron');
const {spawn} = require('node:child_process');
const path = require('node:path');
let service, window;
const instanceId=require('node:crypto').randomUUID();
if(!app.requestSingleInstanceLock()){app.quit();} else app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.focus();}});
app.whenReady().then(async()=>{
  if(!app.hasSingleInstanceLock())return;
  const root = app.isPackaged ? path.join(process.resourcesPath,'app') : path.resolve(__dirname,'..');
  service = spawn(process.execPath,[path.join(root,'start.mjs')],{
    cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',ACC_INSTANCE_ID:instanceId,PORT:'4417',ACC_CONTROLLER_PORT:'4418',ACC_DATA_DIR:path.join(app.getPath('userData'),'data'),
      ACC_CONTROLLER_DATA:path.join(app.getPath('userData'),'controller')},stdio:'inherit',windowsHide:true
  });
  const url='http://127.0.0.1:4418/';
  let ready=false;
  for(let i=0;i<100;i++){
    try {const r=await fetch(url+'controller/state'); if(r.ok && (await r.json()).instanceId===instanceId){ready=true;break;}}catch{}
    if(service.exitCode!==null) break;
    await new Promise(r=>setTimeout(r,200));
  }
  if(!ready){dialog.showErrorBox('Agent Control Center','Der lokale Dienst konnte nicht starten. Prüfe, ob Port 4418 frei ist.');app.quit();return;}
  window=new BrowserWindow({width:1440,height:900,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
  if(process.platform==='darwin') window.setAspectRatio(16/10);
  window.webContents.setWindowOpenHandler(({url:target})=>{
    if(/^https:\/\//.test(target)) shell.openExternal(target);
    return {action:'deny'};
  });
  window.webContents.on('will-navigate',(event,target)=>{if(!target.startsWith(url))event.preventDefault();});
  window.loadURL(url);
});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',()=>{
  if(!service || service.exitCode!==null) return;
  // Windows kill() ends only the launcher; taskkill /T also ends the service and controller children.
  if(process.platform==='win32') spawn('taskkill',['/pid',String(service.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
  else service.kill('SIGTERM');
});
