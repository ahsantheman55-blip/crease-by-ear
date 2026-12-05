(() => {
  const video = $('cameraVideo');
  let stream, detector, modelLoading, sequence = 0, frame, busy = false;
  let calibration, setup, rehearsal = false, pose, missingSince, lossReported = false;
  let candidate, candidateSince, slot = 0, priorWrist, swingAt = -Infinity;
  let framingConfirmed = false;
  let lastFrameAt = -Infinity;
  let lastAnnouncement = 0;
  const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
  const liveBall = () => ['preparing', 'live', 'resolving'].includes(phase);
  const valid = (point, score = .32) => point && point.score >= score;
  const middle = (a, b) => [(a.x + b.x) / 2, (a.y + b.y) / 2];

  window.cameraSetupActive = () => Boolean(setup);
  window.cameraBattingActive = () => Boolean(stream && calibration);
  window.cameraPositionPrompt = () => calibration && pose ? positionMessage() : '';

  function announce(message, spoken = true) {
    const status = $('cameraStatus');
    const choice = $('speech').value;
    status.setAttribute('aria-live', choice === 'reader' ? 'polite' : 'off');
    status.textContent = message;
    if (!spoken || choice !== 'app' || !window.speechSynthesis) return Promise.resolve();
    return new Promise(resolve => {
      const token = epoch;
      const timer = setTimeout(resolve, Math.max(3600, message.length * 85));
      speakGameSpeech(message, {
        valid: () => token === epoch,
        finish: () => {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  function buttons() {
    $('cameraCalibrate').disabled = !stream || Boolean(setup);
    $('cameraPractice').disabled = !calibration || Boolean(setup);
    $('cameraPosition').disabled = !calibration || Boolean(setup);
    $('cameraPractice').textContent = rehearsal ? 'End crease practice' : 'Practise finding middle stump';
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('Camera library failed to load')); };
      document.head.append(script);
    });
  }

  function loadModel() {
    modelLoading ??= (async () => {
      if (!window.tf) await loadScript('./vendor/tf.min.js');
      if (!window.poseDetection) await loadScript('./vendor/pose-detection.min.js');
      await window.tf.ready();
      return window.poseDetection.createDetector(window.poseDetection.SupportedModels.MoveNet, {
        modelType: window.poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
        modelUrl: new URL('./vendor/movenet.json', document.baseURI).href,
        enableSmoothing: false
      });
    })().catch(error => { modelLoading = undefined; throw error; });
    return modelLoading;
  }

  function stop(message = 'Camera is off.') {
    sequence++;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    video.srcObject = null;
    calibration = setup = pose = priorWrist = candidate = undefined;
    rehearsal = lossReported = framingConfirmed = false;
    missingSince = undefined;
    slot = 0;
    lastFrameAt = -Infinity;
    $('cameraEnable').textContent = 'Enable camera controls';
    buttons();
    announce(message);
  }

  function poseData(points, stamp, audioTime) {
    const ankleA = points[15], ankleB = points[16];
    const hipA = points[11], hipB = points[12];
    const shoulderA = points[5], shoulderB = points[6];
    if (![ankleA, ankleB, hipA, hipB].every(point => valid(point))) return null;
    const feet = middle(ankleA, ankleB);
    const hip = middle(hipA, hipB);
    const body = Math.max(24, Math.hypot(feet[0] - hip[0], feet[1] - hip[1]));
    const shoulder = valid(shoulderA) && valid(shoulderB) ? middle(shoulderA, shoulderB) : hip;
    const wrists = points.slice(9, 11).map(point => valid(point, .42)
      ? [(point.x - shoulder[0]) / body, (point.y - shoulder[1]) / body] : null);
    return {x: feet[0], body, wrists, stamp, audioTime};
  }

  function slotFor(x) {
    const offset = (x - calibration.center) * calibration.direction;
    const distance = offset / (offset >= 0 ? calibration.off : calibration.leg);
    if (Math.abs(distance - slot) < .62) return slot;
    return clamp(Math.round(distance), -2, 2);
  }

  function positionMessage() {
    const target = !rehearsal && innings?.role === 'bat' && phase === 'guiding' ? ballBoxes[current.line] : 0;
    const distance = Math.abs(slot - target);
    const location = 'You are at ' + boxes[slot + 2] + '.';
    if (!distance) return location + ' You are lined up.';
    return location + ' Move ' + distance + (distance === 1 ? ' position' : ' positions') +
      ' toward ' + (slot < target ? 'off' : 'leg') + ' to line up.';
  }

  function updatePosition(data) {
    const next = slotFor(data.x);
    if (candidate !== next) {
      candidate = next;
      candidateSince = data.stamp;
    }
    if (candidate !== slot && data.stamp - candidateSince >= 120) {
      slot = candidate;
      const orienting = coaching() && $('drill').value === 'orientation' && phase === 'guiding' && !continuousTutorial();
      if ((rehearsal || orienting) && !liveBall() && data.stamp - lastAnnouncement > 1100) {
        lastAnnouncement = data.stamp;
        announce(positionMessage());
      }
    }
    if (position !== slot && !rehearsal) movePosition(slot);
  }

  function updateSwing(data) {
    const previous = priorWrist;
    priorWrist = data;
    const playing = phase === 'live' && (innings?.role === 'bat' || bowlingTutorial());
    if (!previous || !calibration || setup || (!rehearsal && !playing) ||
      data.stamp - swingAt < 800) return;
    const seconds = (data.stamp - previous.stamp) / 1000;
    if (seconds < .035 || seconds > .28 || (playing && data.audioTime < current.opens)) return;
    const speeds = data.wrists.map((wrist, index) => {
      const before = previous.wrists[index];
      return before && wrist ? Math.hypot(wrist[0] - before[0], wrist[1] - before[1]) / seconds : 0;
    });
    const speed = Math.max(...speeds);
    if (speed < 3.2) return;
    swingAt = data.stamp;
    if (rehearsal) {
      if (data.stamp - lastAnnouncement > 1200) {
        lastAnnouncement = data.stamp;
        announce(speed >= 6 ? 'Firm swing detected.' : 'Gentle swing detected.');
      }
      return;
    }
    swing(clamp(speed / 8, .34, .9), data.audioTime);
  }

  function observe(data, stamp) {
    pose = data;
    if (!data) {
      priorWrist = candidate = undefined;
      missingSince ??= stamp;
      if (!lossReported && stamp - missingSince > 1200) {
        lossReported = true;
        announce('I lost sight of your feet. Return to the camera view.', !liveBall());
      }
      return;
    }
    missingSince = undefined;
    if (lossReported) {
      lossReported = false;
      announce('Both feet are back in view.', !liveBall());
    }
    if (!framingConfirmed && !setup && !liveBall()) {
      framingConfirmed = true;
      announce('Both feet are in view.');
    }
    if (setup) setup.samples.push(data);
    else if (calibration) {
      updatePosition(data);
      updateSwing(data);
    }
  }

  async function tick(stamp, token) {
    if (token !== sequence || !stream) return;
    frame = requestAnimationFrame(time => tick(time, token));
    if (busy || stamp - lastFrameAt < 65 || video.readyState < 2 || document.hidden) return;
    lastFrameAt = stamp;
    busy = true;
    try {
      const audioTime = audio?.currentTime;
      const [result] = await detector.estimatePoses(video, {flipHorizontal: false});
      if (token === sequence) observe(result ? poseData(result.keypoints, stamp, audioTime) : null, stamp);
    } catch {
      if (token === sequence) stop('Camera tracking stopped. You can still use the main button and Return to middle.');
    } finally {
      busy = false;
    }
  }

  $('cameraEnable').onclick = async () => {
    if (stream || $('cameraEnable').textContent === 'Cancel camera setup') {
      stop();
      return;
    }
    if (liveBall()) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      announce('Camera access is unavailable. Open the public game link directly in Safari.');
      return;
    }
    const token = ++sequence;
    $('cameraEnable').textContent = 'Cancel camera setup';
    announce('Allow camera access when Safari asks.', false);
    try {
      const granted = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {facingMode: 'user', width: {ideal: 480}, height: {ideal: 360}, frameRate: {ideal: 24}}
      });
      if (token !== sequence) { granted.getTracks().forEach(track => track.stop()); return; }
      stream = granted;
      video.srcObject = stream;
      granted.getVideoTracks()[0].addEventListener('ended', () => {
        if (token === sequence) stop('Camera access ended.');
      });
      await video.play();
      detector = await loadModel();
      if (token !== sequence) return;
      detector.reset();
      $('cameraEnable').textContent = 'Turn camera off';
      buttons();
      announce('Camera ready. Calibrate camera footwork before batting.');
      frame = requestAnimationFrame(time => tick(time, token));
    } catch {
      if (token === sequence) stop('Camera controls could not start. Check your camera permission in Safari and try again.');
    }
  };

  async function capture(instruction, session) {
    await announce(instruction);
    await settle(2600);
    if (setup !== session) return;
    session.samples = [];
    await settle(850);
    if (setup !== session) return;
    const readings = session.samples;
    if (readings.length < 3) return;
    const median = key => readings.map(reading => reading[key]).sort((a,b) => a-b)[Math.floor(readings.length/2)];
    return {x: median('x'), body: median('body')};
  }

  $('cameraCalibrate').onclick = async () => {
    if (!stream || setup || liveBall()) return;
    if (phase === 'waiting') pauseAutoplay();
    rehearsal = false;
    const session = setup = {samples: []};
    buttons();
    const center = await capture('Stand at middle stump in your batting stance. Keep both feet still.', session);
    const off = center && await capture('Take one comfortable sideways step toward off stump. Bring your feet into your usual stance and hold there.', session);
    const leg = off && await capture('Return to middle, then take one comfortable step toward leg stump. Hold there.', session);
    if (setup !== session) return;
    setup = undefined;
    if (!leg || Math.sign(off.x-center.x) === Math.sign(leg.x-center.x) ||
      Math.min(Math.abs(off.x-center.x), Math.abs(leg.x-center.x)) < center.body*.13) {
      buttons();
      announce('I could not measure both steps. Aim the camera so it sees both ankles in all three positions and try again.');
      return;
    }
    calibration = {center: center.x, direction: Math.sign(off.x-center.x),
      off: Math.abs(off.x-center.x), leg: Math.abs(leg.x-center.x)};
    slot = -1;
    candidate = priorWrist = undefined;
    buttons();
    announce('Calibrated. Return to middle stump. You can move up to two positions each way. To bat, leave the phone propped up and swing with empty hands.');
  };

  $('cameraPractice').onclick = () => {
    if (!calibration || liveBall()) return;
    if (phase === 'waiting') pauseAutoplay();
    rehearsal = !rehearsal;
    buttons();
    announce(rehearsal ? 'Crease practice. Take a step or try an empty-handed swing. ' + positionMessage() : 'Crease practice ended.');
  };
  $('cameraPosition').onclick = () => {
    if (calibration && !liveBall()) announce(pose ? positionMessage() : 'Both feet need to be in view.');
  };
  $('action').addEventListener('click', () => {
    if (rehearsal && !setup) { rehearsal = false; buttons(); }
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && stream) stop('Camera is off. Re-enable it when you return.');
  });
})();
