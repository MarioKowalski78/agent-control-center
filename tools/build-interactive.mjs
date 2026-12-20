import {readFile,writeFile,readdir,mkdir} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const read=p=>readFile(new URL(p,root),'utf8');
let css=await read('public/style.css');
for(const name of await readdir(new URL('public/assets/',root))){
 const b=await readFile(new URL('public/assets/'+name,root));
 css=css.replaceAll('/assets/'+name,'data:image/jpeg;base64,'+b.toString('base64'));
}
const modules={};
for(const name of ['solar-motion','vendor/three.core','vendor/three.module','orbital-engine','worlds','solar-surface','interface-help','interface-controls']){
 let source=await read('public/'+name+'.js');
 const imports=[...new Set(source.split('\n').filter(l=>l.startsWith('import ')))];
 source=imports.join('\n')+'\n'+source.split('\n').filter(l=>!l.startsWith('import ')).join('\n');
 if(name==='orbital-engine')source=source.replaceAll('motion.matches ? 0 : clock.time(now)','clock.time(now)').replace("motion.addEventListener('change', sync, options);",'');
 modules[name]=source;
}
let app=await read('public/app.js');
app=app.replace(/import\('(?:\/)(solar-surface|solar-motion|orbital-engine)\.js(?:\?[^']*)?'\)/g,(_,name)=>"window.demoImport('"+name+"')");
app=app.replace(/const initialArt = Promise\.allSettled\([\s\S]*?\n\}\)\);/, 'const initialArt = Promise.resolve();');
app+='\nwindow.demoRefresh=draw;\n';
let html=await read('public/index.html');
html=html.replace(/<link rel="stylesheet"[^>]+>/,'<style>'+css+'</style>');
html=html.replace(/<script src="\/app\.js[^"]*"><\/script>[\s\S]*?<script type="module" src="\/interface-controls\.js[^"]*"><\/script>/,'<!-- demo bootstrap -->');
html=html.replace("default-src 'none'", "default-src 'none'");
const licenses=(await read('LICENSE'))+'\n'+(await read('public/vendor/three-LICENSE'));
const fixture=await read('demo/fixture.js');
const pack=JSON.stringify({modules,app}).replaceAll('<','\\u003c');
const boot=`<script type="module">
const pack=${pack};
const urls={};
for(const [name,source] of Object.entries(pack.modules)){
 let js=source;
 for(const [id,url] of Object.entries(urls)){
  for(const path of ['./'+id+'.js','./'+id.split('/').pop()+'.js']) js=js.replaceAll("'"+path+"'","'"+url+"'");
 }
 urls[name]=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));
}
window.demoImport=name=>import(urls[name]);
${fixture}
const script=document.createElement('script');script.textContent=pack.app;document.body.append(script);
await import(urls['interface-controls']);
</script>`;
html=html.replace('<!-- demo bootstrap -->',()=>boot).replace('</body>',()=>'<pre hidden>'+licenses.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre></body>');
await writeFile(new URL('Demo.html',root),html);
await mkdir(new URL('docs/demo/',root),{recursive:true});
await writeFile(new URL('docs/demo/index.html',root),html);
