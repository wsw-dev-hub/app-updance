// ============================================================================
// liveConfig.js — CONSTANTES DO MOVEMENT LAB AO VIVO
// ============================================================================
// Módulo independente: não importa nada de /js/ (motor do vídeo gravado).
// Os valores marcados [espelho] reproduzem, com o mesmo número, a constante
// do motor do vídeo gravado indicada entre parênteses — a captura ao vivo
// aplica os MESMOS critérios; só a origem dos quadros muda (câmera em vez de
// arquivo). Os marcados [ao vivo] existem só aqui.
// ============================================================================

// ── MediaPipe [espelho] (fpsCalculate.js: initMediaPipe) ────────────────────
export const MEDIAPIPE = Object.freeze({
  module: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17',
  wasm:   'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm',
  model:  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  numPoses: 1
});

// ── Captura [ao vivo] ───────────────────────────────────────────────────────
export const CAPTURE = Object.freeze({
  countdownSec:   3,     // contagem regressiva antes de gravar os dados
  maxSec:         180,   // mesmo teto do vídeo gravado (máx. 3 min)
  minSec:         4,     // captura mais curta é descartada (sorteio preservado):
                         // 0,5 s de aquecimento + 2 s de duração efetiva mínima
                         // do scoring (MIN_EFFECTIVE_DURATION_SEC) + margem
  fpsMin:         10,    // abaixo disso a câmera/dispositivo não sustenta a leitura
  fpsMax:         60,
  bootstrapFrames: 10,   // [espelho] BOOTSTRAP_FRAMES (fpsCalculate.js)
  meterEveryMs:   500,   // atualização dos indicadores ao vivo
  video: Object.freeze({ facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 60 } })
});

// ── Escala corporal [espelho] (fpsCalculate.js: calcBodyScale) ──────────────
export const BODY_SCALE = Object.freeze({ alpha: 0.15, ref: 0.20, min: 0.3, max: 2.0, minVis: 0.4, minDist: 0.07 });

// ── Configuração do motor por fps [espelho] (fpsCalculate.js L529-583) ──────
// A página Movement Lab não tem o #analysisModeToggle, então o motor do vídeo
// gravado roda nela com o ramo 'live' dos ruídos (measNoise 0,012 e
// zNoiseFactor + 1,5). A captura ao vivo usa o mesmo ramo. isVFR = true: os
// quadros da câmera chegam com intervalo variável.
export function engineConfig(fps) {
  const procNoise = fps <= 24 ? 0.003 : fps >= 60 ? 0.002 : 0.003 + (fps - 24) * (0.002 - 0.003) / (60 - 24);
  const baseZ = fps <= 24 ? 6 : fps >= 60 ? 7.5 : 6 + (fps - 24) * (7.5 - 6) / (60 - 24);
  const pauseMicro = fps <= 24 ? 0.25 : fps >= 60 ? 0.40
    : fps <= 30 ? 0.25 + (fps - 24) * (0.35 - 0.25) / (30 - 24) : 0.35 + (fps - 30) * (0.40 - 0.35) / (60 - 30);
  return Object.freeze({
    fps, frameDuration: 1 / fps, isVFR: true,
    motionThreshold: 0.0008 * (30 / fps),
    speedThreshold: 0.0005, stationaryThreshold: 0.0005, verySlowThreshold: 0.05,
    measNoise: 0.012, procNoise, zNoiseFactor: baseZ + 1.5,
    pauseTimeLimit: 2.0, pauseMicroLimit: pauseMicro, pauseDramaticLimit: pauseMicro
  });
}

// ── Segmentos do motor [espelho] (explosionCalculator.js L933-975) ──────────
// A ORDEM importa: as condições de esforço leem o histórico de segmentos já
// processados no mesmo quadro (head → torso → hips → membros).
export const SEGMENTS = Object.freeze({
  head:           [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  torso:          [11, 12],
  hips:           [23, 24],
  arms:           [13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
  arms_left:      [13, 15, 17, 19, 21],
  arms_right:     [14, 16, 18, 20, 22],
  legs:           [25, 26, 27, 28, 29, 30, 31, 32],
  legs_left:      [25, 27, 29, 31],
  legs_right:     [26, 28, 30, 32],
  shoulder_left:  [11],
  shoulder_right: [12],
  forearm_left:   [13, 15],
  forearm_right:  [14, 16],
  forelegs_left:  [25, 27],
  forelegs_right: [26, 28],
  hand_left:      [15, 17, 19, 21],
  hand_right:     [16, 18, 20, 22],
  hands:          [15, 17, 19, 21, 16, 18, 20, 22]
});
export const HEAVY_SUBSEG_SEGS = Object.freeze(new Set([
  'shoulder_left', 'shoulder_right', 'forearm_left', 'forearm_right',
  'forelegs_left', 'forelegs_right', 'hand_left', 'hand_right'
]));

// ── Limiares do motor [espelho] ─────────────────────────────────────────────
export const ENGINE = Object.freeze({
  warmupFrames:        15,     // analysisWarmupFrames (L1118)
  motionRateThreshold: 0.024,  // config.motionRateThreshold
  pauseMidLimit:       2.0,    // PAUSE_MID_LIMIT
  pauseLongLimit:      5.0,    // PAUSE_LONG_LIMIT
  vzSpeedWeight:       0.40,   // VZ_SPEED_WEIGHT
  anchorMinVis:        0.6,    // âncoras [11,12,23,24] (L3300)
  kpMinVis:            0.5
});
export const LEVELS = Object.freeze([
  { name: 'Muito Rápido', min: 2.0 }, { name: 'Rápido', min: 1.2 }, { name: 'Moderado', min: 0.55 },
  { name: 'Suave', min: 0.3 }, { name: 'Lento', min: 0.15 }, { name: 'Muito Lento', min: 0.05 }, { name: 'Em Pausa', min: 0 }
]);
export const EFFORT_NAMES = Object.freeze(['Explosivo', 'Rápido', 'Pesado', 'Fluidos', 'Leves', 'Minimalista']);
// segmentWeights do motor (L2196-2262) — base da soma de effortSummary
export const SEGMENT_WEIGHTS = Object.freeze({
  'Explosivo':   { head: 0.15, torso: 0.65, hips: 0.55, arms: 2.5, arms_left: 1.25, arms_right: 1.25, legs: 1.9, legs_left: 0.95, legs_right: 0.95 },
  'Rápido':      { head: 0.15, torso: 0.30, hips: 0.18, arms: 2.5, arms_left: 1.25, arms_right: 1.25, legs: 1.9, legs_left: 0.95, legs_right: 0.95 },
  'Pesado':      { head: 0.5,  torso: 0.72, hips: 0.60, arms: 2.0, arms_left: 2.0,  arms_right: 2.0,  legs: 2.0, legs_left: 2.0,  legs_right: 2.0 },
  'Fluidos':     { head: 0.9,  torso: 0.70, hips: 0.50, arms: 2.0, arms_left: 2.0,  arms_right: 2.0,  legs: 1.6, legs_left: 1.6,  legs_right: 1.6 },
  'Leves':       { head: 0.85, torso: 0.50, hips: 0.35, arms: 2.2, arms_left: 2.2,  arms_right: 2.2,  legs: 1.6, legs_left: 1.6,  legs_right: 1.6 },
  'Minimalista': { head: 1.2,  torso: 0.55, hips: 0.40, arms: 1.8, arms_left: 1.8,  arms_right: 1.8,  legs: 1.5, legs_left: 1.5,  legs_right: 1.5 }
});

// ── Sorteio [espelho] (index.html: AXES; drawFundamentals.js) ───────────────
export const AXIS_LABEL = Object.freeze({ principal: 'Principal', secondary: 'Secundário', external: 'Variação' });
export const DRAW_IDS = Object.freeze({
  principal: ['pulso', 'balanco', 'caminhada'],
  secondary: ['wave', 'roll', 'fragmentacao'],
  external:  ['niveis', 'direcoes', 'velocidade', 'intensidade']
});

// ── Conexões do esqueleto (MediaPipe Pose, 33 pontos) ───────────────────────
// Lista própria (não depende de PoseLandmarker.POSE_CONNECTIONS estar exposto).
export const POSE_EDGES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32]
]);
export const LEFT_POINTS = Object.freeze(new Set([1, 2, 3, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31]));
