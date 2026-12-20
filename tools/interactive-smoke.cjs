const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
(async()=>{
 const browser=await chromium.launch({args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request')});
  await page.goto(pathToFileURL(process.argv[2]||'/work/Demo.html').href);
  await page.waitForSelector('#steps button',{timeout:15000});
  await page.locator('#steps button').nth(3).click();
  assert.match(await page.textContent('#stage'),/Coding/);
  assert.equal(await page.locator('.solar-planet.is-active').getAttribute('data-actor'),'codex');
  await page.locator('#open-control').click();
  assert.equal(await page.locator('#control-drawer').isVisible(),true);
  await page.selectOption('#role','claude');await page.locator('#save').click();
  assert.match(await page.textContent('#saved'),/Gespeichert/);
  await page.locator('#close').click();
  await page.locator('[data-actor=claude]').dispatchEvent('click');
  assert.match(await page.textContent('#stage'),/Planprüfung/);
  await page.locator('#message').fill('Was wurde geprüft?');await page.locator('#message-form button').click();assert.match(await page.textContent('#chat'),/Was wurde geprüft/);
  assert.deepEqual(errors,[]);console.log('Interactive demo OK');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
