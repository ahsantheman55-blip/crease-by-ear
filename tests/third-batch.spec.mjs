// Checks for the Crease by Ear 2.1 third batch: the option to lock power at the first footstep (brief step 3)
// and the Delivery slow-motion slider (brief section U).
// Run: node tests/third-batch.spec.mjs   (needs Playwright; set PW to its index.mjs if elsewhere)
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
  $('difficultyPercent').value = 55; $('progression').value = 'manual'; $('timingSegments').value = 'off'; $('powerLock').value = 'off'; $('deliverySlowmo').value = 1;
  $('swingsToFull').value = 8; $('powerWindow').value = .4; $('powerDecay').value = 30; $('bowlReleaseMultiple').value = 1.7; $('bowlWhooshSensitivity').value = 50; $('bowlWhooshVolume').value = 80;
  start(); clearPlay(); phase = 'ready'; resetWindup();
});
const batSession = () => page.evaluate(() => {
  clearPlay(); $('mode').value = 'practice'; $('speech').value = 'silent'; $('difficultyPercent').value = 55; $('progression').value = 'manual';
  $('timingSegments').value = 'off'; $('keeperCue').value = 'off'; $('deliverySlowmo').value = 1; $('latency').value = 0;
  start(); clearPlay(); phase = 'ready';
});

// ======================= Power lock at the first footstep =======================
const lockUi = await page.evaluate(() => {
  const el = $('powerLock');
  return {label: el.closest('label')?.textContent.trim(), options: [...el.options].map(o => o.value), value: el.value};
});
check('power lock: a labelled switch, off by default, with On and Off options', /Lock power at the first footstep/.test(lockUi.label) && lockUi.value === 'off' && lockUi.options.join() === 'off,on', JSON.stringify(lockUi));

// Same wind-up and final swing with the switch off then on: three wind-up rotations, one more mid run-up, then the release swing.
const lockRun = (lockOn, {segments=false, pre=0} = {}) => page.evaluate(async ({lockOn, segments, pre}) => {
  $('powerLock').value = lockOn ? 'on' : 'off';
  $('timingSegments').value = segments ? 'on' : 'off'; $('preDeliveryGap').value = 1.5;
  const log = __spy();
  for (let i = 0; i < 3; i++) { await __turn(120); }
  beginBall();
  const tl = current.timeline, first = tl.footsteps[0];
  const out = {first, start: tl.start};
  if (pre) {   // a rotation while the pre-delivery gap is still running, before the first footstep
    await __waitClock(first - .6);
    __rotate(120); await __sleep(150);
    out.afterPre = windup.count;
  }
  await __waitClock(first + .08);
  out.lockedFlag = windup.locked; out.lockStatus = $('powerStatus').textContent; out.atLock = windup.count;
  __rotate(120); await __sleep(150);              // a wind-up rotation after the first footstep
  out.afterLateRotation = windup.count;
  await __waitClock(tl.release - .05);
  __rotate(50); await __sleep(150);              // another, in the release window, below the release threshold
  out.afterSoft = windup.count; out.finishedEarly = log.length;
  const before = whooshHistory.length;
  __rotate(220); await __sleep(150);             // the larger final swing
  log.restore();
  out.hit = log[0]; out.last = last; out.expectedAt = n => accumulatedPower(n);
  out.p3 = accumulatedPower(3); out.p4 = accumulatedPower(4); out.p5 = accumulatedPower(5); out.p6 = accumulatedPower(6);
  out.after = {count: windup.count, locked: windup.locked, lockAt: windup.lockAt};
  return out;
}, {lockOn, segments, pre});

await bowlSession();
const off = await lockRun(false);
check('lock off: rotations after the first footstep still add power (as in batch 2)', near(off.afterLateRotation, 4, .01) && near(off.afterSoft, 5, .01) && off.lockedFlag === false, JSON.stringify({a: off.afterLateRotation, b: off.afterSoft}));
check('lock off: the final swing adds itself, bowling with 6 swings', off.hit?.swings === 6 && near(off.hit.power, off.p6), JSON.stringify(off.hit));
await bowlSession();
const on = await lockRun(true);
check('lock on: the total is frozen when the first footstep sounds', on.lockedFlag === true && near(on.atLock, 3, .01), JSON.stringify({f: on.lockedFlag, c: on.atLock}));
check('lock on: the status line says power is locked, with the swings and percent', /Power locked at the first footstep: 3 of 8 swings, \d+ percent\./.test(on.lockStatus), on.lockStatus);
check('lock on: a rotation after the first footstep adds nothing', near(on.afterLateRotation, 3, .01) && near(on.afterSoft, 3, .01) && on.finishedEarly === 0, JSON.stringify({a: on.afterLateRotation, b: on.afterSoft}));
check('lock on: the final swing bowls with exactly the locked total, not one more', on.hit?.source === 'motion' && on.hit.swings === 3 && near(on.hit.power, on.p3) && on.hit.power < off.hit.power, JSON.stringify(on.hit));
check('lock on: the result line names the locked power', /Built-up power \d+ percent from 3 swings\./.test(on.last), on.last);
check('lock on: everything resets after the ball', on.after.count === 0 && on.after.locked === false && on.after.lockAt === null, JSON.stringify(on.after));

await bowlSession();
const seg = await lockRun(true, {segments: true, pre: true});
check('lock on with per-ball timing: the lock is at the first distant approach footstep, after the keeper gap', seg.first < seg.start - 1, `first approach footstep ${(seg.start - seg.first).toFixed(2)} s before the run-up`);
check('lock on with per-ball timing: a rotation before the first footstep still counts, and later ones do not', near(seg.afterPre, 4, .01) && seg.lockedFlag && near(seg.afterLateRotation, 4, .01) && seg.hit?.swings === 4, JSON.stringify({pre: seg.afterPre, late: seg.afterLateRotation, hit: seg.hit}));

await bowlSession();
const noWind = await page.evaluate(async () => {
  $('powerLock').value = 'on';
  const log = __spy();
  beginBall();
  await __waitClock(current.timeline.footsteps[0] + .05);
  const status = $('powerStatus').textContent;
  await __waitClock(current.timeline.release - .05);
  __rotate(220); await __sleep(150); log.restore();
  return {hit: log[0], expect: swingPower(220), status};
});
check('lock on with no wind-up: the release swing sets its own power, as in batch 1', noWind.hit?.source === 'motion' && !noWind.hit.swings && near(noWind.hit.power, Math.min(1, noWind.expect)), JSON.stringify(noWind.hit));
check('lock on with no wind-up: the status line says so', /with no wind-up/.test(noWind.status), noWind.status);

await bowlSession();
const lockButton = await page.evaluate(async () => {
  $('powerLock').value = 'on';
  const log = __spy();
  for (let i = 0; i < 5; i++) { await __turn(120); }
  beginBall();
  await __waitClock(current.timeline.footsteps[0] + .05);
  __rotate(120); await __sleep(150);
  await __waitClock(current.timeline.release);
  $('action').click(); await __sleep(80); log.restore();
  return {hit: log[0], expected: accumulatedPower(5)};
});
check('lock on: the Release ball button uses the locked total', lockButton.hit?.source === 'button' && lockButton.hit.swings === 5 && near(lockButton.hit.power, lockButton.expected), JSON.stringify(lockButton.hit));

await bowlSession();
const lockWhoosh = await page.evaluate(async () => {
  $('powerLock').value = 'on';
  for (let i = 0; i < 3; i++) { await __turn(120); }
  beginBall();
  await __waitClock(current.timeline.footsteps[0] + .05);
  const n = whooshHistory.length;
  __rotate(120); await __sleep(150);
  const w = whooshHistory.slice(n);
  clearPlay(); phase = 'ready';
  return {count: w.length, level: w[0]?.level, expected: .35 + .65 * accumulatedPower(3)};
});
check('lock on: a rotation after the lock plays its whoosh at the locked power, not a higher one', lockWhoosh.count === 0 || near(lockWhoosh.level, .8 * lockWhoosh.expected, 1e-6), JSON.stringify(lockWhoosh));
await bowlSession();
const lockSaved = await page.evaluate(() => { $('powerLock').value = 'on'; $('powerLock').dispatchEvent(new Event('change')); return localStorage.getItem('crease-power-lock'); });
check('the lock switch is remembered on this device', lockSaved === 'on', lockSaved);
await page.evaluate(() => { $('powerLock').value = 'off'; $('powerLock').dispatchEvent(new Event('change')); });

// ======================= Delivery slow-motion =======================
const slowUi = await page.evaluate(() => {
  const input = $('deliverySlowmo'), label = document.querySelector('label[for="deliverySlowmo"]');
  const minus = document.querySelector('[data-slider="deliverySlowmo"][data-direction="-1"]'), plus = document.querySelector('[data-slider="deliverySlowmo"][data-direction="1"]');
  const start = {min: input.min, max: input.max, step: input.step, value: input.value, text: input.getAttribute('aria-valuetext')};
  plus.click(); plus.click(); plus.click(); plus.click(); plus.click();
  const moved = {value: input.value, text: input.getAttribute('aria-valuetext'), shown: $('deliverySlowmoValue').textContent, saved: localStorage.getItem('crease-delivery-slowmo')};
  input.value = 1; input.dispatchEvent(new Event('input'));
  return {start, moved, label: label?.textContent.trim(), minus: minus?.getAttribute('aria-label'), plus: plus?.getAttribute('aria-label'), type: input.type,
    inDetails: Boolean(input.closest('details')?.querySelector('summary')?.textContent.includes('slow-motion'))};
});
check('slow-motion: a labelled range slider, 1 to 6 in steps of 0.1, default 1 (normal speed)', slowUi.type === 'range' && slowUi.start.min === '1' && slowUi.start.max === '6' && slowUi.start.step === '0.1' && slowUi.start.value === '1' && /Delivery slow-motion/.test(slowUi.label), JSON.stringify(slowUi.start));
check('slow-motion: at the default it announces normal speed', slowUi.start.text === '1 times, normal speed', slowUi.start.text);
check('slow-motion: Increase moves it by 0.1 and the value is announced, shown and remembered', slowUi.moved.value === '1.5' && slowUi.moved.text === '1.5 times slower' && slowUi.moved.shown === '1.5 times' && slowUi.moved.saved === '1.5', JSON.stringify(slowUi.moved));
check('slow-motion: has Decrease and Increase buttons with spoken labels', /^Decrease/.test(slowUi.minus) && /^Increase/.test(slowUi.plus), `${slowUi.minus} / ${slowUi.plus}`);
check('slow-motion: sits under its own Delivery slow-motion heading', slowUi.inDetails);

// Timeline scaling, for every bowler, batting.
const scaled = await page.evaluate(() => {
  const out = {};
  for (const kind of ['spin', 'seam', 'pace']) for (const S of [1, 2, 3.5]) {
    $('deliverySlowmo').value = S;
    const b = bowlers[kind], ball = {kind, line: 'middle', length: 'good', flight: b.flight * difficulty.scale};
    const tl = deliveryTimeline(ball, 10, false, {latency: 0, outputLag: 0});
    const ft = flightTimes(ball, 10, false), sched = footstepSchedule(kind);
    out[kind + S] = {release: tl.release - 10, arrival: tl.arrival - tl.release, bounce: ft.bounce - ft.release, limit: tl.limit - tl.arrival, resolve: tl.resolveAt - tl.arrival,
      gap: sched[1].offset - sched[0].offset, last: sched.at(-1).offset, lastStep: tl.lastStep - 10, base: b, flight: ball.flight, window: difficulty.window};
  }
  $('deliverySlowmo').value = 1;
  return out;
});
let exact = true, detail = '';
for (const kind of ['spin', 'seam', 'pace']) {
  const base = scaled[kind + 1];
  for (const S of [2, 3.5]) {
    const s = scaled[kind + S];
    const ok = near(s.release, base.release * S, 1e-6) && near(s.arrival, base.arrival * S, 1e-6) && near(s.bounce, base.bounce * S, 1e-6) && near(s.gap, .25 * S, 1e-6) && near(s.last, base.last * S, 1e-6) && near(s.lastStep, base.lastStep * S, 1e-6);
    if (!ok) { exact = false; detail += ` ${kind}${S}`; }
  }
}
check('slow-motion: footstep spacing (including the 0.25 s swing gap), release, flight and bounce all scale by the factor', exact, detail);
check('slow-motion at 1 is exactly the old timing', ['spin', 'seam', 'pace'].every(k => near(scaled[k + 1].release, bowlersRunUp(k), 1e-9)) , '');
function bowlersRunUp(k) { return ({spin: 3 * .25, seam: 5 * .196, pace: 7 * .145})[k] + .095; }
check('slow-motion: the swing window stays open for the factor times as long after the arrival cue (at least 0.30 s times the factor)', ['spin', 'seam', 'pace'].every(k => scaled[k + 3.5].limit >= .30 * 3.5 - 1e-9 && near(scaled[k + 3.5].limit, scaled[k + 1].limit * 3.5, 1e-6)), JSON.stringify(['spin', 'seam', 'pace'].map(k => [scaled[k + 1].limit, scaled[k + 3.5].limit])));

// What is actually scheduled for a played batting ball: footsteps, swing ticks, line tones.
await batSession();
const played = (S, kind) => page.evaluate(async ({S, kind}) => {
  $('deliverySlowmo').value = S;
  const steps = [], ticks = [], tones = [];
  const rf = window.runUpFootstep, sd = window.sound, ls = window.lineSound;
  window.runUpFootstep = function(at, ...r){ steps.push(at); return rf(at, ...r); };
  window.sound = function(hz, at, ...r){ if (hz === 2100 || hz === 2650) ticks.push({hz, at}); return sd(hz, at, ...r); };
  window.lineSound = function(line, at, ...r){ tones.push(at); return ls(line, at, ...r); };
  clearPlay(); phase = 'ready';
  current = {kind, line: 'middle', length: 'good', initial: null, flight: bowlers[kind].flight * difficulty.scale};
  launchBall();
  const tl = current.timeline, ball = current;
  window.runUpFootstep = rf; window.sound = sd; window.lineSound = ls;
  const slow = ball.slowmo;
  clearPlay(); phase = 'ready';
  return {steps: steps.map(t => t - tl.start), ticks: ticks.map(t => ({hz: t.hz, at: t.at - tl.release})), tones: tones.map(t => t - tl.release), flight: tl.arrival - tl.release, slow, frozen: ball.slowmo,
    release: tl.release - tl.start};
}, {S, kind});
const p1 = await played(1, 'seam'), p3 = await played(3, 'seam');
check('slow-motion: the played footsteps are the normal ones stretched by 3', p1.steps.length === 4 && p3.steps.length === 4 && p1.steps.every((t, i) => near(p3.steps[i], t * 3, 1e-6)), JSON.stringify([p1.steps, p3.steps]));
check('slow-motion: the two swing ticks stay 0.14 s times the factor apart and the second lands on arrival', near(p3.ticks.find(t => t.hz === 2650).at, p3.flight, 1e-6) && near(p3.flight - p3.ticks.find(t => t.hz === 2100).at, .14 * 3, 1e-6), JSON.stringify(p3.ticks));
check('slow-motion: the ball-flight line tones are stretched over the longer flight and still finish before arrival', p3.flight > p1.flight * 2.99 && p3.tones.length === p1.tones.length && p1.tones.every((t, i) => near(p3.tones[i], t * 3, 1e-6)) && Math.max(...p3.tones) < p3.flight, JSON.stringify([p1.tones, p3.tones]));
check('slow-motion: the ball carries the factor it was launched with', p3.frozen === 3, String(p3.frozen));

// Moving the slider mid-ball does not disturb that ball.
const midBall = await page.evaluate(async () => {
  $('deliverySlowmo').value = 2;
  clearPlay(); phase = 'ready';
  current = {kind: 'pace', line: 'middle', length: 'good', initial: null, flight: bowlers.pace.flight * difficulty.scale};
  launchBall();
  const tl = current.timeline, ball = current, arrival = tl.arrival;
  $('deliverySlowmo').value = 5; $('deliverySlowmo').dispatchEvent(new Event('input'));
  const again = deliveryTimeline(ball, tl.start, false, {latency: 0, outputLag: 0});
  const same = Math.abs(again.arrival - arrival) < 1e-9;
  clearPlay(); phase = 'ready'; $('deliverySlowmo').value = 1; $('deliverySlowmo').dispatchEvent(new Event('input'));
  return {same, slow: ball.slowmo};
});
check('slow-motion: changing the slider during a ball does not move that ball', midBall.same && midBall.slow === 2, JSON.stringify(midBall));

// A slowed ball plays out for real: a swing at the arrival cue scores as on time, and no swing resolves after the longer window.
await batSession();
const live = await page.evaluate(async () => {
  $('deliverySlowmo').value = 2;
  const log = __spy();
  current = {kind: 'pace', line: 'middle', length: 'good', initial: null, flight: bowlers.pace.flight * difficulty.scale};
  launchBall();
  const tl = current.timeline, t0 = audio.currentTime;
  await __waitClock(tl.corrected);
  swing(.62, audio.currentTime);
  await __sleep(120);
  log.restore();
  const hit = log[0];
  const totalToArrival = tl.arrival - tl.start;
  $('deliverySlowmo').value = 1;
  return {error: hit?.error, hasHit: Boolean(hit), totalToArrival, normal: bowlers.pace.runUp + .095 + bowlers.pace.flight * difficulty.scale};
});
check('slow-motion: a swing at the slowed arrival cue is scored on time', live.hasHit && Math.abs(live.error) < .06, JSON.stringify(live));
check('slow-motion: the slowed ball takes twice as long from the first footstep to arrival', near(live.totalToArrival, live.normal * 2, 1e-6), `${live.totalToArrival.toFixed(2)} s against ${live.normal.toFixed(2)} s`);
await batSession();
const missed = await page.evaluate(async () => {
  $('deliverySlowmo').value = 2;
  const log = __spy();
  current = {kind: 'pace', line: 'middle', length: 'good', initial: null, flight: bowlers.pace.flight * difficulty.scale};
  launchBall();
  const tl = current.timeline;
  await __waitClock(tl.arrival + .30 * 2 - .05);
  const open = phase === 'live';
  await __waitClock(tl.resolveAt + .15);
  await __sleep(150);
  log.restore();
  $('deliverySlowmo').value = 1;
  return {open, resolved: log.length === 1 && log[0] === null, phase};
});
check('slow-motion: with no swing the ball stays open past the longer minimum reaction time, then resolves from the audio clock', missed.open && missed.resolved, JSON.stringify(missed));

// Bowling, and per-ball timing segments.
await bowlSession();
const bowled = await page.evaluate(async () => {
  const out = {};
  for (const S of [1, 2.5]) {
    $('deliverySlowmo').value = S; clearPlay(); phase = 'ready';
    beginBall();
    const tl = current.timeline;
    out[S] = {release: tl.release - tl.start, lastStep: tl.lastStep - tl.start, limit: tl.limit - tl.release};
    clearPlay(); phase = 'ready';
  }
  $('deliverySlowmo').value = 1;
  return out;
});
check('slow-motion: when bowling, the run-up, release cue and release window scale together', near(bowled[2.5].release, bowled[1].release * 2.5, 1e-6) && near(bowled[2.5].lastStep, bowled[1].lastStep * 2.5, 1e-6) && near(bowled[2.5].limit, bowled[1].limit * 2.5, 1e-6), JSON.stringify(bowled));
const spanCheck = await page.evaluate(() => {
  $('timingSegments').value = 'on'; $('fastDeliverySpan').value = 7.5;
  const ball = {kind: 'pace', line: 'middle', length: 'good', flight: bowlers.pace.flight * difficulty.scale};
  const out = {};
  for (const S of [1, 2, 6]) { $('deliverySlowmo').value = S; out[S] = approachSpan(ball, false); }
  $('deliverySlowmo').value = 1; $('timingSegments').value = 'off';
  return out;
});
check('slow-motion with per-ball timing: the extra approach shrinks as the run-up and flight grow, and never goes below zero', spanCheck[1] > spanCheck[2] && spanCheck[2] >= 0 && spanCheck[6] === 0, JSON.stringify(spanCheck));
await page.evaluate(() => { $('deliverySlowmo').value = 2.5; $('deliverySlowmo').dispatchEvent(new Event('input')); });
await page.reload();
const slowSaved = await page.evaluate(() => ({v: $('deliverySlowmo').value, t: $('deliverySlowmo').getAttribute('aria-valuetext')}));
check('slow-motion: the setting is remembered after a reload', slowSaved.v === '2.5' && slowSaved.t === '2.5 times slower', JSON.stringify(slowSaved));
await page.evaluate(() => { $('deliverySlowmo').value = 1; $('deliverySlowmo').dispatchEvent(new Event('input')); localStorage.removeItem('crease-power-lock'); });
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
server.close();
console.log(failures ? `\n${passes} passed, ${failures} failed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
