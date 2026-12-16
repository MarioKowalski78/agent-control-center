import {clock} from './solar-motion.js';
const descriptions = {
  'restart-agent':'Startet den Agentendienst neu, sobald kein Modell arbeitet.',
  'open-new-task':'Bereitet einen Auftrag im gewählten Projektordner vor.',
  'close-new-task':'Schließt die Auftragsvorbereitung.',
  'clear-agent':'Sichert Aufgaben und Chats und leert sie anschließend aus der Ansicht.',
  refresh:'Prüft den Arbeitsstand gegen den ursprünglichen Auftrag.',
  'save-checkpoint':'Sichert den aktuellen Arbeitsstand des ausgewählten Projekts.',
  'save-plan':'Speichert einen Fortsetzungspunkt und pausiert den Auftrag.',
  'mission-stop':'Hält den laufenden Modellschritt an.',
  'open-control':'Öffnet oder schließt den Leitstand mit Tempo, Warteschlange und Werkzeugen.',
  'close-control':'Schließt den Leitstand. Tempo und Warteschlange bleiben erhalten.',
  'tempo-slider':()=>clock.stopped?'Tempo ×0: Das Sonnensystem steht an der aktuellen Position still. Nach rechts ziehen setzt die Bewegung fort.':'Tempo ×'+clock.speed+' von ×100. Bei ×0 bleiben alle Planeten an ihrer aktuellen Position stehen.',
  'tempo-minus':()=>clock.stopped?'Das Tempo steht bereits auf ×0.':'Verringert das Tempo von ×'+clock.speed+' auf ×'+(clock.speed-5)+'.',
  'tempo-plus':()=>clock.speed>=100?'Das Höchsttempo ×100 ist erreicht.':'Erhöht das Tempo von ×'+clock.speed+' auf ×'+(clock.speed+5)+'.',
  'tempo-toggle':()=>clock.stopped?'Setzt die Bewegung mit Tempo ×'+clock.previous+' fort.':'Hält das Sonnensystem an der aktuellen Position an (Tempo ×0).'
};
const popup=document.createElement('div');
popup.id='interface-help';popup.setAttribute('role','tooltip');popup.hidden=true;
document.body.append(popup);
let current, timer, original;
const selector='button,a,summary,select,input[type="range"],[role="button"]';
function hide(){
  clearTimeout(timer);
  if(current){
    if(original===null)current.removeAttribute('aria-describedby');
    else current.setAttribute('aria-describedby',original);
  }
  current=null;popup.hidden=true;
}
// Native title tooltips would appear on top of this one; keep their (often live) text here instead.
function adoptTitle(el){
  if(el.title){el.dataset.helpTitle=el.title;el.removeAttribute('title')}
  return el.dataset.helpTitle||'';
}
// Elements that already describe themselves with a visible tooltip keep only that one.
function hasOwnTooltip(el){
  return (el.getAttribute('aria-describedby')||'').split(/\s+/).some(id=>id&&id!==popup.id&&document.getElementById(id)?.getAttribute('role')==='tooltip');
}
function description(el){
  if(el.dataset.help)return el.dataset.help;
  if(hasOwnTooltip(el))return '';
  const title=adoptTitle(el);
  if(el.matches('.solar-planet'))return (title||el.dataset.label||el.textContent.trim())+'\nÖffnet Modell und Denkstufe für den nächsten Schritt.';
  if(title)return title;
  const known=descriptions[el.id];
  if(known)return typeof known==='function'?known():known;
  const label=el.getAttribute('aria-label')||el.textContent.trim();
  if(el.matches('summary'))return 'Klappt „'+label+'“ auf oder zu.';
  if(el.matches('select'))return 'Wählt einen Eintrag für '+(el.closest('label')?.textContent.trim().split('\n')[0]||label)+'.';
  if(el.dataset.stage)return 'Startet den Arbeitsschritt „'+label+'“.';
  return label ? 'Führt „'+label+'“ aus.' : '';
}
function show(el){
  if(!el.isConnected||!el.getClientRects().length)return;
  const msg=description(el);if(!msg)return;
  current=el;original=el.getAttribute('aria-describedby');
  popup.textContent=msg;popup.hidden=false;
  el.setAttribute('aria-describedby',[original,popup.id].filter(Boolean).join(' '));
  const r=el.getBoundingClientRect(),p=popup.getBoundingClientRect();
  popup.style.left=Math.max(8,Math.min(innerWidth-p.width-8,r.left+(r.width-p.width)/2))+'px';
  popup.style.top=Math.max(8,Math.min(innerHeight-p.height-8,r.bottom+8+p.height<innerHeight?r.bottom+8:r.top-p.height-8))+'px';
}
document.addEventListener('pointerover',e=>{
  const el=e.target.closest(selector);if(!el||el===current)return;
  hide();adoptTitle(el);timer=setTimeout(()=>show(el),220);
});
document.addEventListener('pointerout',e=>{const el=e.target.closest(selector);if(el&&!el.contains(e.relatedTarget))hide()});
document.addEventListener('focusin',e=>{hide();const el=e.target.closest(selector);if(el)show(el)});
for(const type of ['focusout','scroll'])document.addEventListener(type,hide,true);
// Tempo controls keep their tooltip while used; solar-speed-change refreshes the text afterwards.
for(const type of ['click','input'])document.addEventListener(type,e=>{if(!(current?.matches('#tempo-control *')&&current.contains(e.target)))hide()},true);
window.addEventListener('solar-speed-change',()=>{const el=current;if(el?.matches('#tempo-control *')){hide();show(el)}});
document.addEventListener('keydown',e=>{if(e.key==='Escape')hide()});
window.addEventListener('resize',hide);
