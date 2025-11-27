const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });

const modal = document.getElementById('modal');
const scoreValue = document.getElementById('scoreValue');
const scoreDetails = document.getElementById('scoreDetails');
const tryAgainBtn = document.getElementById('tryAgainBtn');

// Canvas logical size (use CSS size for drawing fidelity)
function setCanvasSize() {
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawCrosshair();
}
window.addEventListener('resize', setCanvasSize);
setCanvasSize();

let drawing = false;
let drawnOnce = false; // prevent duplicates until reset
let points = [];       // recorded points (in CSS coordinates)
const minPointsForScore = 30; // require enough detail

// crosshair center (in CSS coords)
function center() {
  const r = canvas.getBoundingClientRect();
  return { x: r.width / 2, y: r.height / 2 };
}

// draw center crosshair
function drawCrosshair() {
  const c = center();
  // clear first (keep background)
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // draw board border (optional)
  // draw crosshair lines
  ctx.save();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#666';
  ctx.beginPath();
  ctx.moveTo(c.x - 12, c.y);
  ctx.lineTo(c.x + 12, c.y);
  ctx.moveTo(c.x, c.y - 12);
  ctx.lineTo(c.x, c.y + 12);
  ctx.stroke();
  ctx.restore();
}

// helpers: get pointer position relative to CSS canvas size
function pointerPos(e) {
  const rect = canvas.getBoundingClientRect();
  const clientX = ('clientX' in e) ? e.clientX : (e.touches && e.touches[0].clientX);
  const clientY = ('clientY' in e) ? e.clientY : (e.touches && e.touches[0].clientY);
  return { x: clientX - rect.left, y: clientY - rect.top };
}

// drawing handlers
function startPointer(e) {
  if (drawnOnce) return; // block new drawings until user resets
  const p = pointerPos(e);
  drawing = true;
  points = [p];
  // small dot to show start
  ctx.beginPath();
  ctx.fillStyle = '#111';
  ctx.arc(p.x, p.y, 1.5, 0, Math.PI * 2);
  ctx.fill();
}
function movePointer(e) {
  if (!drawing) return;
  e.preventDefault?.();
  const p = pointerPos(e);
  const last = points[points.length - 1];
  // push only if moved sufficiently to reduce dense sampling
  if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1.2) {
    points.push(p);
    // draw segment with color feedback (realtime)
    const tmp = temporaryScoreForPoint(p);
    const color = colorForScore(tmp);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
}
function endPointer(e) {
  if (!drawing) return;
  drawing = false;
  // mark that a drawing attempt happened
  drawnOnce = true;
  // compute final score and show modal automatically
  showResultModal();
}

// attach mouse + pointer events
canvas.addEventListener('pointerdown', startPointer);
canvas.addEventListener('pointermove', movePointer);
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointerleave', (ev) => {
  // treat leaving as end only if pointer was down
  if (drawing) endPointer(ev);
});

// touch fallback (pointer events should cover touch in modern browsers)
// but keep touch handlers that call same functions
canvas.addEventListener('touchstart', (e) => { e.preventDefault(); startPointer(e.touches[0]); }, { passive: false });
canvas.addEventListener('touchmove', (e) => { e.preventDefault(); movePointer(e.touches[0]); }, { passive: false });
canvas.addEventListener('touchend', (e) => { e.preventDefault(); endPointer(e); }, { passive: false });

// modal behaviour
function showModal() {
  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
}
function hideModal() {
  modal.style.display = 'none';
  modal.setAttribute('aria-hidden', 'true');
}

// reset / try again
tryAgainBtn.addEventListener('click', () => {
  drawnOnce = false;
  points = [];
  hideModal();
  drawCrosshair();
});

// ---------------- SCORING LOGIC ----------------

// 1) bounding-box enclosure check (Option A)
function boundingBoxContainsCenter(pts) {
  if (!pts.length) return false;
  let xs = pts.map(p => p.x);
  let ys = pts.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const c = center();
  return (c.x >= minX && c.x <= maxX && c.y >= minY && c.y <= maxY);
}

// 2) simple closure heuristic: ensure stroke covers most of a loop length
function closureHeuristic(pts) {
  if (pts.length < 8) return false;
  const start = pts[0], end = pts[pts.length - 1];
  // measured in fraction of bounding box diagonal
  let xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const bbDiag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const distSE = Math.hypot(start.x - end.x, start.y - end.y);
  // allow partial closure: require start/end within ~12% of diagonal
  return distSE <= Math.max(6, 0.42 * bbDiag);
}

// 3) compute radial RMS error after fitting circle (Kasa algebraic fit)
function fitCircleKasa(pts) {
  // Use centroid normalization for better numeric stability
  const n = pts.length;
  let sx = 0, sy = 0;
  for (const p of pts) { sx += p.x; sy += p.y; }
  const cx = sx / n, cy = sy / n;
  let Suu = 0, Suv = 0, Svv = 0, Suuu = 0, Svvv = 0, Suvv = 0, Suuv = 0;
  for (const p of pts) {
    const u = p.x - cx, v = p.y - cy;
    const uu = u * u, vv = v * v;
    Suu += uu; Svv += vv; Suv += u * v;
    Suuu += uu * u; Svvv += vv * v;
    Suvv += u * vv; Suuv += uu * v;
  }
  // Solve linear system [Suu Suv; Suv Svv] * [uc; vc] = 0.5 * [Suuu+Suvv; Svvv+Suuv]
  const A11 = Suu, A12 = Suv, A22 = Svv;
  const B1 = 0.5 * (Suuu + Suvv);
  const B2 = 0.5 * (Svvv + Suuv);
  const det = A11 * A22 - A12 * A12;
  if (Math.abs(det) < 1e-9) return null;
  const uc = (B1 * A22 - A12 * B2) / det;
  const vc = (A11 * B2 - B1 * A12) / det;
  const centerX = cx + uc, centerY = cy + vc;
  // radius as mean distance to center
  let sumR = 0;
  for (const p of pts) sumR += Math.hypot(p.x - centerX, p.y - centerY);
  const r = sumR / n;
  return { cx: centerX, cy: centerY, r };
}

// 4) angular coverage (fraction of 360° covered)
function angularCoverage(pts, circCenter) {
  if (!pts.length) return 0;
  const angles = pts.map(p => {
    let a = Math.atan2(p.y - circCenter.y, p.x - circCenter.x);
    if (a < 0) a += Math.PI * 2;
    return a;
  });
  angles.sort((a, b) => a - b);
  // merge angles into bins to account for noise (small epsilon)
  // compute largest gap
  let maxGap = 0;
  for (let i = 1; i < angles.length; i++) maxGap = Math.max(maxGap, angles[i] - angles[i - 1]);
  // wrap gap
  maxGap = Math.max(maxGap, (angles[0] + Math.PI * 2) - angles[angles.length - 1]);
  const coverage = Math.max(0, 1 - maxGap / (Math.PI * 2));
  return coverage;
}

// color helper
function colorForScore(s) {
  // s in [0,100] -> red->green
  const r = Math.round(255 - (s * 2.55));
  const g = Math.round(s * 2.55);
  return `rgb(${r},${g},0)`;
}

// temporary realtime score for color feedback (based on distance to ideal radius)
function temporaryScoreForPoint(p) {
  const c = center();
  // guess ideal radius = median distance of collected points if possible, else distance from center
  if (points.length < 6) {
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    // map distance to score loosely (not used for final)
    return Math.max(0, 100 - Math.abs(d - (Math.min(canvas.width, canvas.height) * 0.35)) * 0.6);
  } else {
    // compute median radius of existing set
    const radii = points.map(q => Math.hypot(q.x - c.x, q.y - c.y)).sort((a, b) => a - b);
    const med = radii[Math.floor(radii.length / 2)];
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    const diff = Math.abs(d - med);
    return Math.max(0, 100 - diff * 2.2);
  }
}

// final score calculation (strict)
function computeFinalScore(pts) {
  // quick rejects:
  if (!pts || pts.length < minPointsForScore) return { score: 0, reason: 'Too few points' };

  // bounding box enclosure check (Option A)
  if (!boundingBoxContainsCenter(pts)) {
    return { score: 0, reason: 'Center not inside bounding box' };
  }

  // closure heuristic: allow some slack for touch (not strict closure)
  if (!closureHeuristic(pts)) {
    return { score: 0, reason: 'Drawing not closed enough' };
  }

  // fit circle
  const fit = fitCircleKasa(pts);
  if (!fit) return { score: 0, reason: 'Circle fit failed' };

  // compute RMS radial error
  const radii = pts.map(p => Math.hypot(p.x - fit.cx, p.y - fit.cy));
  const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
  let sumSq = 0;
  for (const r of radii) sumSq += (r - meanR) * (r - meanR);
  const rms = Math.sqrt(sumSq / radii.length);
  const relativeRms = rms / Math.max(meanR, 1); // normalized

  // angular coverage (we require decent angular coverage; eg: half circle or more)
  const coverage = angularCoverage(pts, { x: fit.cx, y: fit.cy }); // 0..1

  // strict scoring mapping:
  // if coverage < 0.6 => too incomplete => 0
  if (coverage < 0.6) return { score: 0, reason: 'Insufficient angular coverage' };

  // Map relativeRms to a circularity factor: 1 -> perfect, 0 -> very bad
  // Strict mapping: require relativeRms < ~0.08 for very good
  // circularityFactor = max(0, 1 - (relativeRms / 0.18))  // 0.18 chosen to be forgiving enough
  // make stricter:
  let circularityFactor = Math.max(0, 1 - (relativeRms / 0.12));
  // clamp
  circularityFactor = Math.min(1, circularityFactor);

  // coverageFactor increases score for near-full coverage (0.6..1 mapped to 0.5..1)
  const coverageFactor = 0.5 + 0.5 * Math.min(1, coverage / 1);

  // radius consistency multiplier (penalize jitter)
  // final score:
  let raw = circularityFactor * coverageFactor;
  // penalize if bounding box is very non-square (thin ellipse)
  let xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const bbW = Math.max(...xs) - Math.min(...xs);
  const bbH = Math.max(...ys) - Math.min(...ys);
  const aspect = Math.min(bbW, bbH) / Math.max(bbW, bbH);
  raw *= aspect; // aspect in (0,1] reduces score if shape stretched

  const finalScore = Math.round(Math.max(0, Math.min(1, raw)) * 100);

  // provide detailed reasons for debugging
  return {
    score: finalScore,
    details: {
      relativeRms: relativeRms.toFixed(3),
      coverage: (coverage * 100).toFixed(0) + '%',
      meanRadius: Math.round(meanR),
      aspect: aspect.toFixed(2)
    },
    reason: finalScore === 0 ? 'Failed circularity checks' : 'OK'
  };
}

// show result modal after attempt
function showResultModal() {
  const res = computeFinalScore(points);
  scoreValue.textContent = res.score + '%';
  if (res.details) {
    scoreDetails.innerHTML = `
      <div><strong>Mean radius:</strong> ${res.details.meanRadius}px</div>
      <div><strong>RMS error:</strong> ${res.details.relativeRms}</div>
      <div><strong>Coverage:</strong> ${res.details.coverage}</div>
      <div><strong>Aspect:</strong> ${res.details.aspect}</div>
    `;
  } else {
    scoreDetails.textContent = res.reason || '';
  }

  // color accent for score
  const c = colorForScore(res.score);
  scoreValue.style.color = c;

  showModal();
}

// initial draw
drawCrosshair();
