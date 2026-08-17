// ============================================================================
// fundamentalsDetector.js — DETECTOR AUTÔNOMO DE FUNDAMENTOS DE MOVIMENTO
// ============================================================================
// Pipeline PARALELO e DESACOPLADO do explosionCalculator.js. Consome os mesmos
// samples cinemáticos frame-a-frame, mas NÃO recomputa esforço nem forma. A
// faixa de esforço ativa (Explosivo/Rápido/Pesado/Fluidos/Leves/Minimalista) é
// recebida como CONTEXTO por segmento e usada apenas para cross-tabulação.
//
// SEIS FUNDAMENTOS:
//   • pulsos      — micro-oscilação rítmica periódica (autocorrelação da speed)
//   • balancos    — swing com 1..2 inversões direcionais em janela ~0.5s (eixo dominante)
//   • circulares  — trajetória curvilínea fechada (ZCR ≥ 2, axisRatio ≥ 0.60)
//   • ondulacoes  — wave/sinuoso (ZCR ≥ 2, axisRatio < 0.60, sinuosidade axial)
//   • isolacoes   — divergência direcional do segmento vs. pai-anatômico
//   • caminhadas  — hips+torso translacionam colinearmente e pernas alternam
//
// EXCLUSIVIDADE:
//   circulares/ondulacoes/balancos são MUTUAMENTE EXCLUSIVOS por frame
//   (resolvidos por um único classificador de forma). pulsos, isolacoes e
//   caminhadas são ORTOGONAIS — podem coexistir com a forma no mesmo frame.
//
// PRESERVAÇÃO:
//   Este módulo NÃO grava em segments[seg].motionShapeCounts, effortCounts,
//   fluidCounts, heavyShapeCounts, lightShapeCounts, rapidShapeCounts,
//   impactCounts, motorIntentProfile, overlapRaw. Buffers próprios.
// ============================================================================

// ---- Constantes públicas ---------------------------------------------------

export const BANDS = Object.freeze([
  'Explosivo', 'Rápido', 'Pesado', 'Fluidos', 'Leves', 'Minimalista'
]);

export const FUNDAMENTALS = Object.freeze([
  'pulsos', 'balancos', 'circulares', 'ondulacoes', 'isolacoes', 'caminhadas'
]);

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
  pulseAmpMod:     0.30,   // (max-min)/max mínima — descarta sinal quase-constante
  pulseMinMeanSpd: 0.03,

  // balancos — ZCR baixo, eixo dominante
  swingWinSec:     0.5,
  swingMinSpeed:   0.08,
  swingDominance:  0.55,   // um eixo responde por ≥55% da massa vetorial

  // circulares — ZCR ≥ 2, X≈Y
  circleWinSec:    0.6,
  circleMinSpeed:  0.05,
  circleAxisMin:   0.60,
  circleSustain:   0.55,   // finalSpeed / peakSpeed

  // ondulacoes — ZCR ≥ 2, eixo assimétrico
  waveWinSec:      0.55,
  waveMinSpeed:    0.05,
  waveAxisMin:     0.15,
  waveAxisMax:     0.60,   // acima disso é circular (mutex)

  // isolacoes — divergência vs. pai
  isoWinSec:       0.30,
  isoCosMax:       0.85,   // cos(seg, pai) ≥ 0.85 = colinear (não isolado)
  isoMinSpeed:     0.05,

  // caminhadas — coerência hips↔torso + alternância bilateral
  walkWinSec:      0.8,
  walkMinHipSpeed: 0.02,
  walkMaxHipSpeed: 0.30,   // acima disso é corrida/chassé (já capturado por translationRapid)
  walkCosMin:      0.75,   // hips e torso quase colineares
  walkLegPhaseMin: 0.35,   // "anti-correlação" mínima entre pernas (sinal oposto)

  // cooldown por fundamento (evita contar um mesmo gesto contínuo como N eventos)
  cooldownSec:     0.30
});

// ---- Utilitários -----------------------------------------------------------

const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

function secToFrames(sec, fps) {
  return Math.max(1, Math.round(sec * fps));
}

function sliceByWindow(buf, windowFrames) {
  return buf.length <= windowFrames ? buf.slice() : buf.slice(-windowFrames);
}

// Zero-crossing count sobre um vetor 1D (número de mudanças de sinal).
function zcr(signal) {
  let z = 0;
  for (let i = 1; i < signal.length; i++) {
    const a = signal[i - 1], b = signal[i];
    if (a === 0 && b === 0) continue;
    if ((a >= 0) !== (b >= 0)) z++;
  }
  return z;
}

// Cosseno entre dois vetores 3D. Retorna 0 quando um deles é degenerado.
function cosBetween(a, b) {
  const na = Math.hypot(a[0], a[1], a[2]);
  const nb = Math.hypot(b[0], b[1], b[2]);
  if (na < 1e-9 || nb < 1e-9) return 0;
  return (a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) / (na * nb);
}

// Vetor médio de velocidade de uma janela — mesma direção usada pelos guards.
function avgVel(slice) {
  if (!slice.length) return [0, 0, 0];
  let sx = 0, sy = 0, sz = 0;
  for (const f of slice) { sx += n(f.vx); sy += n(f.vy); sz += n(f.vz); }
  return [sx / slice.length, sy / slice.length, sz / slice.length];
}

// Autocorrelação normalizada até maxLag inclusive. Retorna 0 quando o sinal
// tem variância desprezível (linha reta) — evita divisão por zero.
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
  // Pico local acima do piso, ignorando o zero-lag (que sempre vale 1)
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

  // Precisamos do maior buffer para todos os testes de forma.
  const maxWin = Math.max(winC, winW, winB);
  if (velBuf.length < maxWin) return null;

  // Fatia comum: a maior janela — cada teste re-fatia para sua janela específica.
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
      // Balanço = 1..2 inversões (meio ciclo ou ciclo completo). ZCR ≥ 3 seria
      // vibração/wave — capturada acima como ondulação.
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

  // Se não há pai (hips), qualquer movimento do próprio segmento é "isolado
  // por definição" (não há referência global para negar). Registramos ainda
  // assim como ocorrência — hips é frequentemente a fonte de isolação em
  // popping/boogaloo.
  if (!parentBuf || parentBuf.length < win) return true;

  const sPar = sliceByWindow(parentBuf, win);
  const parSpeed = sPar.reduce((s, f) => s + (n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz))), 0) / sPar.length;

  // Pai quase parado → segmento é claramente isolado.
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

  // Fora da faixa de velocidade típica de caminhada (parado ou correndo).
  if (hipMean < p.walkMinHipSpeed || hipMean > p.walkMaxHipSpeed) return false;

  // Coerência de translação hips↔torso: corpo desloca em bloco.
  const cos = cosBetween(avgVel(sHip), avgVel(sTor));
  if (cos < p.walkCosMin) return false;

  // Alternância bilateral das pernas: correlação de vy DEVE ser negativa
  // (uma sobe enquanto a outra desce). Sem descontar o hip primeiro, o
  // deslocamento global do quadril aparece em ambas as pernas com o mesmo
  // sinal e mascara a alternância — subtraímos vy_hip de cada perna.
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
  // Anti-correlação: corr ≤ -phaseMin (queremos negativo com magnitude ≥ limiar).
  return corr <= -p.walkLegPhaseMin;
}

// ---- Classe: buffers + acumuladores ---------------------------------------

/**
 * FundamentalsDetector
 *
 * Uso típico (por frame do vídeo):
 *   const det = new FundamentalsDetector({ fps: 30 });
 *   for (const frame of frames) {
 *     det.processFrame({
 *       timestamp: frame.t,           // segundos
 *       segments: {
 *         head:       { vx, vy, vz, speed, dt, effortLevel },
 *         torso:      { ... },
 *         hips:       { ... },
 *         arms_left:  { ... },
 *         arms_right: { ... },
 *         legs_left:  { ... },
 *         legs_right: { ... }
 *       }
 *     });
 *   }
 *   const report = det.getSummary();
 *
 * effortLevel por segmento é INFORMADO pelo caller (produzido pelo pipeline
 * pré-estabelecido). Este módulo não recalcula esforço.
 */
export class FundamentalsDetector {
  constructor({ fps = 30, params = {} } = {}) {
    if (!(fps > 0)) throw new Error('FundamentalsDetector: fps deve ser > 0');
    this.fps = fps;
    this.params = { ...DEFAULTS, ...params };
    this.bufferFrames = secToFrames(this.params.bufferSec, fps);
    this.cooldownFrames = secToFrames(this.params.cooldownSec, fps);

    // Buffers por segmento — cada entry: { vx, vy, vz, speed, effortLevel }
    this.buffers = Object.fromEntries(SEGMENTS.map(s => [s, []]));

    // Contadores: eventos (com cooldown) e frames ativos (duração bruta)
    this.events = this._emptyCounters();
    this.activeFrames = this._emptyCounters();

    // Cooldown por (fundamento, segmento) — frame do último disparo
    this.lastFire = {};
    for (const f of FUNDAMENTALS) {
      this.lastFire[f] = Object.fromEntries(SEGMENTS.map(s => [s, -Infinity]));
      // caminhadas é evento corporal, chave especial '__body'
      this.lastFire[f].__body = -Infinity;
    }

    this.frameIndex = 0;
    this.totalDurationSec = 0;
    this.lastTs = null;
  }

  _emptyCounters() {
    // Estrutura { fundamento: { total, byBand: {...}, bySegment: {...} } }
    const out = {};
    for (const f of FUNDAMENTALS) {
      out[f] = {
        total: 0,
        byBand: Object.fromEntries(BANDS.map(b => [b, 0])),
        bySegment: Object.fromEntries(SEGMENTS.map(s => [s, 0]))
      };
    }
    return out;
  }

  _pushBuffer(seg, sample) {
    const buf = this.buffers[seg];
    if (!buf) return; // segmento fora do vocabulário — ignorado silenciosamente
    buf.push({
      vx: n(sample.vx), vy: n(sample.vy), vz: n(sample.vz),
      speed: n(sample.speed) || Math.hypot(n(sample.vx), n(sample.vy), n(sample.vz)),
      effortLevel: sample.effortLevel ?? null
    });
    if (buf.length > this.bufferFrames) buf.splice(0, buf.length - this.bufferFrames);
  }

  _speedSeries(seg) {
    return this.buffers[seg].map(f => f.speed);
  }

  _tally(fundamento, seg, band, cooldownKey = seg) {
    // Frame ativo — sempre incrementa (medida de duração)
    this.activeFrames[fundamento].total++;
    this.activeFrames[fundamento].bySegment[seg]++;
    if (BANDS.includes(band)) this.activeFrames[fundamento].byBand[band]++;

    // Evento — com cooldown (medida de ocorrência discreta)
    const last = this.lastFire[fundamento][cooldownKey];
    if (this.frameIndex - last >= this.cooldownFrames) {
      this.events[fundamento].total++;
      this.events[fundamento].bySegment[seg]++;
      if (BANDS.includes(band)) this.events[fundamento].byBand[band]++;
      this.lastFire[fundamento][cooldownKey] = this.frameIndex;
    }
  }

  processFrame({ timestamp, segments }) {
    if (!segments || typeof segments !== 'object') return;

    // Atualiza buffers para todos os segmentos informados
    for (const seg of SEGMENTS) {
      if (segments[seg]) this._pushBuffer(seg, segments[seg]);
    }

    // Faixa por segmento — snapshot deste frame
    const bandOf = seg => segments[seg]?.effortLevel ?? null;

    // ── FORMA (mutex: circulares × ondulacoes × balancos) ─────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const shape = classifyShape(this.buffers[seg], this.fps, this.params);
      if (shape) this._tally(shape, seg, bandOf(seg));
    }

    // ── PULSOS (ortogonal à forma) ────────────────────────────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      if (detectPulse(this._speedSeries(seg), this.fps, this.params)) {
        this._tally('pulsos', seg, bandOf(seg));
      }
    }

    // ── ISOLAÇÕES (ortogonal à forma) ─────────────────────────────────────
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const parent = PARENT_MAP[seg];
      const parentBuf = parent ? this.buffers[parent] : null;
      if (detectIsolation(this.buffers[seg], parentBuf, this.fps, this.params)) {
        this._tally('isolacoes', seg, bandOf(seg));
      }
    }

    // ── CAMINHADAS (evento corporal — resolvido uma vez por frame) ────────
    const walking = detectWalk(
      this.buffers.hips, this.buffers.torso,
      this.buffers.legs_left, this.buffers.legs_right,
      this.fps, this.params
    );
    if (walking) {
      // Faixa dominante do frame para caminhada: hips (fonte da translação).
      const band = bandOf('hips') ?? bandOf('torso');
      // Segmento nominal: 'hips' (âncora da locomoção)
      this.activeFrames.caminhadas.total++;
      this.activeFrames.caminhadas.bySegment.hips++;
      if (BANDS.includes(band)) this.activeFrames.caminhadas.byBand[band]++;
      const last = this.lastFire.caminhadas.__body;
      if (this.frameIndex - last >= this.cooldownFrames) {
        this.events.caminhadas.total++;
        this.events.caminhadas.bySegment.hips++;
        if (BANDS.includes(band)) this.events.caminhadas.byBand[band]++;
        this.lastFire.caminhadas.__body = this.frameIndex;
      }
    }

    // ── Bookkeeping ───────────────────────────────────────────────────────
    if (this.lastTs !== null && Number.isFinite(timestamp)) {
      this.totalDurationSec += Math.max(0, timestamp - this.lastTs);
    }
    this.lastTs = Number.isFinite(timestamp) ? timestamp : this.lastTs;
    this.frameIndex++;
  }

  getSummary() {
    // Conversão de activeFrames → segundos (proxy de duração), respeitando fps.
    const secFactor = 1 / this.fps;
    const durationSec = {};
    for (const f of FUNDAMENTALS) {
      durationSec[f] = {
        total: parseFloat((this.activeFrames[f].total * secFactor).toFixed(2)),
        byBand: Object.fromEntries(
          BANDS.map(b => [b, parseFloat((this.activeFrames[f].byBand[b] * secFactor).toFixed(2))])
        ),
        bySegment: Object.fromEntries(
          SEGMENTS.map(s => [s, parseFloat((this.activeFrames[f].bySegment[s] * secFactor).toFixed(2))])
        )
      };
    }

    return Object.freeze({
      meta: Object.freeze({
        fps: this.fps,
        framesProcessed: this.frameIndex,
        totalDurationSec: parseFloat(this.totalDurationSec.toFixed(3))
      }),
      // events: ocorrências discretas (com cooldown de 300ms)
      events: this.events,
      // durationSec: duração acumulada em segundos (frames ativos / fps)
      durationSec,
      // Rótulos e faixas — expostos para consumidores que precisem iterar
      fundamentals: FUNDAMENTALS.slice(),
      bands: BANDS.slice()
    });
  }

  reset() {
    for (const s of SEGMENTS) this.buffers[s] = [];
    this.events = this._emptyCounters();
    this.activeFrames = this._emptyCounters();
    for (const f of FUNDAMENTALS) {
      for (const s of SEGMENTS) this.lastFire[f][s] = -Infinity;
      this.lastFire[f].__body = -Infinity;
    }
    this.frameIndex = 0;
    this.totalDurationSec = 0;
    this.lastTs = null;
  }
}

// Exportação nomeada dos detectores puros — permite reuso em testes ou em
// outros consumidores sem instanciar a classe.
export const _internals = Object.freeze({
  detectPulse, classifyShape, detectIsolation, detectWalk,
  autocorrelation, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS
});
