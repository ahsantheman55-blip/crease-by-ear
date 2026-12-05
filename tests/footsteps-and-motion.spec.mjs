// Programmatic checks for the turf footsteps, bowler step counts and saved motion calibration.
// Run: node tests/footsteps-and-motion.spec.mjs   (needs Playwright; set PW to its index.mjs if elsewhere)
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PW || '/workspace/pretty-chess-app/node_modules/playwright/index.mjs');

const types = {'.html':'text/html','.js':'text/javascript','.mp3':'audio/mpeg','.wav':'audio/wav'};
const server = http.createServer((req,res)=>{
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p,(e,d)=>{ if(e){res.writeHead(404);res.end();return;} res.writeHead(200,{'content-type':types[path.extname(p)]||'application/octet-stream'}); res.end(d); });
}).listen(0);
const port = server.address().port;
const url = `http://localhost:${port}/index.html`;

let failures = 0;
const check = (name, ok, detail='') => { console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  '+detail:''}`); if(!ok) failures++; };
const near = (a,b,eps=0.001) => Math.abs(a-b) <= eps;

const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
const ctx = await browser.newContext();
const init = () => {
  window.__log = [];
  window.__spoken = [];
  const S = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function(when, ...r){ window.__log.push({kind:'buffer', when, dur:this.buffer ? this.buffer.duration : null}); return S.call(this, when, ...r); };
  if (window.speechSynthesis) window.speechSynthesis.speak = u => { window.__spoken.push(u.text); };
  if (!window.DeviceMotionEvent) window.DeviceMotionEvent = function(){};
  window.DeviceMotionEvent.requestPermission = async () => 'granted';
};
await ctx.addInitScript(init);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(url);

// 1. Step counts and swing-window gap
const sched = await page.evaluate(() => Object.fromEntries(['spin','seam','pace'].map(k => [k, footstepSchedule(k).map(f => ({t:f.offset, role:f.role}))])) );
const expectCounts = {spin:2, seam:4, pace:8};
for (const k of ['spin','seam','pace']) {
  const s = sched[k];
  check(`${k}: ${expectCounts[k]} footsteps`, s.length === expectCounts[k], s.map(f=>f.t.toFixed(3)+'('+f.role+')').join(' '));
  check(`${k}: gap between first and second footstep is 0.250 s`, near(s[1].t - s[0].t, 0.25));
}
check('spin: first footstep is the soft gather step', sched.spin[0].role === 'gather');
check('seam and pace: second footstep is the delivery stride', sched.seam[1].role === 'second' && sched.pace[1].role === 'second');

// 2. Release cue and swing ticks unchanged compared with the earlier run-up lengths
const old = {pace:{steps:7,step:.145}, seam:{steps:5,step:.196}, spin:{steps:3,step:.25}};
const rel = await page.evaluate(() => Object.fromEntries(['spin','seam','pace'].map(k => [k, {bat: bowlers[k].runUp + .095, bowl: bowlers[k].runUp + .20, flight: bowlers[k].flight}])) );
const oldFlight = {pace:.94, seam:1.18, spin:1.50};
for (const k of ['spin','seam','pace']) {
  check(`${k}: batting release cue unchanged`, near(rel[k].bat, old[k].steps*old[k].step + .095), `${rel[k].bat.toFixed(3)} s`);
  check(`${k}: bowling release cue unchanged`, near(rel[k].bowl, old[k].steps*old[k].step + .20), `${rel[k].bowl.toFixed(3)} s`);
  check(`${k}: flight time unchanged`, near(rel[k].flight, oldFlight[k]));
}

// 3. Realistic samples load and are used
const loaded = await page.evaluate(async () => { await unlock(); await loadFootsteps(); return [...footstepSamples.keys()].sort(); });
check('five turf footstep samples load', JSON.stringify(loaded) === JSON.stringify(['first','gather','runA','runB','second']), loaded.join(','));

async function battingFootstepEvents(kind) {
  return page.evaluate(async (kind) => {
    window.__log = [];
    pitch({kind, line:'middle', length:'good'}, audio.currentTime + 0.2);
    const log = window.__log.filter(e => e.kind === 'buffer' && e.dur !== null && e.dur < 0.3).sort((a,b)=>a.when-b.when);
    const t0 = log.length ? log[0].when : 0;
    return log.map(e => ({t:+(e.when - t0).toFixed(4), dur:+e.dur.toFixed(3)}));
  }, kind);
}
for (const k of ['spin','seam','pace']) {
  const ev = await battingFootstepEvents(k);
  check(`${k}: realistic run-up plays ${expectCounts[k]} recorded steps`, ev.length === expectCounts[k], ev.map(e=>e.t.toFixed(3)).join(' '));
  if (ev.length >= 2) check(`${k}: recorded steps 1 and 2 are 0.250 s apart`, near(ev[1].t - ev[0].t, 0.25, 0.002));
}
await page.evaluate(() => { $('footstepStyle').value = 'classic'; });
const classic = await battingFootstepEvents('pace');
check('classic setting plays no recorded steps', classic.length === 0);
await page.evaluate(() => { $('footstepStyle').value = 'realistic'; });

// 4. Saved motion calibration across leaving and returning
await page.evaluate(() => {
  localStorage.setItem('crease-motion-v2', JSON.stringify({reference:60, powerRange:{gentle:40,firm:120}, stance:{neutral:[0,0,1],forward:[0.3,0,0.95],backward:[-0.3,0,0.95]}}));
});
await page.close();
const back = await ctx.newPage();
back.on('pageerror', e => errors.push(e.message));
await back.goto(url);
const onReturn = await back.evaluate(() => ({reference, power:powerRange, stance:Boolean(stance), status:$('motionStatus').textContent}));
check('saved calibration restored after leaving and returning', onReturn.reference === 60 && onReturn.power?.firm === 120 && onReturn.stance);
check('status says a saved calibration is stored', /saved calibration is stored/.test(onReturn.status), onReturn.status);
await back.click('summary:has-text("Motion and audio settings")');
await back.click('#motion');
await back.waitForTimeout(1200);
const enabled = await back.evaluate(() => ({motion, feet:$('feet').value, status:$('motionStatus').textContent, spoken:window.__spoken}));
check('after enabling motion, saved calibration confirmed aloud', enabled.motion && enabled.spoken.some(t => /saved calibration is loaded/.test(t)), enabled.spoken.join(' | '));
check('motion footwork switched on from saved grip calibration', enabled.feet === 'on');
await back.click('#recalibrate');
await back.waitForTimeout(300);
const recal = await back.evaluate(() => ({stored:localStorage.getItem('crease-motion-v2'), reference, stance:Boolean(stance)}));
check('Recalibrate clears the saved calibration', recal.stored === null && recal.reference === 105 && !recal.stance);

// 5. Features that must stay
const kept = await back.evaluate(() => ({
  centre: document.getElementById('centerStep')?.textContent,
  leg: document.getElementById('legStep'),
  off: document.getElementById('offStep'),
  field: document.documentElement.innerHTML.includes('Stopped in the infield. No run.')
}));
check('Return to middle button kept', kept.centre === 'Return to middle');
check('Step toward leg button removed', kept.leg === null);
check('Step toward off button removed', kept.off === null);
check('"Stopped in the infield" call kept', kept.field);
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
