import {clock,setSpeed,toggle} from './solar-motion.js';
import './interface-help.js';
const $=id=>document.getElementById(id);
function drawer(open){
  $('control-drawer').hidden=!open;
  $('open-control').setAttribute('aria-expanded',String(open));
}
$('open-control').onclick=()=>drawer($('control-drawer').hidden);
$('close-control').onclick=()=>{drawer(false);$('open-control').focus()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('control-drawer').hidden){drawer(false);$('open-control').focus()}});
document.addEventListener('pointerdown',e=>{if(!$('control-drawer').contains(e.target)&&!$('open-control').contains(e.target))drawer(false)});
function update(){
  const n=clock.speed;
  $('tempo-output').textContent='×'+n+(n?'':' · Aus');
  $('tempo-slider').value=n;
  $('tempo-slider').setAttribute('aria-valuetext',n?n+'-fach':'Animation aus');
  $('tempo-toggle').textContent=n?'Ⅱ':'▶';
  $('tempo-toggle').setAttribute('aria-label',n?'Animation anhalten':'Animation fortsetzen');
  $('tempo-minus').disabled=n===0;$('tempo-plus').disabled=n===100;
}
$('tempo-slider').oninput=e=>setSpeed(e.target.value);
$('tempo-minus').onclick=()=>setSpeed(clock.speed-5);
$('tempo-plus').onclick=()=>setSpeed(clock.speed+5);
$('tempo-toggle').onclick=toggle;
window.addEventListener('solar-speed-change',update);
update();
const left=document.querySelector('.mission-rail-left');
const right=document.querySelector('.mission-rail-right');
const moved=[left,right?.querySelector('#storage-status'),right?.querySelector('#pilot-actions-slot')].filter(Boolean);
$('control-drawer').append(...moved);
if(left)left.style.display='block';
