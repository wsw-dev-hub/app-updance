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
  'pulsos', 'balancos', 'circulares', 'ondulacoes', 'isolacoes', 'caminhadas',
  'linear',  // ← Rodada 3: movimento retilíneo (dominance ≥ linearDominance)
  'torcoes'  // ← Rodada 5.2: torção transversal (via SpatialProxyLayer)
]);

// Subtipos declarativos — quando um fundamento é reportado por subtipos (Rodada 5),
// o fundamento raiz NÃO recebe densidade/presence agregada; cada subtipo é
// classificado individualmente pelas PRESENCE_BANDS. Cooldowns são agregados
// pelo fundamento raiz (decisão do usuário 5): um único timer compartilhado.
//
//   isolacoes:
//     isol_axial     — cabeça+tronco em fase, quadril parado
//     isol_pelvica   — quadril ativo, tronco parado
//     isol_cefalica  — cabeça ativa, tronco parado
//   ondulacoes:
//     wave_temporal    — ZCR ≥ 2 no eixo dominante do próprio segmento (intra-segmento)
//     wave_propagante  — z_dev_ht + z_dev_th cruzam limiar na mesma janela (via SpatialProxyLayer)
export const FUNDAMENTAL_SUBTYPES = Object.freeze({
  isolacoes:  Object.freeze(['isol_axial', 'isol_pelvica', 'isol_cefalica']),
  ondulacoes: Object.freeze(['wave_temporal', 'wave_propagante']),
  // Rodada 6 — pulsos: DWELL POSICIONAL relativo do par hierárquico.
  // Aterrado = segmento passa mais tempo ABAIXO da sua posição média relativa
  //            (dwell na fase baixa do pulso).
  // Suspenso  = segmento passa mais tempo ACIMA da sua posição média relativa
  //            (dwell na fase alta). Convenção UDX: +y = descida. Ver classifyPulseSign.
  pulsos:     Object.freeze(['pulso_aterrado', 'pulso_suspenso']),
  // Rodada 5 — caminhadas: partição ternária de hipMean sobre [walkMin, walkMax].
  // Fronteiras vivem em DEFAULTS.walkSpeedSlowMax / walkSpeedFastMin.
  caminhadas: Object.freeze(['walk_lenta', 'walk_moderada', 'walk_rapida']),
  // Rodada 5.2 — torções axiais transversais, alimentadas pelo SpatialProxyLayer.
  //   torc_escapular — rot_mag_sh dominante; segmento reportado: 'torso'
  //   torc_pelvica   — rot_mag_hp dominante; segmento reportado: 'hips'
  //   torc_bloco     — ambos rot_mag_* ≥ piso E |twist_asymmetry| < torcBlocoTwistMax
  //                    (rótulo honesto: giro sincronizado — bloco OU contrarotação
  //                     pura são projetivamente indistinguíveis em câmera monocular).
  //                    Segmento reportado: 'torso' E 'hips' (dois _markSub no frame).
  torcoes:    Object.freeze(['torc_escapular', 'torc_pelvica', 'torc_bloco'])
});

// Rótulos legíveis dos subtipos e do novo fundamento — usados por tooltips (Rodada 5).
export const SUBTYPE_LABELS = Object.freeze({
  isol_axial:      'isolação axial (cabeça+tronco / quadril parado)',
  isol_pelvica:    'isolação pélvica (quadril / tronco parado)',
  isol_cefalica:   'isolação cefálica (cabeça / tronco parado)',
  wave_temporal:   'ondulação temporal (intra-segmento)',
  wave_propagante: 'ondulação propagante (body wave sagital)',
  linear:          'movimentos lineares',
  // Rodada 5
  pulso_aterrado:  'pulso aterrado (acentuação para baixo)',
  pulso_suspenso:  'pulso suspenso (acentuação para cima)',
  walk_lenta:      'caminhada lenta',
  walk_moderada:   'caminhada moderada',
  walk_rapida:     'caminhada rápida',
  // Rodada 5.2 — torções
  torc_escapular:  'torção escapular (ombros giram, quadris parados)',
  torc_pelvica:    'torção pélvica (quadris giram, ombros parados)',
  torc_bloco:      'torção sincronizada (bloco ou contrarotação)'
});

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

// Segmentos aceitos e seu pai-anatômico (para isolação legada e para uso
// estrutural na alocação de buffers). Fonte: mesma convenção adotada em
// motionGuards.js e explosionCalculator.js.
//
// Rodada 4: expandido com shoulder_left/right (pai: torso, ombros isolados)
// e hand_left/right (pai: arms_left/right respectivos, pontos terminais dos
// membros superiores). Esses novos segmentos ENTRAM em SEGS_BALANCOS mas
// NÃO são usados por detectIsolation legado nem por isolação axial (que
// opera só sobre head/torso/hips).
const PARENT_MAP = Object.freeze({
  head:           'torso',
  torso:          'hips',
  hips:           null,
  arms:           'torso',
  arms_left:      'torso',
  arms_right:     'torso',
  legs:           'hips',
  legs_left:      'hips',
  legs_right:     'hips',
  // Rodada 4 — novos segmentos para balanços (arcos)
  shoulder_left:  'torso',
  shoulder_right: 'torso',
  hand_left:      'arms_left',
  hand_right:     'arms_right'
});

const SEGMENTS = Object.freeze(Object.keys(PARENT_MAP));

// ── PARES DE PULSOS (Rodada 3) ───────────────────────────────────────────────
// Pulsos são medidos como oscilação VERTICAL RELATIVA (vy_seg − vy_pai) entre
// pares hierárquicos. O par (hips ↔ joelhos) usa a MÉDIA dos vy de legs_left e
// legs_right — sinalizado pelo sentinela '__legs_avg' (resolvido em runtime na
// Rodada 4). Autocorrelação da série vy_relativa detecta periodicidade em
// 1.5–5 Hz. Cooldown é AGREGADO ao fundamento 'pulsos' (decisão 5): os 3 pares
// compartilham um único timer.
const PULSE_PAIRS = Object.freeze([
  Object.freeze({ seg: 'head',  parent: 'torso',       parentMode: 'single' }),
  Object.freeze({ seg: 'torso', parent: 'hips',        parentMode: 'single' }),
  Object.freeze({ seg: 'hips',  parent: '__legs_avg',  parentMode: 'legs_avg' })
]);

// ── PARTIÇÃO DE SEGMENTOS POR FUNDAMENTO (Rodada 3) ──────────────────────────
// Cada fundamento opera apenas sobre um subconjunto declarativo de segmentos.
// Consumido pelos detectores refatorados na Rodada 4.
//
// Balanços (arcos): axiais + pontos terminais dos membros superiores.
// Segmentos shoulder_*, hand_* serão adicionados a PARENT_MAP na Rodada 4.
const SEGS_BALANCOS = Object.freeze([
  'head', 'torso', 'hips',
  'shoulder_left', 'shoulder_right',
  'hand_left', 'hand_right'
]);

// Movimentos lineares: apenas membros inteiros (arms_*, legs_*).
// Explicitamente EXCLUI axiais (head/torso/hips) — decisão de escopo.
const SEGS_LINEAR = Object.freeze([
  'arms_left', 'arms_right',
  'legs_left', 'legs_right'
]);

// Isolações: apenas trio axial (3 subtipos coexistindo). Membros excluídos.
const SEGS_ISOLACOES_AXIAL = Object.freeze(['head', 'torso', 'hips']);

// ── VETO DE BALANÇOS SOB TORÇÃO ATIVA (Rodada 5.2) ──────────────────────────
// Quando o fundamento 'torcoes' dispara no frame, estes segmentos são vetados
// APENAS para o ramo 'balancos' de classifyShape (circulares / ondulacoes_temporal
// / linear seguem competindo normalmente — decisão 4 do usuário).
// Justificativa: numa torção do tronco, ombros/mãos/braços são translacionalmente
// carregados sem que o próprio movimento seja um balanço genuíno; sua assinatura
// vx/vy é indistinguível de um swing real olhando só o buffer segmentar.
// Nota: 'arms_left'/'arms_right' entram no set por completude semântica (decisão 3),
// mas na prática nunca receberiam 'balancos' porque não pertencem a SEGS_BALANCOS.
const SEGS_TORCAO_VETO_BALANCOS = Object.freeze(new Set([
  'shoulder_left', 'shoulder_right',
  'hand_left', 'hand_right',
  'arms_left', 'arms_right'
]));

// Segmentos globais que NÃO devem gerar densidade (evita dupla contagem com
// laterais). Espelha DENSITY_EXCLUDE_SEGS do explosionCalculator.js.
const SEGS_EXCLUDE_FROM_DENSITY = Object.freeze(new Set(['arms', 'legs']));

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de
// velocidade normalizada por bodyScale, cosseno). fps converte para frames em
// runtime via secToFrames.
const DEFAULTS = Object.freeze({
  bufferSec:       2.5,   // horizonte máximo de retenção — cobre janela do pulso

  
  // pulsos — Rodada 6: pilar migrado de VELOCIDADE (vy_rel) para DESLOCAMENTO
  // (y_rel = integral detrended de vy_rel). ACF, amplitude e classificação
  // operam na série posicional; velocidade permanece só como sanity-check
  // anti-ruído. Ver detectPulseRelative + classifyPulseSign.
  pulseWinSec:     1.0,    // ↓ de 1.5 — reduz warm-up; admite pulsos de menor duração
  pulseMinHz:      1.0,    // ↓ de 1.5 — admite pulsos lentos (~60 BPM)
  pulseMaxHz:      6.0,    // ↑ de 5.0 — admite pulsos rápidos (~360 BPM)
  pulseMinAcf:     0.20,   // ↓ de 0.35 — permissivo com ritmos ligeiramente instáveis
  pulseAmpDisp:    0.010,  // NOVO (pilar): amplitude MÍN. de y_rel (max−min, bodyScale)
  pulseAmpMod:     0.15,   // ↓ de 0.30 — gate secundário sobre |y_rel|
  pulseMinMeanSpd: 0.010,  // ↓ de 0.03 — degradado a sanity-check de vy_rel

  // balancos — curvatura (dominance ∈ [swingDominance, linearDominance)) + ida-e-volta
  // Fronteira superior com 'linear' introduzida na Rodada 3 via linearDominance.
  swingWinSec:     0.5,
  swingMinSpeed:   0.08,
  swingDominance:  0.55,

  // linear — movimento retilíneo: dominance ≥ linearDominance E ZCR ≤ linearZcrMax
  // no eixo dominante. Opera apenas em SEGS_LINEAR (membros inteiros).
  linearWinSec:    0.5,
  linearMinSpeed:  0.08,
  linearDominance: 0.90,
  linearZcrMax:    0,      // Rodada 4: sem inversões no eixo dominante (retilíneo estrito)

  // circulares — ZCR ≥ 2, X≈Y
  circleWinSec:    0.6,
  circleMinSpeed:  0.05,
  circleAxisMin:   0.60,
  circleSustain:   0.55,

  // ondulacoes canal temporal — INFLEXÃO ESPACIAL (sinal da curvatura 2D),
  // eixo assimétrico (intra-segmento). Rodada 5.x — refinamento semântico:
  // arco (concavidade constante) = balanço; 'S' (curvatura muda de sinal) = ondulação.
  waveWinSec:      0.55,
  waveMinSpeed:    0.05,
  waveAxisMin:     0.15,
  waveAxisMax:     0.60,
  waveCurvFlipMin: 2,     // ≥2 inversões de sinal em κ_signal para caracterizar 'S'
                          // (1 é permissivo demais — reversões temporais residuais podem
                          // gerar 1 flip mesmo em arcos; ≥2 exige inflexão sustentada)
  waveCurvGateFrac: 0.35, // frames com |v| < gate·meanSp são ignorados no cross product
                          // (curvatura mal-definida perto de reversões — evita ruído)
  

  // ondulacoes canal propagante — body wave sagital via SpatialProxyLayer (Rodada 4)
  // Ambos z_dev_ht e z_dev_th devem cruzar propMagMin dentro de uma janela de
  // propWinSec, com confiança mínima propConfMin em ambos.
  propWinSec:      0.80,
  propMagMin:      0.06,
  propConfMin:     0.40,

  // isolacoes — 3 subtipos axiais (Rodada 4). Cooldown agregado (decisão 5).
  // Critérios individuais:
  //   isol_axial:    cos(vHead, vTorso) ≥ isolAxialCosMin AND hipsSpeed < isolSpeedFloor
  //   isol_pelvica:  hipsSpeed ≥ isoMinSpeed AND torsoSpeed < isolSpeedFloor
  //   isol_cefalica: headSpeed ≥ isoMinSpeed AND torsoSpeed < isolSpeedFloor
  isoWinSec:       0.30,
  isoCosMax:       0.85,      // legado; usado por detectIsolation atual até Rodada 4
  isoMinSpeed:     0.05,
  isolAxialCosMin: 0.85,      // cos mínimo entre vHead e vTorso para "em fase"
  isolSpeedFloor:  0.025,     // "parado" = speed < isolSpeedFloor (metade de isoMinSpeed)

  // caminhadas — coerência hips↔torso + alternância bilateral
  walkWinSec:      0.8,
  walkMinHipSpeed: 0.02,
  walkMaxHipSpeed: 0.30,
  walkCosMin:      0.75,
  walkLegPhaseMin: 0.35,
  // Rodada 5 — partição ternária da velocidade média do quadril (subtipos).
  // Fronteiras redondas cobrindo simetricamente a faixa [walkMin, walkMax]:
  //   lenta     ∈ [walkMinHipSpeed, walkSpeedSlowMax)
  //   moderada  ∈ [walkSpeedSlowMax, walkSpeedFastMin)
  //   rápida    ∈ [walkSpeedFastMin, walkMaxHipSpeed]
  walkSpeedSlowMax: 0.10,
  walkSpeedFastMin: 0.20,
  // guard de postura (Rodada 4): pula frame quando proxies indicam corpo horizontal.
  // Threshold ereto vive em SpatialProxyLayer.postureThreshold (default 1.5).
  // postureGuardEnabled=true faz processFrame consumir posture_vertical dos proxies;
  // false ignora o guard (para testes/backward compat quando proxies não são passados).
  postureGuardEnabled: true,

  // torcoes (Rodada 5.2) — detecção via rot_mag_sh/rot_mag_hp/twist_asymmetry
  // do SpatialProxyLayer. Gate: max(magSh, magHp) ≥ torcMagMin AND
  // mean(conf_twist) ≥ torcConfMin ao longo da janela. Subtipo 'torc_bloco'
  // requer ambos mags acima do piso E |twistMax| < torcBlocoTwistMax (estrito).
  // Cooldown agregado em '__body' (compartilha timer com todo o fundamento).
  torcWinSec:        0.50,
  torcMagMin:        0.15,
  torcConfMin:       0.40,
  torcBlocoTwistMax: 0.05,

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

// Rodada 4: escala de amplitude para sinais signed (usada em detectPulseRelative,
// substituindo o antigo "mean speed" que exigia sinal não-negativo).
function rms(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (const v of arr) s += v * v;
  return Math.sqrt(s / arr.length);
}


// Rodada 6: detrend linear (mínimos quadrados) para a série de deslocamento
// integrada (y_rel = cumsum(vy_rel·dt)). Necessário porque cumsum de um sinal
// com viés ou ruído acumulado é um random-walk, cuja ACF é dominada pela
// tendência, não pela periodicidade do pulso. Remove só a componente linear
// (slope + intercept); preserva a oscilação em torno da linha de tendência.
function linearDetrend(arr) {
  const n = arr.length;
  if (n < 2) return arr.slice();
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) {
    sx += i; sy += arr[i]; sxy += i * arr[i]; sxx += i * i;
  }
  const meanX = sx / n, meanY = sy / n;
  const denom = sxx - n * meanX * meanX;
  const slope = denom > 1e-12 ? (sxy - n * meanX * meanY) / denom : 0;
  const intercept = meanY - slope * meanX;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = arr[i] - (slope * i + intercept);
  return out;
}

// Rodada 4: constrói um slice de pai alinhado frame-a-frame para pulsos,
// tratando dois modos:
//   - 'single': slice direto do buffer do pai nomeado
//   - 'legs_avg': média elemento-a-elemento de legs_left e legs_right
// Retorna null se buffers insuficientes.
function buildPulseParentSlice(pair, buffers, win) {
  if (pair.parentMode === 'single') {
    const buf = buffers[pair.parent];
    if (!buf || buf.length < win) return null;
    return sliceByWindow(buf, win);
  }
  if (pair.parentMode === 'legs_avg') {
    const bL = buffers.legs_left, bR = buffers.legs_right;
    if (!bL || !bR || bL.length < win || bR.length < win) return null;
    const sL = sliceByWindow(bL, win);
    const sR = sliceByWindow(bR, win);
    return sL.map((f, i) => ({
      vx: (n(f.vx) + n(sR[i]?.vx)) / 2,
      vy: (n(f.vy) + n(sR[i]?.vy)) / 2,
      vz: (n(f.vz) + n(sR[i]?.vz)) / 2,
      speed: (n(f.speed) + n(sR[i]?.speed)) / 2
    }));
  }
  return null;
}

// ---- Detectores puros (sem estado) ----------------------------------------

// Rodada 6: pilar migrado de VELOCIDADE para DESLOCAMENTO. A ACF opera sobre
// y_rel = ∫ vy_rel dt (integração cumulativa) após detrend linear. O gate
// primário de amplitude é (max−min) de y_rel (pulseAmpDisp). Gate secundário
// (pulseAmpMod) segue sobre |y_rel|; sanity-check anti-ruído (pulseMinMeanSpd)
// segue sobre mean(|vy_rel|). Assinatura e schema de retorno preservados:
// campos shareDown/shareUp mantidos (semântica trocada para dwell posicional).
// Legacy detectPulseLegacy(speed) intacto para retrocompat de _internals.
function detectPulseRelative(segBuf, parentSlice, fps, p) {
  const win = secToFrames(p.pulseWinSec, fps);
  if (segBuf.length < win) return null;
  if (!parentSlice || parentSlice.length !== win) return null;

  const segSlice = sliceByWindow(segBuf, win);

  // Série signed de VELOCIDADE relativa vertical (insumo para integração).
  const vyRel = segSlice.map((f, i) => n(f.vy) - n(parentSlice[i]?.vy));

  // Sanity-check anti-ruído: rejeita janelas de puro ruído sem sinal algum.
  // NÃO é mais gate de detecção — só descarta ausência total de movimento.
  const meanAbsVy = vyRel.reduce((s, v) => s + Math.abs(v), 0) / vyRel.length;
  if (meanAbsVy < p.pulseMinMeanSpd) return null;

  // ── PILAR: série de DESLOCAMENTO relativo vertical y_rel(t) ──
  // vy está em bodyScale/s; dt = 1/fps. Após integrar, detrend linear remove
  // deriva acumulada (random-walk) que dominaria a ACF de outra forma.
  const dt = 1 / Math.max(fps, 1e-6);
  const yRelRaw = new Array(vyRel.length);
  let acc = 0;
  for (let i = 0; i < vyRel.length; i++) {
    acc += vyRel[i] * dt;
    yRelRaw[i] = acc;
  }
  const yRel = linearDetrend(yRelRaw);

  // Gate PRIMÁRIO: amplitude de deslocamento (unidades bodyScale).
  const maxY = Math.max(...yRel);
  const minY = Math.min(...yRel);
  const ampDisp = maxY - minY;
  if (ampDisp < p.pulseAmpDisp) return null;

  // Gate SECUNDÁRIO (relaxado): modulação sobre |y_rel| — rejeita casos
  // degenerados onde a amplitude vem de um único outlier no extremo da janela.
  const absY = yRel.map(Math.abs);
  const maxAbsY = Math.max(...absY);
  const minAbsY = Math.min(...absY);
  const ampMod = (maxAbsY - minAbsY) / (maxAbsY + 1e-9);
  if (ampMod < p.pulseAmpMod) return null;

  // PILAR: periodicidade via ACF sobre a série de POSIÇÃO. Integração atua como
  // low-pass, atenuando ruído de frame-a-frame e robustecendo o pico da ACF.
  const minLag = Math.max(1, Math.round(fps / p.pulseMaxHz));
  const maxLag = Math.min(yRel.length - 2, Math.round(fps / p.pulseMinHz));
  if (maxLag <= minLag) return null;

  const acf = autocorrelation(yRel, maxLag);
  let peak = 0, peakLag = -1;
  for (let l = minLag; l <= maxLag; l++) {
    const isLocal = acf[l] > acf[l - 1] && (l === maxLag || acf[l] > acf[l + 1]);
    if (isLocal && acf[l] > peak) { peak = acf[l]; peakLag = l; }
  }
  if (peak < p.pulseMinAcf) return null;

  // Classificação por DWELL POSICIONAL. classifyPulseSign opera sobre a MESMA
  // série yRel usada pela ACF, garantindo coerência entre pulso e subtipo.
  const sign = classifyPulseSign(yRel);
  return {
    subtipo: sign.subtipo,
    metricas: {
      acfPeak:     peak,
      hzEstimated: peakLag > 0 ? fps / peakLag : 0,
      ampDisp,                  // amplitude posicional (novo pilar)
      ampMod,                   // modulação secundária (mantido)
      meanAmp:     meanAbsVy,   // vy médio absoluto — retrocompat de tooltip
      shareDown:   sign.shareDown,
      shareUp:     sign.shareUp
    }
  };
}

// Legacy — mantido para retrocompat de _internals (não usado por processFrame).
function detectPulseLegacy(speedBuf, fps, p) {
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

// Rodada 5.x — sinal da curvatura 2D para distinguir arco (concavidade constante)
// de 'S' (curvatura alterna sinal). Retorna número de inversões de sinal do cross
// product (vx·Δvy − vy·Δvx), ignorando frames com |v| abaixo de `gateFrac · meanSp`
// (curvatura mal-definida em reversões; evita falsos positivos de inflexão).
// Uma ida-e-volta pelo mesmo caminho NÃO gera inversão de sinal — tanto v quanto
// Δv invertem juntos e o cross preserva sinal. Portanto o critério discrimina
// concavidade ESPACIAL, não reversão TEMPORAL.
function countCurvatureSignFlips(slice, gateFrac) {
  if (slice.length < 3) return 0;
  const speeds = slice.map(f => Math.hypot(n(f.vx), n(f.vy)));
  const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  const gate = gateFrac * meanSp;
  let flips = 0, prevSign = 0;
  for (let i = 0; i < slice.length - 1; i++) {
    if (speeds[i] < gate) { prevSign = 0; continue; }
    const cross = n(slice[i].vx) * (n(slice[i+1].vy) - n(slice[i].vy))
                - n(slice[i].vy) * (n(slice[i+1].vx) - n(slice[i].vx));
    if (cross === 0) continue;
    const sign = cross > 0 ? 1 : -1;
    if (prevSign !== 0 && sign !== prevSign) flips++;
    prevSign = sign;
  }
  return flips;
}

// Rodada 4: classificador de forma agora retorna { tipo, metricas } | null
// (para tooltips em Rodada 5). Adiciona roteamento balanço × linear via
// SEGS_BALANCOS / SEGS_LINEAR — cada segmento compete apenas na partição
// à qual pertence. circulares e ondulacoes (temporal) permanecem
// aplicáveis a qualquer segmento processável.
//
// Ordem do mutex: circulares → ondulacoes → (balancos OU linear).
// balancos: dominance ∈ [swingDominance, linearDominance).
// linear:   dominance ≥ linearDominance AND zDom ≤ linearZcrMax.
// Para ondulacoes retornadas aqui, o subtipo é 'wave_temporal'.
const _SET_SEGS_BALANCOS = new Set(SEGS_BALANCOS);
const _SET_SEGS_LINEAR   = new Set(SEGS_LINEAR);

// Rodada 5.2 — assinatura estendida com `vetoBalancos` opcional (Set<string> | null).
// Quando o consumidor detecta torção ativa no frame, passa SEGS_TORCAO_VETO_BALANCOS;
// classifyShape então SUPRIME apenas o ramo 'balancos' para segmentos no set.
// Circulares / ondulacoes_temporal / linear seguem competindo normalmente
// (decisão 4 do usuário: veto restrito a balanços). Chamadas sem o 4º arg extra
// mantêm 100% retrocompat (default null = nenhum veto).
function classifyShape(velBuf, seg, fps, p, vetoBalancos = null) {
  const winC = secToFrames(p.circleWinSec, fps);
  const winW = secToFrames(p.waveWinSec, fps);
  const winB = secToFrames(p.swingWinSec, fps);
  const winL = secToFrames(p.linearWinSec, fps);

  const maxWin = Math.max(winC, winW, winB, winL);
  if (velBuf.length < maxWin) return null;

  const sC = sliceByWindow(velBuf, winC);
  const sW = sliceByWindow(velBuf, winW);
  const sB = sliceByWindow(velBuf, winB);
  const sL = sliceByWindow(velBuf, winL);

  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));

  // --- CIRCULAR ---
  {
    const speeds = sC.map(speedOf);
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
        if (axisRatio >= p.circleAxisMin && sustain >= p.circleSustain) {
          return { tipo: 'circulares', subtipo: null,
            metricas: { zx, zy, axisRatio, sustain, peakSpeed: peakSp } };
        }
      }
    }
  }

    // --- ONDULAÇÃO (canal temporal — intra-segmento) ---
  // Rodada 5.x — critério de INFLEXÃO ESPACIAL:
  // curvatura 2D (cross product) deve inverter de sinal ≥ waveCurvFlipMin vezes,
  // caracterizando trajetória em 'S' (não arco simples ida-e-volta).
  // Substitui `max(zx,zy) >= 2` que confundia reversão temporal com inflexão.
  // zx/zy mantidos nas métricas para retrocompat de tooltips.
  {
    const speeds = sW.map(speedOf);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.waveMinSpeed) {
      const curvFlips = countCurvatureSignFlips(sW, p.waveCurvGateFrac);
      if (curvFlips >= p.waveCurvFlipMin) {
        const zx = zcr(sW.map(f => n(f.vx)));
        const zy = zcr(sW.map(f => n(f.vy)));
        const absVx = sW.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sW.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const axisRatio = Math.min(absVx, absVy) / (Math.max(absVx, absVy) + 1e-9);
        if (axisRatio >= p.waveAxisMin && axisRatio < p.waveAxisMax) {
          return { tipo: 'ondulacoes', subtipo: 'wave_temporal',
            metricas: { zx, zy, curvFlips, axisRatio, meanSpeed: meanSp } };
        }
      }
    }
  }

  // --- BALANÇO OU LINEAR (partição por segmento) ---
  // Rodada 5.2 — veto de balanços quando torção está ativa. Aplicado ANTES da
  // avaliação de dominance/ZCR para evitar computação supérflua. isLinSeg
  // permanece inalterado (decisão 4: veto restrito a balanços).
  const isBalSeg = _SET_SEGS_BALANCOS.has(seg) && !(vetoBalancos && vetoBalancos.has(seg));
  const isLinSeg = _SET_SEGS_LINEAR.has(seg);

    if (isBalSeg) {
    const speeds = sB.map(speedOf);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.swingMinSpeed) {
      // Rodada 5.x — balanço agora exige CONCAVIDADE CONSTANTE (curvFlips < waveCurvFlipMin).
      // A restrição totalZ ∈ [1,2] era proxy indireto e admitia arcos ida-e-volta
      // com componente bi-axial; a nova guarda por sinal de curvatura é intrínseca
      // ao formato espacial e simétrica ao critério de ondulação (mutex geométrico).
      const curvFlips = countCurvatureSignFlips(sB, p.waveCurvGateFrac);
      if (curvFlips < p.waveCurvFlipMin) {
        const zx = zcr(sB.map(f => n(f.vx)));
        const zy = zcr(sB.map(f => n(f.vy)));
        const absVx = sB.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sB.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const dominance = Math.max(absVx, absVy) / (absVx + absVy + 1e-9);
        // Fronteira: [swingDominance, linearDominance)
        if (dominance >= p.swingDominance && dominance < p.linearDominance) {
          return { tipo: 'balancos', subtipo: null,
            metricas: { zx, zy, curvFlips, dominance, meanSpeed: meanSp } };
        }
      }
    }
  } else if (isLinSeg) {
    const speeds = sL.map(speedOf);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.linearMinSpeed) {
      const absVx = sL.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
      const absVy = sL.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
      const dominance = Math.max(absVx, absVy) / (absVx + absVy + 1e-9);
      if (dominance >= p.linearDominance) {
        const dominantAxis = absVx >= absVy ? 'vx' : 'vy';
        const zDom = zcr(sL.map(f => n(f[dominantAxis])));
        if (zDom <= p.linearZcrMax) {
          return { tipo: 'linear', subtipo: null,
            metricas: { dominance, dominantAxis, zDom, meanSpeed: meanSp } };
        }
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

// Rodada 4: nova detecção axial de isolações com 3 subtipos.
// Casos 1 e 2 mutuamente exclusivos (hips parado × hips ativo).
// Casos 1 e 3 mutuamente exclusivos (torso ativo em fase × torso parado).
// Casos 2 e 3 podem coexistir (tronco parado + hips e cabeça ativos).
// Retorna { subtypes: Set<string>, metricas } ou null se buffers insuficientes.
function detectIsolationAxial(buffers, fps, p) {
  const win = secToFrames(p.isoWinSec, fps);
  const bH = buffers.head, bT = buffers.torso, bHp = buffers.hips;
  if (!bH || !bT || !bHp) return null;
  if (bH.length < win || bT.length < win || bHp.length < win) return null;

  const sH  = sliceByWindow(bH,  win);
  const sT  = sliceByWindow(bT,  win);
  const sHp = sliceByWindow(bHp, win);

  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));
  const meanSpd = arr => arr.reduce((s, f) => s + speedOf(f), 0) / arr.length;

  const headSpd  = meanSpd(sH);
  const torsoSpd = meanSpd(sT);
  const hipsSpd  = meanSpd(sHp);

  const subtypes = new Set();
  const cosHT = cosBetween(avgVel(sH), avgVel(sT));

  // Caso 1 — cabeça+tronco em fase, quadril parado (isol_axial)
  if (hipsSpd < p.isolSpeedFloor
      && Math.max(headSpd, torsoSpd) >= p.isoMinSpeed
      && cosHT >= p.isolAxialCosMin) {
    subtypes.add('isol_axial');
  }

  // Caso 2 — quadril ativo, tronco parado (isol_pelvica)
  if (hipsSpd >= p.isoMinSpeed && torsoSpd < p.isolSpeedFloor) {
    subtypes.add('isol_pelvica');
  }

  // Caso 3 — cabeça ativa, tronco parado (isol_cefalica)
  if (headSpd >= p.isoMinSpeed && torsoSpd < p.isolSpeedFloor) {
    subtypes.add('isol_cefalica');
  }

  return {
    subtypes,
    metricas: { headSpd, torsoSpd, hipsSpd, cosHT }
  };
}

// Rodada 4: detecção de onda propagante sagital (body wave).
// Consome histórico de proxies do SpatialProxyLayer. Ambos z_dev_ht e z_dev_th
// devem cruzar propMagMin na mesma janela, com confiança média ≥ propConfMin.
// Retorna { metricas } | null.
function detectWavePropagante(proxyHist, fps, p) {
  const win = secToFrames(p.propWinSec, fps);
  if (!proxyHist || proxyHist.length < win) return null;
  const slice = sliceByWindow(proxyHist, win);

  // Rodada 5.1 — se QUALQUER amostra da janela é não-vertical (posture guard
  // bloqueou o frame), a detecção é abortada: mesmo amostras verticais
  // convivem com z_dev inflado logo após bloqueio horizontal, e propagar
  // isso violaria a exclusão do guard. Amostras legadas sem o campo são
  // tratadas como verticais (default true no push) para retrocompat.
  for (const pr of slice) {
    if (pr.posture_vertical === false) return null;
  }

  let htMax = 0, thMax = 0, confHt = 0, confTh = 0;
  for (const pr of slice) {
    const zh = n(pr.z_dev_ht), zt = n(pr.z_dev_th);
    if (zh > htMax) htMax = zh;
    if (zt > thMax) thMax = zt;
    confHt += n(pr.conf_z_ht);
    confTh += n(pr.conf_z_th);
  }
  confHt /= slice.length;
  confTh /= slice.length;

  if (htMax < p.propMagMin || thMax < p.propMagMin) return null;
  if (confHt < p.propConfMin || confTh < p.propConfMin) return null;

    return { metricas: { htMax, thMax, confHt, confTh, windowFrames: win } };
}

// Rodada 5.2 — detecção de torções transversais.
// Consome histórico de proxies do SpatialProxyLayer (rot_mag_sh, rot_mag_hp,
// twist_asymmetry, conf_twist). Coerência com detectWavePropagante: qualquer
// amostra não-vertical na janela aborta a detecção (o guard de postura vaza
// senão, e projeções horizontais inflam artificialmente rot_mag_*).
// Retorna { subtypes: Set<string>, metricas } | null.
// Subtipos NÃO são mutex — contrarotação assimétrica emite {torc_escapular,
// torc_pelvica} coexistindo (o mesmo padrão adotado por isol_pelvica +
// isol_cefalica). Cooldown '__body' agregado a jusante trata a semântica.
function detectTorcao(proxyHist, fps, p) {
  const win = secToFrames(p.torcWinSec, fps);
  if (!proxyHist || proxyHist.length < win) return null;
  const slice = sliceByWindow(proxyHist, win);

  for (const pr of slice) {
    if (pr.posture_vertical === false) return null;
  }

  let magShMax = 0, magHpMax = 0, twistAbsMax = 0, twistSignedAtMax = 0, confSum = 0;
  for (const pr of slice) {
    const ms = n(pr.rot_mag_sh);
    const mh = n(pr.rot_mag_hp);
    const tw = n(pr.twist_asymmetry);
    if (ms > magShMax) magShMax = ms;
    if (mh > magHpMax) magHpMax = mh;
    const twAbs = Math.abs(tw);
    if (twAbs > twistAbsMax) { twistAbsMax = twAbs; twistSignedAtMax = tw; }
    confSum += n(pr.conf_twist);
  }
  const confMean = confSum / slice.length;

  if (Math.max(magShMax, magHpMax) < p.torcMagMin) return null;
  if (confMean < p.torcConfMin) return null;

  const bothActive = magShMax >= p.torcMagMin && magHpMax >= p.torcMagMin;
  const shOnly     = magShMax >= p.torcMagMin && magHpMax <  p.torcMagMin;
  const hpOnly     = magHpMax >= p.torcMagMin && magShMax <  p.torcMagMin;
  const twistSmall = twistAbsMax < p.torcBlocoTwistMax;

  const subtypes = new Set();
  if (bothActive && twistSmall) {
    // Bloco (ou contrarotação pura — projetivamente indistinguíveis).
    subtypes.add('torc_bloco');
  } else if (bothActive) {
    // Ambos cíngulos ativos com assimetria significativa: contrarotação
    // assimétrica. Emite os dois subtipos; cooldown '__body' a jusante
    // arbitra qual entra em 'fired' (herança de isol_pelvica + isol_cefalica).
    subtypes.add('torc_escapular');
    subtypes.add('torc_pelvica');
  } else if (shOnly) {
    subtypes.add('torc_escapular');
  } else if (hpOnly) {
    subtypes.add('torc_pelvica');
  }
  if (subtypes.size === 0) return null;

  return {
    subtypes,
    metricas: {
      magShMax, magHpMax, twistAbsMax, twistSignedAtMax, confMean,
      windowFrames: win
    }
  };
}

// Rodada 6 — pilar migrado de ACENTUAÇÃO DE VELOCIDADE (∫vy² particionada por
// sinal) para DWELL POSICIONAL: fração da janela em que o segmento permanece
// ABAIXO vs ACIMA de sua posição média relativa (yRel = ∫vy_rel dt detrended).
// Convenção UDX (imagem: +y = descida):
//   yRel > mean(yRel) ⇒ segmento abaixo do centro → dwell de aterramento
//   yRel < mean(yRel) ⇒ segmento acima do centro → dwell de suspensão
// A troca alinha o algoritmo à intuição do dançarino: "aterrado" e "suspenso"
// descrevem ONDE o corpo passa mais tempo, não com que energia acelera.
// Empate exato ou série vazia → default 'pulso_aterrado' (fallback determinístico).
function classifyPulseSign(yRel) {
  if (!yRel || yRel.length === 0) {
    return { subtipo: 'pulso_aterrado', shareDown: 0.5, shareUp: 0.5 };
  }
  const mean = yRel.reduce((a, b) => a + b, 0) / yRel.length;
  let framesDown = 0, framesUp = 0;
  for (const v of yRel) {
    if (v > mean)      framesDown++;
    else if (v < mean) framesUp++;
  }
  const total = framesDown + framesUp;
  if (total === 0) {
    return { subtipo: 'pulso_aterrado', shareDown: 0.5, shareUp: 0.5 };
  }
  const shareDown = framesDown / total;
  const shareUp   = framesUp   / total;
  return {
    subtipo: shareDown >= shareUp ? 'pulso_aterrado' : 'pulso_suspenso',
    shareDown, shareUp
  };
}

// Rodada 5 — partição ternária da caminhada por hipMean, usando fronteiras
// declarativas de p.walkSpeedSlowMax / p.walkSpeedFastMin (ver DEFAULTS).
function classifyWalkSpeed(hipMean, p) {
  if (hipMean < p.walkSpeedSlowMax) return 'walk_lenta';
  if (hipMean < p.walkSpeedFastMin) return 'walk_moderada';
  return 'walk_rapida';
}

function detectWalk(hipsBuf, torsoBuf, legLeftBuf, legRightBuf, fps, p) {
  const win = secToFrames(p.walkWinSec, fps);
  if (!hipsBuf || !torsoBuf || !legLeftBuf || !legRightBuf) return null;
  if (hipsBuf.length < win || torsoBuf.length < win) return null;
  if (legLeftBuf.length < win || legRightBuf.length < win) return null;

  const sHip = sliceByWindow(hipsBuf, win);
  const sTor = sliceByWindow(torsoBuf, win);
  const sLL  = sliceByWindow(legLeftBuf, win);
  const sLR  = sliceByWindow(legRightBuf, win);

  const hipMean = sHip.reduce((s, f) => s + (n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz))), 0) / sHip.length;

  if (hipMean < p.walkMinHipSpeed || hipMean > p.walkMaxHipSpeed) return null;

  const cos = cosBetween(avgVel(sHip), avgVel(sTor));
  if (cos < p.walkCosMin) return null;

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
  if (denom < 1e-9) return null;
  const corr = num / denom;
  if (corr > -p.walkLegPhaseMin) return null;

  // Rodada 5 — subtipo por velocidade média do quadril (partição ternária).
  return {
    subtipo: classifyWalkSpeed(hipMean, p),
    metricas: { hipMean, cos, legPhaseCorr: corr }
  };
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

    // ── Rodada 4: histórico de proxies do SpatialProxyLayer (para wave_propagante)
    // e contador de frames descartados pelo posture guard.
    this.proxyHistory = [];
    this.proxyBufferFrames = secToFrames(this.params.propWinSec, fps);
    this.framesSkippedByPostureGuard = 0;
  }

  _emptyActive() {
    const out = {};
    for (const f of FUNDAMENTALS) out[f] = new Set();
    return out;
  }

  // Rodada 4: estrutura paralela para subtipos. Chaves são os IDs dos subtipos
  // declarados em FUNDAMENTAL_SUBTYPES (isol_axial, isol_pelvica, isol_cefalica,
  // wave_temporal, wave_propagante).
  _emptyActiveSub() {
    const out = {};
    for (const parent of Object.keys(FUNDAMENTAL_SUBTYPES)) {
      for (const sub of FUNDAMENTAL_SUBTYPES[parent]) out[sub] = new Set();
    }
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

  /*_mark(frameEntry, fundamento, seg, cooldownKey = seg) {
    frameEntry.active[fundamento].add(seg);
    const last = this.lastFire[fundamento][cooldownKey];
    if (this.frameIndex - last >= this.cooldownFrames) {
      frameEntry.fired[fundamento].add(seg);
      this.lastFire[fundamento][cooldownKey] = this.frameIndex;
    }
  }*/

  // Rodada 5: parâmetro opcional 'metricas' captura tooltip data em entry.metricas.
  // Backward-compat: chamadas sem o parâmetro continuam funcionando.
  _mark(frameEntry, fundamento, seg, cooldownKey = seg, metricas = null) {
    frameEntry.active[fundamento].add(seg);
    const last = this.lastFire[fundamento][cooldownKey];
    if (this.frameIndex - last >= this.cooldownFrames) {
      frameEntry.fired[fundamento].add(seg);
      this.lastFire[fundamento][cooldownKey] = this.frameIndex;
    }
    if (metricas) {
      if (!frameEntry.metricas.byFundamento[fundamento]) {
        frameEntry.metricas.byFundamento[fundamento] = {};
      }
      frameEntry.metricas.byFundamento[fundamento][seg] = metricas;
    }
  }

  // Rodada 4: marca aggregate + subtype. Cooldown é sempre AGREGADO pelo
  // fundamento raiz (decisão 5): se aggregate já disparou dentro do cooldown,
  // subtype também não dispara (mas ambos entram em active).
  // Rodada 5: captura de métricas em entry.metricas.bySubtipo (para tooltip).
  _markSub(frameEntry, fundamentoRaiz, subtype, seg, cooldownKey = seg, metricas = null) {
    // Aggregate active
    frameEntry.active[fundamentoRaiz].add(seg);
    // Subtype active
    if (frameEntry.activeSub[subtype]) frameEntry.activeSub[subtype].add(seg);
    // Cooldown pelo raiz
    const last = this.lastFire[fundamentoRaiz][cooldownKey];
    if (this.frameIndex - last >= this.cooldownFrames) {
      frameEntry.fired[fundamentoRaiz].add(seg);
      if (frameEntry.firedSub[subtype]) frameEntry.firedSub[subtype].add(seg);
      this.lastFire[fundamentoRaiz][cooldownKey] = this.frameIndex;
    }
    if (metricas) {
      if (!frameEntry.metricas.bySubtipo[subtype]) {
        frameEntry.metricas.bySubtipo[subtype] = {};
      }
      frameEntry.metricas.bySubtipo[subtype][seg] = metricas;
    }
  }

  processFrame({ timestamp, segments, proxies }) {
    if (!segments || typeof segments !== 'object') return;

    // Buffers cinemáticos sempre populados (mesmo em frames skipped, para que
    // a série temporal permaneça contínua e detectores tenham janela válida
    // no primeiro frame após um período horizontal).
    for (const seg of SEGMENTS) {
      if (segments[seg]) this._pushBuffer(seg, segments[seg]);
    }

        if (proxies && typeof proxies === 'object') {
      this.proxyHistory.push({
        z_dev_ht:   n(proxies.z_dev_ht),
        z_dev_th:   n(proxies.z_dev_th),
        conf_z_ht:  n(proxies.conf_z_ht),
        conf_z_th:  n(proxies.conf_z_th),
        // Rodada 5.2 — canais de torção do SpatialProxyLayer.
        // Consumidos exclusivamente por detectTorcao. Retidos aqui porque
        // proxyHistory é a única série cronológica de proxies preservada
        // no detector; sem este push, detectTorcao não teria janela para operar.
        rot_mag_sh:      n(proxies.rot_mag_sh),
        rot_mag_hp:      n(proxies.rot_mag_hp),
        twist_asymmetry: n(proxies.twist_asymmetry),
        conf_twist:      n(proxies.conf_twist),
        // Rodada 5.1 — retido para filtro do detectWavePropagante: amostras
        // com posture_vertical=false podem inflar z_dev_ht/z_dev_th (cabeça
        // e quadril projetivamente próximos com o corpo horizontal), gerando
        // falso positivo de onda propagante ~propWinSec após retorno à
        // vertical. Sem este campo, o guard de postura vaza para a detecção.
        posture_vertical: proxies.posture_vertical !== false
      });
      if (this.proxyHistory.length > this.proxyBufferFrames) {
        this.proxyHistory.splice(0, this.proxyHistory.length - this.proxyBufferFrames);
      }
    }

    const t = Number.isFinite(timestamp) ? Number(timestamp) : this.frameIndex / this.fps;

    // ── GUARD DE POSTURA ──────────────────────────────────────────────────
    // Se ativado e o proxy indica corpo horizontal, marca o frame como skipped
    // (entra na timeline com flag; getReport na Rodada 5 filtrará do denominador
    // via metadado framesSkippedByPostureGuard, sem alterar totalDurationSec).
    const postureBlocks =
      this.params.postureGuardEnabled === true
      && proxies
      && proxies.posture_vertical === false;

    if (postureBlocks) {
      this.framesSkippedByPostureGuard++;
      const skippedEntry = {
        t,
        active: this._emptyActive(),
        fired:  this._emptyActive(),
        activeSub: this._emptyActiveSub(),
        firedSub:  this._emptyActiveSub(),
        metricas:  { byFundamento: {}, bySubtipo: {} },   // Rodada 5
        skipped: true
      };
      this.timeline.push(skippedEntry);
      if (this.lastTs !== null && Number.isFinite(timestamp)) {
        this.totalDurationSec += Math.max(0, timestamp - this.lastTs);
      }
      this.lastTs = Number.isFinite(timestamp) ? timestamp : this.lastTs;
      this.frameIndex++;
      return;
    }

        const entry = {
      t,
      active: this._emptyActive(),
      fired:  this._emptyActive(),
      activeSub: this._emptyActiveSub(),
      firedSub:  this._emptyActiveSub(),
      metricas:  { byFundamento: {}, bySubtipo: {} },   // Rodada 5
      skipped: false
    };

        // ── TORÇÕES (Rodada 5.2) ──────────────────────────────────────────────
    // Roda ANTES da forma para que o Set de veto esteja disponível a classifyShape.
    // Segmentos reportados por subtipo:
    //   torc_escapular → 'torso'
    //   torc_pelvica   → 'hips'
    //   torc_bloco     → 'torso' E 'hips' (dois _markSub sequenciais)
    // Cooldown '__body' agregado: contrarotação assimétrica e bloco produzem
    // active/activeSub em múltiplos segmentos, mas apenas o PRIMEIRO segmento
    // marcado no frame entra em fired/firedSub (herança semântica de
    // isol_pelvica + isol_cefalica). Consistência: events[torcoes].total ==
    // Σ eventsBySegment garantida por getReport (Rodada 5.1).
    let vetoBalancos = null;
    const torc = detectTorcao(this.proxyHistory, this.fps, this.params);
    if (torc && torc.subtypes.size > 0) {
      vetoBalancos = SEGS_TORCAO_VETO_BALANCOS;
      for (const sub of torc.subtypes) {
        if (sub === 'torc_escapular') {
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
        } else if (sub === 'torc_pelvica') {
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        } else if (sub === 'torc_bloco') {
          // Ordem torso → hips: torso entra em fired; hips entra apenas em active
          // (cooldown '__body' bloqueia a segunda marcação — comportamento herdado).
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        }
      }
    }

    // ── FORMA (mutex: circulares × ondulacoes_temporal × (balancos | linear)) ─
    // classifyShape agora recebe seg e retorna { tipo, subtipo, metricas } | null.
    // Rodada 5.1 — segmentos globais 'arms'/'legs' são pulados: circulares e
    // ondulacoes_temporal não são particionados por SEGS_BALANCOS/SEGS_LINEAR,
    // então sem este skip eles disparariam nesses segmentos e entrariam em
    // active[f], inflando activeFrames[f].total (que ainda é size>0) mesmo
    // com bySegment excluindo-os depois. Alinha o loop com a intenção
    // declarada de SEGS_EXCLUDE_FROM_DENSITY.
    // Rodada 5.2 — vetoBalancos passa adiante (null se torcoes não disparou).
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      if (SEGS_EXCLUDE_FROM_DENSITY.has(seg)) continue;
      const shape = classifyShape(this.buffers[seg], seg, this.fps, this.params, vetoBalancos);
      if (!shape) continue;
      if (shape.subtipo) {
        this._markSub(entry, shape.tipo, shape.subtipo, seg, '__body', shape.metricas);
      } else {
        this._mark(entry, shape.tipo, seg, seg, shape.metricas);
      }
    }

        // ── PULSOS (vy relativa via PULSE_PAIRS) ──────────────────────────────
    // Rodada 5: cada par que dispara reporta subtipo (aterrado|suspenso) via
    // classifyPulseSign na mesma série vyRel usada pela ACF. Cooldown '__body'
    // agregado (decisão 5): um único evento de pulso por janela de cooldown,
    // independentemente de par ou subtipo — mas ambos entram em active/activeSub.
    const pulseWin = secToFrames(this.params.pulseWinSec, this.fps);
    for (const pair of PULSE_PAIRS) {
      const segBuf = this.buffers[pair.seg];
      if (!segBuf || segBuf.length < pulseWin) continue;
      const parentSlice = buildPulseParentSlice(pair, this.buffers, pulseWin);
      if (!parentSlice) continue;
      const res = detectPulseRelative(segBuf, parentSlice, this.fps, this.params);
      // Rodada 5.1 — res.metricas propagado para tooltip (era omitido, deixando
      // pulsos sem métricas no chart, inconsistente com isolações/wave_propagante).
      if (res) this._markSub(entry, 'pulsos', res.subtipo, pair.seg, '__body', res.metricas);
    }

    // ── ISOLAÇÕES AXIAIS (3 subtipos, trio head/torso/hips) ───────────────
    const isoAxial = detectIsolationAxial(this.buffers, this.fps, this.params);
    if (isoAxial && isoAxial.subtypes.size > 0) {
      for (const sub of isoAxial.subtypes) {
        // Segmento reportado: 'head' para cefalica, 'hips' para pelvica,
        // 'torso' para axial (âncora do gesto).
        const seg =
          sub === 'isol_cefalica' ? 'head' :
          sub === 'isol_pelvica'  ? 'hips' :
                                    'torso';
          this._markSub(entry, 'isolacoes', sub, seg, '__body', isoAxial.metricas);
      }
    }

    // ── ONDULAÇÃO PROPAGANTE (body wave sagital via proxies) ──────────────
    // Marcada sob 'ondulacoes' aggregate + subtype 'wave_propagante' no
    // segmento sintético '__body' (a onda é corporal, não segmentada).
    const waveProp = detectWavePropagante(this.proxyHistory, this.fps, this.params);
    if (waveProp) {
      this._markSub(entry, 'ondulacoes', 'wave_propagante', '__body', '__body', waveProp.metricas);
    }

    // ── CAMINHADAS (evento corporal — cooldown único '__body') ────────────
    // Rodada 5: detectWalk agora devolve { subtipo, metricas } | null.
    // Segmento nominal 'hips' (âncora da locomoção) — subtipo classifica velocidade.
    const walkRes = detectWalk(
      this.buffers.hips, this.buffers.torso,
      this.buffers.legs_left, this.buffers.legs_right,
      this.fps, this.params
    );
    // Rodada 5.1 — walkRes.metricas propagado para tooltip (mesmo motivo do patch M1).
    if (walkRes) this._markSub(entry, 'caminhadas', walkRes.subtipo, 'hips', '__body', walkRes.metricas);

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
    /**
   * Rodada 5: relatório reescrito com:
   *   • Filtro de frames com skipped:true (posture guard) do denominador de densidade
   *   • Breakdown por subtipos para isolacoes (3) e ondulacoes (2)
   *   • Exclusão de arms/legs globais em bySegment (SEGS_EXCLUDE_FROM_DENSITY)
   *   • Última métrica observada por (fundamento/subtipo, segmento) para tooltip
   *   • Campo hasSubtypes por fundamento e nova estrutura bySubtype
   */
      getReport({ startSec, endSec } = {}) {
    const tl = this.timeline;
    const hasTs = tl.length > 0;
    // Range REQUISITADO — honra os limites do consumidor verbatim quando finitos.
    // A clampagem anterior contra tl[0].t / tl[last].t confundia "range solicitado"
    // com "range observado", escondendo a diferença entre a janela que o usuário
    // selecionou na timeline principal e a janela que efetivamente entrou na
    // timeline do detector (warm-up de análise em explosionCalculator.js L2704,
    // frames sem pose descartados em fpsCalculate.js L772, frames pulados pela
    // posture guard em L1032 deste arquivo). O consumidor precisa saber "o que
    // foi pedido"; a cobertura efetivamente analisada é reportada abaixo em
    // framesUsed / effectiveDurationSec.
    const rangeStart = Number.isFinite(startSec)
      ? startSec
      : (hasTs ? tl[0].t : 0);
    const rangeEnd = Number.isFinite(endSec)
      ? endSec
      : (hasTs ? tl[tl.length - 1].t : 0);

    // Frames no range temporal — separados entre "used" (contam) e "skipped" (metadado)
    const framesInRange = tl.filter(e => e.t >= rangeStart && e.t <= rangeEnd);
    const framesUsed = framesInRange.filter(e => !e.skipped);
    const nFramesUsed = framesUsed.length;
    const framesSkippedInRange = framesInRange.length - nFramesUsed;
    // durationSec = janela wall-clock do usuário (rangeEnd - rangeStart).
    // effectiveDurationSec = tempo efetivamente amostrado pelo detector
    // (nFramesUsed / fps). Coincidem quando não há warm-up, perda de pose nem
    // posture guard; divergem proporcionalmente às exclusões.
    const rangeDurationSec = Math.max(0, rangeEnd - rangeStart);
    const effectiveDurationSec = nFramesUsed / this.fps;

    // Aggregate por fundamento
    const activeFrames = {};
    const events = {};
    const lastMetricsByFund = {};
    for (const f of FUNDAMENTALS) {
      activeFrames[f] = { total: 0, bySegment: Object.fromEntries(SEGMENTS.map(s => [s, 0])) };
      events[f]       = { total: 0, bySegment: Object.fromEntries(SEGMENTS.map(s => [s, 0])) };
      lastMetricsByFund[f] = {};
    }

    // Aggregate por subtipo (isolacoes: 3, ondulacoes: 2)
    // Chaves de bySegment incluem '__body' (usado por wave_propagante e caminhadas).
    /*const allSubs = [
      ...FUNDAMENTAL_SUBTYPES.isolacoes,
      ...FUNDAMENTAL_SUBTYPES.ondulacoes
    ];*/
    // Aggregate por subtipo — cobre TODAS as famílias declaradas em
    // FUNDAMENTAL_SUBTYPES (isolacoes, ondulacoes, pulsos, caminhadas).
    // Iteração dinâmica: resiliente a novas famílias adicionadas em P1
    // sem exigir alteração aqui. Sem isto, pulsos e caminhadas perdem
    // acumuladores e ficam com density=null → 'ausente' sempre no chart.
    // Chaves de bySegment incluem '__body' (wave_propagante, caminhadas).
    const allSubs = Object.values(FUNDAMENTAL_SUBTYPES).flatMap(arr => [...arr]);

    const subSegKeys = [...SEGMENTS, '__body'];
    const activeSubFrames = {};
    const eventsSub = {};
    const lastMetricsBySub = {};
    for (const sub of allSubs) {
      activeSubFrames[sub] = { total: 0, bySegment: Object.fromEntries(subSegKeys.map(s => [s, 0])) };
      eventsSub[sub]       = { total: 0, bySegment: Object.fromEntries(subSegKeys.map(s => [s, 0])) };
      lastMetricsBySub[sub] = {};
    }

    for (const e of framesUsed) {
      // Aggregate por fundamento
      for (const f of FUNDAMENTALS) {
        if (e.active[f].size > 0) activeFrames[f].total++;
        for (const s of e.active[f]) {
          if (SEGS_EXCLUDE_FROM_DENSITY.has(s)) continue; // arms/legs excluídos
          if (activeFrames[f].bySegment[s] !== undefined) activeFrames[f].bySegment[s]++;
        }
        for (const s of e.fired[f]) {
          // Rodada 5.1 — total incrementa APÓS o filtro de exclusão, para que
          // events[f].total === Σ eventsBySegment[s]. Antes, se arms/legs
          // globais disparassem circulares/ondulacoes_temporal, total contava
          // e bySegment não, quebrando a invariante de auditoria.
          if (SEGS_EXCLUDE_FROM_DENSITY.has(s)) continue;
          events[f].total++;
          if (events[f].bySegment[s] !== undefined) events[f].bySegment[s]++;
        }
      }
      // Subtipos
      if (e.activeSub) {
        for (const sub of allSubs) {
          const set = e.activeSub[sub];
          if (!set || set.size === 0) continue;
          activeSubFrames[sub].total++;
          for (const s of set) {
            if (activeSubFrames[sub].bySegment[s] !== undefined) activeSubFrames[sub].bySegment[s]++;
          }
        }
      }
      if (e.firedSub) {
        for (const sub of allSubs) {
          const set = e.firedSub[sub];
          if (!set || set.size === 0) continue;
          for (const s of set) {
            eventsSub[sub].total++;
            if (eventsSub[sub].bySegment[s] !== undefined) eventsSub[sub].bySegment[s]++;
          }
        }
      }
      // Métricas — overwrite com última observação (determinístico dentro do range)
      if (e.metricas) {
        if (e.metricas.byFundamento) {
          for (const f of Object.keys(e.metricas.byFundamento)) {
            for (const seg of Object.keys(e.metricas.byFundamento[f])) {
              lastMetricsByFund[f][seg] = e.metricas.byFundamento[f][seg];
            }
          }
        }
        if (e.metricas.bySubtipo) {
          for (const sub of Object.keys(e.metricas.bySubtipo)) {
            for (const seg of Object.keys(e.metricas.bySubtipo[sub])) {
              lastMetricsBySub[sub][seg] = e.metricas.bySubtipo[sub][seg];
            }
          }
        }
      }
    }

    const secFactor = 1 / this.fps;
    const floor = this.params.presenceFloor;
    const fundsWithSubs = new Set(Object.keys(FUNDAMENTAL_SUBTYPES));

    const byFundamental = {};
    for (const f of FUNDAMENTALS) {
      const activeSec = activeFrames[f].total * secFactor;
      const density = nFramesUsed > 0 ? activeFrames[f].total / nFramesUsed : 0;
      const hasSubtypes = fundsWithSubs.has(f);

      let band = null;
      // Rodada 5.1 — banda calculada SEMPRE (inclusive para fundamentos com
      // subtipos). A supressão anterior (decisão D) impedia o chart de plotar
      // barra/cor para pulsos, caminhadas, isolações e ondulações — que hoje
      // são justamente os quatro com subtipos. activeSec e events já eram
      // reportados no agregado; density/presence/rotulo passam a acompanhar,
      // restaurando coerência do fundEntry. bySubtype segue como o breakdown
      // fino; agora ambos coexistem.
      band = density < floor
        ? PRESENCE_BANDS[PRESENCE_BANDS.length - 1]
        : classifyPresence(density);

      const metricasFund = Object.keys(lastMetricsByFund[f]).length > 0
        ? lastMetricsByFund[f]
        : null;

      const fundEntry = {
        hasSubtypes,
        events:    events[f].total,
        activeSec: parseFloat(activeSec.toFixed(3)),
        density:   parseFloat(density.toFixed(4)),
        presence:  band.id,
        rotulo:    band.rotulo,
        bySegment: {
          eventsBySegment:    events[f].bySegment,
          activeSecBySegment: Object.fromEntries(
            SEGMENTS.map(s => [s, parseFloat((activeFrames[f].bySegment[s] * secFactor).toFixed(3))])
          )
        },
        metricas: metricasFund,
        bySubtype: null
      };

      if (hasSubtypes) {
        const bySubtype = {};
        for (const sub of FUNDAMENTAL_SUBTYPES[f]) {
          const subActiveSec = activeSubFrames[sub].total * secFactor;
          const subDensity   = nFramesUsed > 0 ? activeSubFrames[sub].total / nFramesUsed : 0;
          const subBand = subDensity < floor
            ? PRESENCE_BANDS[PRESENCE_BANDS.length - 1]
            : classifyPresence(subDensity);
          bySubtype[sub] = {
            events:    eventsSub[sub].total,
            activeSec: parseFloat(subActiveSec.toFixed(3)),
            density:   parseFloat(subDensity.toFixed(4)),
            presence:  subBand.id,
            rotulo:    subBand.rotulo,
            rotuloSubtipo: SUBTYPE_LABELS[sub] ?? sub,
            bySegment: {
              eventsBySegment:    eventsSub[sub].bySegment,
              activeSecBySegment: Object.fromEntries(
                subSegKeys.map(s =>
                  [s, parseFloat((activeSubFrames[sub].bySegment[s] * secFactor).toFixed(3))])
              )
            },
            metricas: Object.keys(lastMetricsBySub[sub]).length > 0 ? lastMetricsBySub[sub] : null
          };
        }
        fundEntry.bySubtype = bySubtype;
      }

      byFundamental[f] = fundEntry;
    }

    return Object.freeze({
      meta: Object.freeze({
        fps: this.fps,
        framesProcessed: this.frameIndex,
        totalDurationSec: parseFloat(this.totalDurationSec.toFixed(3)),
        framesSkippedByPostureGuard: this.framesSkippedByPostureGuard,
        excludedFromDensity: [...SEGS_EXCLUDE_FROM_DENSITY],
        range: Object.freeze({
          startSec:             parseFloat(rangeStart.toFixed(3)),
          endSec:               parseFloat(rangeEnd.toFixed(3)),
          frames:               framesInRange.length,
          framesUsed:           nFramesUsed,
          framesSkipped:        framesSkippedInRange,
          durationSec:          parseFloat(rangeDurationSec.toFixed(3)),
          // Duração efetivamente amostrada (frames que produziram densidade),
          // distinta de durationSec (janela wall-clock do usuário). Útil para
          // consumidores que exibem cobertura, e para diagnosticar quando a
          // razão effectiveDurationSec/durationSec cai muito abaixo de 1.0.
          effectiveDurationSec: parseFloat(effectiveDurationSec.toFixed(3))
        })
      }),
      byFundamental: Object.freeze(byFundamental),
      fundamentals: FUNDAMENTALS.slice(),
      /*subtypes: {
        isolacoes:  [...FUNDAMENTAL_SUBTYPES.isolacoes],
        ondulacoes: [...FUNDAMENTAL_SUBTYPES.ondulacoes]
      },*/
      // Exportação dinâmica — espelha FUNDAMENTAL_SUBTYPES integralmente.
      // Consumidores podem iterar Object.keys(report.subtypes) sem hardcode.
      subtypes: Object.fromEntries(
        Object.entries(FUNDAMENTAL_SUBTYPES).map(([k, v]) => [k, [...v]])
      ),
      subtypeLabels: { ...SUBTYPE_LABELS },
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
    // Rodada 4: reset dos novos buffers de proxy e contador de posture guard.
    this.proxyHistory = [];
    this.framesSkippedByPostureGuard = 0;
  }
}

export const _internals = Object.freeze({
  // Legados preservados para retrocompat
  detectPulse: detectPulseLegacy, classifyShape, detectIsolation, detectWalk,
  autocorrelation, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS, PRESENCE_BANDS, classifyPresence,
  PULSE_PAIRS, SEGS_BALANCOS, SEGS_LINEAR, SEGS_ISOLACOES_AXIAL,
  SEGS_EXCLUDE_FROM_DENSITY, FUNDAMENTAL_SUBTYPES, SUBTYPE_LABELS,
  // Rodada 4: novos detectores e utilitários
  detectPulseRelative, detectIsolationAxial, detectWavePropagante,
  detectPulseLegacy, rms, buildPulseParentSlice,
  // Rodada 6: helper de detrend consumido pelo novo pilar posicional
  linearDetrend,
  // Rodada 5.2: torções transversais
  detectTorcao, SEGS_TORCAO_VETO_BALANCOS
});
