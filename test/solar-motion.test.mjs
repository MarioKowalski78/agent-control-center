import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.matchMedia=()=>({matches:false,addEventListener(){}});
globalThis.document={hidden:true,addEventListener(){}};
globalThis.window=new EventTarget();
globalThis.CustomEvent=class extends Event {constructor(type,opts){super(type);this.detail=opts.detail}};
globalThis.requestAnimationFrame=()=>1;
globalThis.cancelAnimationFrame=()=>{};
const {clock,position,setSpeed,toggle}=await import('../public/solar-motion.js');

test('default speed, all levels, limits and frozen time',()=>{
 assert.equal(clock.speed,5);
 for(let n=0;n<=100;n+=5){
  const before=clock.time();setSpeed(n);
  assert.equal(clock.speed,n);
  assert.ok(Math.abs(clock.time()-before)<1);
  if(!n){const t=clock.time();assert.equal(clock.time(performance.now()+60000),t)}
 }
 setSpeed(105);assert.equal(clock.speed,100);
 toggle();assert.equal(clock.speed,0);toggle();assert.equal(clock.speed,100);
 setSpeed(-10);assert.equal(clock.speed,0);
 setSpeed(NaN);assert.equal(clock.speed,0);
});
test('fixed elliptical orbit closes and varies distance to the sun',()=>{
 const body=['chatgpt',20,27.55,9,-3.1,236.5,.056];
 const a=position(body,123),b=position(body,123+1200);
 a.forEach((v,i)=>assert.ok(Math.abs(v-b[i])<1e-8));
 const distance=t=>{const [x,y]=position(body,t);return Math.hypot(x-50,y-15.25)};
 assert.ok(Math.abs(distance(0)-distance(600))>0.1);
});
test('Kepler motion: equal areas in equal times, faster near the sun',()=>{
 const body=['claude',25,34.25,9.5,-2.8,45,.035], period=25*60, sun=[50,15.25];
 const area=(t0,t1)=>{let sum=0;for(let k=0;k<200;k++){const [x0,y0]=position(body,t0+(t1-t0)*k/200),[x1,y1]=position(body,t0+(t1-t0)*(k+1)/200);sum+=((x0-sun[0])*(y1-sun[1])-(x1-sun[0])*(y0-sun[1]))/2}return Math.abs(sum)};
 const ref=area(0,period/10);
 for(let i=1;i<10;i++)assert.ok(Math.abs(area(i*period/10,(i+1)*period/10)-ref)/ref<1e-3);
 const distances=Array.from({length:120},(_,i)=>{const [x,y]=position(body,i*period/120);return Math.hypot(x-sun[0],y-sun[1])});
 const step=i=>{const [a,b]=[position(body,i*period/120),position(body,(i+1)*period/120)];return Math.hypot(a[0]-b[0],a[1]-b[1])};
 const near=distances.indexOf(Math.min(...distances)),far=distances.indexOf(Math.max(...distances));
 assert.ok(step(near)>step(far));
});
test('stopping keeps the current position and resumes with the previous tempo',()=>{
 setSpeed(35);const t=clock.time();setSpeed(0);
 assert.equal(clock.previous,35);
 assert.equal(clock.time(performance.now()+3600000),clock.time());
 assert.ok(Math.abs(clock.time()-t)<1);
 toggle();assert.equal(clock.speed,35);
});
