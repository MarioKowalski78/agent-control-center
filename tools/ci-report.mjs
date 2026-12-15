import { readFile } from 'node:fs/promises';
const text=await readFile('test-output.txt','utf8').catch(()=> '');
const lines=text.split(/\r?\n/);
const failures=lines.filter(line=>/^not ok \d+|^✖ |^× |^# (fail|cancelled) [1-9]/.test(line.trim()));
for(const line of failures.slice(0,30)){
  const safe=line.trim().slice(0,350).replaceAll('%','%25').replaceAll('\r','%0D').replaceAll('\n','%0A');
  console.log('::error::'+safe);
}
