// Import dos módulos de explosão
import { calculateExplosionPicos } from './explosionCalculator.js';
import { routeAnalysisPayloads, assertPayloadIsolation } from './analysisPayloadRouter.js';
import { renderExplosionChart, renderEffortDoughnut, renderOverlapChart, renderEffortRadar,
         renderPostureEventChart/*, renderIntensityChart */, renderOscillationChart, renderFundamentalsChart } from './explosionChart.js';
import { mountEffortFeedback } from './effortFeedback.js';   // ← NOVO         
import { mountExplosionFeedback } from './explosionFeedback.js';   // ← feedback por segmento (par do renderExplosionChart) 
import { mountFundamentalsFeedback } from './fundamentalsFeedback.js';
import { augmentFundamentalsReport } from './drawFundamentals.js';   // rodada 12: Rolls e Fragmentação   // ← NOVO (N2) feedback textual + notas dos fundamentos
// scoreReport importado dentro de fundamentalsFeedback.js — mounter é a única
// superfície pública consumida por fpsCalculate.js (paridade com effortFeedback).       

// ── OBJETIVO ALMEJADO da coreografia ────────────────────────────────────────
// Fonte de verdade migrou para o <select id="choreoProfileSelect">: o `value`
// de cada <option> JÁ É a chave canônica. Não há mapa rótulo→chave a manter.

// Espelho declarado do catálogo de effortFeedback.js. Se lá for adicionado ou
// removido um perfil, este Set precisa acompanhar — auditPerfilOptions() falha
// ruidosamente no boot quando os dois divergem.
const PERFIS_FEEDBACK = new Set([
  'equilibrado',
  'percussivo',
  'fluido_lirico',
  'contido_minimal',
  'denso_dramatico', 
  'agil'
]);

// Ponte para perfis expostos na UI antes de existirem no catálogo.
// 'agil_leve' = rápido + leve; o vizinho mais próximo em cadência é
// 'percussivo' (rápido + acentuado), que difere no eixo do peso.
// Alternativa conservadora: mapear para 'equilibrado' (leitura neutra, porém
// idêntica à da opção Equilibrado). Remover a entrada assim que a chave for
// implementada — e incluí-la em PERFIS_FEEDBACK acima.
const ALIAS_PERFIL = {
  agil_leve: 'agil'
};

const PERFIL_PADRAO      = 'equilibrado';   // precisa casar com o <option selected>
const PERFIL_STORAGE_KEY = 'udx:choreoProfile';

let objetivoAlvo      = PERFIL_PADRAO;  // estado corrente, sincronizado com o <select>
let lastExplosionData = null;           // resultado bruto completo
let lastAnalysisPayloads = null;         // projeções independentes {quality, explosion}

// ================= DOM =================
const videoInput = document.getElementById('videoInput');
const processBtn = document.getElementById('processBtn');
const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const statusEl = document.getElementById('status');
const progressBar = document.getElementById('progressBar');
const wrapper = document.getElementById('videoCanvasWrapper');

const timelineDetection = document.getElementById('timelineDetection');
const timelinePlayhead = document.getElementById('timelinePlayhead');
const timelineKeyframes = document.getElementById('timelineKeyframes');
const timelineCurrent = document.getElementById('timelineCurrent');
const timelineTotal = document.getElementById('timelineTotal');
const timelineStartTime = document.getElementById('timelineStartTime');
const timelineEndTime = document.getElementById('timelineEndTime');
const timelineStartMarker = document.getElementById('timelineStartMarker');
const timelineEndMarker = document.getElementById('timelineEndMarker');

// Novo toggle para destaque lateral
const sideColorToggle = document.getElementById('sideColorToggle');
// Dropdown de perfil coreográfico (alimenta mountEffortFeedback)
const choreoProfileSelect = document.getElementById('choreoProfileSelect');
// Indicadores de tempo destacados (criados dinamicamente)
let startTimeIndicator = null;
let endTimeIndicator = null;
// Rodada 14: os ouvintes dos marcadores são ligados UMA vez (antes, a cada vídeo
// carregado somava-se um novo conjunto — N vídeos = N 'udx:range' por arraste).
let timelineMarkersBound = false;

// ================= CONFIG =================
let fps = 30;
let frameDuration = 1 / 30;
//let DEBUG_MODE = false;
//let STABILIZATION_ENABLED = true;
let SIDE_COLOR_ENABLED = false; // Novo estado global para cores laterais

// ================= ESTADO =================
let landmarker = null;
let drawingUtils = null;
let processedFrames = [];
let previousKeypoints = null;
let detectionStartTime = null;
let playbackStarted = false;
let preprocessReady = false; // Declaração corrigida – evita ReferenceError

let selectedStartTime = 0;
let selectedEndTime = null;

// ── Rodada 9 — vínculo opcional com a página (sorteador) ─────────────────────
// window.udxAnalysisGate (opcional): função da página que libera ou não a
// análise. Sem ela (página Fundamentos) o comportamento é o original.
// Eventos emitidos em document:
//   'udx:range'          trecho atual na grade de quadros (mesmo snap de processVideo)
//   'udx:analysis-start' a análise começou
//   'udx:analysis-error' a análise falhou antes de terminar
//   'udx:analysis'       a análise terminou ({ explosionData, range })
let udxProcessing = false;
function udxGateAllows() {
  return typeof window.udxAnalysisGate !== 'function' || window.udxAnalysisGate() === true;
}
function udxCurrentRange() {
  const duration = video.duration || 0;
  let s = selectedStartTime ?? 0;
  let e = selectedEndTime ?? duration;
  if (s >= e || s < 0 || e > duration) { s = 0; e = duration; }   // mesma regra de processVideo
  const out = {
    startSec: Math.max(0, Math.round(s / frameDuration) * frameDuration),
    endSec:   Math.min(duration, Math.round(e / frameDuration) * frameDuration)
  };
  // Rodada 27 (aditivo): com plano, a duração do vídeo e as faixas de
  // aquecimento (antes) e descarte (depois) que a timeline mostra.
  const plano = udxPlan();
  if (plano) {
    out.videoSec    = duration;
    out.planSec     = plano.durSec;
    // mesmo snap de processVideo (amostraInicio) para o início do aquecimento
    out.warmStartSec = Math.max(0, Math.round((out.startSec - plano.warmSec) / frameDuration) * frameDuration);
    // resto menor que 1 quadro depois do trecho não é faixa (fim na grade)
    out.tailEndSec   = udxTailEnd(out.endSec, plano, duration);
    out.fits        = duration + 1e-6 >= plano.durSec && Math.abs((out.endSec - out.startSec) - plano.durSec) <= 1.5 * frameDuration;
  }
  return out;
}
function udxEmitRange() {
  if (!video.duration) return;
  document.dispatchEvent(new CustomEvent('udx:range', { detail: udxCurrentRange() }));
}
// ── Rodada 27 — plano de trecho da página (opcional) ────────────────────────
// window.udxRangePlan(): { durSec, warmSec, tailSec } | null. Com plano, o
// trecho tem a duração do sorteio (durSec, fixa): arrastar qualquer marcador
// ou usar o teclado DESLOCA o trecho inteiro dentro do vídeo. warmSec antes do
// início são processados como aquecimento (não entram no relatório) e tailSec
// depois do fim são só mostrados (descartados). Sem a função (página
// Fundamentos), marcadores e processamento seguem como antes.
function udxPlan() {
  if (typeof window.udxRangePlan !== 'function') return null;
  const p = window.udxRangePlan();
  const d = Number(p && p.durSec);
  if (!(d > 0)) return null;
  return { durSec: d, warmSec: Math.max(0, Number(p.warmSec) || 0), tailSec: Math.max(0, Number(p.tailSec) || 0) };
}
// Posiciona o trecho do plano a partir de `inicio` (s), preso ao vídeo.
// Vídeo mais curto que o plano: trecho = vídeo inteiro (a página bloqueia).
function udxPlaceWindow(inicio, plano) {
  const dur = video.duration || 0;
  if (!plano || !dur) return;
  if (dur < plano.durSec) { selectedStartTime = 0; selectedEndTime = dur; return; }
  // Comprimento na grade de quadros: o número inteiro de quadros mais próximo
  // da duração do sorteio (em 29,97 fps, 15 s = 450 quadros = 15,015 s) — o
  // processVideo amostra exatamente esse trecho, sem ±1 quadro entre posições.
  const L = udxPlanLen(plano, dur);
  // início mínimo = aquecimento completo, quando o vídeo tem folga para ele;
  // início na grade de quadros (o mesmo snap de processVideo)
  const hi = dur - L, lo = Math.min(plano.warmSec, hi);
  let s = Math.max(lo, Math.min(Number(inicio) || 0, hi));
  s = Math.round(s / frameDuration) * frameDuration;
  if (s > hi + 1e-9) s -= frameDuration;
  if (s < 0) s = 0;
  selectedStartTime = s;
  selectedEndTime = s + L;
}
function udxTailEnd(fim, plano, dur) {
  const t1 = Math.min(dur, fim + plano.tailSec);
  return t1 - fim < frameDuration - 1e-9 ? fim : t1;
}
function udxPlanLen(plano, dur) {
  let n = Math.round(plano.durSec / frameDuration);
  if (n * frameDuration > dur + 1e-9) n = Math.floor(dur / frameDuration + 1e-9);
  return n * frameDuration;
}
// A página chama quando o plano muda (novo sorteio, tempo alterado, consumo).
window.udxApplyRangePlan = () => {
  if (!video.duration || udxProcessing) return;
  const plano = udxPlan();
  if (plano) {
    const naGrade = Number.isFinite(selectedStartTime) && (selectedEndTime ?? 0) > 0;
    udxPlaceWindow(naGrade && Math.abs((selectedEndTime - selectedStartTime) - udxPlanLen(plano, video.duration)) < 1e-6
      ? selectedStartTime
      : Math.max(selectedStartTime || 0, plano.warmSec), plano);
  }
  updateTimelineMarkers();
  udxEmitRange();
};

// A página chama quando a trava muda (sorteio, troca de vídeo ou de trecho).
window.udxSyncProcessButton = () => {
  if (preprocessReady && !udxProcessing) processBtn.disabled = !udxGateAllows();
};

// 🔴 CONTROLE DE LOOP (equivalente ao destroy do esqueleto)
let playbackCallbackActive = false;
let detectedConfig = {}; // ✅ CORREÇÃO 1: armazena config calibrado por FPS

// ================= UI =================
//debugToggle.onchange = e => DEBUG_MODE = e.target.checked;
//stabilizationToggle.onchange = e => STABILIZATION_ENABLED = e.target.checked;

// Novo evento para o toggle de cores laterais
sideColorToggle.onchange = e => {
  SIDE_COLOR_ENABLED = e.target.checked;
  // Força redesenho imediato do frame atual (se estiver em playback)
  if (playbackStarted && detectionStartTime !== null) {
    const currentTime = video.currentTime - detectionStartTime;
    const idx = Math.floor(currentTime / frameDuration);
    if (idx >= 0 && idx < processedFrames.length) {
      drawFrame(processedFrames[idx]);
    }
  }
};

// ================= PERFIL COREOGRÁFICO =================
// Resolve a escolha da UI para uma chave que EXISTE no catálogo de feedback.
// Ordem: chave direta → alias declarado → padrão. Nunca devolve undefined,
// então mountEffortFeedback jamais recebe um objetivo inexistente.
// Log: resolução via alias declarado é comportamento esperado (correspondência
// UI ↔ catálogo permanente) e sai como debug. Só o cair no padrão — chave
// desconhecida SEM ponte — permanece como warn, por ser sintoma de divergência
// entre HTML e catálogo que auditPerfilOptions() deveria ter capturado no boot.
function resolvePerfilFeedback(valor) {
  if (PERFIS_FEEDBACK.has(valor)) return valor;

  const alias = ALIAS_PERFIL[valor];
  if (alias && PERFIS_FEEDBACK.has(alias)) {
    console.debug(
      `[perfil] "${valor}" resolvido por alias declarado para "${alias}".`
    );
    return alias;
  }

  console.warn(`[perfil] "${valor}" desconhecido; aplicando "${PERFIL_PADRAO}".`);
  return PERFIL_PADRAO;
}

// Teste de consistência em runtime: toda <option> precisa resolver para uma
// chave real (direta ou via alias). É o detector da divergência HTML ↔ catálogo,
// que de outra forma só apareceria como texto de feedback errado.
function auditPerfilOptions() {
  const orfas = Array.from(choreoProfileSelect.options)
    .map(o => o.value)
    .filter(v => !PERFIS_FEEDBACK.has(v) && !Object.hasOwn(ALIAS_PERFIL, v));

  if (orfas.length) {
    console.error(
      `[perfil] <option> sem correspondência no catálogo: ${orfas.join(', ')}. ` +
      `Implemente a chave em effortFeedback.js (e replique em PERFIS_FEEDBACK) ` +
      `ou declare um alias.`
    );
  }

  // Alias apontando para chave inexistente é pior que alias ausente:
  // resolveria para o padrão sem ninguém perceber.
  const aliasQuebrados = Object.entries(ALIAS_PERFIL)
    .filter(([, destino]) => !PERFIS_FEEDBACK.has(destino))
    .map(([o, d]) => `${o}→${d}`);

  if (aliasQuebrados.length) {
    console.error(`[perfil] alias para chave inexistente: ${aliasQuebrados.join(', ')}.`);
  }
}

function lerPerfilPersistido() {
  try { return localStorage.getItem(PERFIL_STORAGE_KEY); }
  catch (_) { return null; }   // navegação privada / storage bloqueado
}

function initChoreoProfile() {
  if (!choreoProfileSelect) return;   // página sem o controle → mantém o padrão

  auditPerfilOptions();

  // Preferência salva só é aplicada se ainda existir no <select>: evita
  // "perfil fantasma" quando uma opção é renomeada ou removida.
  const salvo = lerPerfilPersistido();
  const existeNoSelect = salvo !== null &&
    Array.from(choreoProfileSelect.options).some(o => o.value === salvo);

  objetivoAlvo = existeNoSelect ? salvo : choreoProfileSelect.value;
  choreoProfileSelect.value = objetivoAlvo;

  choreoProfileSelect.addEventListener('change', e => {
    objetivoAlvo = e.target.value;
    try { localStorage.setItem(PERFIL_STORAGE_KEY, objetivoAlvo); } catch (_) { /* storage off */ }

    // Remonta o feedback SEM reprocessar. Sem isto, o <select> exibiria um
    // perfil e o texto abaixo continuaria referente ao anterior.
    if (!lastAnalysisPayloads) return;
    try {
      mountEffortFeedback('effortFeedback', lastAnalysisPayloads.quality,
                          resolvePerfilFeedback(objetivoAlvo));
      mountExplosionFeedback('explosionFeedback', lastAnalysisPayloads.explosion,
                             resolvePerfilFeedback(objetivoAlvo));
    } catch (err) {
      console.error('[perfil] falha ao remontar o feedback:', err?.message ?? err);
    }
  });
}
initChoreoProfile();

// ================= MEDIAPIPE =================
async function initializeLandmarker() {
  // Destrói o landmarker anterior antes de recriar.
  // O grafo interno do MediaPipe em modo VIDEO mantém estado de timestamps —
  // reutilizá-lo entre vídeos causa "Packet timestamp mismatch" porque o grafo
  // rejeita timestamps menores que o último recebido.
  if (landmarker) {
    landmarker.close();
    landmarker = null;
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

// ================= GEOMETRIA =================
function syncCanvasToVideo() {
  if (!video.videoWidth || !video.videoHeight) return;

  const videoWidth = video.videoWidth;
  const videoHeight = video.videoHeight;

  canvas.width = videoWidth;
  canvas.height = videoHeight;

  canvas.style.width = '100%';
  canvas.style.height = '100%';

  const wrapper = document.getElementById('videoCanvasWrapper');
  if (wrapper) {
    wrapper.style.aspectRatio = `${videoWidth} / ${videoHeight}`;
    wrapper.style.width = '100%';
    wrapper.style.height = 'auto';
    wrapper.style.maxHeight = '70vh';
  }
}

// ================= CONFIGURAÇÃO DOS MARCADORES =================
function setupTimelineMarkers() {
  if (!video.duration) return;

  selectedStartTime = 0;
  selectedEndTime = video.duration;
  // Rodada 27: com plano, o trecho nasce com a duração do sorteio, começando
  // depois do aquecimento (ou no início, se o vídeo não tiver folga)
  { const plano = udxPlan(); if (plano) udxPlaceWindow(plano.warmSec, plano); }

  // Cria indicadores de tempo destacados
  if (!startTimeIndicator) {
    startTimeIndicator = document.createElement('div');
    startTimeIndicator.className = 'time-indicator start-indicator';
    timelineStartMarker.parentElement.appendChild(startTimeIndicator);
  }
  if (!endTimeIndicator) {
    endTimeIndicator = document.createElement('div');
    endTimeIndicator.className = 'time-indicator end-indicator';
    timelineEndMarker.parentElement.appendChild(endTimeIndicator);
  }

  updateTimelineMarkers();
  udxEmitRange();   // rodada 9: trecho volta ao vídeo inteiro

  if (timelineMarkersBound) return;   // rodada 14: ouvintes já ligados (estado é de módulo)
  timelineMarkersBound = true;

  let isDragging = null;

  const handleDragMove = (e, isTouch = false) => {
    if (!isDragging) return;
    e.preventDefault();

    const clientX = isTouch ? e.touches[0].clientX : e.clientX;
    const rect = timelineDetection.parentElement.getBoundingClientRect();
    const percent = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const time = percent * video.duration;

    // Rodada 27: com plano, os dois marcadores arrastam o trecho inteiro
    const plano = udxPlan();
    if (plano) {
      udxPlaceWindow(isDragging === 'start' ? time : time - plano.durSec, plano);
      updateTimelineMarkers();
      if (startTimeIndicator) startTimeIndicator.classList.add('dragging');
      if (endTimeIndicator) endTimeIndicator.classList.add('dragging');
      return;
    }

    if (isDragging === 'start') {
      selectedStartTime = Math.min(time, selectedEndTime - frameDuration);
      timelineStartMarker.style.left = `${percent * 100}%`;
      if (startTimeIndicator) {
        startTimeIndicator.textContent = selectedStartTime.toFixed(2) + 's';
        startTimeIndicator.style.left = `${percent * 100}%`;
        startTimeIndicator.classList.add('dragging');
      }
    } else if (isDragging === 'end') {
      selectedEndTime = Math.max(time, selectedStartTime + frameDuration);
      timelineEndMarker.style.left = `${percent * 100}%`;
      if (endTimeIndicator) {
        endTimeIndicator.textContent = selectedEndTime.toFixed(2) + 's';
        endTimeIndicator.style.left = `${percent * 100}%`;
        endTimeIndicator.classList.add('dragging');
      }
    }

    updateTimelineMarkers();
  };

  const onMouseMove = (e) => handleDragMove(e, false);
  const onMouseUp = () => {
    if (isDragging) udxEmitRange();   // rodada 9: fim do arraste = trecho novo
    isDragging = null;
    if (startTimeIndicator) startTimeIndicator.classList.remove('dragging');
    if (endTimeIndicator) endTimeIndicator.classList.remove('dragging');
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onMouseUp);
  };

  timelineStartMarker.addEventListener('mousedown', (e) => {
    isDragging = 'start';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  });

  timelineEndMarker.addEventListener('mousedown', (e) => {
    isDragging = 'end';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  });

  const onTouchMove = (e) => handleDragMove(e, true);
  const onTouchEnd = () => {
    if (isDragging) udxEmitRange();   // rodada 9: fim do arraste = trecho novo
    isDragging = null;
    if (startTimeIndicator) startTimeIndicator.classList.remove('dragging');
    if (endTimeIndicator) endTimeIndicator.classList.remove('dragging');
    document.removeEventListener('touchmove', onTouchMove);
    document.removeEventListener('touchend', onTouchEnd);
    document.removeEventListener('touchcancel', onTouchEnd);
  };

  timelineStartMarker.addEventListener('touchstart', (e) => {
    isDragging = 'start';
    document.addEventListener('touchmove', onTouchMove);
    document.addEventListener('touchend', onTouchEnd);
    document.addEventListener('touchcancel', onTouchEnd);
  });

  timelineEndMarker.addEventListener('touchstart', (e) => {
    isDragging = 'end';
    document.addEventListener('touchmove', onTouchMove);
    document.addEventListener('touchend', onTouchEnd);
    document.addEventListener('touchcancel', onTouchEnd);
  });

  // Rodada 14: teclado nos marcadores (role="slider" no HTML). Setas = 1 quadro
  // (Shift + seta ou PageUp/PageDown = 1 s), Home/End = extremos. Mesmos limites
  // do arraste (início < fim − 1 quadro); cada tecla é um trecho confirmado.
  const onMarkerKey = (which) => (e) => {
    if (!video.duration) return;
    let alvo = which === 'start' ? selectedStartTime : selectedEndTime;
    const passo = e.shiftKey ? 1 : frameDuration;
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowDown':  alvo -= passo; break;
      case 'ArrowRight': case 'ArrowUp':   alvo += passo; break;
      case 'PageDown': alvo -= 1; break;
      case 'PageUp':   alvo += 1; break;
      case 'Home':     alvo = 0; break;
      case 'End':      alvo = video.duration; break;
      default: return;
    }
    e.preventDefault();
    // Rodada 27: com plano, as teclas deslocam o trecho inteiro (Home = início
    // do vídeo, End = trecho encostado no fim)
    const plano = udxPlan();
    if (plano) {
      const ini = e.key === 'Home' ? 0 : e.key === 'End' ? video.duration - plano.durSec
                : selectedStartTime + (alvo - (which === 'start' ? selectedStartTime : selectedEndTime));
      udxPlaceWindow(ini, plano);
      updateTimelineMarkers();
      udxEmitRange();
      return;
    }
    if (which === 'start') selectedStartTime = Math.max(0, Math.min(alvo, selectedEndTime - frameDuration));
    else selectedEndTime = Math.min(video.duration, Math.max(alvo, selectedStartTime + frameDuration));
    updateTimelineMarkers();
    udxEmitRange();
  };
  timelineStartMarker.addEventListener('keydown', onMarkerKey('start'));
  timelineEndMarker.addEventListener('keydown', onMarkerKey('end'));
}

function updateTimelineMarkers() {
  const duration = video.duration || 1;
  const startPercent = (selectedStartTime / duration) * 100;
  const endPercent = (selectedEndTime / duration) * 100;

  timelineStartMarker.style.left = `${startPercent}%`;
  timelineEndMarker.style.left = `${endPercent}%`;

  if (timelineStartTime) timelineStartTime.textContent = selectedStartTime.toFixed(2) + 's';
  if (timelineEndTime)   timelineEndTime.textContent = selectedEndTime.toFixed(2) + 's';
  if (timelineTotal)     timelineTotal.textContent = duration.toFixed(2) + 's';

  if (startTimeIndicator) {
    startTimeIndicator.textContent = selectedStartTime.toFixed(2) + 's';
    startTimeIndicator.style.left = `${startPercent}%`;
  }
  if (endTimeIndicator) {
    endTimeIndicator.textContent = selectedEndTime.toFixed(2) + 's';
    endTimeIndicator.style.left = `${endPercent}%`;
  }
  udxRenderPlanBands(duration);
}

// Rodada 27: faixas de aquecimento (antes do trecho) e de descarte (depois),
// criadas só quando há plano; sem plano ficam ocultas (ou nem existem).
let udxBandWarm = null, udxBandTail = null;
function udxRenderPlanBands(duration) {
  const plano = udxPlan();
  const track = timelineStartMarker && timelineStartMarker.parentElement;
  if (!track) return;
  if (!plano || !video.duration) {
    if (udxBandWarm) udxBandWarm.hidden = true;
    if (udxBandTail) udxBandTail.hidden = true;
    return;
  }
  const faixa = (cls, rotulo) => {
    const el = document.createElement('div');
    el.className = 'timeline-band ' + cls;
    el.setAttribute('aria-hidden', 'true');
    el.title = rotulo;
    track.insertBefore(el, track.firstChild);
    return el;
  };
  if (!udxBandWarm) udxBandWarm = faixa('timeline-band--warmup', 'Aquecimento: processado, fora do relatório');
  if (!udxBandTail) udxBandTail = faixa('timeline-band--tail', 'Depois do trecho: descartado');
  const pct = t => (t / duration) * 100;
  const w0 = Math.max(0, selectedStartTime - plano.warmSec), t1 = udxTailEnd(selectedEndTime, plano, duration);
  udxBandWarm.hidden = !(selectedStartTime - w0 > 1e-6);
  udxBandWarm.style.left = pct(w0) + '%';
  udxBandWarm.style.width = pct(selectedStartTime - w0) + '%';
  udxBandTail.hidden = !(t1 - selectedEndTime > 1e-6);
  udxBandTail.style.left = pct(selectedEndTime) + '%';
  udxBandTail.style.width = pct(t1 - selectedEndTime) + '%';
}

// ================= PRÉ-PROCESSAMENTO TEMPORAL =================
async function preprocessVideoTimebase(video) {
  statusEl.textContent = 'Pré-processando base temporal...';

  let lastMediaTime;
  let lastFrameNum;
  let durations = [];
  let frameNotSeeked = true;

  // 🔴 cancela loop anterior (destroy semântico)
  playbackCallbackActive = false;

  const MIN_FPS = 12;   // cobre stop-motion e pipelines lentos
  const MAX_FPS = 240;  // cobre HFR 119,88 e slow-mo 240 fps de smartphones
  const MAX_SAMPLES = 120;

  // Taxas canônicas broadcast — se fps detectado cair em tolerância ±0,5%,
  // faz snap para o valor exato. Evita drift acumulado em vídeos longos
  // (23,976 vs 24,000 gera 24 ms de deriva a cada 60 s).
  const CANONICAL_FPS = [23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60, 119.88, 120];
  const snapToCanonical = (measured) => {
    for (const c of CANONICAL_FPS) {
      if (Math.abs(measured - c) / c <= 0.005) return c;
    }
    return measured;
  };

  return new Promise(resolve => {
    function ticker(_, meta) {
      if (lastMediaTime !== undefined && lastFrameNum !== undefined) {
        const dt = meta.mediaTime - lastMediaTime;
        const df = meta.presentedFrames - lastFrameNum;

        if (df > 0) {
          const dur = dt / df;
          const estFPS = 1 / dur;

          if (
            frameNotSeeked &&
            video.playbackRate === 1 &&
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

      if (durations.length >= 40) {
        frameDuration = durations.reduce((a, b) => a + b) / durations.length;
        fps = snapToCanonical(1 / frameDuration);
        frameDuration = 1 / fps; // reconsolida após snap para manter identidade fps × frameDuration

        // Nova validação: verifica variância para fallback em FPS irregular
        //const variance = durations.reduce((acc, d) => acc + (d - frameDuration)**2, 0) / durations.length;
        // SUBSTITUIR as duas linhas por:
        const variance = durations.reduce((acc, d) => acc + (d - frameDuration)**2, 0) / durations.length;
        const relStd   = Math.sqrt(variance) / frameDuration;

        // Três regimes distintos:
        //   relStd ≤ 5%   → CFR estável (float ou inteiro) — usa fps detectado
        //   5% < relStd ≤ 25% → CFR com jitter de encoder — snap para canônico mais próximo
        //   relStd > 25%  → VFR verdadeiro — assume dt por frame no calculator
        let isVFR = false;
        if (relStd > 0.25) {
          console.warn(
            `VFR detectado (desvio relativo ${(relStd*100).toFixed(1)}%). ` +
            `Mantendo fps médio ${fps.toFixed(3)} como referência nominal; ` +
            `dt real por frame será usado no calculator.`
          );
          isVFR = true; // fps/frameDuration permanecem nos valores médios detectados
        } else if (relStd > 0.05) {
          // Jitter moderado: força snap canônico se ainda não foi feito
          const canonical = snapToCanonical(fps);
          if (canonical !== fps) {
            fps = canonical;
            frameDuration = 1 / fps;
          }
        }
        // relStd ≤ 5%: nenhuma ação, já convergiu para o valor real

        preprocessReady = true;

        statusEl.textContent =
          `Timebase detectada: ${fps.toFixed(3)} FPS (${frameDuration.toFixed(6)}s/frame)`;

        setupTimelineMarkers();

        // Novo: gera config calibrado baseado em FPS (ativar toggle de mode no script principal)
        const mode = document.getElementById('analysisModeToggle')?.checked ? 'analysis' : 'live';
        const config = {
          fps,                                        // ← NOVO: fps real passado ao calculador
          frameDuration,                              // ← NOVO: frameDuration real junto
          isVFR,                // ← consumido no calculator para escolher entre clamp CFR e clamp mediano
          motionThreshold:      0.0008 * (30 / fps), // Escala com FPS
          //speedThreshold:       0.0005 * (30 / fps),
          //stationaryThreshold:  0.0005 * (30 / fps),  // ← NOVO: escala igual ao speedThreshold
          // Speed/stationary comparam contra velocidade em u/s (saída do Kalman),
          // que já é fps-invariante. Escalar por (30/fps) introduz dependência
          // artificial de fps na detecção de pausa. motionThreshold permanece
          // escalado porque compara contra deslocamento por frame (não u/s).
          speedThreshold:       0.0005,
          stationaryThreshold:  0.0005,
          verySlowThreshold:    0.05,
          measNoise: mode === 'analysis' ? 0.008 : 0.012,

          // Interpolação contínua entre âncoras 24 fps → 0,003 e 60 fps → 0,002.
          // Em 29,97 gera ~0,0028 (antes: 0,003 — subestimava fps real).
          // Em 59,94 gera ~0,0020 (antes: 0,002 — inalterado).
          procNoise: (() => {
            if (fps <= 24) return 0.003;
            if (fps >= 60) return 0.002;
            return 0.003 + (fps - 24) * (0.002 - 0.003) / (60 - 24);
          })(),

          // zNoiseFactor: interpolação linear entre 24 fps (base) e 60 fps (pico),
          // com offset fixo pelo modo (analysis −1 vs live +1).
          zNoiseFactor: (() => {
            const baseAt24 = 6;
            const baseAt60 = 7.5;
            let base;
            if (fps <= 24) base = baseAt24;
            else if (fps >= 60) base = baseAt60;
            else base = baseAt24 + (fps - 24) * (baseAt60 - baseAt24) / (60 - 24);
            return mode === 'analysis' ? base : base + 1.5;
          })(),

          pauseTimeLimit:       2.0,
          // Interpolação linear contínua evita descontinuidade em fronteiras
          // (29.97 vs 30 fps caía de 0.35 para 0.25). Âncoras: 24→0.25, 30→0.35, 60→0.40.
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
          })(),
        };
        resolve({ fps, frameDuration, config }); // Expandido com config
        return;
      }

      video.requestVideoFrameCallback(ticker);
    }

    video.addEventListener('seeked', () => frameNotSeeked = false);
    video.requestVideoFrameCallback(ticker);
  });
}

// ================= TIMELINE =================
function renderKeyframesTimeline() {
  timelineKeyframes.innerHTML = '';
  const duration = video.duration;

  processedFrames.forEach(f => {
    const el = document.createElement('div');
    el.className = 'timeline-keyframe';
    el.style.left = `${(f.time / duration) * 100}%`;
    timelineKeyframes.appendChild(el);
  });
}

function positionDetectionMarker() {
  const duration = video.duration;
  if (detectionStartTime !== null) {
    timelineDetection.style.left = `${(detectionStartTime / duration) * 100}%`;
  }
}

function updatePlayhead(time) {
  const percent = (time / video.duration) * 100;
  timelinePlayhead.style.left = percent + '%';
  if (timelineCurrent) {
    timelineCurrent.textContent = time.toFixed(2) + 's';
  }
}

// ================= ESCALA CORPORAL =================
// Adicionar no escopo de processVideo:
let bodyScaleEMA = 1.0;
const BODY_SCALE_ALPHA = 0.15; // suavização exponencial

function calcBodyScale(kp) {
// Distância euclidiana entre ombro esquerdo (11) e direito (12)
// em coordenadas normalizadas MediaPipe [0..1]

  const l = kp[11];
  const r = kp[12];

  // Fallback: visibilidade insuficiente → mantém valor suavizado anterior (não retorna 1 bruto)
  if (!l || !r || l.visibility < 0.4 || r.visibility < 0.4) {
    return bodyScaleEMA;
  }

  const dx = r.x - l.x;
  const dy = r.y - l.y;
  const dz = (r.z ?? 0) - (l.z ?? 0);
  const dist = Math.hypot(dx, dy, dz);

  // Colapso de giro de torso → mantém valor suavizado anterior (não quebra a EMA)
  if (dist < 0.07) return bodyScaleEMA;

  const raw = dist / 0.20;

  // Clamp bidirecional: evita tanto subavaliação (corpo muito afastado)
  // quanto superavaliação (corpo muito próximo da câmera — P3 corrigido).
  const clamped = Math.min(Math.max(raw, 0.3), 2.0);

  // Suavização EMA entre frames: atenua jitter frame-a-frame (P2 corrigido)
  bodyScaleEMA = BODY_SCALE_ALPHA * clamped + (1 - BODY_SCALE_ALPHA) * bodyScaleEMA;

  return bodyScaleEMA;

}

// ================= PROCESSAMENTO =================
async function processVideo() {
  if (!preprocessReady) {
    statusEl.textContent = 'Aguardando pré-processamento temporal...';
    return;
  }
  // Rodada 9: a página pode condicionar a análise (sorteio vinculado).
  if (!udxGateAllows()) return;
  udxProcessing = true;
  processBtn.disabled = true;   // sem segundo clique durante a análise
  document.dispatchEvent(new CustomEvent('udx:analysis-start'));
  

  // 🔴 cancela loop anterior (destroy semântico)
  playbackCallbackActive = false;
  playbackStarted = false;
  //let detectedConfig = {}; // ← config calibrado pelo pré-processamento de FPS

  processedFrames = [];
  previousKeypoints = null;
  detectionStartTime = null;
  timelineKeyframes.innerHTML = '';
  // Invalida o resultado anterior: sem isto, trocar o perfil DURANTE o
  // reprocessamento remontaria o feedback com os dados do vídeo antigo,
  // dessincronizado dos gráficos que estão sendo redesenhados.
  lastExplosionData = null;
  lastAnalysisPayloads = null;
  // Reset defensivo do EMA. O valor 1.0 é apenas placeholder —
  // o bootstrap abaixo recalcula com a mediana dos primeiros frames do recorte.
  // O reset garante que, se o bootstrap falhar completamente (nenhuma pose detectada),
  // o EMA não herda valor de uma execução anterior.
  bodyScaleEMA = 1.0;

  // Destrói landmarker anterior para resetar o estado interno de timestamps
  // do MediaPipe. Sem isso, execuções repetidas de processVideo na mesma
  // sessão causariam regressão de timestamp.
  if (typeof landmarker !== 'undefined' && landmarker?.close) {
    await landmarker.close();
  }

  await initializeLandmarker();
  syncCanvasToVideo();

  const duration = video.duration;
  const rawStartTime = selectedStartTime;
  const rawEndTime   = selectedEndTime ?? duration;

  if (rawStartTime >= rawEndTime || rawStartTime < 0 || rawEndTime > duration) {
    statusEl.textContent = 'Intervalo inválido. Processando vídeo completo.';
    selectedStartTime = 0;
    selectedEndTime = duration;
  }

  // ─── SNAP À GRADE NATIVA DE FRAMES ─────────────────────────────────────────
  // Arredonda os limites do recorte para o múltiplo mais próximo de frameDuration.
  // Garante que escolhas do usuário dentro do mesmo intervalo de frame nativo
  // resultem em amostragem idêntica — elimina divergência entre recortes próximos.
  // Clamping em [0, duration] evita extrapolar os limites físicos do vídeo
  // quando o snap arredonda para fora.
  const startTime = Math.max(0,
    Math.round((selectedStartTime ?? rawStartTime) / frameDuration) * frameDuration
  );
  const endTime = Math.min(duration,
    Math.round((selectedEndTime ?? rawEndTime) / frameDuration) * frameDuration
  );

  if (timelineTotal) {
    timelineTotal.textContent = duration.toFixed(2) + 's';
  }

  // Aviso em VFR: totalFrames baseado em frameDuration MÉDIO subestima ou
  // superestima a contagem real. Não é erro fatal — o loop principal amostra
  // por currentTime, então acessa o frame nativo mais próximo de cada t —,
  // mas o denominador em métricas como `verySlowTime / totalFrames` fica
  // aproximado. Mantido para preservar a semântica em CFR.
  if (detectedConfig.isVFR) {
    const nominalCount = Math.round((endTime - startTime) / frameDuration) + 1;
    console.warn(
      `[vfr-sampling] intervalo em VFR: usando amostragem uniforme com fps médio ` +
      `${fps.toFixed(3)}. Contagem nominal: ${nominalCount} frames. ` +
      `Métricas por segundo permanecem exatas (dt real preservado no calculator).`
    );
  }
  
  // Rodada 27: com plano da página, a amostragem começa até warmSec ANTES do
  // trecho (aquecimento, na mesma grade de quadros); o relatório continua
  // sendo do trecho [startTime, endTime]. Sem plano, amostraInicio = startTime.
  const planoTrecho = udxPlan();
  const amostraInicio = planoTrecho
    ? Math.max(0, Math.round((startTime - planoTrecho.warmSec) / frameDuration) * frameDuration)
    : startTime;
  const aquecimentoAte = planoTrecho && amostraInicio < startTime - 1e-6 ? startTime : undefined;

  // Conta inteira de frames a serem amostrados — base para índice do loop e para
  // o cálculo de progresso. `+1` porque tanto startTime quanto endTime são amostrados.
  const totalFrames = Math.round((endTime - amostraInicio) / frameDuration) + 1;

  
  // ─── BOOTSTRAP DE bodyScaleEMA ─────────────────────────────────────────────
  // Coleta bodyScale BRUTO (sem EMA) dos primeiros N frames do recorte para
  // estabelecer um ponto de partida do EMA já próximo do valor real do corpo.
  // Sem isso, o EMA parte de 1.0 e leva ~12 frames (~400ms) para convergir,
  // produzindo divergência de até 22% no speed reportado para frames iniciais.
  // Mediana é usada em vez de média para resistir a frames com pose mal detectada
  // (visibility baixa → calcBodyScale retorna EMA atual, gerando outliers).
  const BOOTSTRAP_FRAMES = Math.min(10, totalFrames);
  const bootstrapSamples = [];

  // MediaPipe exige:
  //   1) timestamps > 0 (zero e negativos colidem com Timestamp::Unset sentinel)
  //   2) timestamps estritamente crescentes entre chamadas consecutivas
  //
  // Estratégia: usar performance.now() como base monotônica global.
  // Cada chamada recebe um timestamp único, sempre maior que o anterior,
  // independente do que será passado depois no loop principal.
  // Como o bootstrap acontece ANTES do loop principal e performance.now()
  // só cresce, o loop principal (com seus timestamps baseados em t*1000)
  // pode ou ser sempre maior, ou exigir um deslocamento — ver passo seguinte.
  //
  // Aqui escolhemos uma abordagem mais segura: usar um CONTADOR DEDICADO
  // que opera num espaço de timestamp separado, garantido como menor que
  // o do loop principal.
  //
  // Base mínima: 1ms (primeiro timestamp válido para o MediaPipe).
  // Loop principal usa: floor(startTime * 1000) + BOOTSTRAP_FRAMES + 1.
  // Bootstrap usa: 1, 2, 3, ..., BOOTSTRAP_FRAMES.
  // Garantia: BOOTSTRAP_FRAMES < floor(startTime * 1000) + BOOTSTRAP_FRAMES + 1 sempre.

  for (let i = 0; i < BOOTSTRAP_FRAMES; i++) {
    const t = amostraInicio + i * frameDuration;   // rodada 27 (= startTime sem plano)
    video.currentTime = t;
    await new Promise(r => { video.onseeked = r; video.onerror = () => r(); });

    // Timestamp para o MediaPipe: 1, 2, 3, ..., BOOTSTRAP_FRAMES.
    // Garantidamente positivo, monotônico, e (com o offset aplicado no loop
    // principal) menor que qualquer timestamp do loop principal.
    const bootstrapTs = i + 1;
    const res = landmarker.detectForVideo(video, bootstrapTs);
    const kp = res.landmarks?.[0];
    if (!kp) continue;

    // Reimplementação inline do bodyScale RAW (sem aplicar EMA).
    const l = kp[11], r = kp[12];
    if (!l || !r || l.visibility < 0.4 || r.visibility < 0.4) continue;
    const dx = r.x - l.x, dy = r.y - l.y, dz = (r.z ?? 0) - (l.z ?? 0);
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.07) continue;
    const raw = dist / 0.20;
    const clamped = Math.min(Math.max(raw, 0.3), 2.0);
    bootstrapSamples.push(clamped);
  }

  // Fallback para 1.0 se nenhum frame de bootstrap teve detecção válida
  // (caso extremo: recorte começa em segmento sem visibilidade de torso).
  if (bootstrapSamples.length > 0) {
    const sorted = [...bootstrapSamples].sort((a, b) => a - b);
    bodyScaleEMA = sorted[Math.floor(sorted.length / 2)];
  }
  // Se bootstrapSamples vazio, bodyScaleEMA permanece 1.0 (degradação graciosa).

  let frameIndex = 0;

  // Loop indexado por inteiro: t = startTime + i * frameDuration.
  // Elimina acumulação de erro de ponto flutuante em vídeos longos —
  // recalcular t a partir do índice é exato a cada iteração.
  //
  // OFFSET DE TIMESTAMP: o bootstrap consumiu timestamps de 1 a BOOTSTRAP_FRAMES
  // no MediaPipe. Os timestamps do loop principal precisam ser todos maiores que
  // BOOTSTRAP_FRAMES para preservar monotonia. Solução: adicionar um offset fixo
  // que garante isso independentemente de startTime.
  //
  // Offset escolhido: BOOTSTRAP_FRAMES + 1.
  // Como Math.round(t * 1000) ≥ 0 e BOOTSTRAP_FRAMES ≤ 10, qualquer timestamp
  // resultante (≥ BOOTSTRAP_FRAMES + 1) será sempre maior que o do bootstrap.
  // O offset é interno ao MediaPipe — não afeta `t` real usado em processedFrames.
  const MEDIAPIPE_TIMESTAMP_OFFSET = BOOTSTRAP_FRAMES + 1;

  for (let i = 0; i < totalFrames; i++) {
    const t = amostraInicio + i * frameDuration;   // rodada 27 (= startTime sem plano)

    video.currentTime = t;
    await new Promise(r => { video.onseeked = r; video.onerror = () => r(); });

    // Em VFR, `video.currentTime` após seek pode divergir de `t` por até
    // frameDuration (o player snap para o frame nativo mais próximo).
    // Usar o `currentTime` REAL preserva a coerência temporal com o vídeo
    // e evita drift em vídeos longos.
    const tEffective = detectedConfig.isVFR ? video.currentTime : t;

    // Timestamp para o MediaPipe: offset garantido após o bootstrap.
    // O `t` usado em processedFrames mantém seu valor real (sem offset).
    const mediapipeTs = Math.round(t * 1000) + MEDIAPIPE_TIMESTAMP_OFFSET;
    const res = landmarker.detectForVideo(video, mediapipeTs);
    const kp = res.landmarks?.[0];
    if (!kp) continue;

    if (detectionStartTime === null) detectionStartTime = t;

    const bodyScale = calcBodyScale(kp);
    processedFrames.push({ time: tEffective, stabilized: kp, bodyScale });

    frameIndex++;
    const p = (frameIndex / totalFrames) * 100;
    progressBar.style.width = p.toFixed(1) + '%';
    progressBar.textContent = p.toFixed(1) + '%';
  }

  

  // ─── VALIDAÇÃO DE INTEGRIDADE DO RECORTE ───────────────────────────────────
  // Diferença significativa entre frames amostrados e esperados indica perda
  // de pose pelo MediaPipe (kp = null → continue no loop). Não é erro, mas
  // afeta interpretação de duração: o calculator divide métricas por totalFrames.
  if (Math.abs(processedFrames.length - totalFrames) > totalFrames * 0.05) {
    console.warn(
      `[range-integrity] amostrados ${processedFrames.length}/${totalFrames} frames ` +
      `(${((processedFrames.length / totalFrames) * 100).toFixed(1)}%). ` +
      `Possível perda de detecção de pose no intervalo selecionado.`
    );
  }

  renderKeyframesTimeline();
  positionDetectionMarker();
  preparePlayback();

  // Calcular e renderizar gráfico de explosão
  // =================================================================
  // ALTERAÇÃO PRINCIPAL: Passa o config para o cálculo
  // =================================================================
    const explosionData = calculateExplosionPicos(
    processedFrames,
    frameDuration,
    //{}   // ← agora usa os valores calibrados dinamicamente
    {
    ...detectedConfig,   // ← agora passa de fato o config calibrado por FPS
    // Offset do intervalo selecionado — usado no tooltip do oscillationChart
    // para exibir o tempo absoluto do vídeo além do tempo relativo ao trecho.
    analysisOffsetTime:   startTime,  // ← segundos; 0 se análise do vídeo completo
    // Marcador FINAL do usuário (pós-snap à grade de frames). Consumido pelo
    // calculator EXCLUSIVAMENTE para delimitar o range reportado em
    // fundamentalsReport (getReport({startSec, endSec})). Sem este campo, o
    // calculator caía em processedFrames[0].time / processedFrames[last].time,
    // que divergem do que o usuário vê nos indicadores da timeline por causa
    // de: (a) frames sem pose descartados em L773 desta função; (b) warm-up
    // de análise em L2704 do calculator, que exclui os primeiros
    // WARMUP_FRAMES+1 frames de processFrame(). Nenhum outro consumidor no
    // calculator lê este campo — semântica isolada, sem risco de regressão.
    analysisRangeEndTime: endTime,
    // Rodada 27: quadros antes de startTime são aquecimento (só com plano)
    analysisWarmupUntil: aquecimentoAte,
    // Rodada 11: proporção do vídeo — corrige x (normalizado pela largura) para
    // a mesma escala de y nas distâncias dos membros. Só a trajetória lê.
    videoAspect: (video.videoWidth && video.videoHeight) ? video.videoWidth / video.videoHeight : 1
    }
  );

  // Rodada 12: Rolls e Fragmentação entram no relatório de fundamentos ANTES dos
  // renders — o gráfico "Fundamentos de Movimento" e o feedback leem o mesmo
  // objeto. Falha aqui não derruba a análise: segue o relatório do detector.
  try {
    explosionData.global.fundamentalsReport = augmentFundamentalsReport(explosionData);
  } catch (err) {
    console.error('[fundamentos] Rolls/Fragmentação indisponíveis nesta análise:', err);
  }
  console.log('explosionData gerado: '+ explosionData.global.totalEffort);
  console.log('new explosionData gerado:', explosionData.global.effortSummary);
  
  // Retém o resultado para permitir trocar o perfil no dropdown e reescrever
  // o feedback sem reexecutar o pipeline de detecção.
  lastExplosionData = explosionData;

  // ── FAN-OUT DA MESMA REMESSA ─────────────────────────────────────────────
  // Uma única análise é projetada para dois destinos independentes.
  lastAnalysisPayloads = routeAnalysisPayloads(explosionData);

  const payloadErrors = assertPayloadIsolation(lastAnalysisPayloads);
  if (payloadErrors.length) {
    console.error('[payload-router] isolamento inválido:', payloadErrors);
  } else {
    console.debug('[payload-router] remessa distribuída:', {
      explosion: lastAnalysisPayloads.explosion.__udxPayload,
      quality: lastAnalysisPayloads.quality.__udxPayload
    });
  }

  renderExplosionChart(lastAnalysisPayloads.explosion, 'explosionChart');
  // Novo: renderiza o doughnut de esforço
  renderEffortDoughnut(lastAnalysisPayloads.quality, 'effortDoughnut');
  // ── NOVO: feedback textual por objetivo (mesma fonte do doughnut) ──
  mountEffortFeedback('effortFeedback', lastAnalysisPayloads.quality, resolvePerfilFeedback(objetivoAlvo));
  // ── NOVO: feedback por segmento (mesma fonte do explosionChart) ──
  mountExplosionFeedback('explosionFeedback', lastAnalysisPayloads.explosion, resolvePerfilFeedback(objetivoAlvo));
  // Fundamentos por RECORRÊNCIA (contagem de eventos discretos) no trecho
  // selecionado pelo usuário. Consome global.fundamentalsReport (produzido
  // em explosionCalculator.js via FundamentalsDetector.getReport({startSec,
  // endSec}) com os marcadores pós-snap analysisOffsetTime/analysisRangeEndTime).
  // Cada evento é um disparo discreto do detector, filtrado por cooldown por
  // fundamento e por EXCLUDE_BY_FUND[f]; invariante events[f].total ===
  // Σ eventsBySegment[s]. Sub-ranges arbitrários dentro do trecho já
  // processado podem ser plotados chamando renderFundamentalsChart passando
  // explosionData.global.fundamentalsDetector.getReport({startSec, endSec})
  // no lugar de explosionData — preservando a métrica 'events'.
  renderFundamentalsChart(explosionData, 'fundamentalsChart', 'metrics');
    // ── NOVO (N2): notas + feedback textual dos fundamentos ─────────────────
  // Consome a MESMA fonte do renderFundamentalsChart acima
  // (explosionData.global.fundamentalsReport) para garantir que chart e nota
  // reflitam um único ground truth. Ao trocar sub-range no futuro (decisão 5),
  // ambos devem receber o report recomputado — o mounter aceita opcionalmente
  // um report explícito via params.report (ver mountFundamentalsFeedback).
  mountFundamentalsFeedback('fundamentalsFeedback', explosionData);
  // Rodada 8 (aditivo): avisa a página que há um resultado novo. Consumido pelo
  // sorteador (fundamentos do sorteio); páginas sem ouvinte não são afetadas.
  // Disparado antes dos gráficos restantes: uma falha neles não impede o aviso.
  // Rodada 9: leva o trecho efetivamente analisado e devolve o botão à trava.
  udxProcessing = false;
  document.dispatchEvent(new CustomEvent('udx:analysis', {
    detail: { explosionData, range: { startSec: startTime, endSec: endTime } }
  }));
  udxEmitRange();   // trecho selecionado agora (pode ter sido arrastado durante a análise)
  window.udxSyncProcessButton();
  // Depois dos outros renders:
  renderOscillationChart(explosionData, 'oscillationChart');
  // Gráfico de Intensidade de Movimentos 
  //renderIntensityChart(explosionData, 'intensityChart');
  //Adicional: rederização do chart Radar
  //console.log('Chamando renderEffortRadar agora...');
  renderEffortRadar(explosionData, 'effortRadarChart');
  //Adicional: rederização do chart de Esforço
  console.log('Chamando renderOverlapChart agora...' +explosionData);
  renderOverlapChart(explosionData, 'overlapChart');
  // Nova funcionalidade: Postura, Saltos e Giros
  renderPostureEventChart(explosionData, 'postureEventChart');
  
}

// ================= PLAYBACK =================
function preparePlayback() {
  playbackStarted = true;
  playbackCallbackActive = true;
  video.currentTime = 0;
  // Vídeo sem faixa de áudio com a aba oculta (usuário trocou de aba durante o
  // processamento): o Chrome pausa a mídia para economizar energia e REJEITA a
  // promessa do play() com AbortError — sem tratamento, vira "Uncaught (in
  // promise)". O Chrome retoma sozinho ao voltar à aba; a retomada abaixo
  // garante o mesmo comportamento nos navegadores que não retomam.
  video.play().catch(err => {
    if (err?.name !== 'AbortError') { console.warn('[playback] play() recusado:', err); return; }
    if (document.visibilityState !== 'hidden') return;   // AbortError por novo vídeo/novo processamento: nada a retomar
    const retomar = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', retomar);
      if (playbackCallbackActive && video.paused) video.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', retomar);
  });
  video.requestVideoFrameCallback(videoFrameCallback);
}

function videoFrameCallback(now, meta) {
  if (!playbackCallbackActive) return;

  if (!playbackStarted || detectionStartTime === null) return;

  const correctedTime = meta.mediaTime - detectionStartTime;
  if (correctedTime >= 0) {
    const idx = Math.floor(correctedTime / frameDuration);
    const frame = processedFrames[idx];
    if (frame) drawFrame(frame);
  }

  updatePlayhead(meta.mediaTime);
  video.requestVideoFrameCallback(videoFrameCallback);
}

// ================= DRAW =================
function drawFrame(frame) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Cálculo dinâmico de tamanho proporcional ao canvas (responsivo)
  const referenceSize = Math.min(canvas.width, canvas.height); // menor lado do canvas
  const scaleFactor   = referenceSize / 640;                   // 640px como referência HD
  const pointRadius   = Math.max(3, 5 * scaleFactor);          // mínimo 3px, cresce com resolução
  const lineThickness = Math.max(2, 4 * scaleFactor);          // mínimo 2px, cresce proporcionalmente

  if (SIDE_COLOR_ENABLED) {
    const leftColor     = '#dc0000eb';   // vermelho - lado esquerdo (ímpar)
    const rightColor    = '#00b400eb';   // verde - lado direito (par ≠ 0)
    const neutralColor  = '#cccccc';   // cinza claro - centro/neutro

    const landmarks = frame.stabilized;

    // === DESENHO MANUAL DOS KEYPOINTS (índice real garantido) ===
    landmarks.forEach((lm, i) => {
      let color = neutralColor;
      let fill  = '#ffffff80';

      if (i % 2 === 1) {                // ímpar → esquerdo
        color = leftColor;
        fill  = leftColor + '80';
      } else if (i !== 0) {             // par e diferente de 0 → direito
        color = rightColor;
        fill  = rightColor + '80';
      }

      drawingUtils.drawLandmarks([lm], {
        color,
        fillColor: fill,
        //radius: 5
        radius: pointRadius
      });
    });

    // === CONECTORES (índice real também) ===
    drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
      color: (conn) => {
        const s = conn.start;
        const e = conn.end;

        // Ambos ímpares → vermelho (esquerda)
        if (s % 2 === 1 && e % 2 === 1) return leftColor;

        // Ambos pares (e diferentes de 0) → verde (direita)
        if (s % 2 === 0 && e % 2 === 0 && s !== 0 && e !== 0) return rightColor;

        // Conexões que cruzam ou são centrais → neutra
        return neutralColor;
      },
      //lineWidth: 4
      lineWidth: lineThickness
    });
  } else {
    // Quando desativado: cores padrão do MediaPipe (última versão validada)
    // Padrão: desenha com tamanhos escalados também
    drawingUtils.drawConnectors(frame.stabilized, PoseLandmarker.POSE_CONNECTIONS, {
      lineWidth: lineThickness
    });
    drawingUtils.drawLandmarks(frame.stabilized, {
      radius: pointRadius
    });
  }

}



// ================= EVENTS =================
// Rodada 9: falha durante a análise libera a trava da página e o botão.
processBtn.onclick = async () => {
  try {
    await processVideo();
  } catch (err) {
    console.error('[processVideo] falha na análise:', err);
    if (udxProcessing) {
      udxProcessing = false;
      document.dispatchEvent(new CustomEvent('udx:analysis-error', { detail: { message: String(err?.message ?? err) } }));
      window.udxSyncProcessButton();
    }
  }
};

videoInput.onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;

  processBtn.disabled = true;
  preprocessReady = false;
  progressBar.style.width = '0%';
  progressBar.textContent = '0%';
  lastExplosionData = null;   // resultado bruto anterior deixa de valer aqui
  lastAnalysisPayloads = null; // invalida projeções anteriores

  statusEl.textContent = 'Carregando vídeo...';
  video.src = URL.createObjectURL(f);
};

video.onloadedmetadata = async () => {
  syncCanvasToVideo();
  /*await preprocessVideoTimebase(video);
  processBtn.disabled = false;*/
  const result = await preprocessVideoTimebase(video);
  detectedConfig = result?.config ?? {};  // armazena no escopo de módulo
  processBtn.disabled = !udxGateAllows();   // rodada 9: trava opcional da página
};

video.onloadeddata = () => {
  syncCanvasToVideo();
  setupTimelineMarkers();
};

window.addEventListener('resize', syncCanvasToVideo);


// Função para aplicar tema
function setTheme(theme) {
  document.documentElement.setAttribute('data-bs-theme', theme);
  localStorage.setItem('theme', theme);
  
  // Atualiza o toggle visualmente
  const toggle = document.getElementById('darkModeToggle');
  if (toggle) {
    toggle.checked = (theme === 'dark');
  }

  // Atualiza os ícones ☀️ / 🌙 no label
  const lightIcon = document.querySelector('.light-icon');
  const darkIcon  = document.querySelector('.dark-icon');
  
  if (lightIcon && darkIcon) {
    if (theme === 'dark') {
      lightIcon.style.display = 'none';
      darkIcon.style.display  = 'inline';
    } else {
      lightIcon.style.display = 'inline';
      darkIcon.style.display  = 'none';
    }
  }
}

// Inicializa tema na carga
function initTheme() {
  const savedTheme = localStorage.getItem('theme');
  
  if (savedTheme) {
    setTheme(savedTheme);
  } else {
    // Usa preferência do sistema como fallback
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme(prefersDark ? 'dark' : 'light');
  }
}

// Evento do toggle
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  
  const toggle = document.getElementById('darkModeToggle');
  if (toggle) {
    toggle.addEventListener('change', (e) => {
      const newTheme = e.target.checked ? 'dark' : 'light';
      setTheme(newTheme);
    });
  }

  // Opcional: escuta mudança na preferência do sistema
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem('theme')) {  // só se usuário não escolheu manualmente
      setTheme(e.matches ? 'dark' : 'light');
    }
  });
});