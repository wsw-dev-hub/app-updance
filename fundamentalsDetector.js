// ============================================================================
// fundamentalsDetector.js — SISTEMA AUTÔNOMO DE DETECÇÃO DE FUNDAMENTOS
// ============================================================================
// Pipeline INDEPENDENTE do sistema de esforços (explosionCalculator.js,
// effortFeedback.js, overlapSeries.js). Consome apenas samples cinemáticos
// frame-a-frame (vx, vy, vz, speed opcional, timestamp) e produz, dentro de um
// range temporal [startSec, endSec] definido pelo usuário, a detecção e a
// CLASSIFICAÇÃO POR DENSIDADE TEMPORAL de seis fundamentos:
//
//   • pulsos      — micro-oscilação rítmica periódica (autocorrelação da speed)
//   • balancos    — swing com 1..2 inversões direcionais (eixo dominante)
//   • circulares  — trajetória curvilínea fechada (ZCR ≥ 2, axisRatio ≥ 0.60)
//   • ondulacoes  — wave/sinuoso (ZCR ≥ 2, axisRatio < 0.60)
//   • isolacoes   — divergência direcional do segmento vs. pai-anatômico
//   • caminhadas  — hips+torso translacionam colinearmente com alternância bilateral
//
// EXCLUSIVIDADE:
//   circulares/ondulacoes/balancos são MUTUAMENTE EXCLUSIVOS por frame
//   (resolvidos por um único classificador de forma). pulsos, isolacoes e
//   caminhadas são ORTOGONAIS — podem coexistir com a forma no mesmo frame.
//
// LIMIARES PRÓPRIOS:
//   Toda a parametrização (janelas, velocidades mínimas, ZCR, ACF, densidade
//   de presença) vive em DEFAULTS abaixo e é substituível via `params`. NÃO
//   há dependência de limiares, vocabulário ou saídas de qualquer módulo do
//   pipeline de esforços — este detector desconhece Explosivo/Rápido/etc.
//
// FAIXAS DE CLASSIFICAÇÃO (PRESENCE_BANDS):
//   Cada fundamento é classificado, DENTRO DO RANGE selecionado, pela sua
//   densidade temporal (fração do range em que ele está ativo):
//     dominante  ≥ 50%   frequente ≥ 25%   ocasional  ≥ 10%
//     esporádico ≥  2%   ausente    <  2%
//   Essas faixas são propriedade do detector, não do sistema de esforços.
//
// RANGE TEMPORAL:
//   `getReport({ startSec, endSec })` filtra a timeline interna e recompõe os
//   contadores APENAS sobre esse intervalo. Sem parâmetros, o range é o vídeo
//   inteiro processado. Chamadas repetidas com ranges diferentes são
//   determinísticas — a timeline é preservada até `reset()`.
//
// PRESERVAÇÃO:
//   Este módulo NÃO grava em segments[seg].motionShapeCounts, effortCounts,
//   fluidCounts, heavyShapeCounts, lightShapeCounts, rapidShapeCounts,
//   impactCounts, motorIntentProfile, overlapRaw. Buffers e timeline próprios.
// ============================================================================

// ---- Constantes públicas ---------------------------------------------------

export const FUNDAMENTALS = Object.freeze([
  'pulsos', 'balancos', 'circulares', 'ondulacoes', 'isolacoes', 'caminhadas'
]);

// Faixas de presença — classificação intrínseca ao detector, baseada na
// densidade temporal do fundamento dentro do range. Ordem: min DESC.
export const PRESENCE_BANDS = Object.freeze([
  Object.freeze({ id: 'dominante',  min: 0.50, rotulo: 'dominante'  }),
  Object.freeze({ id: 'frequente',  min: 0.25, rotulo: 'frequente'  }),
  Object.freeze({ id: 'ocasional',  min: 0.10, rotulo: 'ocasional'  }),
  Object.freeze({ id: 'esporadico', min: 0.02, rotulo: 'esporádico' }),
  Object.freeze({ id: 'ausente',    min: 0.00, rotulo: 'ausente'    })
]);

export function classifyPresence(densidade) {
  const d = Number(densidade);
  if (!Number.isFinite(d) || d <= 0) return PRESENCE_BANDS[PRESENCE_BANDS.length - 1];
  return PRESENCE_BANDS.find(f => d >= f.min) ?? PRESENCE_BANDS[PRESENCE_BANDS.length - 1];
}

// Segmentos aceitos e seu pai-anatômico (para isolação). Fonte: mesma
// convenção adotada em motionGuards.js e explosionCalculator.js.
const PARENT_MAP = Object.freeze({
  head:        'torso',
  torso:       'hips',
  hips:        null,
  arms:        'torso',
  arms_left:   'torso',
  arms_right:  'torso',
  legs:        'hips',
  legs_left:   'hips',
  legs_right:  'hips'
});

const SEGMENTS = Object.freeze(Object.keys(PARENT_MAP));

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de
// velocidade normalizada por bodyScale, cosseno). fps converte para frames em
// runtime via secToFrames.
const DEFAULTS = Object.freeze({
  bufferSec:       2.5,   // horizonte máximo de retenção — cobre janela do pulso

  // pulsos — autocorrelação da speed
  pulseWinSec:     1.5,
  pulseMinHz:      1.5,
  pulseMaxHz:      5.0,
  pulseMinAcf:     0.35,
  pulseAmpMod:     0.30,
  pulseMinMeanSpd: 0.03,

  // balancos — ZCR baixo, eixo dominante
  swingWinSec:     0.5,
  swingMinSpeed:   0.08,
  swingDominance:  0.55,

  // circulares — ZCR ≥ 2, X≈Y
  circleWinSec:    0.6,
  circleMinSpeed:  0.05,
  circleAxisMin:   0.60,
  circleSustain:   0.55,

  // ondulacoes — ZCR ≥ 2, eixo assimétrico
  waveWinSec:      0.55,
  waveMinSpeed:    0.05,
  waveAxisMin:     0.15,
  waveAxisMax:     0.60,

  // isolacoes — divergência vs. pai
  isoWinSec:       0.30,
  isoCosMax:       0.85,
  isoMinSpeed:     0.05,

  // caminhadas — coerência hips↔torso + alternância bilateral
  walkWinSec:      0.8,
  walkMinHipSpeed: 0.02,
  walkMaxHipSpeed: 0.30,
  walkCosMin:      0.75,
  walkLegPhaseMin: 0.35,

  // cooldown por fundamento (evita contar um mesmo gesto contínuo como N eventos)
  cooldownSec:     0.30,

  // piso de densidade para considerar um fundamento presente no range.
  // Densidades abaixo disto são reportadas como 'ausente' independentemente
  // de haver eventos isolados esporádicos. Espelha PRESENCE_BANDS.
  presenceFloor:   0.02
});

// ---- Utilitários -----------------------------------------------------------

const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

function secToFrames(sec, fps) {
  return Math.max(1, Math.round(sec * fps));
}

function sliceByWindow(buf, windowFrames) {
  return buf.length <= windowFrames ? buf.slice() : buf.slice(-windowFrames);
}

function zcr(signal) {
  let z = 0;
  for (let i = 1; i < signal.length; i++) {
    const a = signal[i - 1], b = signal[i];
    if (a === 0 && b === 0) continue;
    if ((a >= 0) !== (b >= 0)) z++;
  }
  return z;
}

function cosBetween(a, b) {
  const na = Math.hypot(a[0], a[1], a[2]);
  const nb = Math.hypot(b[0], b[1], b[2]);
  if (na < 1e-9 || nb < 1e-9) return 0;
  return (a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) / (na * nb);
}

function avgVel(slice) {
  if (!slice.length) return [0, 0, 0];
  let sx = 0, sy = 0, sz = 0;
  for (const f of slice) { sx += n(f.vx); sy += n(f.vy); sz += n(f.vz); }
  return [sx / slice.length, sy / slice.length, sz / slice.length];
}

function autocorrelation(signal, maxLag) {
  const N = signal.length;
  const mean = signal.reduce((a, b) => a + b, 0) / N;
  const centered = signal.map(v => v - mean);
  const variance = centered.reduce((s, v) => s + v * v, 0) / N;
  if (variance < 1e-9) return new Array(maxLag + 1).fill(0);
  const acf = new Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < N - lag; i++) sum += centered[i] * centered[i + lag];
    acf[lag] = sum / ((N - lag) * variance);
  }
  return acf;
}

// ---- Detectores puros (sem estado) ----------------------------------------

function detectPulse(speedBuf, fps, p) {
  const win = secToFrames(p.pulseWinSec, fps);
  if (speedBuf.length < win) return false;
  const slice = sliceByWindow(speedBuf, win);
  const meanSp = slice.reduce((a, b) => a + b, 0) / slice.length;
  if (meanSp < p.pulseMinMeanSpd) return false;

  const maxSp = Math.max(...slice);
  const minSp = Math.min(...slice);
  const ampMod = (maxSp - minSp) / (maxSp + 1e-9);
  if (ampMod < p.pulseAmpMod) return false;

  const minLag = Math.max(1, Math.round(fps / p.pulseMaxHz));
  const maxLag = Math.min(slice.length - 2, Math.round(fps / p.pulseMinHz));
  if (maxLag <= minLag) return false;

  const acf = autocorrelation(slice, maxLag);
  let peak = 0;
  for (let l = minLag; l <= maxLag; l++) {
    const isLocal = acf[l] > acf[l - 1] && (l === maxLag || acf[l] > acf[l + 1]);
    if (isLocal && acf[l] > peak) peak = acf[l];
  }
  return peak >= p.pulseMinAcf;
}

// Classificador único de forma. Mutex garantido: retorna EXATAMENTE uma
// categoria ou null. Ordem de teste importa — precedência de rejeição:
// primeiro CIRCULAR (mais restritivo em axisRatio), depois ONDULAÇÃO
// (mesmo ZCR, axisRatio menor), por fim BALANÇO (ZCR menor).
function classifyShape(velBuf, fps, p) {
  const winC = secToFrames(p.circleWinSec, fps);
  const winW = secToFrames(p.waveWinSec, fps);
  const winB = secToFrames(p.swingWinSec, fps);

  const maxWin = Math.max(winC, winW, winB);
  if (velBuf.length < maxWin) return null;

  const sC = sliceByWindow(velBuf, winC);
  const sW = sliceByWindow(velBuf, winW);
  const sB = sliceByWindow(velBuf, winB);

  const speed = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));

  // --- CIRCULAR ---
  {
    const speeds = sC.map(speed);
    const peakSp = Math.max(...speeds);
    const finalSp = speeds[speeds.length - 1];
    if (peakSp >= p.circleMinSpeed) {
      const zx = zcr(sC.map(f => n(f.vx)));
      const zy = zcr(sC.map(f => n(f.vy)));
      if (Math.max(zx, zy) >= 2) {
        const absVx = sC.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sC.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const axisRatio = Math.min(absVx, absVy) / (Math.max(absVx, absVy) + 1e-9);
        const sustain = finalSp / (peakSp + 1e-9);
        if (axisRatio >= p.circleAxisMin && sustain >= p.circleSustain) return 'circulares';
      }
    }
  }

  // --- ONDULAÇÃO ---
  {
    const speeds = sW.map(speed);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.waveMinSpeed) {
      const zx = zcr(sW.map(f => n(f.vx)));
      const zy = zcr(sW.map(f => n(f.vy)));
      if (Math.max(zx, zy) >= 2) {
        const absVx = sW.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sW.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const axisRatio = Math.min(absVx, absVy) / (Math.max(absVx, absVy) + 1e-9);
        if (axisRatio >= p.waveAxisMin && axisRatio < p.waveAxisMax) return 'ondulacoes';
      }
    }
  }

  // --- BALANÇO ---
  {
    const speeds = sB.map(speed);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.swingMinSpeed) {
      const zx = zcr(sB.map(f => n(f.vx)));
      const zy = zcr(sB.map(f => n(f.vy)));
      const totalZ = zx + zy;
      if (totalZ >= 1 && totalZ <= 2) {
        const absVx = sB.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sB.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const dominance = Math.max(absVx, absVy) / (absVx + absVy + 1e-9);
        if (dominance >= p.swingDominance) return 'balancos';
      }
    }
  }

  return null;
}

function detectIsolation(segBuf, parentBuf, fps, p) {
  const win = secToFrames(p.isoWinSec, fps);
  if (segBuf.length < win) return false;
  const sSeg = sliceByWindow(segBuf, win);
  const meanSp = sSeg.reduce((s, f) => s + (n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz))), 0) / sSeg.length;
  if (meanSp < p.isoMinSpeed) return false;

  if (!parentBuf || parentBuf.length < win) return true;

  const sPar = sliceByWindow(parentBuf, win);
  const parSpeed = sPar.reduce((s, f) => s + (n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz))), 0) / sPar.length;

  if (parSpeed < p.isoMinSpeed * 0.5) return true;

  const cos = cosBetween(avgVel(sSeg), avgVel(sPar));
  return cos < p.isoCosMax;
}

function detectWalk(hipsBuf, torsoBuf, legLeftBuf, legRightBuf, fps, p) {
  const win = secToFrames(p.walkWinSec, fps);
  if (!hipsBuf || !torsoBuf || !legLeftBuf || !legRightBuf) return false;
  if (hipsBuf.length < win || torsoBuf.length < win) return false;
  if (legLeftBuf.length < win || legRightBuf.length < win) return false;

  const sHip = sliceByWindow(hipsBuf, win);
  const sTor = sliceByWindow(torsoBuf, win);
  const sLL  = sliceByWindow(legLeftBuf, win);
  const sLR  = sliceByWindow(legRightBuf, win);

  const hipMean = sHip.reduce((s, f) => s + (n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz))), 0) / sHip.length;

  if (hipMean < p.walkMinHipSpeed || hipMean > p.walkMaxHipSpeed) return false;

  const cos = cosBetween(avgVel(sHip), avgVel(sTor));
  if (cos < p.walkCosMin) return false;

  const hipVy = sHip.map(f => n(f.vy));
  const llRel = sLL.map((f, i) => n(f.vy) - (hipVy[i] ?? 0));
  const lrRel = sLR.map((f, i) => n(f.vy) - (hipVy[i] ?? 0));
  const meanL = llRel.reduce((a, b) => a + b, 0) / llRel.length;
  const meanR = lrRel.reduce((a, b) => a + b, 0) / lrRel.length;
  let num = 0, dL = 0, dR = 0;
  for (let i = 0; i < llRel.length; i++) {
    const a = llRel[i] - meanL, b = lrRel[i] - meanR;
    num += a * b; dL += a * a; dR += b * b;
  }
  const denom = Math.sqrt(dL * dR);
  if (denom < 1e-9) return false;
  const corr = num / denom;
  return corr <= -p.walkLegPhaseMin;
}

// ---- Classe: buffers + timeline + relatório por range ---------------------

/**
 * FundamentalsDetector
 *
 * Uso típico:
 *   const det = new FundamentalsDetector({ fps: 30 });
 *   for (const frame of frames) {
 *     det.processFrame({
 *       timestamp: frame.t,      // segundos (mesma escala usada no range)
 *       segments: {
 *         head:       { vx, vy, vz, speed? },
 *         torso:      { ... },
 *         hips:       { ... },
 *         arms_left:  { ... },
 *         arms_right: { ... },
 *         legs_left:  { ... },
 *         legs_right: { ... }
 *       }
 *     });
 *   }
 *   const total   = det.getReport();                          // vídeo inteiro
 *   const trecho  = det.getReport({ startSec: 4, endSec: 8 }); // sub-range
 *
 * Este módulo NÃO consome effortLevel nem qualquer saída do sistema de
 * esforços. Chaves extras nos samples (como effortLevel) são silenciosamente
 * descartadas para compatibilidade de chamada.
 */
export class FundamentalsDetector {
  constructor({ fps = 30, params = {} } = {}) {
    if (!(fps > 0)) throw new Error('FundamentalsDetector: fps deve ser > 0');
    this.fps = fps;
    this.params = { ...DEFAULTS, ...params };
    this.bufferFrames = secToFrames(this.params.bufferSec, fps);
    this.cooldownFrames = secToFrames(this.params.cooldownSec, fps);

    // Buffers cinemáticos por segmento — cada entry: { vx, vy, vz, speed }.
    // effortLevel NÃO é retido: o detector desconhece o vocabulário de esforço.
    this.buffers = Object.fromEntries(SEGMENTS.map(s => [s, []]));

    // Timeline: única fonte de verdade. Uma entrada por frame processado.
    //   { t: number, active: { fund: Set<seg> }, fired: { fund: Set<seg> } }
    // active = fundamentos ativos naquele frame (contam para duração/densidade)
    // fired  = eventos disparados naquele frame (respeitam cooldown)
    // Caminhada usa segmento nominal 'hips' (âncora da locomoção corporal).
    this.timeline = [];

    // Cooldown por (fundamento, chave). Para 'caminhadas', chave é '__body'
    // (evento corporal único); demais fundamentos usam o próprio segmento.
    this.lastFire = {};
    for (const f of FUNDAMENTALS) {
      this.lastFire[f] = Object.fromEntries(SEGMENTS.map(s => [s, -Infinity]));
      this.lastFire[f].__body = -Infinity;
    }

    this.frameIndex = 0;
    this.totalDurationSec = 0;
    this.lastTs = null;
  }

  _emptyActive() {
    const out = {};
    for (const f of FUNDAMENTALS) out[f] = new Set();
    return out;
  }

  _pushBuffer(seg, sample) {
    const buf = this.buffers[seg];
    if (!buf) return;
    buf.push({
      vx: n(sample.vx), vy: n(sample.vy), vz: n(sample.vz),
      speed: n(sample.speed) || Math.hypot(n(sample.vx), n(sample.vy), n(sample.vz))
    });
    if (buf.length > this.bufferFrames) buf.splice(0, buf.length - this.bufferFrames);
  }

  _speedSeries(seg) {
    return this.buffers[seg].map(f => f.speed);
  }

  _mark(frameEntry, fundamento, seg, cooldownKey = seg) {
    frameEntry.active[fundamento].add(seg);
    const last = this.lastFire[fundamento][cooldownKey];
    if (this.frameIndex - last >= this.cooldownFrames) {
      frameEntry.fired[fundamento].add(seg);
      this.lastFire[fundamento][cooldownKey] = this.frameIndex;
    }
  }

  processFrame({ timestamp, segments }) {
    if (!segments || typeof segments !== 'object') return;

    for (const seg of SEGMENTS) {
      if (segments[seg]) this._pushBuffer(seg, segments[seg]);
    }

    const t = Number.isFinite(timestamp) ? Number(timestamp) : this.frameIndex / this.fps;
    const entry = { t, active: this._emptyActive(), fired: this._emptyActive() };

    // ── FORMA (mutex: circulares × ondulacoes × balancos) ─────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const shape = classifyShape(this.buffers[seg], this.fps, this.params);
      if (shape) this._mark(entry, shape, seg);
    }

    // ── PULSOS (ortogonal à forma) ────────────────────────────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      if (detectPulse(this._speedSeries(seg), this.fps, this.params)) {
        this._mark(entry, 'pulsos', seg);
      }
    }

    // ── ISOLAÇÕES (ortogonal à forma) ─────────────────────────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const parent = PARENT_MAP[seg];
      const parentBuf = parent ? this.buffers[parent] : null;
      if (detectIsolation(this.buffers[seg], parentBuf, this.fps, this.params)) {
        this._mark(entry, 'isolacoes', seg);
      }
    }

    // ── CAMINHADAS (evento corporal — cooldown único '__body') ────────────
    const walking = detectWalk(
      this.buffers.hips, this.buffers.torso,
      this.buffers.legs_left, this.buffers.legs_right,
      this.fps, this.params
    );
    if (walking) this._mark(entry, 'caminhadas', 'hips', '__body');

    this.timeline.push(entry);

    if (this.lastTs !== null && Number.isFinite(timestamp)) {
      this.totalDurationSec += Math.max(0, timestamp - this.lastTs);
    }
    this.lastTs = Number.isFinite(timestamp) ? timestamp : this.lastTs;
    this.frameIndex++;
  }

  /**
   * Reconstrói contadores e classificação de presença sobre um range temporal
   * arbitrário. Determinístico: chamadas repetidas com o mesmo range devolvem
   * a mesma estrutura. Não modifica estado.
   */
  getReport({ startSec, endSec } = {}) {
    const tl = this.timeline;
    const hasTs = tl.length > 0;
    const rangeStart = Number.isFinite(startSec)
      ? Math.max(startSec, hasTs ? tl[0].t : 0)
      : (hasTs ? tl[0].t : 0);
    const rangeEnd = Number.isFinite(endSec)
      ? Math.min(endSec, hasTs ? tl[tl.length - 1].t : 0)
      : (hasTs ? tl[tl.length - 1].t : 0);

    const framesInRange = tl.filter(e => e.t >= rangeStart && e.t <= rangeEnd);
    const nFrames = framesInRange.length;
    const rangeDurationSec = nFrames / this.fps;

    const activeFrames = {};
    const events = {};
    for (const f of FUNDAMENTALS) {
      activeFrames[f] = { total: 0, bySegment: Object.fromEntries(SEGMENTS.map(s => [s, 0])) };
      events[f]       = { total: 0, bySegment: Object.fromEntries(SEGMENTS.map(s => [s, 0])) };
    }
    for (const e of framesInRange) {
      for (const f of FUNDAMENTALS) {
        if (e.active[f].size > 0) activeFrames[f].total++;
        for (const s of e.active[f]) activeFrames[f].bySegment[s]++;
        for (const s of e.fired[f]) {
          events[f].total++;
          events[f].bySegment[s]++;
        }
      }
    }

    const secFactor = 1 / this.fps;
    const floor = this.params.presenceFloor;
    const byFundamental = {};
    for (const f of FUNDAMENTALS) {
      const activeSec = activeFrames[f].total * secFactor;
      const density = rangeDurationSec > 0 ? activeFrames[f].total / nFrames : 0;
      const band = density < floor
        ? PRESENCE_BANDS[PRESENCE_BANDS.length - 1]
        : classifyPresence(density);
      byFundamental[f] = {
        events:      events[f].total,
        activeSec:   parseFloat(activeSec.toFixed(3)),
        density:     parseFloat(density.toFixed(4)),
        presence:    band.id,
        rotulo:      band.rotulo,
        bySegment: {
          eventsBySegment:    events[f].bySegment,
          activeSecBySegment: Object.fromEntries(
            SEGMENTS.map(s => [s, parseFloat((activeFrames[f].bySegment[s] * secFactor).toFixed(3))])
          )
        }
      };
    }

    return Object.freeze({
      meta: Object.freeze({
        fps: this.fps,
        framesProcessed: this.frameIndex,
        totalDurationSec: parseFloat(this.totalDurationSec.toFixed(3)),
        range: Object.freeze({
          startSec: parseFloat(rangeStart.toFixed(3)),
          endSec:   parseFloat(rangeEnd.toFixed(3)),
          frames:   nFrames,
          durationSec: parseFloat(rangeDurationSec.toFixed(3))
        })
      }),
      byFundamental: Object.freeze(byFundamental),
      fundamentals: FUNDAMENTALS.slice(),
      presenceBands: PRESENCE_BANDS.map(b => ({ id: b.id, min: b.min, rotulo: b.rotulo }))
    });
  }

  reset() {
    for (const s of SEGMENTS) this.buffers[s] = [];
    this.timeline = [];
    for (const f of FUNDAMENTALS) {
      for (const s of SEGMENTS) this.lastFire[f][s] = -Infinity;
      this.lastFire[f].__body = -Infinity;
    }
    this.frameIndex = 0;
    this.totalDurationSec = 0;
    this.lastTs = null;
  }
}

export const _internals = Object.freeze({
  detectPulse, classifyShape, detectIsolation, detectWalk,
  autocorrelation, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS, PRESENCE_BANDS, classifyPresence
});
