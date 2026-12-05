// Checks for the Crease by Ear 2.1 first feature batch (brief group A): motion bowling power (step 1),
// edge sound (step 5), wicketkeeper positioning cue (step 9) and talking stumps with new tone ranges (step 13).
// Run: node tests/first-batch.spec.mjs   (needs Playwright; set PW to its index.mjs if elsewhere)
// Headless Chromium only: no iPhone, no VoiceOver, no real motion sensor (motion events are test doubles).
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

let failures = 0, passes = 0;
const check = (name, ok, detail='') => { console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  '+detail:''}`); if(ok) passes++; else failures++; };
const near = (a,b,e=1e-6) => Math.abs(a-b) <= e;

const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
const ctx = await browser.newContext();
await ctx.addInitScript(() => {
  window.__spoken = [];
  if (window.speechSynthesis) window.speechSynthesis.speak = u => { window.__spoken.push({text:u.text, at: window.audio ? null : null, volume:u.volume}); };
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
  // prime the voice list wait so later speech is not delayed by it
  speakGameSpeech('ready'); await new Promise(r => setTimeout(r, 700));
  window.__waitClock = (t) => new Promise(res => { const poll = () => (audio.currentTime >= t ? res() : requestAnimationFrame(poll)); poll(); });
  window.__fire = (force) => handleMotion({rotationRate:{alpha:force,beta:0,gamma:0},acceleration:{x:0,y:0,z:0},accelerationIncludingGravity:{x:0,y:0,z:9.8}});
});

// ---------- Step 1: arm-swing power in bowling ----------
const session = (m) => page.evaluate((m) => {
  clearPlay(); $('mode').value = m; $('speech').value = 'silent'; $('difficultyPercent').value = 55; $('progression').value = 'manual';
  start(); clearPlay(); phase = 'ready';
}, m);
// Bowl one ball; optionally swing by motion once the window is open. Resolves with what finishBall received.
const bowlOne = (opts) => page.evaluate(async ({force, waitMs}) => {
  let got = null, threatPower = null;
  const f = window.finishBall, t = window.bowlingThreat;
  window.finishBall = function(hit){ got = {hit, phase}; return f(hit); };
  window.bowlingThreat = function(ball, error, power, varied){ threatPower = power; return t(ball, error, power, varied); };
  try {
    beginBall();
    const ball = current;
    await __waitClock(Math.max(current.opens, current.timeline.release - .05));
    if (force) { lastSwing = -1e9; __fire(5); __fire(force); }
    await new Promise(r => setTimeout(r, waitMs));
    return {got, threatPower, live: phase === 'live' && current === ball, last};
  } finally { window.finishBall = f; window.bowlingThreat = t; }
}, opts);

await page.evaluate(() => { motion = true; $('motionBowling').value = 'on'; $('motionBowlingMatch').value = 'off'; });
await session('bowl');
let r = await bowlOne({force:220, waitMs:250});
check('bowling practice: an arm swing past the threshold releases the ball', r.got && r.got.hit && r.got.hit.source === 'motion', JSON.stringify(r.got?.hit));
const expectPower = await page.evaluate(() => swingPower(220));
check('bowling practice: the measured swing power is passed into bowlingResult', r.threatPower !== null && near(r.threatPower, Math.max(.17, Math.min(1, expectPower))), `power ${r.threatPower}`);
check('bowling practice: the result line names the arm swing power', /Arm swing power \d+ percent/.test(r.last), r.last);

await session('match');
await page.evaluate(() => { innings = {...emptyInnings(), role:'bowl'}; first = {runs:20}; phase = 'ready'; });
r = await bowlOne({force:220, waitMs:250});
check('match bowling: motion is ignored while Motion bowling in matches is off (the default)', r.got === null && r.live);
await page.evaluate(() => { clearPlay(); phase = 'ready'; $('motionBowlingMatch').value = 'on'; });
r = await bowlOne({force:220, waitMs:250});
check('match bowling: with the match switch on, an arm swing releases the ball with its power', r.got?.hit?.source === 'motion' && r.threatPower !== null);

await page.evaluate(() => { clearPlay(); phase = 'ready'; $('motionBowling').value = 'off'; });
await session('bowl');
r = await bowlOne({force:220, waitMs:250});
check('Motion bowling off: an arm swing does not release the ball', r.got === null && r.live);
await page.evaluate(() => { clearPlay(); phase = 'ready'; motion = false; $('motionBowling').value = 'on'; $('bowlPower').value = '.88'; });
const button = await page.evaluate(async () => {
  let got = null, threatPower = null;
  const f = window.finishBall, t = window.bowlingThreat;
  window.finishBall = function(hit){ got = hit; return f(hit); };
  window.bowlingThreat = function(ball, error, power, varied){ threatPower = power; return t(ball, error, power, varied); };
  beginBall();
  await __waitClock(current.timeline.arrival);
  $('action').click();
  await new Promise(r => setTimeout(r, 100));
  window.finishBall = f; window.bowlingThreat = t;
  return {got, threatPower, last};
});
check('motion off: the Release ball button still releases, using Button release pace', button.got?.source === 'button' && near(button.threatPower, .88), JSON.stringify(button.got));
check('button release is described as a chosen pace, not a measured one', /Chosen pace: firm/.test(button.last), button.last);
const threat = await page.evaluate(() => {
  difficulty = readDifficulty();
  const ball = {kind:'pace', line:'off', length:'good'};
  const old = (error, varied) => 1 - Math.abs(error)/(difficulty.window+.10) + (varied?.18:-.14);
  return {soft: bowlingThreat(ball, 0, .17, true), mid: bowlingThreat(ball, 0, .62, true), firm: bowlingThreat(ball, 0, 1, true), old: old(0, true)};
});
check('a firmer ball raises the threat, a softer one lowers it', threat.soft < threat.mid && threat.mid < threat.firm, JSON.stringify(threat));
check('Controlled pace leaves the threat exactly as before', near(threat.mid, threat.old));
// the 90 ms peak window is on the audio clock: a motion release works with setTimeout switched off
await page.evaluate(() => { motion = true; $('motionBowling').value = 'on'; });
await session('bowl');
const noTimer = await page.evaluate(async () => {
  const real = window.setTimeout; let got = null;
  const f = window.finishBall; window.finishBall = function(hit){ got = hit; return f(hit); };
  window.setTimeout = () => 0;
  try {
    beginBall();
    await __waitClock(current.timeline.release - .05);
    lastSwing = -1e9; __fire(5); __fire(220);
    await __waitClock(audio.currentTime + .25);
    return got?.source;
  } finally { window.setTimeout = real; window.finishBall = f; }
});
check('the 90 ms swing peak runs on the audio clock (works with setTimeout disabled)', noTimer === 'motion');
// batting motion still works
await page.evaluate(() => { clearPlay(); $('motionBowling').value = 'on'; });
await session('practice');
const batMotion = await page.evaluate(async () => {
  let got = null; const f = window.finishBall; window.finishBall = function(hit){ got = hit; return f(hit); };
  current = {kind:'spin', line:'middle', length:'good', initial:null, flight:bowlers.spin.flight*difficulty.scale};
  phase = 'ready'; launchBall();
  await __waitClock(current.timeline.arrival);
  lastSwing = -1e9; __fire(5); __fire(220);
  await __waitClock(audio.currentTime + .25);
  window.finishBall = f; return got;
});
check('batting by motion still registers a swing', batMotion?.source === 'motion' && typeof batMotion.error === 'number');
await page.evaluate(() => { clearPlay(); phase = 'ready'; motion = false; });

// ---------- Step 5: edge sound ----------
const edge = await page.evaluate(() => {
  $('difficultyPercent').value = 55; difficulty = readDifficulty();
  $('edgeSensitivity').value = 40;
  const w = difficulty.window;
  const c = (error, power, line='middle', gap=0, quality=.8) => ({error, power, quality, line, gap});
  const out = {
    onTime: isEdge(c(0, 1)),
    lateSoft: isEdge(c(.9*w, .3, 'off', 0, .1)),
    lateMiddle: isEdge(c(.9*w, .62)),
  };
  $('edgeSensitivity').value = 0; out.lateMiddleLowSens = isEdge(c(.9*w, .62));
  $('edgeSensitivity').value = 100; out.slightHighSens = isEdge(c(.3*w, .62));
  $('edgeSensitivity').value = 40;
  // a miss outside the window stays beaten or bowled, never an edge
  const realRandom = Math.random; Math.random = () => .99;
  position = 0;
  const miss = battingResult({kind:'seam', line:'off', length:'good', shot:'auto'}, {error:w*1.5, power:.7, position:0});
  const late = battingResult({kind:'seam', line:'off', length:'good', shot:'auto'}, {error:w*.95, power:.3, position:0});
  Math.random = realRandom;
  $('difficultyPercent').value = 10; const easy = edgeCarry();
  $('difficultyPercent').value = 100; const hard = edgeCarry();
  Math.random = () => .5;
  $('difficultyPercent').value = 100; const hardEdge = edgeResult();
  $('difficultyPercent').value = 10; const easyEdge = edgeResult();
  Math.random = realRandom;
  $('difficultyPercent').value = 55; difficulty = readDifficulty();
  return {...out, miss, late, easy, hard, hardEdge, easyEdge};
});
check('an on-time, full-power contact is middled, not an edge', edge.onTime === false);
check('a late, soft contact outside off inside the window is an edge', edge.lateSoft === true);
check('Edge sensitivity changes how readily a contact edges', edge.lateMiddle === true && edge.lateMiddleLowSens === false && edge.slightHighSens === true, JSON.stringify(edge));
check('a miss outside the contact window is beaten, not an edge', !edge.miss.edge, edge.miss.label);
check('a late soft contact inside the window gives an edge result', edge.late.edge === true && /dge/.test(edge.late.label), edge.late.label);
check('a harder bowler punishes edges: carry chance rises with difficulty', edge.easy < edge.hard && near(edge.easy, .20) && near(edge.hard, .75), `${edge.easy} to ${edge.hard}`);
check('the same edge carries to a catcher at 100 percent but not at 10 percent', edge.hardEdge.wicket === true && !edge.easyEdge.wicket, `${edge.hardEdge.label} / ${edge.easyEdge.label}`);
const sounds = await page.evaluate(() => {
  const log = []; const rec = []; const real = window.sound; const realRec = recordedEffect;
  window.sound = function(hz, at, dur, vol, type='sine', ...r){ log.push({hz, dur, vol, type}); return real(hz, at, dur, vol, type, ...r); };
  recordedEffect = function(name, at, volume){ rec.push(name); return realRec(name, at, volume); };
  $('soundStyle').value = 'layered';
  const take = fn => { log.length = 0; rec.length = 0; fn(); return {tones: log.slice(), rec: rec.slice()}; };
  const edgeSounds = take(() => outcomeSound({runs:1, edge:true, label:''}, true));
  const middled = take(() => outcomeSound({runs:1, label:''}, true));
  const click = take(() => edgeClick(audio.currentTime + .05));
  $('edgeVolume').value = 0; const silent = take(() => outcomeSound({runs:1, edge:true, label:''}, true)); $('edgeVolume').value = 100;
  $('edgeVolume').value = 150; const loud = take(() => edgeClick(audio.currentTime + .05)); $('edgeVolume').value = 100;
  window.sound = real; recordedEffect = realRec;
  return {edgeSounds: edgeSounds.tones, middled: middled.tones, middledRec: middled.rec, silent: silent.tones, loud: loud.tones, click: click.tones};
});
const isClick = s => s.hz === 7800 && s.type === 'noise' && s.dur < .02;
check('an edge plays the thin high click', sounds.edgeSounds.some(isClick));
check('an edge does not play the middled thump (2900 Hz noise and low triangle)', !sounds.edgeSounds.some(s => s.hz === 2900 || (s.type === 'triangle' && s.hz === 245)));
check('a middled contact plays the bat hit (recorded sample or synthesised thump) and no edge click', (sounds.middled.some(s => s.hz === 2900) || sounds.middledRec.includes('bat')) && !sounds.middled.some(isClick));
check('every part of the edge click is short and high (25 ms or less, 3000 Hz and up)', sounds.click.length === 3 && sounds.click.every(s => s.dur <= .025 && s.hz >= 3000), JSON.stringify(sounds.click));
check('Edge volume 0 silences the click, 150 makes it louder', !sounds.silent.some(isClick) && sounds.loud.find(isClick).vol > .34 * 1.4);
const bowlEdge = await page.evaluate(() => {
  const real = Math.random; Math.random = () => .1;
  difficulty = readDifficulty(); previousBowling = null;
  const res = bowlingResult({kind:'pace', line:'off', length:'low'}, {error:0, power:1, source:'motion'});
  Math.random = real; return res;
});
check('a bowling Edged result is marked as an edge, so it plays the click', bowlEdge.edge === true && bowlEdge.call === 'Edged!', JSON.stringify(bowlEdge));

// ---------- Step 9: wicketkeeper positioning cue ----------
await page.evaluate(() => { $('keeperCue').value = 'on'; $('keeperRate').value = 40; $('keeperVolume').value = 35; $('keeperConstant').value = 'off'; });
await session('practice');
const keeperBall = (pos) => page.evaluate(async (pos) => {
  const taps = [], steps = [];
  const kt = window.keeperTap, rf = window.runUpFootstep;
  window.keeperTap = function(at, level, p){ taps.push({at, level, pos:p, tone:keeperTone(p)}); return kt(at, level, p); };
  window.runUpFootstep = function(at, ...r){ steps.push(at); return rf(at, ...r); };
  clearPlay(); phase = 'ready'; position = pos;
  current = {kind:'seam', line:'middle', length:'good', initial:null, flight:bowlers.seam.flight*difficulty.scale};
  launchBall();
  const tl = current.timeline;
  await __waitClock(tl.start + .05);
  window.keeperTap = kt; window.runUpFootstep = rf;
  clearPlay(); phase = 'ready';
  return {taps, firstStep: Math.min(...steps), start: tl.start, expected: keeperTaps()};
}, pos);
const mid = await keeperBall(0);
check('keeper cue: plays before the ball when batting, with the set number of taps', mid.taps.length === mid.expected && mid.expected === 2, `${mid.taps.length} taps`);
check('keeper cue: every tap finishes before the first footstep', mid.taps.every(t => t.at + .12 < mid.firstStep) && near(mid.firstStep, mid.start, 1e-6), `last tap starts ${(mid.firstStep - mid.taps.at(-1)?.at).toFixed(3)} s before the first footstep`);
check('keeper cue: on middle stump it is centred and steady', mid.taps.every(t => t.tone.pan === 0 && near(t.tone.hz, 150)));
const off = await keeperBall(1), leg = await keeperBall(-1), farOff = await keeperBall(2);
check('keeper cue: toward off it moves to the off side and rises', off.taps.every(t => t.tone.pan > 0 && t.tone.hz > 150) && farOff.taps[0].tone.pan > off.taps[0].tone.pan && farOff.taps[0].tone.hz > off.taps[0].tone.hz);
check('keeper cue: toward leg it moves to the leg side and falls', leg.taps.every(t => t.tone.pan < 0 && t.tone.hz < 150));
const gaps = await page.evaluate(() => {
  const out = {};
  innings.role = 'bat';
  $('keeperRate').value = 0; out.rate0 = keeperTaps();
  $('keeperRate').value = 100; out.rate100 = keeperTaps();
  $('keeperRate').value = 40;
  out.batGap = preDeliveryGap(false); out.bowlGap = preDeliveryGap(true);
  $('keeperCue').value = 'off'; out.offGap = preDeliveryGap(false); $('keeperCue').value = 'on';
  $('keeperVolume').value = 0; out.silentGap = preDeliveryGap(false); $('keeperVolume').value = 35;
  return out;
});
check('Keeper taps slider runs from one tap to four', gaps.rate0 === 1 && gaps.rate100 === 4);
check('keeper cue is not played when bowling, when switched off, or at volume 0', gaps.bowlGap === 0 && gaps.offGap === 0 && gaps.silentGap === 0 && gaps.batGap > 0, JSON.stringify(gaps));
const offBall = await page.evaluate(async () => {
  $('keeperCue').value = 'off';
  let n = 0; const kt = window.keeperTap; window.keeperTap = function(...a){ n++; return kt(...a); };
  clearPlay(); phase = 'ready';
  current = {kind:'pace', line:'middle', length:'good', initial:null, flight:bowlers.pace.flight*difficulty.scale};
  const before = audio.currentTime; launchBall(); const lead = current.timeline.start - before;
  await __waitClock(current.timeline.start + .05);
  window.keeperTap = kt; $('keeperCue').value = 'on'; clearPlay(); phase = 'ready';
  return {n, lead};
});
check('with the keeper cue off, no taps play and the run-up starts as before (0.16 s)', offBall.n === 0 && near(offBall.lead, .16, .02), JSON.stringify(offBall));
const constant = await page.evaluate(async () => {
  const taps = []; const kt = window.keeperTap;
  window.keeperTap = function(at, level, p){ taps.push({at, level}); return kt(at, level, p); };
  $('keeperConstant').value = 'on'; $('keeperConstant').dispatchEvent(new Event('change'));
  phase = 'ready';
  await __waitClock(audio.currentTime + 2.2);
  const between = taps.filter(t => t.level === 1).length;
  taps.length = 0;
  current = {kind:'pace', line:'middle', length:'good', initial:null, flight:bowlers.pace.flight*difficulty.scale*1.6};
  launchBall(); const tl = current.timeline;
  await __waitClock(tl.resolveAt + .1);
  $('keeperConstant').value = 'off'; $('keeperConstant').dispatchEvent(new Event('change'));
  window.keeperTap = kt; clearPlay(); phase = 'ready';
  const inRunUp = taps.filter(t => t.at >= tl.start && t.at < tl.release - .12);
  const protectedZone = taps.filter(t => t.at >= tl.release - .12 && t.at <= tl.limit);
  return {between, inRunUp, protectedZone: protectedZone.length, stored: localStorage.getItem('crease-keeper-constant')};
});
check('Keep the keeper sound going: taps between balls at full level', constant.between >= 1, `${constant.between} taps in 2.2 s`);
check('constant keeper sound ducks during the run-up and is silent from the release', constant.inRunUp.every(t => t.level <= .15) && constant.protectedZone === 0, JSON.stringify(constant));
check('the constant keeper switch is remembered', constant.stored === 'off');

// ---------- Step 13: talking stumps and tone ranges ----------
const tones = await page.evaluate(() => {
  const o = $('offStumpPitch'), l = $('legStumpPitch');
  const ranges = {offMin:+o.min, offMax:+o.max, offDefault:+o.defaultValue, legMin:+l.min, legMax:+l.max, legDefault:+l.defaultValue};
  const log = []; const real = window.sound;
  window.sound = function(hz, ...r){ log.push(hz); return real(hz, ...r); };
  o.value = 1150; l.value = 420;
  const hz = {};
  for (const line of ['off','middle','leg','edge','wide']) { log.length = 0; lineSound(line, audio.currentTime + .05, .2); hz[line] = log.slice(); }
  window.sound = real;
  $('wideSpread').click();
  const spread = {leg:+l.value, off:+o.value, saved: localStorage.getItem('crease-off-stump-pitch')};
  return {ranges, hz, spread, table: Object.values(lines).map(v => v[1])};
});
check('off-stump slider reaches 1200 Hz (range 600 to 1200), default 1100', tones.ranges.offMin === 600 && tones.ranges.offMax === 1200 && tones.ranges.offDefault === 1100, JSON.stringify(tones.ranges));
check('leg-stump slider keeps 250 to 500 Hz, default 450 in the 400 to 500 band', tones.ranges.legMin === 250 && tones.ranges.legMax === 500 && tones.ranges.legDefault === 450);
check('lineSound uses the slider values: off 1150, leg 420, middle halfway at 785', tones.hz.off[0] === 1150 && tones.hz.leg[0] === 420 && tones.hz.middle[0] === 785, JSON.stringify(tones.hz));
check('just outside off is off plus 160 and wide is off plus 300, sounding twice', tones.hz.edge[0] === 1310 && tones.hz.wide.length === 2 && tones.hz.wide.every(h => h === 1450));
check('Wide spread sets a defined pair, leg 300 and off 1200, and saves it', tones.spread.leg === 300 && tones.spread.off === 1200 && tones.spread.saved === '1200');
check('the lines table no longer carries stale frequencies', tones.table.every(v => v === null));
await page.evaluate(() => { $('legStumpPitch').value = 450; $('offStumpPitch').value = 1100; });
const names = (kind, percent, on) => page.evaluate(async ({kind, percent, on}) => {
  $('speech').value = 'app'; $('talkingStumps').value = on ? 'on' : 'off'; $('stumpNameVolume').value = 45;
  $('difficultyPercent').value = percent; difficulty = readDifficulty();
  const spoken = []; const realSpeak = window.speechSynthesis.speak;
  window.speechSynthesis.speak = u => spoken.push({text:u.text, at:audio.currentTime, volume:u.volume});
  clearPlay(); phase = 'ready';
  current = {kind, line:'middle', length:'good', initial:null, flight:bowlers[kind].flight*difficulty.scale};
  launchBall(); const tl = current.timeline;
  await __waitClock(tl.arrival + .05);
  window.speechSynthesis.speak = realSpeak; $('speech').value = 'silent';
  clearPlay(); phase = 'ready';
  return {spoken, release: tl.release, arrival: tl.arrival};
}, {kind, percent, on});
const spin = await names('spin', 10, true);
check('talking stumps on: the stump name is spoken with the line tone', spin.spoken.length === 1 && spin.spoken[0].text === 'Middle', JSON.stringify(spin.spoken));
check('the name starts at least 0.25 s after the release cue', spin.spoken[0] && spin.spoken[0].at >= spin.release + .25 - .02);
check('the name is clear of the swing ticks (ends before the first tick)', spin.spoken[0] && spin.spoken[0].at + .5 <= spin.arrival - .14 + .02);
check('the name is spoken quietly, below the speech volume', spin.spoken[0] && spin.spoken[0].volume < .9 * .5);
const fast = await names('pace', 100, true);
check('on a fast ball where a name would run into the ticks, it stays silent', fast.spoken.length === 0, JSON.stringify(fast.spoken));
const offNames = await names('spin', 10, false);
check('talking stumps off (the default): no names are spoken', offNames.spoken.length === 0);
const defaults = await page.evaluate(() => ({talking: $('talkingStumps').querySelector('[selected]') ? 'set' : $('talkingStumps').options[0].value, keeper: $('keeperCue').options[0].value, constant: $('keeperConstant').options[0].value, mb: $('motionBowling').options[0].value, mbm: $('motionBowlingMatch').options[0].value}));
check('switch defaults follow the brief: names off, keeper on, constant off, motion bowling on, in matches off', defaults.talking === 'off' && defaults.keeper === 'on' && defaults.constant === 'off' && defaults.mb === 'on' && defaults.mbm === 'off', JSON.stringify(defaults));

// ---------- Sliders: labelled, adjustable, remembered ----------
const ids = ['stumpNameVolume','edgeVolume','edgeSensitivity','keeperVolume','keeperRate'];
const sliderInfo = await page.evaluate((ids) => ids.map(id => {
  const input = $(id);
  const label = document.querySelector(`label[for="${id}"]`);
  const minus = document.querySelector(`[data-slider="${id}"][data-direction="-1"]`);
  const plus = document.querySelector(`[data-slider="${id}"][data-direction="1"]`);
  const before = input.value; plus.click(); const up = input.value; minus.click();
  return {id, label: label?.textContent.trim(), valuetext: input.getAttribute('aria-valuetext'), minus: minus?.getAttribute('aria-label'), plus: plus?.getAttribute('aria-label'), moved: up !== before, stored: localStorage.getItem(sliders[id].key)};
}), ids);
check('Keeper taps slider says the number of taps to VoiceOver', /taps?$/.test(sliderInfo.find(s => s.id === 'keeperRate').valuetext), sliderInfo.find(s => s.id === 'keeperRate').valuetext);
for (const s of sliderInfo) check(`slider ${s.id}: labelled, has Decrease and Increase buttons, adjusts and is remembered`, s.label && s.valuetext && /^Decrease/.test(s.minus) && /^Increase/.test(s.plus) && s.moved && s.stored !== null, JSON.stringify(s));
await page.evaluate(() => { $('motionBowlingMatch').value = 'on'; $('motionBowlingMatch').dispatchEvent(new Event('change')); $('keeperRate').value = 70; $('keeperRate').dispatchEvent(new Event('input')); });
await page.reload();
const restored = await page.evaluate(() => ({mbm: $('motionBowlingMatch').value, rate: $('keeperRate').value}));
check('switches and sliders are restored after leaving and returning', restored.mbm === 'on' && restored.rate === '70', JSON.stringify(restored));
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
server.close();
console.log(failures ? `\n${passes} passed, ${failures} failed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
