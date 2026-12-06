if (!process.argv.includes('--allow-visible-window')) {
 console.error('This check opens a visible VS Code window. Use --allow-visible-window explicitly, or run test:snapshot for the headless boundary check.');
 process.exit(1);
}
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blame-layout-'));
const source = path.resolve(__dirname, '..');
const rounds = process.argv.includes('--keyboard-only') ? 0 : 18;
fs.mkdirSync(root + '/portable/user-data/User', { recursive: true });
fs.copyFileSync(path.resolve(source, '../../Library/Application Support/Code/User/keybindings.json'), root + '/portable/user-data/User/keybindings.json');
for (const name of ['extension.js', 'hunk-actions.js', 'hunks.js', 'sidebar.js', 'layout-snapshot.js', 'snapshot-renderer.js', 'blame.js', 'blame-data.js', 'blame-format.js', 'blame-history.js', 'blame-history-store.js']) fs.copyFileSync(path.join(source, name), path.join(root, name));
if (process.argv.includes('--profile')) {
 fs.writeFileSync(root + '/profile-vscode.js', `
const api = require('vscode'), fs = require('node:fs');
async function timed(name, action) {
 const start = performance.now();
 try { return await action(); }
 finally { fs.appendFileSync(${JSON.stringify(root + '/commands.jsonl')}, JSON.stringify({name, start, ms: performance.now() - start}) + '\\n'); }
}
const commands = Object.create(api.commands);
Object.defineProperty(commands, 'executeCommand', {value: (name, ...args) => timed(name, () => api.commands.executeCommand(name, ...args))});
const workspace = Object.create(api.workspace);
Object.defineProperty(workspace, 'getConfiguration', {value: function(...args) {
  const config = api.workspace.getConfiguration(...args);
  return new Proxy({}, {get(target, name) {
   return name === 'update' ? (...values) => timed('configuration.' + values[0], () => config.update(...values)) : config[name];
  }});
 }});
module.exports = Object.create(api, {commands: {value: commands}, workspace: {value: workspace}});`);
 for (const name of ['extension.js', 'blame.js']) {
  const target = path.join(root, name);
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace("require('vscode')", "require('./profile-vscode')"));
 }
}
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
manifest.name = 'blame-layout-check';
manifest.main = './empty.js';
manifest.contributes = { configuration: manifest.contributes.configuration };
delete manifest.enabledApiProposals;
fs.writeFileSync(root + '/package.json', JSON.stringify(manifest));
fs.writeFileSync(root + '/empty.js', 'exports.activate = context => context;');
 fs.writeFileSync(root + '/run.js', fs.readFileSync(path.join(__dirname, 'layout.js'), 'utf8').replace("require('../extension')", "require('./extension')").replaceAll("require('../layout-snapshot')", "require('./layout-snapshot')"));
fs.mkdirSync(root + '/fixture');
fs.writeFileSync(root + '/fixture/file.js', 'function example() {\n  const text = "' + 'some long code with words '.repeat(25) + '";\n  return text;\n' + '  text.toString();\n'.repeat(60) + '}\n');
const git = args => execFileSync('git', args, { cwd: root + '/fixture', stdio: 'ignore' });
git(['init']); git(['add', '.']); git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Check blame wrapping and annotations']);
fs.writeFileSync(root + '/fixture/file.js', fs.readFileSync(root + '/fixture/file.js', 'utf8').replace('return text;', 'return text.trim();'));
fs.writeFileSync(root + '/fixture/other.js', 'const other = true;\n');
fs.writeFileSync(root + '/fixture/single.js', 'const single = true;');
fs.writeFileSync(root + '/fixture/empty.js', '');
console.log('Layout screenshots and measurements: ' + root);
const pause = ms => new Promise(r => setTimeout(r, ms));
let child, ws;
(async () => {
 for (const name of ['ready','inspected','restored','scroll','sticky-ready','switch','switched','return','returned']) fs.rmSync(root + '/' + name, {force:true});
 fs.mkdirSync(root + '/portable', {recursive:true});
 execFileSync('python3', [path.join(source, 'configure-runtime.py'), root + '/portable/argv.json', '--enable-snapshots']);
 let port;
 const log = fs.openSync(root + '/output.log', 'w');
 child = spawn(process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code', [
  '--user-data-dir=' + root + '/portable/user-data', '--extensions-dir=' + root + '/extensions',
  '--extensionDevelopmentPath=' + root, '--extensionTestsPath=' + root + '/run.js',
  '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', root + '/fixture',
 ], { stdio: ['ignore', log, log], env: { ...process.env, BLAME_LAYOUT_CHECK_DIR: root, VSCODE_PORTABLE: root + '/portable', BLAME_LAYOUT_ROUNDS: String(rounds) } });
 let page;
 for (let i = 0; i < 200; i++) {
  try { port = Number(fs.readFileSync(root + '/portable/user-data/DevToolsActivePort', 'utf8').split('\n')[0]); page = (await fetch('http://127.0.0.1:' + port + '/json').then(r=>r.json())).find(p=>p.type==='page' && p.url.includes('workbench')); } catch {}
  if (page && fs.existsSync(root + '/snapshot-ready')) break;
  await pause(200);
 }
 assert.ok(page && fs.existsSync(root + '/snapshot-ready'), 'test window must capture its first snapshot');
 ws = new WebSocket(page.webSocketDebuggerUrl);
 await new Promise(r => ws.onopen = r);
 let serial = 0, recordedFrames = 0; const pending = new Map();
 ws.onmessage = e => {
  const r = JSON.parse(e.data);
  if (r.method === 'Page.screencastFrame') {
   fs.writeFileSync(root + '/layout-frame-' + String(recordedFrames++).padStart(4, '0') + '.jpg', Buffer.from(r.params.data, 'base64'));
   ws.send(JSON.stringify({id: ++serial, method: 'Page.screencastFrameAck', params: {sessionId: r.params.sessionId}}));
  }
  if (pending.has(r.id)) { pending.get(r.id)(r); pending.delete(r.id); }
 };
 const send = (method, params={}) => new Promise((resolve, reject) => { const id=++serial; const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Timed out: '+method));},5000); pending.set(id, result=>{clearTimeout(timer);resolve(result);}); ws.send(JSON.stringify({id, method, params})); });
 const frozenBefore = await send('Page.captureScreenshot', {format:'png'});
 fs.writeFileSync(root + '/snapshot-start', 'ready');
 for (let i = 0; i < 200 && !fs.existsSync(root + '/snapshot-changed'); i++) await pause(20);
 assert.ok(fs.existsSync(root + '/snapshot-changed'), 'the native layout must change behind the captured frame');
 const frozenAfter = await send('Page.captureScreenshot', {format:'png'});
 fs.writeFileSync(root + '/snapshot-before.png', Buffer.from(frozenBefore.result.data, 'base64'));
 fs.writeFileSync(root + '/snapshot-after.png', Buffer.from(frozenAfter.result.data, 'base64'));
 assert.ok(frozenBefore.result.data === frozenAfter.result.data, 'the complete rendered frame must stay pixel-identical while sidebar, gutter, minimap and terminal update');
 fs.writeFileSync(root + '/snapshot-finish', 'ready');
 for (let i = 0; i < 200 && !fs.existsSync(root + '/movement-ready'); i++) await pause(20);
 console.log('Complete rendered frames remain pixel-identical during native layout and canvas updates.');
 const expression = `(() => {
 const e=[...document.querySelectorAll('.monaco-editor')].find(e=>e.querySelector('.line-numbers'));
 if(!e)return null;
 const bounds=l=>({left:l.getBoundingClientRect().left,right:l.getBoundingClientRect().right});
 const sidebar=document.querySelector('.part.sidebar');
 return {sidebarVisible:!!sidebar && sidebar.getBoundingClientRect().width > 0 && getComputedStyle(sidebar).display !== 'none',background:getComputedStyle(e.querySelector('.margin'), '::before').backgroundImage,stickyBackground:e.querySelector('.sticky-line-number') ? getComputedStyle(e.querySelector('.sticky-line-number')).backgroundImage : '',sticky:[...e.querySelectorAll('.sticky-line-number-inner')].filter(l=>l.textContent.trim()).map(bounds),controls:[...e.querySelectorAll('.cldr')].map(l=>({...bounds(l),classes:l.className})),marginLeft:e.getBoundingClientRect().left,code:[...e.querySelectorAll('.view-line')].slice(0,3).map(bounds), numbers:[...e.querySelectorAll('.line-numbers')].slice(0,2).map(bounds),icons:[...e.querySelectorAll('.cgmr')].filter(l=>getComputedStyle(l).backgroundImage!=='none').map(bounds)};
 })()`;
 const measure = async () => (await send('Runtime.evaluate', { expression, returnByValue:true })).result.result.value;
 // Let native Git and folding decorations settle before measuring toggles.
 for (let i = 0; i < 100; i++) {
  if ((await measure())?.controls.some(control => control.classes.includes('folding'))) break;
  await pause(20);
 }
 for (let i = 0; i < 200; i++) {
  const ready = await send('Runtime.evaluate', { expression: "!!document.querySelector('.part.panel .xterm-screen canvas') && !!document.querySelector('.part.editor .minimap canvas')", returnByValue: true });
  if (ready.result.result.value) break;
  await pause(20);
 }
 assert.equal((await send('Runtime.evaluate', { expression: "!!document.querySelector('.part.panel .xterm-screen canvas') && !!document.querySelector('.part.editor .minimap canvas')", returnByValue: true })).result.result.value, true, 'the fixture must have a visible terminal and minimap');
 await pause(200);
 const movements = [];
 for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < 200 && !fs.existsSync(root + '/movement-ready-' + round); i++) await pause(20);
  await pause(100);
  for (let i = 0; i < 100; i++) {
   const quiet = await send('Runtime.evaluate', {expression: "[...document.querySelectorAll('.terminal-resize-overlay')].every(badge => !badge.classList.contains('visible') && Number(getComputedStyle(badge).opacity) < 0.01)", returnByValue:true});
   if (quiet.result.result.value) break;
   await pause(10);
  }
  if (round === 10 || round === 14) {
   for (let i = 0; i < 100 && !(await measure())?.controls.some(control => control.classes.includes('folding')); i++) await pause(20);
   await send('Page.startScreencast', {format: 'jpeg', quality: 85, maxWidth: 1440, maxHeight: 1000, everyNthFrame: 1});
  }
  await send('Runtime.evaluate', { expression: `(() => {
   window.blameFrames = [];
   window.blameRecording = true;
   const sample = () => {
    if (!window.blameRecording) return;
    const e = [...document.querySelectorAll('.monaco-editor')].find(e => e.querySelector('.line-numbers'));
    const left = selector => {
     const node = e?.querySelector(selector);
     return node ? Math.round(node.getBoundingClientRect().left * 100) / 100 : null;
    };
    const box = node => {
     if (!node) return null;
     const rect = node.getBoundingClientRect();
     return Object.fromEntries(['left', 'top', 'width', 'height'].map(key => [key, Math.round(rect[key] * 100) / 100]));
    };
    const canvases = selector => [...document.querySelectorAll(selector)].map(canvas => ({
     ...box(canvas), pixelsWide: canvas.width, pixelsHigh: canvas.height,
    }));
    window.blameFrames.push({snapshot: document.documentElement.hasAttribute('data-diff-at-cursor-snapshot'), resizeBadge: !!document.querySelector('.terminal-resize-overlay.visible'), part: box(document.querySelector('.part.editor')), editor: box(e), guard: box(e?.querySelector(':scope > .overflow-guard')), scrollable: box(e?.querySelector(':scope > .overflow-guard > .monaco-scrollable-element')), pixelRatio: devicePixelRatio, minimap: box(e?.querySelector('.minimap')), terminal: box(document.querySelector('.part.panel')), terminalScreen: box(document.querySelector('.part.panel .xterm-screen')), minimapCanvases: canvases('.part.editor .minimap canvas'), terminalCanvases: canvases('.part.panel .xterm-screen canvas'), code: left('.view-line'), numbers: left('.line-numbers'), control: left('.cldr.codicon-folding-expanded'), marginWidth: e?.querySelector('.margin').getBoundingClientRect().width, icons: [...e.querySelectorAll('.cgmr')].filter(icon => getComputedStyle(icon).visibility === 'visible').length});
    // Read after painting; reads inside rAF can observe unfinished container layout.
    requestAnimationFrame(() => setTimeout(sample, 0));
   };
   sample();
  })()` });
  await pause(100);
  const beforeToggle = await send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(root + '/movement-start-' + round, 'yes');
  let heldToggle, heldAgain;
  for (let i = 0; i < 200 && !fs.existsSync(root + '/movement-done-' + round); i++) {
   if (!heldToggle) {
    const holding = await send('Runtime.evaluate', {expression: "document.documentElement.hasAttribute('data-diff-at-cursor-snapshot')", returnByValue:true});
    if (holding.result.result.value) {
     heldToggle = await send('Page.captureScreenshot', {format:'png'});
     heldAgain = await send('Page.captureScreenshot', {format:'png'});
     fs.writeFileSync(root + '/movement-release-' + round, 'yes');
    }
   }
   await pause(10);
  }
  assert.ok(heldToggle, `toggle ${round}: the rendered frame must actually be held`);
  fs.writeFileSync(root + '/toggle-before-' + round + '.png', Buffer.from(beforeToggle.result.data, 'base64'));
  fs.writeFileSync(root + '/toggle-held-' + round + '.png', Buffer.from(heldToggle.result.data, 'base64'));
  assert.ok(heldAgain.result.data === heldToggle.result.data, `toggle ${round}: no sidebar gap, empty blame gutter, clipping or canvas repaint may leak through the held frame`);
  assert.ok(fs.existsSync(root + '/movement-done-' + round), 'blame toggle must finish');
  await pause(400);
  if (round === 11 || round === 15) await send('Page.stopScreencast');
  const result = await send('Runtime.evaluate', { expression: 'window.blameRecording = false; window.blameFrames', returnByValue: true });
  const frames = result.result.result.value;
  const changes = frames.filter((frame, i) => !i || JSON.stringify(frame) !== JSON.stringify(frames[i - 1]));
  movements.push({round, changes});
  fs.writeFileSync(root + '/movement-inspected-' + round, 'yes');
 }
 fs.writeFileSync(root + '/movements.json', JSON.stringify(movements, null, 2));
 console.log('Blame transitions: ' + JSON.stringify(movements));
 for (const {round, changes} of movements) {
  const visible = changes.filter(frame => !frame.snapshot);
  const final = visible.at(-1);
  assert.ok(Math.abs(final.part.width - final.editor.width) < 16,
   `toggle ${round}: the editor must fill its workbench pane after layout settles`);
  const positions = visible.map(({code, numbers, control, minimap, terminal, terminalScreen, minimapCanvases, terminalCanvases}) => ({
   code, numbers, control, minimap, terminal, terminalScreen,
   minimapOrigins: minimapCanvases.map(({left, top}) => ({left, top})),
   terminalOrigins: terminalCanvases.map(({left, top}) => ({left, top})),
  }));
  for (const frame of visible) {
   assert.equal(frame.resizeBadge, false, `toggle ${round}: no intermediate terminal resize badge may be revealed`);
   assert.ok(Math.abs((frame.guard.left + frame.guard.width) - (frame.editor.left + frame.editor.width)) < 2,
    `toggle ${round}: the clipping guard must reach the editor's right edge`);
   assert.ok(Math.abs((frame.scrollable.left + frame.scrollable.width) - (frame.editor.left + frame.editor.width)) < 2,
    `toggle ${round}: the code viewport must reach the editor's right edge without a blank strip`);
   for (const canvas of [...frame.minimapCanvases, ...frame.terminalCanvases]) {
    assert.ok(Math.abs(canvas.pixelsWide / canvas.width - frame.pixelRatio) < 0.03 && Math.abs(canvas.pixelsHigh / canvas.height - frame.pixelRatio) < 0.03,
     `toggle ${round}: canvases must retain their native pixel scale throughout the layout change`);
   }
  }
  const steps = positions.filter((position, i) => !i || JSON.stringify(position) !== JSON.stringify(positions[i - 1]));
  assert.equal(steps.length, 2, `toggle ${round}: code, gutter, minimap and terminal must move together exactly once`);
  if (round % 2 === 0) assert.ok(visible.filter(frame => frame.code === visible[0].code).every(frame => frame.icons === 0), 'annotations must stay hidden until the gutter opens');
 }
 fs.writeFileSync(root + '/movement-inspected', 'yes');
 const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result.value;
 const press = async key => {
  const params = {key, code: 'Key' + key.toUpperCase(), modifiers: 4, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0)};
  await send('Input.dispatchKeyEvent', {type: 'keyDown', ...params});
  await send('Input.dispatchKeyEvent', {type: 'keyUp', ...params});
 };
 for (const key of ['b', 'd']) {
  for (let i = 0; i < 200 && !fs.existsSync(root + '/keyboard-ready-' + key); i++) await pause(20);
  assert.equal(await evaluate("document.querySelector('.part.sidebar')?.contains(document.activeElement)"), true, 'the sidebar must have keyboard focus');
  const active = key === 'b'
   ? "[...document.querySelectorAll('.cgmr')].some(icon => getComputedStyle(icon).visibility === 'visible' && getComputedStyle(icon).backgroundImage !== 'none')"
   : "[...document.querySelectorAll('.monaco-diff-editor')].some(editor => editor.getBoundingClientRect().width > 0)";
  for (const enabled of [true, false]) {
   await press(key);
   let matched = false;
   for (let i = 0; i < 100; i++) {
    if (await evaluate(active) === enabled && (await measure())?.sidebarVisible === !enabled) { matched = true; break; }
    await pause(30);
   }
   if (!matched) {
    const debug = await send('Runtime.evaluate', {expression: `({focus:document.activeElement?.outerHTML, hasFocus:document.hasFocus(), classes:document.querySelector('.monaco-workbench')?.className, snapshots:document.documentElement.getAttribute('data-diff-at-cursor-snapshot'), titles:[...document.querySelectorAll('.tab.active')].map(t=>t.textContent), animations:document.getAnimations().map(a=>({state:a.playState,pseudo:a.effect?.pseudoElement}))})`,returnByValue:true});
    fs.writeFileSync(root + '/keyboard-failure.json',JSON.stringify(debug,null,2));
   }
   assert.ok(matched, `Cmd+${key.toUpperCase()} must ${enabled ? 'open the requested view' : 'restore the editor and sidebar'}`);
  }
  fs.writeFileSync(root + '/keyboard-done-' + key, 'yes');
 }
 console.log('Cmd+B and Cmd+D work from the focused Explorer and restore the sidebar.');
 for (let i = 0; i < 200 && !fs.existsSync(root + '/ready'); i++) await pause(20);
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
 const wrappedBars = async () => {
 const result = await send('Runtime.evaluate', { expression: `(() => {
  const editor = [...document.querySelectorAll('.monaco-editor')].find(e => e.querySelector('.line-numbers'));
  const number = n => [...editor.querySelectorAll('.line-numbers')].find(node => node.textContent.trim() === String(n));
  const second = number(2), third = number(3);
  const height = second.getBoundingClientRect().height;
  const icons = [...editor.querySelectorAll('.cgmr')].map(node => ({
   top: node.getBoundingClientRect().top,
   svg: decodeURIComponent(getComputedStyle(node).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25')),
  }));
  const rows = [];
  for (let top = second.getBoundingClientRect().top; top < third.getBoundingClientRect().top - 1; top += height) {
   rows.push(icons.filter(icon => Math.abs(icon.top - top) < 1).map(icon => icon.svg));
  }
  return { rows, uncommitted: icons.filter(icon => Math.abs(icon.top - third.getBoundingClientRect().top) < 1).map(icon => icon.svg) };
 })()`, returnByValue: true });
 assert.ok(!result.result.exceptionDetails, JSON.stringify(result.result.exceptionDetails));
 return result.result.result.value;
 };
 const coverage = await wrappedBars();
 fs.writeFileSync(root + '/wrapped-bars.json', JSON.stringify(coverage, null, 2));
 assert.ok(coverage.rows.length > 2, 'the committed fixture line must wrap over several rows');
 assert.ok(coverage.rows[0].some(svg => svg.includes('<text')), 'the first visual row must retain its label icon');
 for (const [index, icons] of coverage.rows.entries()) {
  assert.ok(icons.some(svg => svg.includes('<rect')), `wrapped row ${index} must retain its age bar`);
  if (index > 0) assert.ok(icons.every(svg => !svg.includes('<text')), 'wrapped continuation rows must not repeat the label');
 }
 assert.ok(coverage.uncommitted.length, 'the fixture must exercise an uncommitted line');
 assert.ok(coverage.uncommitted.every(svg => !svg.includes('<rect')), 'uncommitted lines must have no age bar');
 console.log('Age bars cover all ' + coverage.rows.length + ' wrapped rows without repeating labels.');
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
 await send('Runtime.evaluate', {expression: `(() => {
  window.diffSnapshots = [];
  window.diffSnapshotObserver = new MutationObserver(() => {
   window.diffSnapshots.push({held: document.documentElement.hasAttribute('data-diff-at-cursor-snapshot'), time: performance.now()});
  });
  window.diffSnapshotObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-diff-at-cursor-snapshot']});
 })()`});
 fs.writeFileSync(root+'/diff','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/diff-ready');i++)await pause(50);
 const diff=await measure();
 assert.equal(diff.sidebarVisible,false,'entering diff must hide a visible sidebar');
 fs.writeFileSync(root+'/diff-return','yes');
 for(let i=0;i<100&&!fs.existsSync(root+'/diff-restored');i++)await pause(50);
 const diffRestored=await measure();
 assert.equal(diffRestored.sidebarVisible,true,'leaving diff must restore the sidebar');
 const diffSnapshots = await evaluate('diffSnapshotObserver.disconnect(); diffSnapshots');
 assert.deepEqual(diffSnapshots.map(event => event.held), [true, false, true, false], 'both diff directions must capture and release the rendered frame');
 console.log('Diff capture durations (ms): ' + [diffSnapshots[1].time - diffSnapshots[0].time, diffSnapshots[3].time - diffSnapshots[2].time].map(ms => Math.round(ms)).join(', '));
 await evaluate("window.diffSnapshots = []; diffSnapshotObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-diff-at-cursor-snapshot']})");
 fs.writeFileSync(root+'/diff-done','yes');
 for(let i=0;i<200&&!fs.existsSync(root+'/simple-done');i++)await pause(50);
 assert.ok(fs.existsSync(root+'/simple-done'), 'both commands must complete with automatic hiding disabled');
 assert.equal((await measure()).sidebarVisible, true, 'both commands must leave the sidebar open without opting in');
 assert.deepEqual(await evaluate('diffSnapshotObserver.disconnect(); diffSnapshots'), [], 'both commands must bypass snapshots without opting in');
 fs.writeFileSync(root+'/simple-inspected','yes');
 console.log('Live layout, file switching, blame/diff sidebar and restoration checks passed.');
 ws.close();
})().catch(e=>{console.error(e);fs.writeFileSync(root+'/inspected','failed');ws?.close();child?.kill();process.exitCode=1;});
