const { spawn } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blame-layout-'));
const source = path.resolve(__dirname, '..');
for (const name of ['extension.js', 'hunk-actions.js', 'hunks.js', 'sidebar.js', 'blame.js', 'blame-data.js', 'blame-format.js']) fs.copyFileSync(path.join(source, name), path.join(root, name));
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
manifest.name = 'blame-layout-check';
manifest.main = './empty.js';
manifest.contributes = { configuration: manifest.contributes.configuration };
delete manifest.enabledApiProposals;
fs.writeFileSync(root + '/package.json', JSON.stringify(manifest));
fs.writeFileSync(root + '/empty.js', 'exports.activate = () => {};');
fs.writeFileSync(root + '/run.js', fs.readFileSync(path.join(__dirname, 'layout.js'), 'utf8').replace("require('../extension')", "require('./extension')"));
fs.mkdirSync(root + '/fixture');
fs.writeFileSync(root + '/fixture/file.js', 'function example() {\n  const text = "' + 'some long code with words '.repeat(25) + '";\n  return text;\n' + '  text.toString();\n'.repeat(60) + '}\n');
const git = args => execFileSync('git', args, { cwd: root + '/fixture', stdio: 'ignore' });
git(['init']); git(['add', '.']); git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Check blame wrapping and annotations']);
fs.writeFileSync(root + '/fixture/file.js', fs.readFileSync(root + '/fixture/file.js', 'utf8').replace('return text;', 'return text.trim();'));
fs.writeFileSync(root + '/fixture/other.js', 'const other = true;\n');
console.log('Layout screenshots and measurements: ' + root);
const pause = ms => new Promise(r => setTimeout(r, ms));
(async () => {
 for (const name of ['ready','inspected','restored','scroll','sticky-ready','switch','switched','return','returned']) fs.rmSync(root + '/' + name, {force:true});
 const server = require('node:net').createServer();
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 const port = server.address().port;
 await new Promise(resolve => server.close(resolve));
 const log = fs.openSync(root + '/output.log', 'w');
 const child = spawn(process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code', [
  '--user-data-dir=' + root + '/profile-lifecycle', '--extensions-dir=' + root + '/extensions',
  '--extensionDevelopmentPath=' + root, '--extensionTestsPath=' + root + '/run.js',
  '--remote-debugging-port=' + port, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', root + '/fixture',
 ], { stdio: ['ignore', log, log], env: { ...process.env, BLAME_LAYOUT_CHECK_DIR: root } });
 let page;
 for (let i = 0; i < 200; i++) {
  try { page = (await fetch('http://127.0.0.1:' + port + '/json').then(r=>r.json())).find(p=>p.type==='page' && p.url.includes('workbench')); } catch {}
  if (page && fs.existsSync(root + '/ready')) break;
  await pause(200);
 }
 assert.ok(page, 'test window must open');
 const ws = new WebSocket(page.webSocketDebuggerUrl);
 await new Promise(r => ws.onopen = r);
 let serial = 0; const pending = new Map();
 ws.onmessage = e => { const r = JSON.parse(e.data); if (pending.has(r.id)) { pending.get(r.id)(r); pending.delete(r.id); } };
 const send = (method, params={}) => new Promise(resolve => { const id=++serial; pending.set(id, resolve); ws.send(JSON.stringify({id, method, params})); });
 const expression = `(() => {
 const e=[...document.querySelectorAll('.monaco-editor')].find(e=>e.querySelector('.line-numbers'));
 if(!e)return null;
 const bounds=l=>({left:l.getBoundingClientRect().left,right:l.getBoundingClientRect().right});
 const sidebar=document.querySelector('.part.sidebar');
 return {sidebarVisible:!!sidebar && sidebar.getBoundingClientRect().width > 0 && getComputedStyle(sidebar).display !== 'none',background:getComputedStyle(e.querySelector('.margin')).backgroundImage,stickyBackground:e.querySelector('.sticky-line-number') ? getComputedStyle(e.querySelector('.sticky-line-number')).backgroundImage : '',sticky:[...e.querySelectorAll('.sticky-line-number-inner')].filter(l=>l.textContent.trim()).map(bounds),controls:[...e.querySelectorAll('.cldr')].map(l=>({...bounds(l),classes:l.className})),marginLeft:e.getBoundingClientRect().left,code:[...e.querySelectorAll('.view-line')].slice(0,3).map(bounds), numbers:[...e.querySelectorAll('.line-numbers')].slice(0,2).map(bounds),icons:[...e.querySelectorAll('.cgmr')].filter(l=>getComputedStyle(l).backgroundImage!=='none').map(bounds)};
 })()`;
 const measure = async () => (await send('Runtime.evaluate', { expression, returnByValue:true })).result.result.value;
 let geometry;
 for(let i=0;i<100;i++) { geometry=await measure(); if(geometry?.icons.length && geometry.icons[0].right <= geometry.numbers[0]?.left && geometry.numbers[0].right < geometry.code[0].left && geometry.controls.some(c=>c.classes.includes('folding')) && geometry.controls.some(c=>c.classes.includes('dirty-diff'))) break; await pause(100); }
 fs.writeFileSync(root+'/geometry.json',JSON.stringify(geometry,null,2));
 const shot=await send('Page.captureScreenshot',{format:'png'});
 fs.writeFileSync(root+'/screenshot.png',Buffer.from(shot.result.data,'base64'));
 console.log(JSON.stringify(geometry));
 assert.equal(geometry.sidebarVisible, false, 'enabling blame must hide a visible sidebar');
 assert.match(geometry.background, /linear-gradient/, 'blame background and divider cover the full gutter height');
 assert.ok(geometry.icons[0].right <= geometry.numbers[0].left, 'blame text must end before native line numbers');
 assert.ok(geometry.numbers[0].right < geometry.code[0].left, 'native line numbers must end before code');
 assert.ok(geometry.controls.some(c=>c.classes.includes('folding')), 'fixture must exercise folding controls');
 assert.ok(geometry.controls.some(c=>c.classes.includes('dirty-diff')), 'fixture must exercise native change markers');
 for(const control of geometry.controls) {
  assert.ok(control.left >= geometry.icons[0].right, 'native gutter controls must follow blame text');
  assert.ok(control.right <= geometry.code[0].left, 'native gutter controls must end before code');
 }
 assert.equal(geometry.code[0].left, geometry.code[1].left, 'wrapped code must keep its margin');
 fs.writeFileSync(root+'/scroll','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/sticky-ready');i++)await pause(50);
 let sticky;
 for(let i=0;i<100;i++){sticky=await measure();if(sticky?.sticky.length)break;await pause(50);}
 assert.equal(sticky.stickyBackground, sticky.background, 'sticky headers must share the blame background and divider');
 assert.ok(sticky.sticky.length, 'fixture must exercise sticky-scroll line numbers');
 assert.ok(Math.abs(sticky.sticky[0].right - sticky.numbers[0].right) < 1,
  'sticky and ordinary line numbers must align');
 const stickyShot=await send('Page.captureScreenshot',{format:'png'});
 fs.writeFileSync(root+'/sticky-screenshot.png',Buffer.from(stickyShot.result.data,'base64'));
 console.log('Sticky line numbers align at ' + sticky.sticky[0].right);
 fs.writeFileSync(root+'/switch','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/switched');i++)await pause(50);
 const ordinary=await measure();
 assert.equal(ordinary.background,'none','ordinary files must not retain the blame background');
 assert.ok(ordinary.code[0].left-ordinary.marginLeft < sticky.code[0].left-sticky.marginLeft-200,'ordinary files must restore the normal gutter');
 assert.equal(ordinary.sidebarVisible,true,'leaving blame must restore the sidebar');
 fs.writeFileSync(root+'/return','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/returned');i++)await pause(50);
 const returned=await measure();
 assert.equal(returned.sidebarVisible,false,'returning to blame must hide the sidebar again');
 assert.match(returned.background,/linear-gradient/,'returning to blame must restore its gutter');
 fs.writeFileSync(root+'/inspected','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/restored');i++)await pause(50);
 let restored;
 for(let i=0;i<100;i++){restored=await measure();if(restored && !restored.icons.length && restored.code[0].left-restored.marginLeft < geometry.code[0].left-geometry.marginLeft-200)break;await pause(50);}
 assert.equal(restored.sidebarVisible,true,'disabling blame must restore the sidebar');
 assert.equal(restored.background, 'none', 'disabling blame must restore the normal gutter background');
 assert.equal(restored.icons.length,0,'blame icons must be removed');
 assert.ok(restored.code[0].left-restored.marginLeft < geometry.code[0].left-geometry.marginLeft - 200,'gutter width must be restored');
 fs.writeFileSync(root+'/diff','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/diff-ready');i++)await pause(50);
 const diff=await measure();
 assert.equal(diff.sidebarVisible,false,'entering diff must hide a visible sidebar');
 fs.writeFileSync(root+'/diff-return','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/diff-restored');i++)await pause(50);
 const diffRestored=await measure();
 assert.equal(diffRestored.sidebarVisible,true,'leaving diff must restore the sidebar');
 fs.writeFileSync(root+'/diff-done','yes');
 console.log('Live layout, file switching, blame/diff sidebar and restoration checks passed.');
 ws.close();
})().catch(e=>{console.error(e);fs.writeFileSync(root+'/inspected','failed');process.exitCode=1;});
