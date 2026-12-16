const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let speed = reduced.matches ? 0 : 5, previous = 5, elapsed = 0, epoch = performance.now(), frame = 0;
const bodies = [
  ['claude-code',15,19.75,8.4,-3.4,316.5,.040],
  ['chatgpt',20,27.55,9,-3.1,236.5,.056],
  ['claude',25,34.25,9.5,-2.8,45,.035],
  ['codex',30,39.2,10,-2.5,157.5,.040]
];
export function position(body, seconds) {
  const [,minutes,a,b,tilt,phase,e] = body;
  const r = Math.PI/180, mean = (phase-180)*r + 2*Math.PI*((seconds%(minutes*60))/(minutes*60));
  let E = mean;
  for(let i=0;i<4;i++) E -= (E-e*Math.sin(E)-mean)/(1-e*Math.cos(E));
  const x = a*(e-Math.cos(E)), y = -b*Math.sin(E), c=Math.cos(tilt*r), s=Math.sin(tilt*r);
  return [50+x*c-y*s, 15.25+x*s+y*c, -Math.sin(E)*(a*.33+6.6)];
}
export const clock = {
  get speed(){return speed},
  get stopped(){return speed===0},
  get previous(){return previous},
  time(now=performance.now()){return elapsed + Math.max(0,now-epoch)*speed/1000}
};
let panel;
function paint(now) {
  if(!panel?.isConnected) return;
  const w=panel.clientWidth;
  for(const body of bodies){
    // The hidden orbit tracks share data-actor and come first in the DOM; move only the planet.
    const el=panel.querySelector('.solar-planet[data-actor="'+body[0]+'"]');
    if(!el)continue;
    const [x,y,z]=position(body,clock.time(now));
    el.style.left=x*w/100+'px'; el.style.top=y*w/100+'px';
    el.style.zIndex=String(2+Math.round((z+25)*.065));
    el.dataset.orbitDepth=String(z*w/100);
  }
  window.dispatchEvent(new CustomEvent('solar-frame',{detail:now}));
}
function tick(now){
  frame=0;
  if(!speed || document.hidden)return;
  paint(now); frame=requestAnimationFrame(tick);
}
function schedule(){if(speed&&!document.hidden&&!frame)frame=requestAnimationFrame(tick)}
export function attach(next){panel=next;paint(performance.now());schedule()}
export function setSpeed(value){
  if(!Number.isFinite(Number(value)))return;
  const next=Math.max(0,Math.min(100,5*Math.round(Number(value)/5)));
  const now=performance.now(); elapsed=clock.time(now);epoch=now;
  speed=next;if(speed)previous=speed;
  cancelAnimationFrame(frame);frame=0;paint(now);schedule();
  window.dispatchEvent(new Event('solar-speed-change'));
}
export function toggle(){setSpeed(speed?0:previous)}
window.addEventListener('resize',()=>paint(performance.now()));
document.addEventListener('visibilitychange',()=>{
  cancelAnimationFrame(frame);frame=0;if(!document.hidden){paint(performance.now());schedule()}
});
reduced.addEventListener('change',()=>setSpeed(reduced.matches?0:previous));
