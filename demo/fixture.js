const now=()=>new Date().toISOString();
const task={id:'demo',title:'Suchtreffer prüfen',description:'Bitte prüfe die fehlenden Suchtreffer auf der letzten Seite.',projectPath:'Beispielprojekt',status:'läuft',activeStage:'codex-implement',createdAt:now(),runHealth:{role:'Codex',processAlive:true,silentSeconds:0,pid:1,startedAt:now()},logs:[],discussion:[
 {role:'Claude',model:'Claude',stage:'claude-plan',at:now(),text:'Der Plan prüft die Seitennavigation und ergänzt einen Test für doppelte Treffer.'},
 {role:'Codex',model:'Codex',stage:'codex-implement',at:now(),text:'Ich ändere die Seitennavigation und ergänze die Tests.'}
],activity:[{at:now(),text:'Seitennavigation wird geprüft.'}]};
const models={chatgpt:{model:'GPT-6 Luna',configured:true},claude:{model:'Claude Sonnet',configured:true},codex:{model:'GPT-6 Luna',configured:true},'claude-code':{model:'Claude Sonnet',configured:true}};
window.fetch=async (url,options={})=>{
 const path=String(url).split('?')[0];let data={};
 if(path==='/api/tasks')data=[task];
 else if(path==='/api/health')data={activeRuns:task.status==='läuft'?1:0,tasks:1,startedAt:task.createdAt,pid:1};
 else if(path==='/api/models')data={manualModels:[]};
 else if(path==='/api/pilot')data=models;
 else if(path==='/api/pilot/usage')data={
  codex:[{label:'5 Stunden',remaining:72,general:true},{label:'7 Tage',remaining:84,general:true,resetsAt:Date.now()+86400000}],
  claude:[{label:'5 Stunden',remaining:61},{label:'7 Tage',remaining:78,resetsAt:Date.now()+86400000}]
 };
 else if(path.startsWith('/api/tasks/')){
  let body={};try{body=JSON.parse(options.body||'{}')}catch{}
  if(/advisor|discuss|message|\/chat$/.test(path)){
   task.discussion.push({role:'Du',text:body.message||body.question||'',at:now()},{role:body.model==='codex'?'Codex':'Claude',text:'Die beiden Testfälle werden geprüft.',at:now()});
   data={action:'received'};
  }else if(path.endsWith('/run')){task.status='läuft';task.activeStage='codex-implement';data={}}
  else if(path.endsWith('/stop')){task.status='Gestoppt';task.runHealth=null;data={}}
  else data={};
 } 
 return new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
};

const controls=document.createElement('details');
controls.innerHTML='<summary>Demo · Ablauf wählen</summary>';
const phases=[['Planung','claude-plan','Claude'],['Planprüfung','codex-plan-review','Codex'],['Coding','codex-implement','Codex'],['Codeprüfung','claude-review','Claude']];
function phase(index){
 const [title,stage,role]=phases[index];
 task.status='läuft';task.activeStage=stage;task.runHealth={role,processAlive:true,silentSeconds:0,pid:1,startedAt:now()};
 if(stage==='claude-review')task.runHealth.stage='claude-review';
 task.activity=index<2?[]:[{at:now(),text:title+' läuft im Beispielprojekt.'}];
 if(window.demoRefresh)void window.demoRefresh();
}
phases.forEach(([title],index)=>{const button=document.createElement('button');button.type='button';button.textContent=title;button.onclick=()=>phase(index);controls.append(button)});
document.querySelector('#control-drawer').append(controls);
