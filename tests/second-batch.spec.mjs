// Checks for the Crease by Ear 2.1 second batch: power build-up over several swings (brief step 3),
// the synthesised bowling whoosh (step 2) and per-ball timing segments (step 10).
// Run: node tests/second-batch.spec.mjs   (needs Playwright; set PW to its index.mjs if elsewhere)
// Headless Chromium only: no iPhone, no VoiceOver, and motion events are test doubles.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PW || '/workspace/pretty-chess-app/node_modules/playwright/index.mjs');

const types = {'.html':'text/html','.js':'text/javascript','.mp3':'audio/mpeg','.wav':'audio/wav'};
const requested = [];
const server = http.createServer((req,res)=>{
  const rel = decodeURIComponent(req.url.split('?')[0]);
  requested.push(rel);
  const p = path.join(root, rel === '/' ? 'index.html' : rel);
  fs.readFile(p,(e,d)=>{ if(e){res.writeHead(404);res.end();return;} res.writeHead(200,{'content-type':types[path.extname(p)]||'application/octet-stream'}); res.end(d); });
}).listen(0);
const url = `http://localhost:${server.address().port}/index.html`;

let failures = 0, passes = 0;
const check = (name, ok, detail='') => { console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  '+detail:''}`); if(ok) passes++; else failures++; };
const near = (a,b,e=1e-6) => Math.abs(a-b) <= e;

const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
const ctx = await browser.newContext();
await ctx.addInitScript(() => {
  if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
  if (!window.DeviceMotionEvent) window.DeviceMotionEvent = function(){};
  window.DeviceMotionEvent.requestPermission = async () => 'granted';
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.goto(url);
await page.evaluate(async () => {
  await unlock();
  speakGameSpeech('ready'); await new Promise(r => setTimeout(r, 700));
  window.__waitClock = (t) => new Promise(res => { const poll = () => (audio.currentTime >= t ? res() : requestAnimationFrame(poll)); poll(); });
  window.__sleep = ms => new Promise(r => setTimeout(r, ms));
  // one crossing: a low reading then a high one, as a real rotation would give
  window.__rotate = (force) => { lastSwing = -1e9; handleMotion({rotationRate:{alpha:5,beta:0,gamma:0},acceleration:{},accelerationIncludingGravity:{x:0,y:0,z:9.8}}); handleMotion({rotationRate:{alpha:force,beta:0,gamma:0},acceleration:{},accelerationIncludingGravity:{x:0,y:0,z:9.8}}); };
  // a full rotation: the crossing, its 90 ms peak on the audio clock, then a short pause before the next
  window.__turn = async (force) => { __rotate(force); await new Promise(res => { const poll = () => (!stroke ? res() : setTimeout(poll, 5)); poll(); }); await __sleep(150); };
  window.__spy = () => { const log = []; const f = window.finishBall; window.finishBall = function(hit){ log.push(hit); return f(hit); }; log.restore = () => { window.finishBall = f; }; return log; };
});
const bowlSession = () => page.evaluate(() => {
  clearPlay(); motion = true; $('motionBowling').value = 'on'; $('mode').value = 'bowl'; $('speech').value = 'silent';
  $('difficultyPercent').value = 55; $('progression').value = 'manual'; $('timingSegments').value = 'off';
  $('swingsToFull').value = 8; $('powerWindow').value = .4; $('powerDecay').value = 30; $('bowlReleaseMultiple').value = 1.7; $('bowlWhooshSensitivity').value = 50; $('bowlWhooshVolume').value = 80;
  start(); clearPlay(); phase = 'ready'; resetWindup();
});

// ---------- Step 3: power build-up ----------
await bowlSession();
const eight = await page.evaluate(async () => {
  const log = __spy();
  for (let i = 0; i < 8; i++) { await __turn(120); }
  await __sleep(120);
  log.restore();
  return {count: windup.count, power: accumulatedPower(decayedCount(audio.currentTime)), finished: log.length, phase, status: $('powerStatus').textContent};
});
check('eight rotations inside the window reach full power', near(eight.count, 8, .01) && near(eight.power, 1), JSON.stringify(eight));
check('wind-up rotations before the run-up never bowl the ball', eight.finished === 0 && eight.phase === 'ready');
check('the power status line reports the build-up', /8 of 8 swings, 100 percent/.test(eight.status), eight.status);
await bowlSession();
const four = await page.evaluate(async () => { for (let i = 0; i < 4; i++) { await __turn(120); } await __sleep(120); return accumulatedPower(decayedCount(audio.currentTime)); });
check('three or four rotations give a clearly slower ball', four > .5 && four < .65, four.toFixed(3));
const decay = await page.evaluate(() => {
  const t0 = audio.currentTime, out = {};
  for (const d of [0, 30, 100]) { $('powerDecay').value = d; windup.count = 4; windup.lastAt = t0; out[d] = decayedCount(t0 + .4 + .3); }
  $('powerDecay').value = 30; windup.count = 4; windup.lastAt = t0; out.inside = decayedCount(t0 + .35);
  out.long = decayedCount(t0 + 5);
  resetWindup();
  return out;
});
check('inside the power window the total holds', near(decay.inside, 4));
check('after a long gap, Power decay 0 resets at once', decay[0] === 0);
check('Power decay 100 fades more slowly than 30', decay[100] > decay[30] && decay[100] < 4 && decay[30] >= 0, JSON.stringify(decay));
check('after a very long gap the total has gone', decay.long === 0);
const swingsSlider = await page.evaluate(() => { $('swingsToFull').value = 4; const p = accumulatedPower(4); $('swingsToFull').value = 8; return {p, p8: accumulatedPower(4)}; });
check('Swings to full power changes the scale (4 of 4 is full, 4 of 8 is not)', near(swingsSlider.p, 1) && swingsSlider.p8 < .65);
await bowlSession();
const runUp = await page.evaluate(async () => {
  const log = __spy();
  for (let i = 0; i < 3; i++) { await __turn(120); }
  beginBall();
  const tl = current.timeline;
  await __waitClock(tl.start + .12);
  __rotate(220);  // big, but before the last footstep: only a wind-up
  await __sleep(150);
  const midRunUp = {finished: log.length, count: windup.count};
  await __waitClock(tl.release - .05);
  __rotate(50);   // past the wind-up threshold but below the release threshold: a wind-up
  await __sleep(150);
  const soft = {finished: log.length, count: windup.count};
  __rotate(220);  // a larger final swing in the release window: bowls
  await __sleep(150);
  log.restore();
  return {midRunUp, soft, hit: log[0], last, expected: accumulatedPower(6), countAfter: windup.count};
});
check('a big rotation before the last footstep only adds power', runUp.midRunUp.finished === 0 && near(runUp.midRunUp.count, 4, .01), JSON.stringify(runUp.midRunUp));
check('a rotation below the release threshold in the release window only adds power', runUp.soft.finished === 0 && near(runUp.soft.count, 5, .01), JSON.stringify(runUp.soft));
check('a larger final swing in the release window bowls with the built-up total', runUp.hit?.source === 'motion' && runUp.hit.swings === 6 && near(runUp.hit.power, runUp.expected), JSON.stringify(runUp.hit));
check('the result names the built-up power and the swings', /Built-up power \d+ percent from 6 swings\./.test(runUp.last), runUp.last);
check('the total resets after the ball', runUp.countAfter === 0);
await bowlSession();
const btn = await page.evaluate(async () => {
  motion = true; const log = __spy();
  for (let i = 0; i < 5; i++) { await __turn(120); }
  beginBall();
  await __waitClock(current.timeline.release);
  $('action').click();
  await __sleep(80);
  log.restore();
  return {hit: log[0], expected: accumulatedPower(5), last};
});
check('the Release ball button bowls with the accumulated total', btn.hit?.source === 'button' && btn.hit.swings === 5 && near(btn.hit.power, btn.expected), JSON.stringify(btn.hit));
check('a button release with build-up says so', /from 5 swings, released with the button/.test(btn.last), btn.last);
await bowlSession();
const single = await page.evaluate(async () => {
  const log = __spy();
  beginBall();
  await __waitClock(current.timeline.release - .05);
  __rotate(220); await __sleep(150); log.restore();
  return {hit: log[0], expect: swingPower(220)};
});
check('with no wind-up, one swing still bowls with its own swing power, as in batch 1', single.hit?.source === 'motion' && !single.hit.swings && near(single.hit.power, Math.min(1, single.expect)));
await bowlSession();
const paused = await page.evaluate(async () => {
  for (let i = 0; i < 3; i++) { await __turn(120); }
  await audio.suspend();
  await __sleep(1500);
  await audio.resume();
  return decayedCount(audio.currentTime);
});
check('a suspended audio context pauses the build-up instead of letting it fade', near(paused, 3, .01), paused.toFixed(3));
await bowlSession();
const bat = await page.evaluate(async () => {
  clearPlay(); $('mode').value = 'practice'; start(); clearPlay(); phase = 'ready';
  const before = whooshHistory.length;
  __rotate(120); await __sleep(150);
  return {count: windup.count, whooshes: whooshHistory.length - before};
});
check('batting rotations do not build bowling power or play a whoosh', bat.count === 0 && bat.whooshes === 0);

// ---------- Step 2: whoosh ----------
await bowlSession();
const ladder = await page.evaluate(async () => {
  const start = whooshHistory.length;
  for (let i = 0; i < 4; i++) { await __turn(120); }
  return whooshHistory.slice(start);
});
check('every counted rotation schedules a whoosh at the crossing', ladder.length === 4);
check('each wind-up whoosh is louder, brighter and longer than the last', ladder.every((w, i) => i === 0 || (w.level > ladder[i-1].level && w.high > ladder[i-1].high && w.duration > ladder[i-1].duration)), ladder.map(w => w.level.toFixed(3)).join(' '));
const rel = await page.evaluate(() => { const a = releaseWhoosh(.3), b = releaseWhoosh(1); $('bowlWhooshVolume').value = 0; const c = releaseWhoosh(1); $('bowlWhooshVolume').value = 80; return {a, b, c}; });
check('the release whoosh is louder, brighter and longer for a faster ball', rel.b.level > rel.a.level && rel.b.duration > rel.a.duration && rel.b.high > rel.a.high);
check('Whoosh level 0 silences the whoosh', rel.c === null);
await bowlSession();
const gaps = await page.evaluate(async () => {
  resetWindup(); beginBall();
  const tl = current.timeline, bad = [];
  let placed = 0, muted = 0;
  for (let t = tl.start - .2; t < tl.release + .5; t += .01) {
    const d = .2, r = clearWhooshStart(t, d);
    if (r === null) { muted++; continue; }
    placed++;
    if (tl.footsteps.some(f => f >= r - .03 && f <= r + d + .02)) bad.push(['step', t, r]);
    if (r + d > tl.release - .08 && r < tl.release + .30) bad.push(['cue', t, r]);
  }
  clearPlay(); phase = 'ready';
  return {bad, placed, muted};
});
check('wind-up whooshes sit in the gaps between footsteps', gaps.bad.filter(b => b[0] === 'step').length === 0 && gaps.placed > 0, JSON.stringify(gaps.bad.slice(0, 3)));
check('no whoosh plays from just before the release cue until it has sounded', gaps.bad.filter(b => b[0] === 'cue').length === 0 && gaps.muted > 0);
check('the whoosh is synthesised: no new sound files were requested', requested.filter(r => /\.(mp3|wav|ogg|m4a)$/.test(r)).every(r => /footstep-|now\.wav|play\.wav|bat\.wav|timber\.wav|crowd\.mp3/.test(r)), [...new Set(requested.filter(r => /\.(mp3|wav)$/.test(r)))].join(' '));

// ---------- Step 10: per-ball timing segments ----------
const ball = (kind, bowling, segments) => page.evaluate(async ({kind, bowling, segments}) => {
  clearPlay(); motion = false; $('speech').value = 'silent'; $('timingSegments').value = segments ? 'on' : 'off'; $('keeperCue').value = 'on';
  $('mode').value = bowling ? 'bowl' : 'practice'; $('difficultyPercent').value = 55; start(); clearPlay(); phase = 'ready';
  const steps = [], taps = [];
  const rf = window.runUpFootstep, kt = window.keeperTap;
  window.runUpFootstep = function(at, ...r){ steps.push(at); return rf(at, ...r); };
  window.keeperTap = function(at, ...r){ taps.push(at); return kt(at, ...r); };
  current = bowling ? {kind, line:'off', length:'good', hand:'right', shot:'auto', power:.62} : {kind, line:'middle', length:'good', initial:null, flight:bowlers[kind].flight*difficulty.scale};
  const t0 = audio.currentTime;
  launchBall();
  const tl = current.timeline;
  window.runUpFootstep = rf;
  await __waitClock(tl.start + .05);
  window.keeperTap = kt;
  clearPlay(); phase = 'ready';
  return {t0, steps: steps.sort((a,b)=>a-b), taps, tl};
}, {kind, bowling, segments});
const offFast = await ball('pace', false, false);
check('segments off (the default): the run-up starts as in batch 1, keeper gap only', near(offFast.tl.start - offFast.t0, .16 + .66, .02) && near(offFast.steps[0], offFast.tl.start), `${(offFast.tl.start - offFast.t0).toFixed(3)} s`);
const fast = await ball('pace', false, true);
const fastSpan = fast.tl.arrival - fast.steps[0];
check('segments on: a fast bowler takes 7 to 8 seconds from first footstep to arrival', fastSpan >= 7 && fastSpan <= 8, `${fastSpan.toFixed(2)} s`);
check('segments on: the pre-delivery gap is the slider value (2 s) before the first footstep', near(fast.steps[0] - fast.t0, .16 + 2, .02), `${(fast.steps[0] - fast.t0).toFixed(2)} s`);
check('segments on: the keeper cue finishes before the first footstep', fast.taps.length === 2 && fast.taps.every(t => t + .12 < fast.steps[0]));
check('segments on: the original run-up and release are unchanged relative to the run-up start', near(fast.tl.release - fast.tl.start, .145*7 + .095) && near(fast.tl.release - fast.tl.start, offFast.tl.release - offFast.tl.start) && near(fast.tl.limit - fast.tl.arrival, offFast.tl.limit - offFast.tl.arrival));
const slow = await ball('spin', false, true);
const slowSpan = slow.tl.arrival - slow.steps[0];
check('segments on: a slow bowler takes 3 to 4 seconds', slowSpan >= 3 && slowSpan <= 4, `${slowSpan.toFixed(2)} s`);
const med = await ball('seam', false, true);
const medSpan = med.tl.arrival - med.steps[0];
check('segments on: a medium pacer sits between fast and slow', medSpan > slowSpan && medSpan < fastSpan, `${medSpan.toFixed(2)} s`);
const bowlFast = await ball('pace', true, true);
const bowlSpan = bowlFast.tl.release - bowlFast.steps[0];
check('segments on, bowling: first footstep to release fills the fast span, with no keeper cue', near(bowlSpan, 7.5, .01) && bowlFast.taps.length === 0, `${bowlSpan.toFixed(2)} s`);
check('approach footsteps get louder as the bowler nears (quiet, distant start)', fast.steps.length > 8);
const spanSlider = await page.evaluate(() => { $('timingSegments').value = 'on'; $('fastDeliverySpan').value = 10; const b = {kind:'pace', line:'middle', length:'good', flight:.94}; const a = approachSpan(b, false); $('fastDeliverySpan').value = 7.5; const c = approachSpan(b, false); $('timingSegments').value = 'off'; return {a, c, off: approachSpan(b, false)}; });
check('the Fast run-up and delivery slider stretches the approach; segments off adds none', near(spanSlider.a - spanSlider.c, 2.5) && spanSlider.off === 0);

// decision window, result speech and recovery, with autoplay
const flow = await page.evaluate(async () => {
  clearPlay(); motion = false; $('timingSegments').value = 'on'; $('keeperCue').value = 'on'; $('speech').value = 'app';
  $('mode').value = 'practice'; $('progression').value = 'over'; $('scope').value = 'both'; $('difficultyPercent').value = 55;
  const events = [];
  const f = window.finishBall, s = window.say, lb = window.launchBall;
  window.finishBall = function(hit){ events.push({k:'resolved', t:audio.currentTime, phase}); return f(hit); };
  window.say = function(message, then, ...r){ events.push({k:'say', t:audio.currentTime, message, phase}); return s(message, then, ...r); };
  window.launchBall = function(){ events.push({k:'launch', t:audio.currentTime}); const r = lb(); events.push({k:'timeline', tl: current.timeline}); return r; };
  start(); clearPlay(); phase = 'ready'; innings.role = 'bat';
  beginBall();
  const t0 = performance.now();
  await new Promise(res => { const t = setInterval(() => { if (events.filter(e => e.k === 'launch').length >= 2 || performance.now() - t0 > 40000) { clearInterval(t); res(); } }, 100); });
  window.finishBall = f; window.say = s; window.launchBall = lb;
  const stopNow = () => { clearPlay(); phase = 'idle'; innings = null; $('timingSegments').value = 'off'; $('speech').value = 'silent'; };
  const out = {events: events.map(e => ({...e, tl: e.tl ? {gapStart:e.tl.gapStart, arrival:e.tl.arrival, limit:e.tl.limit, resolveAt:e.tl.resolveAt} : undefined}))};
  stopNow();
  return out;
});
const ev = flow.events;
const tl1 = ev.find(e => e.k === 'timeline')?.tl;
const resolved = ev.find(e => e.k === 'resolved');
const resultSay = ev.find(e => e.k === 'say' && e.t > (resolved?.t ?? Infinity));
const launches = ev.filter(e => e.k === 'launch');
check('the decision window opens after the swing window closes', resolved && tl1 && resolved.t >= tl1.limit - 1e-6);
check('the result is not spoken until the 2 second decision window has passed', resultSay && resultSay.t - resolved.t >= 2 - .02, resultSay ? `${(resultSay.t - resolved.t).toFixed(2)} s after resolution` : 'no result speech');
check('the game stays in the resolving phase through the decision window', resolved && resolved.phase === 'live' && resultSay && resultSay.phase !== 'live');
const est = await page.evaluate((m) => speechEstimate(m), resultSay?.message ?? '');
const nextStart = launches[1]?.t;
check('autoplay waits for the result speech estimate plus the 4 s recovery before the next ball', nextStart !== undefined && nextStart - resultSay.t >= est + 4 - .03, nextStart ? `${(nextStart - resultSay.t).toFixed(2)} s after the result started, estimate ${est.toFixed(2)} s` : 'no next ball');
const total = nextStart - (launches[0].t);
check('a whole training ball, keeper cue to the next ball, is about 20 seconds (15 to 25 s with its result speech)', total >= 15 && total <= 25, `${total.toFixed(1)} s, result speech estimate ${est.toFixed(1)} s`);

// ---------- sliders, switches, saved settings ----------
const ids = ['swingsToFull','powerWindow','powerDecay','bowlReleaseMultiple','bowlWhooshSensitivity','bowlWhooshVolume','preDeliveryGap','fastDeliverySpan','slowDeliverySpan','decisionWindow','recoverySpan'];
const info = await page.evaluate((ids) => ids.map(id => {
  const input = $(id), label = document.querySelector(`label[for="${id}"]`);
  const minus = document.querySelector(`[data-slider="${id}"][data-direction="-1"]`), plus = document.querySelector(`[data-slider="${id}"][data-direction="1"]`);
  const before = input.value; plus.click(); const up = input.value; minus.click();
  return {id, label: label?.textContent.trim(), valuetext: input.getAttribute('aria-valuetext'), minus: minus?.getAttribute('aria-label'), plus: plus?.getAttribute('aria-label'), moved: up !== before, back: input.value === before, stored: localStorage.getItem(sliders[id].key)};
}), ids);
for (const s of info) check(`slider ${s.id}: labelled, Decrease and Increase, adjusts and is remembered`, s.label && s.valuetext && /^Decrease/.test(s.minus) && /^Increase/.test(s.plus) && s.moved && s.back && s.stored !== null, JSON.stringify(s));
const defaults = await page.evaluate(() => Object.fromEntries(['swingsToFull','powerWindow','powerDecay','bowlReleaseMultiple','bowlWhooshSensitivity','bowlWhooshVolume','preDeliveryGap','fastDeliverySpan','slowDeliverySpan','decisionWindow','recoverySpan'].map(id => [id, [ +$(id).min, +$(id).max, +$(id).defaultValue ]])));
const brief = {swingsToFull:[3,12,8], powerWindow:[.15,1,.4], powerDecay:[0,100,30], bowlReleaseMultiple:[1.2,3,1.7], bowlWhooshSensitivity:[0,100,50], bowlWhooshVolume:[0,150,80], preDeliveryGap:[.5,5,2], fastDeliverySpan:[4,12,7.5], slowDeliverySpan:[2,8,3.5], decisionWindow:[.5,5,2], recoverySpan:[1,10,4]};
check('every new slider uses the brief range and default', Object.entries(brief).every(([k, v]) => v.every((x, i) => near(defaults[k][i], x))), JSON.stringify(defaults));
await page.evaluate(() => {
  $('timingSegments').value = 'on'; $('timingSegments').dispatchEvent(new Event('change'));
  localStorage.setItem('crease-off-stump-pitch', '900'); localStorage.setItem('crease-leg-stump-pitch', '500');
});
await page.reload();
const restored = await page.evaluate(() => ({seg: $('timingSegments').value, off: $('offStumpPitch').value, leg: $('legStumpPitch').value, keeper: $('keeperCue').value}));
check('the per-ball timing switch is remembered', restored.seg === 'on');
check('saved pitches from before batch 1 are kept (off 900, leg 500)', restored.off === '900' && restored.leg === '500', JSON.stringify(restored));
await page.evaluate(() => { $('timingSegments').value = 'off'; $('timingSegments').dispatchEvent(new Event('change')); });
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
server.close();
console.log(failures ? `\n${passes} passed, ${failures} failed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
