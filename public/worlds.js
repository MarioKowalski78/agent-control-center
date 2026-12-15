// Procedural equirectangular textures. Wrap each octave at the longitude seam.
const palettes = {
  jupiter: [[48,37,44],[207,146,101],[253,224,182]],
  earth_daymap: [[5,25,66],[21,109,167],[125,162,94]],
  sun: [[154,35,3],[255,135,13],[255,244,154]],
  venus_surface: [[90,34,11],[211,111,42],[255,227,139]],
  mars: [[55,23,33],[179,72,43],[247,175,113]],
  moon: [[32,35,52],[123,125,144],[230,226,222]]
};
const mix = (a,b,t) => a+(b-a)*t;
const ease = t => t*t*(3-2*t);
const clamp = t => Math.max(0,Math.min(1,t));
function hash(x,y) {
  let n = Math.imul(x,73856093) ^ Math.imul(y,19349663);
  n = Math.imul(n ^ (n>>>16), 0x45d9f3b);
  return ((n ^ (n>>>16))>>>0)/4294967296;
}
function noise(u,v,n) {
  const x = u*n, y = v*n, i = Math.floor(x), j = Math.floor(y);
  const a = (i%n+n)%n, b = (a+1)%n, t = ease(x-i);
  return mix(mix(hash(a,j),hash(b,j),t),mix(hash(a,j+1),hash(b,j+1),t),ease(y-j));
}
export function texture(key) {
  const width=512, height=256, data=new Uint8ClampedArray(width*height*4);
  const [dark,mid,bright] = palettes[key];
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const u=x/width, v=y/height;
    const bank=noise(u,v,8), eddy=noise(u,v,32), grain=noise(u,v,128);
    let value=.46*bank+.25*noise(u,v,16)+.14*eddy+.1*noise(u,v,64)+.05*grain;
    let cloud=0;
    if(key==='jupiter' || key==='venus_surface') {
      const t=v*95+(bank-.5)*3+eddy+grain*.25;
      value=.48+.18*Math.sin(t)+.09*Math.sin(t*3)+.09*Math.sin(t*.51)+.38*(value-.5);
    } else if(key==='sun') {
      value=.15+.36*eddy+.36*grain+.25*noise(u,v,64);
    } else if(key==='earth_daymap') {
      cloud=clamp((noise(u,v*3+eddy*.1,15)+grain*.23-.82)*3+Math.pow(Math.abs(2*v-1),12));
      value=value>.52 ? .68+.29*eddy : .14+value*.52;
    } else value=.5+1.5*(value-.5)+.22*(grain-.5);
    for(let i=0;i<3;i++) {
      const color=value<.5 ? mix(dark[i],mid[i],clamp(2*value)) : mix(mid[i],bright[i],clamp(2*value-1));
      data[(y*width+x)*4+i]=mix(color,245,cloud);
    }
    data[(y*width+x)*4+3]=255;
  }
  return {data,width,height};
}
