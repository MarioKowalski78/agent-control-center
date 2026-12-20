import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const read=p=>readFile(new URL(p,root),'utf8');
let css=await read('public/style.css');
for(const name of await readdir(new URL('public/assets/',root))){
 const b=await readFile(new URL('public/assets/'+name,root));
 css=css.replaceAll('/assets/'+name,'data:image/jpeg;base64,'+b.toString('base64'));
}
const modules={};
for(const name of ['solar-motion','vendor/three.core','vendor/three.module','orbital-engine','worlds','solar-surface'])
 modules[name]=[...new Set((await read('public/'+name+'.js')).split('\n').filter(line=>line.startsWith('import ')))].join('\n')+'\n'+(await read('public/'+name+'.js')).split('\n').filter(line=>!line.startsWith('import ')).join('\n');
modules['orbital-engine']=modules['orbital-engine'].replaceAll('motion.matches ? 0 : clock.time(now)','clock.time(now)').replace("motion.addEventListener('change', sync, options);",'');
const shell=await read('demo/interactive.html');
const credits=(await read('LICENSE'))+'\n'+(await read('public/vendor/three-LICENSE'));
const html=shell.replace('<!-- licenses -->',()=>'<pre hidden>'+credits.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre>').replace('/* CSS */',()=>css).replace('/* MODULES */',()=>JSON.stringify(modules).replaceAll('<','\\u003c'));
await writeFile(new URL('Demo.html',root),html);
await mkdir(new URL('docs/demo/',root),{recursive:true});
await writeFile(new URL('docs/demo/index.html',root),html);
