(() => {
 const panel=document.createElement('aside');
 panel.id='controller-panel';
 panel.innerHTML='<header><strong>Leitstand</strong><span id="ctl-live">Verbinden …</span></header><details><summary>Aufgaben & Warteschlange</summary><form><label>Folgeauftrag<textarea required maxlength="20000" placeholder="Was soll als Nächstes passieren?"></textarea></label><label>Nach Aufgabe<select name="dependency"><option value="">Sofort, sobald frei</option></select></label><button>Einreihen</button><output></output></form><section></section></details><details><summary>Werkzeuge & Aktivitäten</summary><section id="ctl-tools"></section><select id="ctl-tool-choice"></select><button id="ctl-tool-run">Werkzeug starten</button><output id="ctl-tool-result"></output></details>';
 const style=document.createElement('style');
 style.textContent='#controller-panel{position:relative;margin:12px auto;padding:16px 22px;max-width:1180px;background:#172238;color:#e5edff;border:1px solid #334964;border-radius:18px;font:14px -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 8px 26px #0003}#controller-panel header{display:flex;align-items:center;justify-content:space-between}#controller-panel strong{font-size:20px}#controller-panel summary{cursor:pointer;padding:10px 0}#controller-panel form{display:grid;gap:8px}#controller-panel label{display:grid;gap:5px}#controller-panel textarea,#controller-panel select{background:#24334c;color:white;border:1px solid #49617e;border-radius:8px;padding:8px}#controller-panel button{background:#587de8;color:white;border:0;border-radius:8px;padding:9px;cursor:pointer}#controller-panel article{padding:9px;border-bottom:1px solid #334964;white-space:pre-wrap}';
 document.head.append(style);const host=document.querySelector('#controller-host');if(host)host.append(panel);else document.body.prepend(panel);
 const form=panel.querySelector('form'), output=form.querySelector('output'), select=form.querySelector('select');
 let state;
 async function refresh(){
  try{
   state=await fetch('/controller/state').then(r=>r.json());
   const tasks=await fetch('/api/tasks').then(r=>r.json());
   const active=tasks.find(t=>t.pilot?.status==='running');
   panel.querySelector('#ctl-live').textContent=active? (active.pilot.roles?.[active.pilot.phase]||'Agent')+' · '+active.pilot.phase:'Bereit';
   const activity=state.events.filter(e=>e.type==='ACTIVITY_SNAPSHOT').slice(-8).reverse();
   for(const event of activity) {
    if(event.content?.tool) window.dispatchEvent(new CustomEvent('orbital-activity',{detail:event.content}));
   }
   const tools=await fetch('/controller/tools?taskId='+encodeURIComponent(document.querySelector('#chats')?.value||'')).then(r=>r.json());
   const choices=panel.querySelector('#ctl-tool-choice');
   const previous=choices.value;choices.replaceChildren(...tools.names.map(n=>new Option(n,n)));choices.value=previous||tools.names[0];
   panel.querySelector('#ctl-tools').textContent=tools.names.join(' · ')+'\n'+activity.map(e=>{
    const a=e.content||{};return [a.actor,a.phase,a.tool,a.status||a.reason].filter(Boolean).join(' · ');
   }).join('\n');
   const chosen=select.value;
   select.replaceChildren(new Option('Sofort, sobald frei',''));
   for(const j of state.jobs)select.add(new Option(j.message.slice(0,55)+' · '+j.status,j.id));
   select.value=chosen;
   const section=panel.querySelector('section');section.replaceChildren();
   for(const j of state.jobs){const row=document.createElement('article');row.textContent=j.status+' · '+j.message+(j.reason?' · '+j.reason:'');
    if(['waiting','paused','failed'].includes(j.status)){
     const button=document.createElement('button');const action=j.status==='waiting'?'cancel':'retry';
     button.textContent=action==='cancel'?'Entfernen':'Erneut versuchen';
     button.onclick=async()=>{await fetch('/controller/jobs/'+j.id+'/'+action,{method:'POST'});await refresh();};
     row.append(button);
    }section.append(row);}
  }catch{panel.querySelector('#ctl-live').textContent='Verbindung unterbrochen';}
 }
 form.onsubmit=async e=>{
  e.preventDefault();
  const taskId=document.querySelector('#chats')?.value;
  if(!taskId){output.textContent='Bitte zuerst einen Auftrag auswählen.';return;}
  try{
   const r=await fetch('/controller/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({taskId,message:form.querySelector('textarea').value,dependsOn:select.value})});
   const data=await r.json();if(!r.ok)throw Error(data.error);
   form.querySelector('textarea').value='';output.textContent='Eingereiht';await refresh();
  }catch(e){output.textContent=e.message;}
 };
 panel.querySelector('#ctl-tool-run').onclick=async()=>{
  const output=panel.querySelector('#ctl-tool-result');
  try{
   const r=await fetch('/controller/tools/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({taskId:document.querySelector('#chats')?.value,name:panel.querySelector('#ctl-tool-choice').value})});
   const data=await r.json();if(!r.ok)throw Error(data.error);output.textContent='Gestartet · '+data.runId;
  }catch(e){output.textContent=e.message;}
 };
 const stream=new EventSource('/controller/events');stream.onmessage=()=>void refresh();
 void refresh();setInterval(refresh,5000);
})();
