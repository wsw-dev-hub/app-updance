/* Rhythm Worker v10.7 — temporal beat-grid sync
   Detector offline sem dependências externas.
   Estratégia: envelope multibanda aproximado -> onset strength -> autocorrelação -> fase -> beat snapping.
   É intencionalmente conservador: retorna confidence/stability em vez de fingir certeza. */

self.onmessage = (event) => {
  try {
    const { samples, sampleRate } = event.data || {};
    if (!(samples instanceof Float32Array)) throw new Error('PCM inválido.');
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('Sample rate inválido.');
    const duration = samples.length / sampleRate;
    if (duration <= 0) throw new Error('Áudio vazio.');

    postProgress(8, 'Preparando sinal');
    // Não existe limite máximo de duração no aplicativo. Para manter a análise
    // viável em músicas longas, reduzimos apenas a taxa usada pelo detector;
    // o arquivo inteiro continua sendo analisado.
    const targetRate = adaptiveAnalysisRate(sampleRate, duration);
    const mono = resampleAverage(samples, sampleRate, targetRate);

    postProgress(24, 'Extraindo transientes');
    const { onset, fps } = buildOnsetEnvelope(mono, targetRate);
    if (onset.length < 16) throw new Error('Áudio curto demais para estimar o ritmo.');

    postProgress(50, 'Estimando andamento');
    const tempo = estimateTempo(onset, fps);

    postProgress(70, 'Alinhando grade de beats');
    const beats = trackBeats(onset, fps, tempo.bpm, duration);
    if (beats.length < 4) throw new Error('Não foi possível formar uma grade rítmica confiável.');

    postProgress(84, 'Validando regularidade temporal');

    postProgress(90, 'Calculando confiança');
    const stats = beatStats(beats, tempo.bpm);
    const confidence = Math.max(0, Math.min(1,
      0.58 * tempo.confidence + 0.42 * stats.stability
    ));

    const half = tempo.bpm / 2 >= 45 ? tempo.bpm / 2 : null;
    const dbl  = tempo.bpm * 2 <= 240 ? tempo.bpm * 2 : null;
    const tempoCandidates = uniqueCandidates([
      ...tempo.candidates,
      half ? { bpm: half, score: tempo.score * 0.74, relation: 'half' } : null,
      dbl  ? { bpm: dbl,  score: tempo.score * 0.69, relation: 'double' } : null
    ].filter(Boolean));

    postProgress(100, 'Análise concluída');
    self.postMessage({
      type: 'result',
      result: {
        duration,
        bpm: round2(stats.bpm || tempo.bpm),
        confidence: round3(confidence),
        tempoStability: round3(stats.stability),
        beats: beats.map(round3),
        beatIntervals: stats.intervals.map(round3),
        tempoCandidates: tempoCandidates.slice(0, 6).map(c => ({ bpm: round2(c.bpm), score: round3(c.score), relation: c.relation || 'candidate' })),
        analysisVersion: 'v10.7-temporal-grid-energy-flux-autocorr'
      }
    });
  } catch (error) {
    self.postMessage({ type: 'error', message: error?.message || String(error) });
  }
};


function adaptiveAnalysisRate(sampleRate, duration) {
  let desired = 22050;
  if (duration > 30 * 60) desired = 11025;
  else if (duration > 10 * 60) desired = 16000;
  return Math.min(desired, sampleRate);
}

function postProgress(value, message) { self.postMessage({ type: 'progress', value, message }); }
function round2(v){ return Math.round(v * 100) / 100; }
function round3(v){ return Math.round(v * 1000) / 1000; }

function resampleAverage(input, inRate, outRate) {
  if (inRate === outRate) return input.slice();
  const ratio = inRate / outRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let sum = 0, n = 0;
    for (let j = a; j < b && j < input.length; j++) { sum += input[j]; n++; }
    out[i] = n ? sum / n : 0;
  }
  return out;
}

function buildOnsetEnvelope(samples, sr) {
  const hop = 256;
  const frame = 1024;
  const fps = sr / hop;
  const nFrames = Math.max(1, Math.floor((samples.length - frame) / hop) + 1);
  const raw = new Float32Array(nFrames);
  let lpLow = 0, lpMid = 0;
  const aLow = Math.exp(-2 * Math.PI * 180 / sr);
  const aMid = Math.exp(-2 * Math.PI * 2200 / sr);
  let prevLow = 0, prevMid = 0, prevHigh = 0;

  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    let eLow = 0, eMid = 0, eHigh = 0;
    for (let i = 0; i < frame; i++) {
      const x = samples[start + i] || 0;
      lpLow = aLow * lpLow + (1 - aLow) * x;
      lpMid = aMid * lpMid + (1 - aMid) * x;
      const low = lpLow;
      const mid = lpMid - lpLow;
      const high = x - lpMid;
      eLow += low * low; eMid += mid * mid; eHigh += high * high;
    }
    eLow = Math.log1p(eLow / frame * 1800);
    eMid = Math.log1p(eMid / frame * 1300);
    eHigh = Math.log1p(eHigh / frame * 900);
    const dLow = Math.max(0, eLow - prevLow);
    const dMid = Math.max(0, eMid - prevMid);
    const dHigh = Math.max(0, eHigh - prevHigh);
    raw[f] = 0.48 * dLow + 0.34 * dMid + 0.18 * dHigh;
    prevLow = eLow; prevMid = eMid; prevHigh = eHigh;
  }

  // Limiar adaptativo por média local + retificação.
  const onset = new Float32Array(nFrames);
  const radius = Math.max(4, Math.round(fps * 0.22));
  let sum = 0;
  for (let i = 0; i < nFrames; i++) {
    const add = i + radius;
    const rem = i - radius - 1;
    if (add < nFrames) sum += raw[add];
    if (rem >= 0) sum -= raw[rem];
    const left = Math.max(0, i - radius), right = Math.min(nFrames - 1, i + radius);
    const mean = sum / Math.max(1, right - left + 1);
    onset[i] = Math.max(0, raw[i] - mean * 1.08);
  }

  // Suavização muito curta e normalização robusta.
  const sm = new Float32Array(nFrames);
  let max = 1e-9;
  for (let i = 0; i < nFrames; i++) {
    sm[i] = (onset[i] + (onset[i-1]||0) * .55 + (onset[i+1]||0) * .55) / 2.1;
    if (sm[i] > max) max = sm[i];
  }
  for (let i = 0; i < nFrames; i++) sm[i] /= max;
  return { onset: sm, fps };
}

function estimateTempo(onset, fps) {
  const minBpm = 55, maxBpm = 200;
  const minLag = Math.max(1, Math.floor(fps * 60 / maxBpm));
  const maxLag = Math.min(onset.length - 2, Math.ceil(fps * 60 / minBpm));
  const scores = [];
  let best = { lag: minLag, score: -Infinity };

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0, energyA = 0, energyB = 0;
    for (let i = lag; i < onset.length; i++) {
      const a = onset[i], b = onset[i-lag];
      corr += a*b; energyA += a*a; energyB += b*b;
    }
    let score = corr / Math.sqrt(Math.max(1e-12, energyA * energyB));
    const bpm = 60 * fps / lag;
    // Prior leve, não dominante, para resolver parte da ambiguidade half/double.
    const prior = Math.exp(-Math.pow((bpm - 105) / 75, 2));
    score *= 0.90 + 0.10 * prior;
    scores.push({ lag, bpm, score });
    if (score > best.score) best = { lag, bpm, score };
  }

  scores.sort((a,b) => b.score - a.score);
  const candidates = [];
  for (const s of scores) {
    if (candidates.every(c => Math.abs(c.bpm - s.bpm) > 3.5)) candidates.push({ bpm:s.bpm, score:s.score });
    if (candidates.length >= 8) break;
  }
  const second = candidates[1]?.score || 0;
  const separation = Math.max(0, best.score - second);
  const confidence = Math.max(0, Math.min(1, best.score * 0.82 + separation * 1.8));
  return { bpm: best.bpm, lag: best.lag, score: best.score, confidence, candidates };
}

function trackBeats(onset, fps, bpm, duration) {
  const interval = 60 / bpm;
  const lag = interval * fps;
  const phaseSteps = Math.max(1, Math.round(lag));
  let bestPhase = 0, bestScore = -1;
  for (let p = 0; p < phaseSteps; p++) {
    let score = 0;
    for (let x = p; x < onset.length; x += lag) {
      const i = Math.round(x);
      score += (onset[i]||0) + 0.45*(onset[i-1]||0) + 0.45*(onset[i+1]||0);
    }
    if (score > bestScore) { bestScore = score; bestPhase = p; }
  }

  const beats = [];
  const snapRadius = Math.max(1, Math.round(lag * 0.16));
  let predicted = bestPhase;
  let lastFrame = -Infinity;
  while (predicted / fps < duration + interval * .2) {
    const center = Math.round(predicted);
    let bestI = center, peak = -1;
    for (let i = center - snapRadius; i <= center + snapRadius; i++) {
      if (i < 0 || i >= onset.length) continue;
      const continuityPenalty = lastFrame > -Infinity ? Math.abs((i - lastFrame) - lag) / lag : 0;
      const score = onset[i] - 0.18 * continuityPenalty;
      if (score > peak) { peak = score; bestI = i; }
    }
    if (bestI > lastFrame + lag * .55) {
      const t = bestI / fps;
      if (t >= 0 && t <= duration) beats.push(t);
      lastFrame = bestI;
    }
    predicted += lag;
  }
  return beats;
}

function beatStats(beats, fallbackBpm) {
  const intervals = [];
  for (let i=1;i<beats.length;i++) {
    const d = beats[i]-beats[i-1];
    if (d > .15 && d < 2) intervals.push(d);
  }
  if (!intervals.length) return { bpm:fallbackBpm, stability:0, intervals:[] };
  const sorted = intervals.slice().sort((a,b)=>a-b);
  const med = sorted[Math.floor(sorted.length/2)];
  const dev = intervals.map(x=>Math.abs(x-med)).sort((a,b)=>a-b);
  const mad = dev[Math.floor(dev.length/2)] || 0;
  const stability = Math.max(0, Math.min(1, 1 - (mad / Math.max(.001, med)) * 3.6));
  return { bpm: 60/med, stability, intervals };
}

function uniqueCandidates(list) {
  const out=[];
  for (const c of list.sort((a,b)=>b.score-a.score)) {
    if (!Number.isFinite(c.bpm)) continue;
    if (out.every(x=>Math.abs(x.bpm-c.bpm)>2.5)) out.push(c);
  }
  return out;
}
