import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const text = file => readFile(new URL('../'+file,import.meta.url), 'utf8');
const modules = {};
for (const name of ['solar-motion','vendor/three.core','vendor/three.module','orbital-engine','worlds','solar-surface']) {
  modules[name] = gzipSync(await text('public/'+name+'.js')).toString('base64');
}
const awaitedCSS = await text('public/style.css');
const licenses = await text('LICENSE') + '\n' + await text('public/vendor/three-LICENSE');
const html = (await text('demo/template.html'))
  .replace('/* styles */', () => '\n'+String(awaitedCSS))
  .replace('/* modules */', () => JSON.stringify(modules))
  .replace('<!-- credits -->', () => '<!--\n'+licenses+'\n-->');
await writeFile(new URL('../Demo.html', import.meta.url),html);
