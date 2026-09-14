// compositionCalculate.js
// -----------------------------------------------------------------------------
// Entry point da Composição Coreográfica.
// Compartilha o MOTOR de cálculo do Performer Analyzer, mas não importa
// fpsCalculate.js porque esse arquivo é um controller de página acoplado aos
// IDs do Performer. A composição fornece seu próprio controller.
// -----------------------------------------------------------------------------

import { calculateExplosionPicos } from './explosionCalculator.js';
import {
  buildCompositionPayload,
  assertCompositionIsolation
} from './compositionAnalysisAdapter.js';
import {
  renderCompositionProfile,
  renderCompositionTimeline,
  destroyCompositionCharts
} from './compositionCharts.js';

const $ = id => document.getElementById(id);

const videoInput = $('videoInput');
const video = $('video');
const canvas = $('canvas');
const wrapper = $('videoCanvasWrapper');
const processBtn = $('processBtn');
const resetBtn = $('resetBtn');
const progressBar = $('progressBar');
const statusEl = $('status');
const fileName = $('fileName');
const sampleInfo = $('sampleInfo');
const videoUploader = $('videoUploader');
const results = $('results');
const feedbackSection = $('feedbackSection');

// Seleção de intervalo — mesmos contratos de ID do Performer Analyzer.
const timelineDetection = $('timelineDetection');
const timelinePlayhead = $('timelinePlayhead');
const timelineKeyframes = $('timelineKeyframes');
const timelineCurrent = $('timelineCurrent');
const timelineTotal = $('timelineTotal');
const timelineStartTime = $('timelineStartTime');
const timelineEndTime = $('timelineEndTime');
const timelineStartMarker = $('timelineStartMarker');
const timelineEndMarker = $('timelineEndMarker');
const timelineRangeTrack = $('timelineRangeTrack');
const timelineRangeSelection = $('timelineRangeSelection');
const timelineRangeLabel = $('timelineRangeLabel');

let selectedStartTime = 0;
let selectedEndTime = null;
let startTimeIndicator = null;
let endTimeIndicator = null;
let rangeEventsBound = false;

let landmarker = null;
let drawingUtils = null;
let processedFrames = [];
let previousKeypoints = null;

// Playback do esqueleto — mesma arquitetura do Performer Analyzer.
let detectionStartTime = null;
let playbackStarted = false;
let playbackCallbackActive = false;
let playbackGeneration = 0;
let lastDrawnFrameIndex = -1;

let lastRawAnalysis = null;
let lastCompositionPayload = null;
let feedbackMode = 'simplificado';
let objectUrl = null;

let fps = 30;
let frameDuration = 1 / 30;
let detectedConfig = {};
let preprocessReady = false;
let fpsDetectionSummary = null;

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function setProgress(v) {
  const p = Math.max(0, Math.min(100, Number(v) || 0));
  if (!progressBar) return;
  progressBar.style.width = `${p.toFixed(1)}%`;
  progressBar.textContent = `${p.toFixed(1)}%`;
}

function syncCanvasToVideo() {
  if (!video?.videoWidth || !video?.videoHeight || !canvas) return;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  if (wrapper) {
    wrapper.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    wrapper.style.width = '100%';
    wrapper.style.height = 'auto';
    wrapper.style.maxHeight = '70vh';
  }
}

function calcBodyScale(kp, previous = 1) {
  const l = kp?.[11], r = kp?.[12];
  if (!l || !r || (l.visibility ?? 0) < .4 || (r.visibility ?? 0) < .4) return previous;
  const d = Math.hypot(r.x-l.x, r.y-l.y, (r.z??0)-(l.z??0));
  if (d < .07) return previous;
  return Math.min(2, Math.max(.3, d / .20));
}

async function initializeLandmarker() {
  if (landmarker?.close) {
    await landmarker.close();
    landmarker = null;
  }

  if (!globalThis.FilesetResolver || !globalThis.PoseLandmarker || !globalThis.DrawingUtils) {
    throw new Error('MediaPipe Tasks Vision não foi carregado.');
  }

  const vision = await FilesetResolver.forVisionTasks(
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm'
  );

  landmarker = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'
    },
    runningMode: 'VIDEO',
    numPoses: 1
  });

  drawingUtils = new DrawingUtils(canvas.getContext('2d'));
}

function clearSkeleton() {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function drawFrame(frame) {
  const landmarks = frame?.stabilized;
  if (!landmarks || !canvas || !drawingUtils) {
    clearSkeleton();
    return;
  }

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Mesmo cálculo proporcional utilizado no Performer Analyzer.
  const referenceSize = Math.min(canvas.width, canvas.height);
  const scaleFactor = referenceSize / 640;
  const pointRadius = Math.max(3, 5 * scaleFactor);
  const lineThickness = Math.max(2, 4 * scaleFactor);

  drawingUtils.drawConnectors(
    landmarks,
    PoseLandmarker.POSE_CONNECTIONS,
    {
      color: '#6f42c1',
      lineWidth: lineThickness
    }
  );

  drawingUtils.drawLandmarks(
    landmarks,
    {
      color: '#FA33A1',
      fillColor: '#FA33A180',
      radius: pointRadius
    }
  );
}

// Busca por TEMPO REAL, não por índice.
// O Performer usa correctedTime/frameDuration; aqui preservamos a mesma base
// temporal, mas usamos os timestamps reais dos processedFrames para evitar
// drift quando há VFR, seeks ou frames sem pose.
function findNearestProcessedFrameIndex(mediaTime) {
  const n = processedFrames.length;
  if (!n) return -1;

  if (mediaTime < processedFrames[0].time - frameDuration * 0.75) return -1;
  if (mediaTime > processedFrames[n - 1].time + frameDuration * 0.75) return -1;

  let lo = 0, hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = Number(processedFrames[mid]?.time) || 0;
    if (t < mediaTime) lo = mid + 1;
    else if (t > mediaTime) hi = mid - 1;
    else return mid;
  }

  const a = Math.max(0, Math.min(n - 1, hi));
  const b = Math.max(0, Math.min(n - 1, lo));
  return Math.abs(processedFrames[a].time - mediaTime) <=
         Math.abs(processedFrames[b].time - mediaTime) ? a : b;
}

function drawSkeletonAtMediaTime(mediaTime, { force = false } = {}) {
  if (!processedFrames.length) {
    clearSkeleton();
    return;
  }

  const start = processedFrames[0].time;
  const end = processedFrames[processedFrames.length - 1].time;

  if (mediaTime < start - frameDuration || mediaTime > end + frameDuration) {
    lastDrawnFrameIndex = -1;
    clearSkeleton();
    return;
  }

  const idx = findNearestProcessedFrameIndex(mediaTime);
  if (idx < 0) {
    lastDrawnFrameIndex = -1;
    clearSkeleton();
    return;
  }

  if (!force && idx === lastDrawnFrameIndex) return;

  lastDrawnFrameIndex = idx;
  drawFrame(processedFrames[idx]);
}

function stopPlaybackSync() {
  playbackCallbackActive = false;
  playbackStarted = false;
  playbackGeneration++;
}

function videoFrameCallback(now, meta, generation) {
  if (!playbackCallbackActive || generation !== playbackGeneration) return;
  if (!playbackStarted || !processedFrames.length) return;

  // Base temporal idêntica ao frame realmente apresentado pelo player.
  // Isso evita sincronizar o esqueleto com `currentTime` atrasado entre paints.
  const mediaTime = Number(meta?.mediaTime);
  const t = Number.isFinite(mediaTime) ? mediaTime : video.currentTime;

  drawSkeletonAtMediaTime(t);
  updatePlayhead(t);

  if (playbackCallbackActive && !video.paused && !video.ended) {
    video.requestVideoFrameCallback((n, m) => videoFrameCallback(n, m, generation));
  }
}

function preparePlayback({ seekToRangeStart = true, autoplay = false } = {}) {
  stopPlaybackSync();

  if (!processedFrames.length || typeof video.requestVideoFrameCallback !== 'function') {
    if (processedFrames.length) drawSkeletonAtMediaTime(video.currentTime, { force: true });
    return;
  }

  detectionStartTime = processedFrames[0].time;
  playbackStarted = true;
  playbackCallbackActive = true;
  playbackGeneration++;
  const generation = playbackGeneration;

  if (seekToRangeStart) {
    video.currentTime = Math.max(0, detectionStartTime);
  }

  drawSkeletonAtMediaTime(video.currentTime, { force: true });

  if (autoplay) {
    video.play().catch(() => {});
  }

  if (!video.paused) {
    video.requestVideoFrameCallback((n, m) => videoFrameCallback(n, m, generation));
  }
}

function ensurePlaybackCallback() {
  if (!processedFrames.length || typeof video.requestVideoFrameCallback !== 'function') return;

  playbackStarted = true;
  playbackCallbackActive = true;
  playbackGeneration++;
  const generation = playbackGeneration;
  video.requestVideoFrameCallback((n, m) => videoFrameCallback(n, m, generation));
}


// ================= SELEÇÃO DO INTERVALO =================
// Espelha a mecânica usada pelo Performer Analyzer:
// • marcador inicial/final;
// • mouse + touch;
// • indicador flutuante;
// • limite mínimo de um frame;
// • atualização dos tempos e faixa selecionada.
function setupTimelineMarkers({ reset = true } = {}) {
  if (!video?.duration || !timelineStartMarker || !timelineEndMarker || !timelineRangeTrack) return;

  if (reset || selectedEndTime === null) {
    selectedStartTime = 0;
    selectedEndTime = video.duration;
  } else {
    selectedStartTime = Math.max(0, Math.min(selectedStartTime, video.duration));
    selectedEndTime = Math.max(selectedStartTime + frameDuration, Math.min(selectedEndTime, video.duration));
  }

  if (!startTimeIndicator) {
    startTimeIndicator = document.createElement('div');
    startTimeIndicator.className = 'time-indicator start-indicator';
    timelineRangeTrack.appendChild(startTimeIndicator);
  }
  if (!endTimeIndicator) {
    endTimeIndicator = document.createElement('div');
    endTimeIndicator.className = 'time-indicator end-indicator';
    timelineRangeTrack.appendChild(endTimeIndicator);
  }

  updateTimelineMarkers();

  // Bind somente uma vez: evita listeners duplicados quando novo vídeo é carregado.
  if (rangeEventsBound) return;
  rangeEventsBound = true;

  let isDragging = null;

  const dragClientX = e => {
    if (e.touches?.length) return e.touches[0].clientX;
    if (e.changedTouches?.length) return e.changedTouches[0].clientX;
    return e.clientX;
  };

  const handleDragMove = e => {
    if (!isDragging) return;
    if (e.cancelable) e.preventDefault();

    const rect = timelineRangeTrack.getBoundingClientRect();
    if (!rect.width) return;

    const clientX = dragClientX(e);
    const percent = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const time = percent * video.duration;
    const minGap = Math.max(frameDuration, 1 / 120);

    if (isDragging === 'start') {
      selectedStartTime = Math.max(0, Math.min(time, selectedEndTime - minGap));
      startTimeIndicator?.classList.add('dragging');
    } else {
      selectedEndTime = Math.min(video.duration, Math.max(time, selectedStartTime + minGap));
      endTimeIndicator?.classList.add('dragging');
    }

    updateTimelineMarkers();
    previewRangeBoundary(isDragging);
  };

  const stopDrag = () => {
    isDragging = null;
    startTimeIndicator?.classList.remove('dragging');
    endTimeIndicator?.classList.remove('dragging');
    document.removeEventListener('mousemove', handleDragMove);
    document.removeEventListener('mouseup', stopDrag);
    document.removeEventListener('touchmove', handleDragMove);
    document.removeEventListener('touchend', stopDrag);
    document.removeEventListener('touchcancel', stopDrag);
  };

  const startDrag = (which, e) => {
    isDragging = which;
    if (e.cancelable) e.preventDefault();
    document.addEventListener('mousemove', handleDragMove);
    document.addEventListener('mouseup', stopDrag);
    document.addEventListener('touchmove', handleDragMove, { passive: false });
    document.addEventListener('touchend', stopDrag);
    document.addEventListener('touchcancel', stopDrag);
  };

  timelineStartMarker.addEventListener('mousedown', e => startDrag('start', e));
  timelineEndMarker.addEventListener('mousedown', e => startDrag('end', e));
  timelineStartMarker.addEventListener('touchstart', e => startDrag('start', e), { passive: false });
  timelineEndMarker.addEventListener('touchstart', e => startDrag('end', e), { passive: false });

  // Teclado: acessibilidade e ajuste fino de um frame.
  const keyboardMove = (which, e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();

    const step = Math.max(frameDuration, 1 / 120);
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;

    if (which === 'start') {
      if (e.key === 'Home') selectedStartTime = 0;
      else if (e.key === 'End') selectedStartTime = Math.max(0, selectedEndTime - step);
      else selectedStartTime = Math.max(0, Math.min(selectedStartTime + dir * step, selectedEndTime - step));
    } else {
      if (e.key === 'End') selectedEndTime = video.duration;
      else if (e.key === 'Home') selectedEndTime = Math.min(video.duration, selectedStartTime + step);
      else selectedEndTime = Math.min(video.duration, Math.max(selectedEndTime + dir * step, selectedStartTime + step));
    }

    updateTimelineMarkers();
    previewRangeBoundary(which);
  };

  timelineStartMarker.addEventListener('keydown', e => keyboardMove('start', e));
  timelineEndMarker.addEventListener('keydown', e => keyboardMove('end', e));
}

function updateTimelineMarkers() {
  if (!video?.duration) return;

  const duration = video.duration || 1;
  const startPercent = (selectedStartTime / duration) * 100;
  const endPercent = ((selectedEndTime ?? duration) / duration) * 100;

  timelineStartMarker.style.left = `${startPercent}%`;
  timelineEndMarker.style.left = `${endPercent}%`;

  if (timelineRangeSelection) {
    timelineRangeSelection.style.left = `${startPercent}%`;
    timelineRangeSelection.style.width = `${Math.max(0, endPercent - startPercent)}%`;
  }

  if (timelineStartTime) timelineStartTime.textContent = `${selectedStartTime.toFixed(2)}s`;
  if (timelineEndTime) timelineEndTime.textContent = `${(selectedEndTime ?? duration).toFixed(2)}s`;
  if (timelineTotal) timelineTotal.textContent = `${duration.toFixed(2)}s`;

  if (startTimeIndicator) {
    startTimeIndicator.textContent = `${selectedStartTime.toFixed(2)}s`;
    startTimeIndicator.style.left = `${startPercent}%`;
  }
  if (endTimeIndicator) {
    endTimeIndicator.textContent = `${(selectedEndTime ?? duration).toFixed(2)}s`;
    endTimeIndicator.style.left = `${endPercent}%`;
  }

  const rangeDuration = Math.max(0, (selectedEndTime ?? duration) - selectedStartTime);
  if (timelineRangeLabel) {
    const full = selectedStartTime <= frameDuration && Math.abs((selectedEndTime ?? duration) - duration) <= frameDuration;
    timelineRangeLabel.textContent = full
      ? `Vídeo completo · ${rangeDuration.toFixed(2)}s`
      : `Trecho · ${rangeDuration.toFixed(2)}s`;
  }

  timelineStartMarker.setAttribute('aria-valuemin', '0');
  timelineStartMarker.setAttribute('aria-valuemax', String(selectedEndTime ?? duration));
  timelineStartMarker.setAttribute('aria-valuenow', selectedStartTime.toFixed(3));
  timelineStartMarker.setAttribute('aria-valuetext', `${selectedStartTime.toFixed(2)} segundos`);

  timelineEndMarker.setAttribute('aria-valuemin', String(selectedStartTime));
  timelineEndMarker.setAttribute('aria-valuemax', String(duration));
  timelineEndMarker.setAttribute('aria-valuenow', (selectedEndTime ?? duration).toFixed(3));
  timelineEndMarker.setAttribute('aria-valuetext', `${(selectedEndTime ?? duration).toFixed(2)} segundos`);
}

function previewRangeBoundary(which) {
  if (!video?.duration) return;
  const target = which === 'start' ? selectedStartTime : (selectedEndTime ?? video.duration);
  const safe = Math.max(0, Math.min(video.duration - 0.001, target));
  if (Math.abs(video.currentTime - safe) > Math.max(frameDuration, .02)) {
    video.currentTime = safe;
  }
  updatePlayhead(video.currentTime);
}

function updatePlayhead(time) {
  if (!video?.duration || !timelinePlayhead) return;
  const percent = Math.max(0, Math.min(100, (time / video.duration) * 100));
  timelinePlayhead.style.left = `${percent}%`;
  if (timelineCurrent) timelineCurrent.textContent = `${time.toFixed(2)}s`;
}

function renderKeyframesTimeline() {
  if (!timelineKeyframes || !video?.duration) return;
  timelineKeyframes.innerHTML = '';
  processedFrames.forEach(f => {
    const el = document.createElement('span');
    el.className = 'timeline-keyframe';
    el.style.left = `${Math.max(0, Math.min(100, (f.time / video.duration) * 100))}%`;
    timelineKeyframes.appendChild(el);
  });
}

video?.addEventListener('timeupdate', () => updatePlayhead(video.currentTime));

video?.addEventListener('seeked', () => {
  updatePlayhead(video.currentTime);
  // Quando pausado/arrastando a barra do player, o skeleton precisa mudar
  // imediatamente para o frame analisado correspondente.
  drawSkeletonAtMediaTime(video.currentTime, { force: true });
});

video?.addEventListener('play', () => {
  ensurePlaybackCallback();
});

video?.addEventListener('pause', () => {
  playbackCallbackActive = false;
  playbackGeneration++;
  drawSkeletonAtMediaTime(video.currentTime, { force: true });
});

video?.addEventListener('ended', () => {
  stopPlaybackSync();
  drawSkeletonAtMediaTime(video.currentTime, { force: true });
});

// ================= PRÉ-PROCESSAMENTO TEMPORAL =================
// Mesma lógica usada pelo Performer Analyzer para identificar FPS/timebase.
// A única adaptação é que este controller pertence à Composição Coreográfica.
async function preprocessVideoTimebase(videoEl) {
  setStatus('Pré-processando base temporal…');
  preprocessReady = false;
  fpsDetectionSummary = null;

  let lastMediaTime;
  let lastFrameNum;
  const durations = [];
  let frameNotSeeked = true;

  const MIN_FPS = 12;
  const MAX_FPS = 240;
  const MAX_SAMPLES = 120;
  const MIN_REQUIRED_SAMPLES = 40;

  const CANONICAL_FPS = [
    23.976, 24, 25, 29.97, 30,
    47.952, 48, 50, 59.94, 60,
    119.88, 120
  ];

  const snapToCanonical = measured => {
    for (const c of CANONICAL_FPS) {
      if (Math.abs(measured - c) / c <= 0.005) return c;
    }
    return measured;
  };

  // requestVideoFrameCallback precisa de frames efetivamente apresentados.
  // Preservamos o algoritmo do Performer e controlamos playback/mute apenas
  // durante esta etapa para garantir amostragem também na página de Composição.
  const oldMuted = videoEl.muted;
  const oldRate = videoEl.playbackRate;
  const oldTime = videoEl.currentTime;
  const wasPaused = videoEl.paused;

  videoEl.muted = true;
  videoEl.playbackRate = 1;

  const buildConfig = isVFR => {
    const mode = 'analysis'; // Composição é um processamento analítico/offline.
    return {
      fps,
      frameDuration,
      isVFR,
      motionThreshold: 0.0008 * (30 / fps),
      speedThreshold: 0.0005,
      stationaryThreshold: 0.0005,
      verySlowThreshold: 0.05,
      measNoise: mode === 'analysis' ? 0.008 : 0.012,
      procNoise: (() => {
        if (fps <= 24) return 0.003;
        if (fps >= 60) return 0.002;
        return 0.003 + (fps - 24) * (0.002 - 0.003) / (60 - 24);
      })(),
      zNoiseFactor: (() => {
        const baseAt24 = 6;
        const baseAt60 = 7.5;
        let base;
        if (fps <= 24) base = baseAt24;
        else if (fps >= 60) base = baseAt60;
        else base = baseAt24 + (fps - 24) * (baseAt60 - baseAt24) / (60 - 24);
        return mode === 'analysis' ? base : base + 1.5;
      })(),
      pauseTimeLimit: 2.0,
      pauseMicroLimit: (() => {
        if (fps <= 24) return 0.25;
        if (fps >= 60) return 0.40;
        if (fps <= 30) return 0.25 + (fps - 24) * (0.35 - 0.25) / (30 - 24);
        return 0.35 + (fps - 30) * (0.40 - 0.35) / (60 - 30);
      })(),
      pauseDramaticLimit: (() => {
        if (fps <= 24) return 0.25;
        if (fps >= 60) return 0.40;
        if (fps <= 30) return 0.25 + (fps - 24) * (0.35 - 0.25) / (30 - 24);
        return 0.35 + (fps - 30) * (0.40 - 0.35) / (60 - 30);
      })()
    };
  };

  const fallback = reason => {
    fps = 30;
    frameDuration = 1 / fps;
    const config = buildConfig(false);
    detectedConfig = config;
    preprocessReady = true;
    fpsDetectionSummary = {
      fps,
      frameDuration,
      isVFR: false,
      relStd: null,
      samples: durations.length,
      source: 'fallback',
      reason
    };
    renderFpsStatus();
    return { fps, frameDuration, config };
  };

  if (!videoEl || typeof videoEl.requestVideoFrameCallback !== 'function') {
    return fallback('requestVideoFrameCallback indisponível');
  }

  const result = await new Promise(async resolve => {
    let finished = false;
    let timeoutId = null;

    const finish = payload => {
      if (finished) return;
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      resolve(payload);
    };

    function ticker(_, meta) {
      if (lastMediaTime !== undefined && lastFrameNum !== undefined) {
        const dt = meta.mediaTime - lastMediaTime;
        const df = meta.presentedFrames - lastFrameNum;

        if (df > 0) {
          const dur = dt / df;
          const estFPS = 1 / dur;

          if (
            frameNotSeeked &&
            videoEl.playbackRate === 1 &&
            estFPS >= MIN_FPS &&
            estFPS <= MAX_FPS &&
            durations.length < MAX_SAMPLES
          ) {
            durations.push(dur);
          }
        }
      }

      lastMediaTime = meta.mediaTime;
      lastFrameNum = meta.presentedFrames;
      frameNotSeeked = true;

      if (durations.length >= MIN_REQUIRED_SAMPLES) {
        frameDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
        fps = snapToCanonical(1 / frameDuration);
        frameDuration = 1 / fps;

        const variance = durations.reduce(
          (acc, d) => acc + (d - frameDuration) ** 2,
          0
        ) / durations.length;
        const relStd = Math.sqrt(variance) / frameDuration;

        let isVFR = false;
        let regime = 'CFR estável';

        if (relStd > 0.25) {
          isVFR = true;
          regime = 'VFR';
          console.warn(
            `VFR detectado (desvio relativo ${(relStd * 100).toFixed(1)}%). ` +
            `Mantendo FPS médio ${fps.toFixed(3)} como referência nominal.`
          );
        } else if (relStd > 0.05) {
          regime = 'CFR com jitter';
          const canonical = snapToCanonical(fps);
          if (canonical !== fps) {
            fps = canonical;
            frameDuration = 1 / fps;
          }
        }

        const config = buildConfig(isVFR);
        detectedConfig = config;
        preprocessReady = true;
        fpsDetectionSummary = {
          fps,
          frameDuration,
          isVFR,
          relStd,
          samples: durations.length,
          source: 'requestVideoFrameCallback',
          regime
        };

        renderFpsStatus();
        finish({ fps, frameDuration, config });
        return;
      }

      videoEl.requestVideoFrameCallback(ticker);
    }

    const onSeeked = () => { frameNotSeeked = false; };
    videoEl.addEventListener('seeked', onSeeked);

    // Timeout defensivo: o Performer espera 40 amostras; aqui mantemos esse
    // critério e evitamos travar a UI em navegadores/codecs problemáticos.
    timeoutId = setTimeout(() => {
      videoEl.removeEventListener('seeked', onSeeked);

      if (durations.length >= 5) {
        frameDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
        fps = snapToCanonical(1 / frameDuration);
        frameDuration = 1 / fps;

        const variance = durations.reduce(
          (acc, d) => acc + (d - frameDuration) ** 2,
          0
        ) / durations.length;
        const relStd = Math.sqrt(variance) / frameDuration;
        const isVFR = relStd > 0.25;
        const config = buildConfig(isVFR);

        detectedConfig = config;
        preprocessReady = true;
        fpsDetectionSummary = {
          fps,
          frameDuration,
          isVFR,
          relStd,
          samples: durations.length,
          source: 'amostragem parcial',
          regime: isVFR ? 'VFR' : relStd > 0.05 ? 'CFR com jitter' : 'CFR estável'
        };

        renderFpsStatus();
        finish({ fps, frameDuration, config });
      } else {
        finish(fallback('amostras insuficientes'));
      }
    }, 4500);

    try {
      videoEl.currentTime = 0;
      await videoEl.play();
      videoEl.requestVideoFrameCallback(ticker);
    } catch (err) {
      console.warn('[fps] playback de pré-processamento bloqueado:', err);
      finish(fallback('playback de pré-processamento bloqueado'));
    }
  });

  videoEl.pause();
  try { videoEl.currentTime = oldTime; } catch (_) {}
  videoEl.muted = oldMuted;
  videoEl.playbackRate = oldRate;

  if (!wasPaused) {
    // Não retomamos automaticamente: carregar o vídeo não deve iniciar playback
    // após o pré-processamento.
  }

  setupTimelineMarkers({ reset: false });
  return result;
}

function renderFpsStatus() {
  const badge = document.getElementById('fpsDetectedBadge');
  const label = document.getElementById('fpsDetectedValue');
  if (!fpsDetectionSummary) {
    if (badge) badge.hidden = true;
    return;
  }

  const s = fpsDetectionSummary;
  const suffix = s.isVFR ? ' · VFR' : s.regime ? ` · ${s.regime}` : '';
  if (label) label.textContent = `${s.fps.toFixed(3)} FPS${suffix}`;
  if (badge) badge.hidden = false;

  setStatus(
    `Timebase detectada: ${s.fps.toFixed(3)} FPS ` +
    `(${s.frameDuration.toFixed(6)}s/frame)` +
    (s.relStd !== null ? ` · variação ${(s.relStd * 100).toFixed(1)}%` : '')
  );
}


async function seekTo(t) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = t;
    setTimeout(finish, 350);
  });
}

async function processVideo() {
  if (!video?.src || !Number.isFinite(video.duration)) {
    setStatus('Selecione um vídeo antes de iniciar.');
    return;
  }

  processBtn.disabled = true;
  destroyCompositionCharts();
  results.hidden = true;
  feedbackSection.hidden = true;
  setProgress(0);

  try {
    if (!preprocessReady) {
      setStatus('Aguardando identificação da base temporal do vídeo…');
      return;
    }

    setStatus(`Preparando análise em ${fps.toFixed(3)} FPS…`);
    await initializeLandmarker();
    syncCanvasToVideo();

    stopPlaybackSync();
    processedFrames = [];
    previousKeypoints = null;
    detectionStartTime = null;
    lastDrawnFrameIndex = -1;
    lastRawAnalysis = null;
    lastCompositionPayload = null;
    clearSkeleton();

    const duration = video.duration;

    // Mesma semântica do Performer Analyzer: valida o intervalo e faz snap
    // dos marcadores à grade temporal nativa estimada.
    const rawStartTime = selectedStartTime;
    const rawEndTime = selectedEndTime ?? duration;

    if (rawStartTime >= rawEndTime || rawStartTime < 0 || rawEndTime > duration) {
      setStatus('Intervalo inválido. Restaurando o vídeo completo.');
      selectedStartTime = 0;
      selectedEndTime = duration;
      updateTimelineMarkers();
    }

    const startTime = Math.max(
      0,
      Math.round(selectedStartTime / frameDuration) * frameDuration
    );
    const endTime = Math.min(
      duration,
      Math.round((selectedEndTime ?? duration) / frameDuration) * frameDuration
    );

    // Atualiza os controles visuais com os limites realmente usados.
    selectedStartTime = startTime;
    selectedEndTime = endTime;
    updateTimelineMarkers();

    const totalFrames = Math.max(
      1,
      Math.round((endTime - startTime) / frameDuration) + 1
    );

    // Mesmo bootstrap do Performer Analyzer:
    // inicializa bodyScaleEMA pela mediana dos primeiros frames válidos,
    // evitando ~400ms iniciais de convergência artificial.
    let bodyScaleEMA = 1.0;
    const BOOTSTRAP_FRAMES = Math.min(10, totalFrames);
    const bootstrapSamples = [];

    for (let i = 0; i < BOOTSTRAP_FRAMES; i++) {
      const t = Math.min(endTime, startTime + i * frameDuration);
      await seekTo(t);

      const bootstrapTs = i + 1;
      const res = landmarker.detectForVideo(video, bootstrapTs);
      const kp = res.landmarks?.[0];
      if (!kp) continue;

      const l = kp[11], r = kp[12];
      if (!l || !r || (l.visibility ?? 0) < .4 || (r.visibility ?? 0) < .4) continue;

      const dx = r.x - l.x;
      const dy = r.y - l.y;
      const dz = (r.z ?? 0) - (l.z ?? 0);
      const d = Math.hypot(dx, dy, dz);
      if (d < .07) continue;

      const raw = d / .20;
      bootstrapSamples.push(Math.min(Math.max(raw, .3), 2.0));
    }

    if (bootstrapSamples.length) {
      const sorted = bootstrapSamples.slice().sort((a,b)=>a-b);
      bodyScaleEMA = sorted[Math.floor(sorted.length / 2)];
    }

    if (detectedConfig.isVFR) {
      console.warn(
        `[composition-range] VFR: amostragem uniforme pelo FPS médio ${fps.toFixed(3)} ` +
        `no trecho ${startTime.toFixed(2)}s–${endTime.toFixed(2)}s.`
      );
    }

    // Mesmo contrato temporal do Performer: bootstrap usa 1..N e o loop
    // principal começa acima dessa faixa, mantendo timestamps positivos e crescentes.
    const MEDIAPIPE_TIMESTAMP_OFFSET = BOOTSTRAP_FRAMES + 1;

    for (let i = 0; i < totalFrames; i++) {
      const t = Math.min(endTime, startTime + i * frameDuration);
      await seekTo(t);

      const effectiveTime = detectedConfig.isVFR ? video.currentTime : t;
      const ts = Math.round(t * 1000) + MEDIAPIPE_TIMESTAMP_OFFSET;
      const res = landmarker.detectForVideo(video, ts);
      const kp = res.landmarks?.[0];
      if (!kp) {
        if (i % 3 === 0) setProgress((i + 1) / totalFrames * 100);
        continue;
      }

      if (detectionStartTime === null) detectionStartTime = effectiveTime;

      const rawScale = calcBodyScale(kp, bodyScaleEMA);
      bodyScaleEMA = .15 * rawScale + .85 * bodyScaleEMA;

      const frame = {
        time: effectiveTime,
        stabilized: kp,
        bodyScale: bodyScaleEMA
      };
      processedFrames.push(frame);
      previousKeypoints = kp;

      // Preview durante análise: o vídeo acabou de ser posicionado em `t`,
      // portanto este desenho corresponde ao frame corporal que está na tela.
      if (i % Math.max(1, Math.round(totalFrames / 160)) === 0) {
        drawFrame(frame);
        setProgress((i + 1) / totalFrames * 100);
      }
    }

    if (processedFrames.length < 10) {
      throw new Error('Poucos frames válidos para análise. Verifique enquadramento e iluminação.');
    }

    if (Math.abs(processedFrames.length - totalFrames) > totalFrames * .05) {
      console.warn(
        `[range-integrity] amostrados ${processedFrames.length}/${totalFrames} frames ` +
        `(${((processedFrames.length / totalFrames) * 100).toFixed(1)}%). ` +
        `Possível perda de pose no intervalo selecionado.`
      );
    }

    setStatus('Construindo a leitura coreográfica…');

    // MOTOR COMPARTILHADO — uma única execução.
    // explosionCalculator.js permanece intacto.
    const rawAnalysis = calculateExplosionPicos(
      processedFrames,
      frameDuration,
      {
        ...detectedConfig,
        analysisOffsetTime: startTime,
        analysisRangeEndTime: endTime
      }
    );

    if (!rawAnalysis) throw new Error('O motor não retornou uma análise válida.');
    lastRawAnalysis = rawAnalysis;

    // FAN-OUT exclusivo da Composição: não envia o payload aos charts do Performer.
    const composition = buildCompositionPayload(rawAnalysis, processedFrames, {
      fps,
      frameDuration,
      analysisOffsetTime: startTime,
      analysisRangeEndTime: endTime
    });

    const isolationErrors = assertCompositionIsolation(composition);
    if (isolationErrors.length) {
      throw new Error(`Payload de composição inválido: ${isolationErrors.join('; ')}`);
    }

    lastCompositionPayload = composition;

    renderKeyframesTimeline();
    if (timelineDetection) {
      timelineDetection.style.left = `${(detectionStartTime / duration) * 100}%`;
    }

    // Reposiciona o player no início real do trecho e prepara a sincronização
    // skeleton ↔ frame de vídeo. Não inicia autoplay.
    preparePlayback({ seekToRangeStart: true, autoplay: false });
    updatePlayhead(detectionStartTime);

    renderCompositionProfile(composition);
    renderCompositionTimeline(composition);
    renderHeightCards(composition);
    renderPhraseCards(composition);
    renderSummary(composition);
    renderFeedback(composition, feedbackMode);

    sampleInfo.textContent = `${composition.evidence.sampleCount} amostras válidas`;
    results.hidden = false;
    feedbackSection.hidden = false;
    setProgress(100);
    setStatus(
      `Análise concluída · trecho ${startTime.toFixed(2)}s–${endTime.toFixed(2)}s ` +
      `(${(endTime - startTime).toFixed(2)}s).`
    );
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });

    console.debug('[composition] integração concluída', {
      sharedCalculator: true,
      rawPreserved: !!lastRawAnalysis,
      payload: composition.__udxPayload
    });
  } catch (err) {
    console.error('[composition]', err);
    setStatus(`Não foi possível concluir: ${err?.message ?? err}`);
  } finally {
    processBtn.disabled = false;
  }
}

function renderHeightCards(payload) {
  const el = $('heightCards');
  if (!el) return;
  const items = [
    ['Baixo', payload.levels.baixo],
    ['Médio', payload.levels.medio],
    ['Alto', payload.levels.alto]
  ];
  el.innerHTML = items.map(([label, value]) => `
    <div class="composition-height-card">
      <b>${value.toFixed(0)}%</b>
      <span>${label}</span>
    </div>
  `).join('');
}

function renderPhraseCards(payload) {
  const el = $('phraseCards');
  if (!el) return;
  el.innerHTML = payload.phrases.slice(0, 12).map(p => `
    <div class="composition-phrase-card">
      <b>Frase ${String(p.index).padStart(2, '0')}</b>
      <small>${p.start.toFixed(1)}s – ${p.end.toFixed(1)}s · ${p.duration.toFixed(1)}s</small>
    </div>
  `).join('');
}

function renderSummary(payload) {
  const M = payload.metrics;
  const map = [
    ['Diversidade de movimentos', M.diversidade],
    ['Variação de níveis', M.niveis],
    ['Variação espacial', M.espaco],
    ['Articulação de frases', M.frases],
    ['Densidade coreográfica', M.densidade],
    ['Contraste', M.contraste]
  ];
  const sorted = map.slice().sort((a,b)=>a[1]-b[1]);
  const weak = sorted[0], strong = sorted.at(-1);

  const label = $('profileLabel');
  if (label) {
    label.textContent = M.complexidade >= 70
      ? 'Composição de alta variedade'
      : M.complexidade >= 45
        ? 'Composição moderadamente variada'
        : 'Composição concentrada';
  }

  const summary = $('profileSummary');
  if (summary) {
    const r = payload.range;
    summary.innerHTML = `
      <div class="composition-summary-line"><strong>Trecho analisado:</strong> ${r.start.toFixed(2)}s–${r.end.toFixed(2)}s (${r.duration.toFixed(2)}s).</div>
      <div class="composition-summary-line"><strong>Recurso mais presente:</strong> ${strong[0]}.</div>
      <div class="composition-summary-line"><strong>Maior oportunidade de criação:</strong> ${weak[0]}.</div>
      <div class="composition-summary-line"><strong>Complexidade do trecho:</strong> ${M.complexidade.toFixed(0)} / 100.</div>
    `;
  }
}

function levelWord(v) {
  return v >= 70 ? 'forte' : v >= 45 ? 'moderada' : 'contida';
}

function evaluationMarkup(payload) {
  const E = payload?.evaluation;
  if (!E) return '';

  const scale = E.escala.map(b => `
    <span class="composition-score-scale__item ${E.score >= b.min && E.score <= b.max ? 'is-current' : ''}">
      <b>${b.min.toFixed(0)}–${Math.floor(b.max)}</b><small>${b.rotulo}</small>
    </span>`).join('');

  const criteria = E.criteria.map(c => `
    <div class="composition-score-row">
      <div class="composition-score-row__label"><strong>${c.nome}</strong><small>Peso ${c.peso}% · ${c.faixa}</small></div>
      <div class="composition-score-row__bar"><span style="width:${Math.max(0,Math.min(100,c.score)).toFixed(1)}%"></span></div>
      <b>${c.score.toFixed(0)}</b>
    </div>`).join('');

  const strengths = (E.pontosFortes ?? []).map((s,i)=>`
    <article class="composition-strength-card">
      <div class="composition-strength-card__top">
        <span>${String(i+1).padStart(2,'0')}</span>
        <div><small>${s.destaque}</small><strong>${s.nome}</strong></div>
        <b>${s.score.toFixed(0)}</b>
      </div>
      <p>${s.descricao}</p>
      <div class="composition-strength-card__preserve"><b>Como preservar:</b> ${s.preservar}</div>
    </article>`).join('');

  return `
    <section class="composition-classification-card">
      <span class="composition-eyebrow">Classificação da composição</span>
      <h3>${E.classificacao?.titulo ?? 'Composição Coreográfica'}</h3>
      <strong>${E.classificacao?.subtitulo ?? ''}</strong>
      <p>${E.classificacao?.descricao ?? ''}</p>
    </section>

    <section class="composition-score-card" aria-label="Avaliação da composição">
      <div class="composition-score-card__hero">
        <div><span class="composition-eyebrow">Avaliação do trecho</span><h4>${E.faixa}</h4><p>${E.resumo}</p></div>
        <div class="composition-score-card__score"><strong>${E.score.toFixed(0)}</strong><span>/100</span></div>
      </div>
      <div class="composition-score-scale">${scale}</div>
      <div class="composition-score-breakdown">${criteria}</div>
      <p class="composition-score-note">
        A pontuação é pedagógica e considera apenas o trecho selecionado. Valor menor não significa coreografia ruim:
        repetição, groove, pausa, sustain e economia de movimento podem ser escolhas estéticas válidas.
      </p>
    </section>

    <section class="composition-strengths">
      <div class="composition-strengths__head">
        <span class="composition-eyebrow">Pontos fortes</span>
        <h4>O que já funciona bem neste trecho</h4>
        <p>Estes recursos podem servir como base para novas versões da coreografia.</p>
      </div>
      <div class="composition-strengths__grid">${strengths}</div>
    </section>
  `;
}

function renderFeedback(payload, mode = 'simplificado') {
  const el = $('compositionFeedback');
  if (!el) return;

  const M = payload.metrics;
  const T = payload.topics ?? {};
  const r = payload.range;

  const entries = [
    ['diversidade', M.diversidade],
    ['niveis', M.niveis],
    ['espaco', M.espaco],
    ['frases', M.frases],
    ['densidade', M.densidade],
    ['contraste', M.contraste]
  ].sort((a,b)=>a[1]-b[1]);

  const weakest = entries[0];
  const strongest = entries.at(-1);
  const evalCard = evaluationMarkup(payload);
  const name = k => T[k]?.nome ?? k;
  const meaning = k => T[k]?.significado ?? '';
  const train = k => T[k]?.treino ?? '';

  if (mode === 'especialista') {
    el.innerHTML = `
      ${evalCard}
      <div class="composition-feedback-block">
        <h4>Trecho avaliado</h4>
        <p>Esta leitura considera somente <strong>${r.start.toFixed(2)}s–${r.end.toFixed(2)}s</strong>, com ${r.duration.toFixed(2)}s. Se você selecionou um recorte, os valores não representam o vídeo inteiro.</p>
      </div>
      <div class="composition-feedback-block">
        <h4>Pontos fortes observados</h4>
        <ul>
          ${(payload.evaluation?.pontosFortes ?? []).map(s => `<li><strong>${s.nome} (${s.score.toFixed(0)}/100):</strong> ${s.descricao}</li>`).join('')}
        </ul>
      </div>

      <div class="composition-feedback-block">
        <h4>Leitura por tópico</h4>
        <div class="composition-topic-grid">
          ${entries.map(([k,v])=>`
            <article class="composition-topic-card">
              <div class="composition-topic-card__head"><strong>${name(k)}</strong><span>${v.toFixed(1)}/100</span></div>
              <p>${meaning(k)}</p>
              <small><b>Atividade-base:</b> ${train(k)}</small>
            </article>`).join('')}
        </div>
      </div>
      <div class="composition-feedback-block">
        <h4>Como interpretar</h4>
        <p>Valor alto significa que o recurso aparece com força no trecho — não que ele seja automaticamente melhor. Em danças urbanas, repetição, groove, pausa, bounce, rock, sustain e economia de movimento podem ser escolhas estéticas importantes. Use os índices para enxergar decisões de composição, não como nota de certo ou errado.</p>
      </div>`;
    return;
  }

  if (mode === 'dicas') {
    const tips = [];
    if (M.diversidade < 55) tips.push(['Vocabulário','ampliar possibilidades sem perder identidade','Escolha uma frase de 8 tempos e crie 3 versões: mude direção, amplitude e família de movimento. Preserve o groove para manter sua assinatura.']);
    if (M.niveis < 55) tips.push(['Níveis','explorar baixo, médio e alto','Dance a mesma ideia em três alturas e monte uma versão final alternando pelo menos duas delas.']);
    if (M.espaco < 55) tips.push(['Deslocamento','ampliar ocupação espacial','Repita uma sequência em linha reta, diagonal e curva. Depois escolha a trajetória que melhor conversa com o estilo e a música.']);
    if (M.frases < 55) tips.push(['Fraseado','deixar blocos e transições mais claros','Organize duas frases de 8 tempos. Termine uma com freeze, pose ou sustain e inicie a outra com direção ou dinâmica diferente.']);
    if (M.contraste < 55) tips.push(['Contraste','criar momentos memoráveis','Construa dois blocos opostos: rápido × sustentado, grande × pequeno, pesado × leve ou cheio × vazio.']);
    if (M.densidade > 78) tips.push(['Respiro','evitar pressão constante','Insira 2 ou 4 tempos com pausa, groove, sustain ou deslocamento simples antes de voltar ao bloco mais carregado.']);
    else if (M.densidade < 32) tips.push(['Densidade','adicionar informação sem poluir','Acrescente uma camada secundária — braços, direção, nível ou detalhe de torso — mantendo a base principal.']);
    if (!tips.length) tips.push(['Refinamento','preservar equilíbrio e ampliar intenção','Crie uma versão B do trecho mantendo a estrutura e alterando só uma variável: direção, nível, tamanho ou dinâmica.']);

    el.innerHTML = `
      ${evalCard}
      <div class="composition-feedback-block">
        <h4>Prioridade do treino</h4>
        <p>O recurso menos presente neste trecho é <strong>${name(weakest[0])}</strong>. Use isso como ponto de partida, não como obrigação. Em Hip Hop, House, Popping, Locking e Breaking, a escolha precisa continuar coerente com groove, musicalidade e intenção.</p>
      </div>
      <div class="composition-feedback-block">
        <h4>Plano prático</h4>
        <div class="composition-training-grid">
          ${tips.map((t,i)=>`
            <article class="composition-training-card">
              <span class="composition-training-card__num">${String(i+1).padStart(2,'0')}</span>
              <div><strong>${t[0]}</strong><p><b>Objetivo:</b> ${t[1]}.</p><p><b>Atividade:</b> ${t[2]}</p></div>
            </article>`).join('')}
        </div>
      </div>
      <div class="composition-feedback-block">
        <h4>O que preservar durante os testes</h4>
        <ul>
          ${(payload.evaluation?.pontosFortes ?? []).map(s => `<li><strong>${s.nome}:</strong> ${s.descricao}</li>`).join('')}
        </ul>
        <p>Ao aplicar as atividades sugeridas, tente ampliar a composição sem apagar os recursos que já estão funcionando.</p>
      </div>

      <div class="composition-feedback-block">
        <h4>Como comparar evolução</h4>
        <p>Trabalhe 1 ou 2 tópicos por sessão. Grave novamente o mesmo trecho, mantenha o mesmo range e compare os gráficos. Isso ajuda a perceber se a mudança veio realmente da decisão coreográfica treinada.</p>
      </div>`;
    return;
  }

  el.innerHTML = `
    ${evalCard}
    <div class="composition-feedback-block">
      <h4>O que este resultado mostra</h4>
      <p>A análise considera somente <strong>${r.start.toFixed(2)}s–${r.end.toFixed(2)}s</strong>. Neste recorte, o perfil foi classificado como <strong>${payload.evaluation?.classificacao?.titulo ?? 'Composição Coreográfica'}</strong>, com variedade estrutural <strong>${levelWord(M.complexidade)}</strong>.</p>
    </div>
    <div class="composition-feedback-block">
      <h4>Ponto forte do trecho</h4>
      <p><strong>${name(strongest[0])}</strong> aparece com mais força. ${meaning(strongest[0])}</p>
    </div>
    <div class="composition-feedback-block">
      <h4>O que pode ser explorado</h4>
      <p><strong>${name(weakest[0])}</strong> aparece menos neste recorte. ${meaning(weakest[0])}</p>
      <p><b>Exercício simples:</b> ${train(weakest[0])}</p>
    </div>
    <div class="composition-feedback-block">
      <h4>Níveis do corpo</h4>
      <p>Baixo ${payload.levels.baixo.toFixed(0)}%, médio ${payload.levels.medio.toFixed(0)}% e alto ${payload.levels.alto.toFixed(0)}%. Use a timeline para localizar exatamente onde as alturas mudam dentro do trecho escolhido.</p>
    </div>`;
}

function resetAll() {
  stopPlaybackSync();
  destroyCompositionCharts();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;

  video.pause();
  video.removeAttribute('src');
  video.load();

  clearSkeleton();
  lastDrawnFrameIndex = -1;
  detectionStartTime = null;
  previousKeypoints = null;
  if (videoInput) videoInput.value = '';
  if (fileName) fileName.textContent = 'Selecionar vídeo da coreografia';
  if (videoUploader) {
    videoUploader.classList.remove('is-hidden');
    videoUploader.removeAttribute('aria-hidden');
  }
  if (sampleInfo) sampleInfo.textContent = 'Sem análise';

  processedFrames = [];
  lastRawAnalysis = null;
  lastCompositionPayload = null;
  preprocessReady = false;
  detectedConfig = {};
  fpsDetectionSummary = null;
  fps = 30;
  frameDuration = 1 / 30;
  renderFpsStatus();
  selectedStartTime = 0;
  selectedEndTime = null;
  if (timelineKeyframes) timelineKeyframes.innerHTML = '';
  if (timelineDetection) timelineDetection.style.left = '0%';
  if (timelinePlayhead) timelinePlayhead.style.left = '0%';
  if (timelineRangeSelection) {
    timelineRangeSelection.style.left = '0%';
    timelineRangeSelection.style.width = '100%';
  }
  if (timelineStartTime) timelineStartTime.textContent = '0.00s';
  if (timelineEndTime) timelineEndTime.textContent = '0.00s';
  if (timelineTotal) timelineTotal.textContent = '0.00s';
  if (timelineCurrent) timelineCurrent.textContent = '0.00s';
  if (timelineRangeLabel) timelineRangeLabel.textContent = 'Vídeo completo';
  results.hidden = true;
  feedbackSection.hidden = true;
  processBtn.disabled = true;
  setProgress(0);
  setStatus('Aguardando um vídeo.');
}

videoInput?.addEventListener('change', () => {
  const f = videoInput.files?.[0];
  if (!f) return;

  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(f);
  video.src = objectUrl;
  fileName.textContent = f.name;

  if (videoUploader) {
    videoUploader.classList.add('is-hidden');
    videoUploader.setAttribute('aria-hidden', 'true');
  }

  setStatus('Carregando vídeo…');

  video.onloadedmetadata = async () => {
    syncCanvasToVideo();
    selectedStartTime = 0;
    selectedEndTime = video.duration;
    setupTimelineMarkers({ reset: true });
    updatePlayhead(0);

    processBtn.disabled = true;
    preprocessReady = false;
    setStatus('Vídeo carregado. Identificando FPS e base temporal…');

    try {
      const result = await preprocessVideoTimebase(video);
      detectedConfig = result?.config ?? detectedConfig;
      processBtn.disabled = !preprocessReady;

      if (preprocessReady) {
        setStatus(
          `Vídeo pronto · ${video.duration.toFixed(1)}s · ` +
          `${fps.toFixed(3)} FPS. Ajuste o trecho ou analise o vídeo completo.`
        );
      }
    } catch (err) {
      console.error('[fps] falha no pré-processamento temporal:', err);
      preprocessReady = false;
      processBtn.disabled = true;
      setStatus('Não foi possível identificar a base temporal do vídeo.');
    }
  };
});

processBtn?.addEventListener('click', processVideo);
resetBtn?.addEventListener('click', resetAll);

document.addEventListener('click', e => {
  const b = e.target.closest('[data-composition-mode]');
  if (!b) return;

  feedbackMode = b.dataset.compositionMode;
  document.querySelectorAll('[data-composition-mode]').forEach(x => {
    const active = x === b;
    x.classList.toggle('is-active', active);
    x.setAttribute('aria-pressed', String(active));
  });

  if (lastCompositionPayload) renderFeedback(lastCompositionPayload, feedbackMode);
});
