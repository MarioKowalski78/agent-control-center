const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
(async()=>{
 const browser=await chromium.launch({args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request')});
  await page.goto(pathToFileURL(process.argv[2]||'/work/Demo.html').href);
  await page.waitForSelector('.solar-planet.is-active',{timeout:15000});
  await page.waitForSelector('.conversation-panel,.live-panel');
  assert.equal(await page.locator('.solar-planet.is-active').getAttribute('data-actor'),'codex');
  assert.equal(await page.locator('.live-panel.model-active-codex').count(),1);
  assert.equal(await page.locator('.control-moon').count(),1);
  assert.ok(await page.locator('.message.from-claude').count());
  await page.locator('#open-control').click();
  assert.equal(await page.locator('#control-drawer').isVisible(),true);
  await page.locator('#control-drawer details').last().locator('summary').click();
  await page.locator('#control-drawer').getByRole('button',{name:'Planung',exact:true}).click();
  await page.waitForSelector('.conversation-panel.model-active-claude');
  await page.locator('#control-drawer').getByRole('button',{name:'Coding',exact:true}).click();
  await page.waitForSelector('.live-panel.model-active-codex');
  await page.locator('#close-control').click();
  await page.locator('.advisor-form textarea').fill('Was wurde geprüft?');
  await page.locator('.advisor-form button').click();
  await page.waitForTimeout(1000);
  assert.match(await page.locator('.logs').textContent(),/Was wurde geprüft/);
  assert.deepEqual(errors,[]);
  if(process.env.DEMO_SCREENSHOT)await page.screenshot({path:process.env.DEMO_SCREENSHOT});
  console.log('Original UI demo OK');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
