// Checks that one delivery runs on one audio timeline: footsteps, release, bounce, arrival, swing window and resolution.
// Run: node tests/run-up-timing.spec.mjs   (needs Playwright; set PW to its index.mjs if elsewhere)
// Not a substitute for a real iPhone with VoiceOver: headless Chromium has no iOS audio session, screen lock or speech.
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
const url = `http://localhost:${server.address().port}/index.html`;

let failures = 0;
const check = (name, ok, detail='') => { console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  '+detail:''}`); if(!ok) failures++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
const init = () => {
  window.__spoken = [];
  window.__ticks = [];
  const O = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function(when, ...r){ window.__ticks.push({when}); return O.call(this, when, ...r); };
  if (window.speechSynthesis) window.speechSynthesis.speak = u => { window.__spoken.push(u.text); };
};
async function freshPage() {
  const ctx = await browser.newContext();
  await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(url);
  return page;
}
// Start a silent practice session at a chosen difficulty and leave it ready for a ball.
const session = (page, percent=100) => page.evaluate(async percent => {
  $('mode').value = 'practice'; $('speech').value = 'silent'; $('difficultyPercent').value = percent; $('pace').value = '750';
  await unlock(); start(); clearPlay(); phase = 'ready';
  return audio.state;
}, percent);
// Launch one fixed ball and report the audio-clock times at which it was resolved.
const runBall = (page, kind, factor, extra={}) => page.evaluate(async ({kind, factor, extra}) => new Promise(resolve => {
  const ball = {kind, line:'middle', length:'good', initial:null, flight:bowlers[kind].flight*difficulty.scale*factor, ...extra};
  const original = window.finishBall;
  const wall0 = performance.now();
  window.finishBall = function(hit){
    window.finishBall = original;
    const out = {clock:audio.currentTime, wall:performance.now()-wall0, phaseBefore:phase, hit};
    const r = original(hit);
    resolve({...out, timeline:current.timeline, limit:current.limit, balls:innings.balls, last});
    return r;
  };
  current = ball; phase = 'ready'; launchBall();
}), {kind, factor, extra});

const page = await freshPage();

// 1. The timeline itself, for every bowler, difficulty, flight spread, latency setting and output latency.
const timelines = await page.evaluate(async () => {
  await unlock(); mode = 'practice';
  const rows = [];
  for (const kind of ['spin','seam','pace']) for (const percent of [10,55,100]) for (const factor of [.94,1.06]) for (const latency of [0,.24]) for (const outputLag of [0,.2]) for (const bowling of [false,true]) {
    $('difficultyPercent').value = percent; difficulty = readDifficulty();
    const ball = {kind, line:'middle', length:'good', flight:bowlers[kind].flight*difficulty.scale*factor};
    const start = 5;
    const t = deliveryTimeline(ball, start, bowling, {latency, outputLag});
    rows.push({kind, percent, factor, latency, outputLag, bowling, window:difficulty.window, t});
  }
  return rows;
});
const bad = (fn) => timelines.filter(r => !fn(r)).length;
check(`timeline: ${timelines.length} combinations built`, timelines.length === 3*3*2*2*2*2);
check('timeline: release comes before the bounce and the bounce before arrival (batting)', bad(r => r.bowling || (r.t.release <= r.t.bounce && r.t.bounce < r.t.arrival)) === 0);
check('timeline: the swing window opens at release and not before the run-up has begun', bad(r => r.bowling ? r.t.opens === r.t.start : r.t.opens === r.t.release && r.t.opens > r.t.start) === 0);
check('timeline: window closes at least 0.30 s after the arrival cue, plus output latency, for every setting', bad(r => r.t.limit >= r.t.arrival + r.outputLag + .30 - 1e-9) === 0);
check('timeline: window never closes earlier than the difficulty window after the corrected arrival', bad(r => r.t.limit >= r.t.corrected + r.window + (r.bowling?.10:0) - 1e-9) === 0);
check('timeline: resolution is never before the window closes', bad(r => r.t.resolveAt >= r.t.limit) === 0);
const hard = timelines.filter(r => r.percent === 100 && !r.bowling && r.latency === 0 && r.outputLag === 0);
check('timeline: at 100 percent difficulty the old 0.16 s window is extended to the 0.30 s minimum', hard.every(r => near(r.t.limit - r.t.arrival, .30)));
function near(a,b,e=1e-6){return Math.abs(a-b)<=e;}
const same = await page.evaluate(() => { audio.suspend; const ball={kind:'pace',line:'middle',length:'good'}; const a=flightTimes(ball,3,false); const t=deliveryTimeline(ball,3,false); return a.release===t.release && a.arrival===t.arrival && a.bounce===t.bounce; });
check('timeline: the scheduler and the swing window share the same release, bounce and arrival', same);

// 2. A real delivery with no swing resolves only when the audio clock has passed the window.
check('audio context is running for the timing run', (await session(page, 100)) === 'running');
for (const [kind, factor] of [['pace',.94],['pace',1.06],['seam',1],['spin',.94],['spin',1.06]]) {
  const r = await runBall(page, kind, factor);
  const arrivalHeardBy = r.timeline.arrival + .30;
  check(`${kind} x${factor}: resolved on the audio clock at or after the window closed`, r.clock >= r.timeline.resolveAt - 1e-6, `clock ${r.clock.toFixed(3)} resolveAt ${r.timeline.resolveAt.toFixed(3)}`);
  check(`${kind} x${factor}: not resolved before the arrival cue plus 0.30 s`, r.clock >= arrivalHeardBy - 1e-6, `${(r.clock - r.timeline.arrival).toFixed(3)} s after arrival`);
  check(`${kind} x${factor}: still live until then and reported as no swing`, r.phaseBefore === 'live' && r.hit === null && /No swing/.test(r.last), r.last);
  check(`${kind} x${factor}: resolved by the clock within 80 ms of the window end`, r.clock - r.timeline.resolveAt < .08, `${((r.clock - r.timeline.resolveAt)*1000).toFixed(0)} ms late`);
  await page.evaluate(() => {clearPlay(); phase='ready';});
}
// the last arrival tick was scheduled on the same timeline as the swing window
const ticks = await page.evaluate(() => ({ticks: window.__ticks.map(t => t.when), arrival: current.timeline.arrival}));
check('the second swing tick is scheduled exactly at the timeline arrival', ticks.ticks.some(w => near(w, ticks.arrival, 1e-4)), `arrival ${ticks.arrival.toFixed(3)}`);

// 3. A swing inside the window is still scored, and a late swing inside the new minimum is reported as late, not as no swing.
const lateSwing = await page.evaluate(async () => new Promise(resolve => {
  const ball = {kind:'pace', line:'middle', length:'good', initial:null, flight:bowlers.pace.flight*difficulty.scale};
  current = ball; phase = 'ready'; launchBall();
  const lateBy = .22;
  const poll = () => {
    if (audio.currentTime >= current.timeline.arrival + lateBy) { swing(70); resolve({last, phase}); return; }
    requestAnimationFrame(poll);
  };
  poll();
}));
check('a swing 0.22 s late is accepted inside the 0.30 s minimum and reported as a late swing', /Swing \d+ milliseconds late/.test(lateSwing.last), lateSwing.last);
await page.evaluate(() => {clearPlay(); phase='ready';});

// 4. No wall-clock timeouts are involved: with setTimeout switched off the ball still resolves from the audio clock.
const noTimers = await page.evaluate(async () => {
  const realSetTimeout = window.setTimeout;
  window.setTimeout = () => 0;
  try {
    const before = innings.balls;
    const ball = {kind:'pace', line:'middle', length:'good', initial:null, flight:bowlers.pace.flight*difficulty.scale};
    current = ball; phase = 'ready'; launchBall();
    const lim = current.timeline.resolveAt;
    await new Promise(res => { const poll = () => (audio.currentTime > lim + .8 ? res() : requestAnimationFrame(poll)); poll(); });
    return {balls: innings.balls - before, phase};
  } finally { window.setTimeout = realSetTimeout; }
});
check('with setTimeout disabled the ball still resolves and play moves on', noTimers.balls === 1 && noTimers.phase !== 'live' && noTimers.phase !== 'resolving', JSON.stringify(noTimers));
await page.evaluate(() => {clearPlay(); phase='ready';});

// 5. A suspended context (screen lock, interruption) during a ball cancels it without counting it, and nothing resolves late.
await session(page, 100);
const susp = await page.evaluate(async () => {
  const ball = {kind:'seam', line:'middle', length:'good', initial:null, flight:bowlers.seam.flight*difficulty.scale};
  const balls = innings.balls;
  current = ball; phase = 'ready'; launchBall();
  const lim = current.timeline.resolveAt;
  await new Promise(res => setTimeout(res, 250));
  await audio.suspend();
  await new Promise(res => setTimeout(res, 300));
  const afterSuspend = {phase, balls: innings.balls - balls, status: $('status').textContent};
  await audio.resume();
  const clockAfterResume = audio.currentTime;
  await new Promise(res => setTimeout(res, 600));
  return {afterSuspend, afterResume:{phase, balls: innings.balls - balls, resolvedEarly: clockAfterResume < lim}};
});
check('suspending audio mid-ball cancels the ball and says audio paused', susp.afterSuspend.phase === 'ready' && /Audio paused/.test(susp.afterSuspend.status), JSON.stringify(susp.afterSuspend));
check('a cancelled ball is not counted, and does not resolve after audio resumes', susp.afterSuspend.balls === 0 && susp.afterResume.balls === 0 && susp.afterResume.phase === 'ready');

// 6. A context suspended while a result is being announced waits, then carries on after resume; the main button asks for a resume.
await session(page, 100);
const resolving = await page.evaluate(async () => {
  const original = window.finishBall;
  window.finishBall = function(hit){ window.finishBall = original; const r = original(hit); audio.suspend(); return r; };
  const ball = {kind:'pace', line:'middle', length:'good', initial:null, flight:bowlers.pace.flight*difficulty.scale};
  current = ball; phase = 'ready'; launchBall();
  await new Promise(res => { const t = setInterval(() => { if (phase === 'resolving' && audio.state !== 'running') { clearInterval(t); res(); } }, 20); });
  await new Promise(res => setTimeout(res, 900));
  const held = phase;
  $('action').click();
  await new Promise(res => setTimeout(res, 800));
  return {held, after:phase, state:audio.state};
});
check('while suspended after a result the game holds, rather than racing on', resolving.held === 'resolving', resolving.held);
check('tapping the main button during a suspended result resumes audio and play continues', resolving.state === 'running' && resolving.after !== 'resolving', JSON.stringify(resolving));

// 7. Speech 'end' is never used to advance. An early 'end' does not shorten the wait; a missing 'end' does not stall it.
await page.evaluate(() => {clearPlay(); phase = 'ready';});
for (const mode of ['early end', 'no end']) {
  const speech = await page.evaluate(async mode => {
    $('speech').value = 'app';
    window.speechSynthesis.speak = u => { if (mode === 'early end') u.onend && u.onend(); };
    const message = 'Beaten. The keeper takes it. No run.';
    const t0 = audio.currentTime;
    let firedAt = null;
    say(message, () => { firedAt = audio.currentTime; });
    await new Promise(res => setTimeout(res, 1500));
    const early = firedAt;
    await new Promise(res => { const poll = () => (firedAt !== null || audio.currentTime > t0 + 8 ? res() : setTimeout(poll, 25)); poll(); });
    $('speech').value = 'silent';
    return {early, took: firedAt === null ? null : firedAt - t0, estimate: speechEstimate(message)};
  }, mode);
  check(`speech ${mode}: the next step is not released by the speech event`, speech.early === null, `estimate ${speech.estimate.toFixed(2)} s`);
  check(`speech ${mode}: the next step is released by the audio clock after the estimate`, speech.took !== null && speech.took >= speech.estimate - .02 && speech.took < speech.estimate + .2, `took ${speech.took?.toFixed(2)} s`);
}

// 8. Practice carries on by itself over several balls, each resolved on the audio clock.
const auto = await freshPage();
const autoRun = await auto.evaluate(async () => {
  $('mode').value = 'practice'; $('speech').value = 'silent'; $('difficultyPercent').value = 100; $('pace').value = '750'; $('overs').value = '1';
  const seen = [];
  const original = window.finishBall;
  window.finishBall = function(hit){
    seen.push({clock:audio.currentTime, arrival:current.timeline.arrival, limit:current.timeline.resolveAt, hit});
    return original(hit);
  };
  $('action').click();
  await new Promise(res => setTimeout(res, 300));
  $('action').click();
  const t0 = performance.now();
  await new Promise(res => { const t = setInterval(() => { if (seen.length >= 3 || performance.now() - t0 > 30000) { clearInterval(t); res(); } }, 100); });
  return {seen, balls: innings.balls};
});
check('autoplay delivered three balls in a row without a tap', autoRun.seen.length >= 3, `${autoRun.seen.length} balls, innings.balls ${autoRun.balls}`);
check('every autoplay ball resolved at least 0.30 s after its arrival cue', autoRun.seen.every(s => s.clock - s.arrival >= .30 - 1e-6));
check('every autoplay ball resolved no earlier than its window end', autoRun.seen.every(s => s.clock >= s.limit - 1e-6));

check('no page errors', [page, auto].every(p => p.errors.length === 0), [...page.errors, ...auto.errors].join(' | '));
await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
