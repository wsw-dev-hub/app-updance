// explosionCalculator.js
import { Kalman6DVariableDT } from './kalman6D.js';
import {
  cosAngleBetween,
  isTorsoIndependent,
  isHipIsolated,
  coreCooccurrenceGuard,
  calcPauseWeightedIncrement,
  isHipRhythmicSwing,
  isFluidHip,
  isExpressiveCoreIsolation,
  explosiveCoreWeight,
  classifyHeavySubtype,
  /*heavySubtypeToEffortKey,
  SEGMENT_WEIGHTS_REVISED,*/
  kalmanVec,
  lastVecFromHistory,
  isLightweightMotion,          // ← já existente
  isFluidArm,                   // ← NOVO
  isFluidLeg,                   // ← NOVO: guard de pernas em Fluidos
  isFluidTorso,                 // ← NOVO: guard de torso em Fluidos (ondulação vertebral)
  isFluidHead,                  // ← NOVO: guard de cabeça em Fluidos (micro-oscilação cervical)
  isRapidFlow,                   // ← NOVO: guard de fluxo contínuo para Rápido
  isHeavyMotion,                 // ← NOVO: guard unificado para Pesado/Denso-Alta Resistência
  coreDisplacementRegime,       // ← NOVO: regime cinemático unificado torso/hips/head
  limbCouplingRegime,            // ← NOVO: regime de acoplamento arm/leg à onda do core
  computeMotorDimensions
} from './motionGuards.js';
import { SpatialProxyLayer } from './spatialProxyLayer.js';
import { isRelevantOverlap } from './overlapBands.js';
import { FundamentalsDetector } from './fundamentalsDetector.js';

export function calculateExplosionPicos(processedFrames, frameDuration, config = {}) {

  if (!processedFrames || processedFrames.length < 10) return null;

  const fps              = config.fps || 30;
  const fpsFactor        = fps / 30;
  const smoothFrames     = Math.max(2, Math.round(0.1 * fps));
  const motionThreshold  = config.motionThreshold  || 0.0008;
  const motionRateThreshold = config.motionRateThreshold || 0.024;
  const pauseTimeLimit   = config.pauseTimeLimit   || 2.0;
  const pauseDramaticLimit = config.pauseDramaticLimit || 0.35;
  const speedThreshold   = config.speedThreshold   || 0.0005;
  const verySlowThreshold = config.verySlowThreshold || 0.05;

  const isVFR = config.isVFR === true;

  // Em CFR, dtClamped protege contra spikes isolados de timing sem descartar
  // informação. Em VFR verdadeiro, o próprio frameDuration é só a média —
  // clampar contra ele descartaria a variação legítima do sinal. Neste caso,
  // o clamp usa uma janela mediana rolante calculada por frame no loop.
  //
  // Estas duas constantes definem o comportamento do clamp adiante:
  const CLAMP_MIN_FACTOR = isVFR ? 0.25 : 0.5;   // mais folga em VFR
  const CLAMP_MAX_FACTOR = isVFR ? 4.0  : 2.0;   // mais folga em VFR

  // ── Utilitário local: converte segundos → frames inteiros (mín. 1) ─────────
  // Calculado aqui com o fps real já resolvido acima.
  const secToFrames = (sec) => Math.max(1, Math.round(sec * fps));
  // ── Utilitário local: janela temporal precisa sobre histórico timestampado ──
  // Devolve o sub-array correspondente aos últimos `windowSec` segundos do
  // histórico, usando os campos `.time` de cada entry. Complementa secToFrames:
  //
  //   secToFrames  → tamanho de janela em N-frames (necessário para slice(-N))
  //                  Quantiza para inteiro. Erro máx: 1/(2·fps) seg por janela.
  //   sliceByWindow → sub-array dentro de janela temporal exata em segundos.
  //                  Sub-frame preciso — o ponto de corte não depende de round().
  //
  // Benefícios em fps float:
  //   • NTSC 29.97, cinema 23.976, PAL 25, HFR 59.94 recebem tratamento uniforme;
  //     a janela semântica de "100ms" é EXATAMENTE 100ms em qualquer taxa.
  //   • Robustez futura a VFR (variable frame rate): a busca por timestamp não
  //     assume espaçamento uniforme entre frames.
  //
  // Complexidade: O(k) onde k = frames dentro da janela — busca do fim para
  // o início do histórico, encerra ao primeiro entry fora da janela.
  const sliceByWindow = (histArr, windowSec, refTime) => {
    if (!histArr?.length || windowSec <= 0) return [];
    const cutoff = refTime - windowSec;
    let startIdx = histArr.length;
    while (startIdx > 0 && histArr[startIdx - 1].time >= cutoff) startIdx--;
    return histArr.slice(startIdx);
  };

  // Inverso de secToFrames — devolve a duração em segundos correspondente a
  // N frames no fps atual. Completa a bijeção temporal segundos ↔ frames.
  // Consumido por callers que precisam normalizar acumuladores por tempo real
  // (não por contagem de frames).
  const framesToTime = (frames) => frames * frameDuration;

  // ── ESTADO DO FRAME EM PROCESSAMENTO (escopo da função) ───────────────────
  // Atualizado no topo de CADA iteração do loop temporal, antes do forEach de
  // segmentos. Existe porque detectHit e isHeadKineticallyExpressive são
  // declarados aqui fora (junto aos demais detectores) mas precisam do instante
  // e do torso do frame corrente — e o caminho de chamada passa por
  // conditions(), cuja assinatura não carrega `curr`. Alterar a assinatura de
  // conditions() exigiria tocar os 6 níveis de EFFORT_LEVELS + o call site do
  // .find(); o closure resolve com uma linha e sem mudar contratos.
  let currentFrameTime       = 0;    // refTime de sliceByWindow
  let currentFrameTorsoVec   = null; // { vx, vy } do torso no frame atual
  let currentFrameTorsoSpeed = 0;    // |v| do torso no frame atual

  // ── Janelas de gestos (temporais → frames) ────────────────────────────────
  // Cada valor representa o mesmo tempo físico independentemente do fps do vídeo.
  // Referências em segundos derivadas dos valores originais hardcoded a 30fps.
  const gestureWindows = {
    whip:              secToFrames(0.167), // era: WHIP_WINDOW = 5
    slash:             secToFrames(0.200), // era: SLASH_LINEARITY_WINDOW = 6
    thrust:            secToFrames(0.267), // era: THRUST_LINEARITY_WINDOW = 8
    hitDecay:          secToFrames(0.100), // era: HIT_DECAY_FRAMES = 3
    //arc:               secToFrames(0.200), // compartilha referência com slash
    arc:               secToFrames(0.400), // arcos de dança: 300–700ms; 400ms captura a fase de curvatura
    circularFluid:     secToFrames(0.700),  // discriminação circular em Fluidos — laço completo
    circularLight:     secToFrames(0.600),  // discriminação circular em Leves — gesto mais curto
    pull:              secToFrames(0.167), // era: slice(-5) em isHeavyPullSeg
    rapid:             secToFrames(0.167), // era: sustainWindow = 5 em isRapidFlow
    heavyIsometric:    secToFrames(0.200), // sustentação isométrica
    heavyDynamic:      secToFrames(0.167), // sustentação dinâmica
    fluidZCR:          0.500,              // em segundos — isHipRhythmicSwing converte internamente
    fluidZCROcclusion: 0.750,              // janela de fallback de oclusão
    sinuous:           0.500,  // espelha fluidZCR — sinuoso é qualidade de Fluidos
    // ── Sustentação cinemática cervical ────────────────────────────────────
    // Janela de "movimento próprio sustentado" da cabeça, usada por
    // isHeadKineticallyExpressive para admitir head em isHit (Explosivo).
    // Antes: hardcoded .slice(-3) → 100ms @30fps, mas 50ms @60fps e 125ms @24fps.
    // 100ms é o piso empírico de um snap cervical intencional; mantê-lo em tempo,
    // não em contagem de frames, remove a fps-dependência da admissão de head.
    headSustain:       secToFrames(0.100),
  };

  // ── Limiar de consistência direcional convertido para frames ──────────────
  // dirConsec conta frames consecutivos com sinal vetorial consistente.
  // A referência em segundos garante o mesmo limiar temporal em qualquer fps.
  const dirConsecMin = {
    default: secToFrames(0.067), // era: 2 frames fixos  (~67ms @ 30fps)
    legs:    secToFrames(0.100), // era: 3 frames fixos  (~100ms @ 30fps)
  };

  // ── Flag documental ────────────────────────────────────────────────────────
  // speed e accel saem do Kalman já em u/s e u/s² — grandezas por segundo,
  // independentes de fps. Registrado aqui para evitar regressão futura.
  //
  // Já jerkNorm (= jerk × frameDuration/dtClamped) reflete Δaccel por frame
  // nominal. Embora o valor bruto seja quase fps-invariante em dt≈frameDuration,
  // o RUÍDO amplifica com fps na derivada terceira. Por isso os limiares no
  // formato (X * fpsFactor) mantêm SNR estável entre 24/30/60 fps.
  // Não confundir: motionThreshold escala por (30/fps) pois compara contra
  // deslocamento por frame; verySlowThreshold é fixo pois compara contra u/s.
  const speedNormalized = true; // eslint-disable-line no-unused-vars

  //const THRUST_LINEARITY_WINDOW = 8;  // thrust
  // ─── DETECTOR DE CHICOTE (whip) ────────────────────────────────
  //const WHIP_WINDOW = 5;
  const WHIP_WINDOW             = gestureWindows.whip;
  // DEPOIS: razão mais exigente — 1.4 capturava gestos coordenados sem transferência real.
  // Whip de dança tem contraste distal/proximal de 1.8x ou mais (efeito chicote).
  const WHIP_RATIO  = 1.8;
  const WHIP_PROX_DECEL_RATIO = 0.6; // proximal deve cair a <60% do seu pico quando distal atinge o pico

  function detectWhip(proxHistory, distalHistory, currentIdx) {
    if (!proxHistory || !distalHistory) return false;
    const pLen = proxHistory.length;
    const dLen = distalHistory.length;
    if (pLen < 2 || dLen < 2) return false;

    const pSlice = proxHistory.slice(Math.max(0, pLen - WHIP_WINDOW));
    const dSlice = distalHistory.slice(Math.max(0, dLen - WHIP_WINDOW));

    // SUBSTITUIR POR:
    const WHIP_MIN_GAP_S = 0.03;  // 30ms mínimo entre pico proximal e distal

    const pPeakFrame = pSlice.reduce((best, f) => f.speed > best.speed ? f : best, pSlice[0]);
    const dPeakFrame = dSlice.reduce((best, f) => f.speed > best.speed ? f : best, dSlice[0]);

    const pPeak = pPeakFrame.speed;
    const dPeak = dPeakFrame.speed;

    const temporalGapOk = (dPeakFrame.time - pPeakFrame.time) >= WHIP_MIN_GAP_S;
    const ratioOk       = dPeak >= pPeak * WHIP_RATIO;

    // ── DESACELERAÇÃO PROXIMAL: a essência física do chicote ──────────────────
    // No instante do pico distal, o segmento proximal deve ter FREADO —
    // a energia foi transferida ao distal (efeito chicote). Sem isso, é um
    // movimento coordenado balístico, não um whip. Encontra a velocidade
    // proximal no timestamp do pico distal (frame mais próximo no tempo).
    const proxAtDistPeak = pSlice.reduce((closest, f) =>
      Math.abs(f.time - dPeakFrame.time) < Math.abs(closest.time - dPeakFrame.time) ? f : closest,
      pSlice[0]
    );
    const proxDecelerated = proxAtDistPeak.speed < pPeak * WHIP_PROX_DECEL_RATIO;

    return ratioOk && temporalGapOk && proxDecelerated;
  }

  // ─── DETECTOR DE CORTE LINEAR (slash) ──────────────────────────
  // [F3 CORRIGIDO] axisRatio agora é triaxial: compara eixos secundários
  // contra o dominante, cobrindo cortes no eixo Z (movimento frontal).
  //const SLASH_LINEARITY_WINDOW = 6;
  const SLASH_LINEARITY_WINDOW  = gestureWindows.slash;
  const SLASH_SPEED_MIN        = 0.38;
  // INSERIR APÓS (e antes da inserção de THRUST já descrita):
  // ─── DETECTOR DE HIT (contração muscular percussiva) ────────────────
  const HIT_JERK_MIN      = 2.2;    // jerk alto em múltiplos eixos
  const HIT_AXIS_RATIO_MIN = 0.45;  // multiaxial: eixos secundários relevantes (inverso do slash)
  //const HIT_DECAY_FRAMES  = 3;      // velocidade deve decair dentro de N frames
  const HIT_DECAY_FRAMES        = gestureWindows.hitDecay;
  const HIT_SPEED_MIN     = 0.08;   // limiar baixo: hit não percorre distância
  // INSERIR APÓS:
  // ─── DETECTOR DE FURAR (thrust/drill) ──────────────────────────────
  //const THRUST_LINEARITY_WINDOW = 8;   // janela maior: trajetória mais sustentada
  const THRUST_LINEARITY_WINDOW = gestureWindows.thrust;
  const THRUST_AXIS_RATIO_MAX   = 0.35; // mais afunilado que slash (< 0.55)
  const THRUST_SPEED_MIN        = 0.30; // limiar menor: força concentrada, não necessariamente rápida
  const THRUST_DISTAL_RATIO     = 1.3;  // distal precisa ser 30% mais rápido que proximal (sem cascata)

  // ─── CONSTANTES DE SUB-TIPAGEM ADICIONAL DE RÁPIDO ─────────────────────
// chainWave: cascata sub-whip com razão distal/proximal ∈ [1.0, 1.8).
// Preserva a essência física (desaceleração proximal) mas em intensidade
// menor — cobre port de bras articulado, coordenação de perna sem chicote.
const CHAINWAVE_RATIO_MIN      = 1.0;
const CHAINWAVE_RATIO_MAX      = 1.8;   // exclusivo — ≥ 1.8 já é whip

// pull rápido: retração com jerk moderado (envelope de Rápido).
// Distinto do isPull de Explosivo pelos limiares mais brandos.
const RAPID_PULL_PREVJERK_MIN  = 0.4;
const RAPID_PULL_JERK_MAX_NEG  = -0.3;
const RAPID_PULL_SPEED_MIN     = 0.25;

// zigzag: múltiplas mudanças angulares (cosAngle < 0.5) sem ZCR.
// Preserva a fronteira contra sinuoso (ZCR ≥ 1 = Fluidos/Leves).
const ZIGZAG_WINDOW_S          = 0.200; // janela temporal (~6 frames @ 30fps)
const ZIGZAG_COS_THRESHOLD     = 0.5;
const ZIGZAG_MIN_CHANGES       = 2;
const ZIGZAG_SPEED_MIN         = 0.20;

// ─── CONSTANTES DE SUB-TIPAGEM SUSTENTADA DE RÁPIDO (frame-a-frame) ─────
// Preenchem o vácuo semântico entre detectores de EVENTO discreto (whip,
// chainWave, pull, linear, thrust, zigzag) e o denominador frame-a-frame
// (_framesEnteredRapid). Sem esses três, gestos sustentados sem cascata
// balística formal caem em "não sub-tipados".
//
// swingAlternating: oscilação direcional (ZCR em vx OU vy). Complementar
// a zigzag (que exige cosAngle < 0.5 + ZCR = 0). São mutuamente exclusivos
// por construção: zigzag testa ZCR = 0, swingAlternating testa ZCR ≥ 1.
const SWING_ALT_WINDOW_S       = 0.267; // ~8 frames @ 30fps — cobre 1 ciclo de swing
const SWING_ALT_SPEED_MIN      = 0.22;  // acima de speedMin de Rápido (0.18)
const SWING_ALT_AXIS_MIN       = 0.30;  // eixo oscilante dominante mas com componente 3D
const SWING_ALT_ZCR_MIN        = 1;     // ≥ 1 inversão de sinal em vx OU vy

// translationRapid: locomoção coordenada corpo-inteiro. Distinta de core-iso
// (que exige hips parado ou divergência direcional). Aqui exigimos ALINHAMENTO
// direcional torso↔hips + magnitude comparável — assinatura de corrida cênica,
// deslize, saltito, chassé. Só é avaliada em membros (arms/legs) para preservar
// exclusividade com o ramo de core.
const TRANSLATION_COS_MIN      = 0.70;  // torso e hips razoavelmente co-lineares
const TRANSLATION_HIP_RATIO_MIN = 0.60; // hipSpeed ≥ 60% da média do segmento
const TRANSLATION_HIP_RATIO_MAX = 1.40; // hipSpeed ≤ 140% (evita hips isolado)
const TRANSLATION_AXIS_MIN     = 0.30;  // trajetória direcional mas não puramente linear
const TRANSLATION_AXIS_MAX     = 0.75;  // (linear puro < 0.30 já foi capturado por linear/thrust)

// sustainedFlow: última rede de segurança semântica. Frame Rápido que:
//   (a) não caiu em nenhum ramo de evento;
//   (b) tem velocidade sustentada por 3 frames (não é frame de entrada isolado);
//   (c) tem magnitude acima de speedMin × 1.1 = 0.198 (elimina bordas).
// Substitui semanticamente o antigo "transicional" — o rótulo "não sub-tipado"
// passa a significar apenas frames que reprovaram todos os critérios anteriores.
const SUSTAINED_SPEED_FLOOR    = 0.198;  // speedMin × 1.1 (limiar de velocidade — fps-invariante)
const SUSTAINED_MIN_SEC        = 0.100;  // ~100ms sustentados (era SUSTAINED_MIN_FRAMES = 3 @30fps)

  // SUBSTITUIR a assinatura:
// function detectLinear(vHistArr) {
function detectLinear(
  vHistArr,
  { speedMin = SLASH_SPEED_MIN } = {}
) {
    if (!vHistArr || vHistArr.length < 3) return false;
    const slice = vHistArr.slice(-SLASH_LINEARITY_WINDOW);

    const vxSigns = slice.map(f => Math.sign(f.vx));
    const vySigns = slice.map(f => Math.sign(f.vy));
    // MUDANÇA: usa vzAtt (atenuado) em vez de vz bruto nos signs
    const vzSigns = slice.map(f => Math.sign(f.vzAtt));
    // SUBSTITUIR POR:
    const MIN_CONSISTENT = Math.max(2, slice.length - 1);
    const vxConsistent = vxSigns.filter(s => s !== 0).length >= MIN_CONSISTENT
                      && vxSigns.filter(s => s === vxSigns.find(v => v !== 0)).length >= MIN_CONSISTENT;
    const vyConsistent = vySigns.filter(s => s !== 0).length >= MIN_CONSISTENT
                      && vySigns.filter(s => s === vySigns.find(v => v !== 0)).length >= MIN_CONSISTENT;
    const vzConsistent = vzSigns.filter(s => s !== 0).length >= MIN_CONSISTENT
                      && vzSigns.filter(s => s === vzSigns.find(v => v !== 0)).length >= MIN_CONSISTENT;
    const hasLinearAxis = vxConsistent || vyConsistent || vzConsistent;

    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    // MUDANÇA: usa vzAtt para o cálculo de axisRatio — Z atenuado compete menos
    const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / slice.length;

    // Eixo dominante = o de maior magnitude média; razão dos eixos secundários
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);

    // MUDANÇA: se Z for o eixo dominante, exige floor mínimo elevado
    // para evitar que ruído Z de baixa amplitude "vença" o axisRatio.
    const zIsDominant = avgAbsVz >= avgAbsVx && avgAbsVz >= avgAbsVy;
    if (zIsDominant && avgAbsVz < 0.15) return false;  // Z dominante mas amplitude insuficiente

    // Limiar levemente maior para cobrir eixo Z naturalmente mais ruidoso
    const isLinearPath = axisRatio < 0.55;
    const peakSpeed    = Math.max(...slice.map(f => f.speed));
    //return hasLinearAxis && isLinearPath && peakSpeed >= SLASH_SPEED_MIN;
    return hasLinearAxis && isLinearPath && peakSpeed >= speedMin;
  }

  // INSERIR junto às outras funções de detecção, antes da linha separadora ──────:
  //function detectHit(vHistArr, jerkNorm, fpsFactor) {
  function detectHit(vHistArr, jerkNorm, fpsFactor, refTime = currentFrameTime) {
    if (!vHistArr || vHistArr.length < HIT_DECAY_FRAMES + 1) return false;

    // 1. Jerk alto no frame atual
    if (Math.abs(jerkNorm) < HIT_JERK_MIN * fpsFactor) return false;

    // 2. Movimento multiaxial (não dominantemente linear) — janela sub-frame
    // precisa de 100ms (a mesma janela usada no guard de decay logo abaixo,
    // via HIT_DECAY_FRAMES = secToFrames(0.100)). Agora sem quantização.
    const recent = sliceByWindow(vHistArr, 0.100, refTime);
    const avgAbsVx = recent.reduce((s, f) => s + Math.abs(f.vx),    0) / recent.length;
    const avgAbsVy = recent.reduce((s, f) => s + Math.abs(f.vy),    0) / recent.length;
    const avgAbsVz = recent.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / recent.length;
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz) + 1e-9;
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / maxAxis;
    if (axisRatio < HIT_AXIS_RATIO_MIN) return false; // muito linear → não é hit

    // 3. Velocidade decai após o pico (sem percurso sustentado)
    const speeds = vHistArr.slice(-(HIT_DECAY_FRAMES + 1)).map(f => f.speed);
    const peakIdx = speeds.indexOf(Math.max(...speeds));
    if (peakIdx < speeds.length - HIT_DECAY_FRAMES) {
      // pico não está nos últimos frames → provavelmente já passou; ignora
      return false;
    }
    // Verifica que a velocidade após o pico é menor (decaimento)
    const afterPeak = speeds.slice(peakIdx + 1);
    if (afterPeak.length > 0 && afterPeak[afterPeak.length - 1] >= speeds[peakIdx]) return false;

    return speeds[peakIdx] >= HIT_SPEED_MIN;
  }

  // INSERIR ANTES dessa linha:
  //function detectThrust(vHistArr, proxHistory) {
    function detectThrust(
    vHistArr,
    proxHistory,
    { axisRatioMax = THRUST_AXIS_RATIO_MAX, speedMin = THRUST_SPEED_MIN } = {}
  ) {
    if (!vHistArr || vHistArr.length < 3) return false;
    const slice = vHistArr.slice(-THRUST_LINEARITY_WINDOW);

    // 1. Trajetória mais linear que slash
    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    //const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vz), 0) / slice.length;
    // DEPOIS — alinha com detectLinear e detectHit:
    const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vzAtt ?? f.vz * 0.40), 0) / slice.length;
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);
    if (axisRatio >= THRUST_AXIS_RATIO_MAX) return false;

    // 2. Velocidade de pico acima do mínimo
    const peakSpeed = Math.max(...slice.map(f => f.speed));
    //if (peakSpeed < THRUST_SPEED_MIN) return false;
    if (peakSpeed < speedMin) return false;

    // 3. Ponto distal mais rápido que proximal (sem cascata temporal — simultâneo ou quasi)
    if (!proxHistory || proxHistory.length < 2) return false;
    const proxSlice  = proxHistory.slice(-THRUST_LINEARITY_WINDOW);
    const proxPeak   = Math.max(...proxSlice.map(f => f.speed));
    const distalPeak = peakSpeed;

    if (proxPeak < 0.01) return false;  // proximal estático → provável ruído
    // Normaliza proxPeak por velocidade basal do core (deslocamento global do corpo inteiro)
    // evita que locomoção cênica bloqueie falsamente furadas de braço/perna
    const proxBaseline = proxSlice.reduce((s, f) => s + f.speed, 0) / proxSlice.length;
    const proxNetPeak  = Math.max(proxPeak - proxBaseline * 0.5, proxPeak * 0.3);
    if (distalPeak / (proxNetPeak + 1e-9) < THRUST_DISTAL_RATIO) return false;

    return true;
  }
  // ───────────────────────────────────────────────────────────────

  // ─── DETECTOR DE CASCATA SUB-WHIP (chainWave) ───────────────────────
  // Espelha detectWhip mas com razão distal/proximal ∈ [1.0, 1.8).
  // Mantém a exigência de desaceleração proximal — sem ela é apenas
  // coordenação balística. Complementa detectWhip cobrindo cascatas
  // menos pronunciadas que caíam em "não sub-tipados".
  function detectChainWave(proxHistory, distalHistory) {
    if (!proxHistory || !distalHistory) return false;
    const pLen = proxHistory.length;
    const dLen = distalHistory.length;
    if (pLen < 2 || dLen < 2) return false;

    const pSlice = proxHistory.slice(Math.max(0, pLen - WHIP_WINDOW));
    const dSlice = distalHistory.slice(Math.max(0, dLen - WHIP_WINDOW));

    const pPeakFrame = pSlice.reduce((best, f) => f.speed > best.speed ? f : best, pSlice[0]);
    const dPeakFrame = dSlice.reduce((best, f) => f.speed > best.speed ? f : best, dSlice[0]);
    const pPeak = pPeakFrame.speed;
    const dPeak = dPeakFrame.speed;
    if (pPeak < 1e-6) return false;

    const ratio         = dPeak / pPeak;
    const temporalGapOk = (dPeakFrame.time - pPeakFrame.time) >= 0.03;
    const ratioInBand   = ratio >= CHAINWAVE_RATIO_MIN && ratio < CHAINWAVE_RATIO_MAX;

    const proxAtDistPeak = pSlice.reduce((closest, f) =>
      Math.abs(f.time - dPeakFrame.time) < Math.abs(closest.time - dPeakFrame.time) ? f : closest,
      pSlice[0]
    );
    const proxDecelerated = proxAtDistPeak.speed < pPeak * WHIP_PROX_DECEL_RATIO;

    return ratioInBand && temporalGapOk && proxDecelerated;
  }

  // ─── DETECTOR DE PULL RÁPIDO (retração controlada) ──────────────────
  // Assinatura: transição de jerk positivo para negativo com velocidade
  // ainda acima do piso — gesto de recuo/preparação sustentado.
  function detectPullRapid(prevJerk, jerkNorm, speed) {
    return prevJerk > RAPID_PULL_PREVJERK_MIN * fpsFactor
        && jerkNorm < RAPID_PULL_JERK_MAX_NEG * fpsFactor
        && speed   > RAPID_PULL_SPEED_MIN;
  }

  // ─── DETECTOR DE ZIGZAG (mudanças angulares sem ZCR) ────────────────
  // Conta pares consecutivos com cosAngle < 0.5, exigindo simultaneamente
  // ZCR = 0 em vx/vy — preserva a fronteira contra sinuoso.
  function detectZigzag(vHistArr) {
    const windowFrames = secToFrames(ZIGZAG_WINDOW_S);
    if (!vHistArr || vHistArr.length < ZIGZAG_MIN_CHANGES + 1) return false;
    const slice = vHistArr.slice(-windowFrames);
    if (slice.length < ZIGZAG_MIN_CHANGES + 1) return false;

    const peakSpeed = Math.max(...slice.map(f => f.speed));
    if (peakSpeed < ZIGZAG_SPEED_MIN) return false;

    // ZCR = 0 obrigatório (preserva fronteira contra oscilação sinuosa)
    const countSignChanges = (signs) => {
      let changes = 0;
      for (let i = 1; i < signs.length; i++) {
        if (signs[i] !== 0 && signs[i - 1] !== 0 && signs[i] !== signs[i - 1]) changes++;
      }
      return changes;
    };
    const vxSigns = slice.map(f => Math.sign(f.vx));
    const vySigns = slice.map(f => Math.sign(f.vy));
    if (countSignChanges(vxSigns) >= 1 || countSignChanges(vySigns) >= 1) return false;

    // Mudanças angulares — reusa cosAngleBetween (já importado de motionGuards)
    let angularChanges = 0;
    for (let i = 1; i < slice.length; i++) {
      const cos = cosAngleBetween(slice[i - 1], slice[i]);
      if (cos < ZIGZAG_COS_THRESHOLD && cos > -0.99) angularChanges++;
    }
    return angularChanges >= ZIGZAG_MIN_CHANGES;
  }

  // ─── DETECTOR DE SWING ALTERNADO (oscilação direcional) ────────────────
  // Complementar a zigzag: exige ZCR ≥ 1 em vx OU vy (mudança de sinal
  // simples), enquanto zigzag exige ZCR = 0 obrigatório. São mutuamente
  // exclusivos por construção — nenhum frame pode disparar ambos.
  //
  // Cobre: swings de braço (vaivém), passes de perna, port de bras rápido,
  // waltz rápido, gestos de "chamar" em contemporâneo.
  function detectSwingAlternating(vHistArr) {
    const windowFrames = secToFrames(SWING_ALT_WINDOW_S);
    if (!vHistArr || vHistArr.length < 4) return false;
    const slice = vHistArr.slice(-windowFrames);
    if (slice.length < 4) return false;

    const peakSpeed = Math.max(...slice.map(f => f.speed));
    if (peakSpeed < SWING_ALT_SPEED_MIN) return false;

    // Conta inversões de sinal (ZCR) em vx e vy
    const countZCR = (arr) => {
      let z = 0;
      for (let i = 1; i < arr.length; i++) {
        if (arr[i] !== 0 && arr[i - 1] !== 0 && arr[i] !== arr[i - 1]) z++;
      }
      return z;
    };
    const vxSigns = slice.map(f => Math.sign(f.vx));
    const vySigns = slice.map(f => Math.sign(f.vy));
    const zcrX = countZCR(vxSigns);
    const zcrY = countZCR(vySigns);
    if (zcrX < SWING_ALT_ZCR_MIN && zcrY < SWING_ALT_ZCR_MIN) return false;

    // Eixo oscilante deve ter magnitude relevante (não é ruído em eixo residual)
    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vzAtt ?? f.vz * 0.40), 0) / slice.length;
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz) + 1e-9;
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / maxAxis;
    if (axisRatio < SWING_ALT_AXIS_MIN) return false; // eixo dominante muito puro → já é linear

    // Se ZCR em vx, vx deve ser eixo dominante; idem para vy
    if (zcrX >= SWING_ALT_ZCR_MIN && avgAbsVx < avgAbsVy * 0.8 && avgAbsVx < avgAbsVz * 0.8) {
      if (!(zcrY >= SWING_ALT_ZCR_MIN)) return false;
    }
    return true;
  }

  // ─── DETECTOR DE TRANSLAÇÃO RÁPIDA (locomoção coordenada) ───────────────
  // Distinta de core-iso (que exige hips parado ou divergência).
  // Aqui exigimos alinhamento direcional segmento↔hips + magnitude comparável.
  // Assinatura: corrida cênica, deslize, saltito, chassé — hips arrasta o
  // segmento, ou segmento acompanha hips.
  //
  // Só é chamada em ramo de membro (arms/legs); nunca dispara para torso/hips
  // porque o ramo core não a invoca. Preserva exclusividade com core-iso.
  function detectTranslationRapid(vHistArr, hipHistArr, speed) {
    if (!vHistArr || vHistArr.length < 3) return false;
    if (!hipHistArr || hipHistArr.length < 3) return false;

    const segVec = lastVecFromHistory(vHistArr);
    const hipVec = lastVecFromHistory(hipHistArr);
    const cos = cosAngleBetween(segVec, hipVec);
    if (cos < TRANSLATION_COS_MIN) return false;

    const lastHip = hipHistArr[hipHistArr.length - 1];
    const hipSpeed = lastHip?.speed ?? 0;
    if (hipSpeed < 1e-6) return false;
    // Média recente do segmento para estabilidade contra picos isolados.
    // Janela derivada de tempo (~100ms): o literal slice(-3)/÷3 media 50ms a 60fps
    // (suaviza de menos) e 125ms a 24fps, deslocando o ratio por taxa. secToFrames(0.10)
    // preserva os 100ms de 30fps e alinha com a janela slice(-secToFrames(0.20)) usada
    // logo abaixo nesta mesma função. Divide pelo comprimento REAL da fatia, não por 3.
    const segAvgWin   = vHistArr.slice(-secToFrames(0.10));
    const avgSegSpeed = segAvgWin.reduce((s, f) => s + (f.speed ?? 0), 0) / segAvgWin.length;
    const ratio = hipSpeed / (avgSegSpeed + 1e-9);
    if (ratio < TRANSLATION_HIP_RATIO_MIN || ratio > TRANSLATION_HIP_RATIO_MAX) return false;

    // Trajetória direcional mas não puramente linear (esse caso já foi capturado)
    const slice = vHistArr.slice(-secToFrames(0.20));
    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vzAtt ?? f.vz * 0.40), 0) / slice.length;
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz) + 1e-9;
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / maxAxis;
    if (axisRatio < TRANSLATION_AXIS_MIN || axisRatio > TRANSLATION_AXIS_MAX) return false;

    return speed >= 0.22;
  }

  // ─── DETECTOR DE FLUXO SUSTENTADO (rede de segurança semântica) ─────────
  // Última linha do mutex: frame Rápido que não caiu em nenhum ramo anterior.
  // Não requer forma específica — apenas confirma que a velocidade sustenta-se
  // por ≥ 3 frames acima de speedMin × 1.1, evitando classificar frames de
  // entrada/saída (bordas do envelope) como fluxo real.
  function detectSustainedFlow(vHistArr, speed) {
    // Janela em frames derivada de SUSTAINED_MIN_SEC (~100ms). A 30fps → 3 frames
    // (idêntico ao literal anterior); a 60fps → 6 (o literal 3 exigia só 50ms de
    // sustentação, inflando o subtipo); a 24fps → 2. Captura a intenção física
    // "sustentado por ~100ms" em qualquer taxa.
    const win = secToFrames(SUSTAINED_MIN_SEC);
    if (!vHistArr || vHistArr.length < win) return false;
    if (speed < SUSTAINED_SPEED_FLOOR) return false;
    const recent = vHistArr.slice(-win);
    const aboveFloor = recent.filter(f => (f.speed ?? 0) >= SUSTAINED_SPEED_FLOOR).length;
    return aboveFloor >= win;   // 100% da janela acima do piso — preserva a exigência de 30fps
  }

  // ─── DETECTOR DE CORTE EM ARCO (gancho, meia-lua, spinning) ────────
  const ARC_AXIS_RATIO_MIN  = 0.45;
  const ARC_AXIS_RATIO_MAX  = 0.90;
  const ARC_SPEED_MIN       = 0.40;
  //const ARC_SIGN_CHANGE_MIN = 2;
  //DEPOIS
  const ARC_SIGN_CHANGE_MIN = 1; // 1 inversão por eixo é suficiente para confirmar curvatura em janela ≥ 350ms
                                  // com 200ms, 2 inversões eram necessárias para excluir ruído; com 400ms, 1 basta

  //function detectArc(vHistArr) {
  function detectArc(vHistArr, arcWindow = SLASH_LINEARITY_WINDOW) {
    if (!vHistArr || vHistArr.length < 4) return false;
    //const slice = vHistArr.slice(-SLASH_LINEARITY_WINDOW);
    //DEPOIS
    const slice = vHistArr.slice(-arcWindow);

    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    // SUBSTITUIR por:
    const avgAbsVz    = slice.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / slice.length; // atenuado
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);

    if (axisRatio < ARC_AXIS_RATIO_MIN || axisRatio > ARC_AXIS_RATIO_MAX) return false;

    const vxSigns = slice.map(f => Math.sign(f.vx)).filter(s => s !== 0);
    const vySigns = slice.map(f => Math.sign(f.vy)).filter(s => s !== 0);
    const countChanges = arr => arr.slice(1).filter((s, i) => s !== arr[i]).length;

    const hasCurvature = countChanges(vxSigns) >= ARC_SIGN_CHANGE_MIN
                      || countChanges(vySigns) >= ARC_SIGN_CHANGE_MIN;
    if (!hasCurvature) return false;

    const peakSpeed = Math.max(...slice.map(f => f.speed));
    return peakSpeed >= ARC_SPEED_MIN;
  }

  // ─── DETECTOR DE MOVIMENTO SINUOSO (body wave, ondulação, S-curve) ──────────
  const SINUOUS_ZCR_MIN   = 2;
  const SINUOUS_SPEED_MIN = 0.10;
  const SINUOUS_AXIS_MIN  = 0.35;
  const SINUOUS_AXIS_MAX  = 0.92;

  //function detectSinuous(vHistArr, sinuousWindow) {
  //DEPOIS
  //function detectSinuous(vHistArr, sinuousWindow, seg = '', ) {
  //DEPOIS
  function detectSinuous(vHistArr, sinuousWindow, seg = '', accelCeiling = 0.20) {
    if (!vHistArr || vHistArr.length < 4) return false;
    const slice = vHistArr.slice(-sinuousWindow);
    if (slice.length < 4) return false;

    // Jerk médio: sinuoso exige fluxo suave — rejeita frames em decaimento de Explosivo
    // Variação média de speed normalizada pelo intervalo de tempo real.
    // Usa timestamps do histórico para ser independente de fps.
    // threshold baseado em u/s² (aceleração escalar média na janela).
    // Aceleração média E pico — necessários para o crest factor (suavidade de curvatura).
    const accelSamples = slice.length > 1
      ? slice.slice(1).map((f, i) => {
          const dt = Math.max((f.time - slice[i].time), 1e-4);
          return Math.abs(f.speed - slice[i].speed) / dt;
        })
      : [0];
    const avgAbsAccel = accelSamples.reduce((s, a) => s + a, 0) / accelSamples.length;
    const maxAbsAccel = Math.max(...accelSamples);

    if (avgAbsAccel > accelCeiling) return false;

    // ── CREST FACTOR: separa onda suave (sinuoso real) de zigue-zague brusco ──
    // Sinuosidade em dança exige reversões GRADUAIS, não cantos agudos.
    // ZCR conta reversões mas é cego à suavidade: uma onda senoidal e uma onda
    // quadrada têm ZCR idêntico. O crest factor (pico/média da aceleração)
    // expõe a diferença: senoide ≈ 1.5, zigue-zague > 5, ruído ≈ 3.
    // Limiar 3.0 aceita senoide e triangular, rejeita quadrada e ruído errático.
    // Guard de avgAbsAccel > epsilon evita divisão instável em movimento quase-parado.
    const CREST_FACTOR_MAX = 3.0;
    if (avgAbsAccel > 1e-4) {
      const crestFactor = maxAbsAccel / avgAbsAccel;
      if (crestFactor > CREST_FACTOR_MAX) return false;
    }

    // axisRatio: multiaxial (reutiliza padrão de detectArc com limiar ligeiramente menor)
    const avgAbsVx  = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy  = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    const avgAbsVz  = slice.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / slice.length;
    const maxAxis   = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor  = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);
    //if (axisRatio < SINUOUS_AXIS_MIN || axisRatio > SINUOUS_AXIS_MAX) return false;
    //DEPOIS
    // Ondulações uniaxiais (body wave vertical) têm axisRatio baixo mas ZCR real.
    // O piso é relaxado para segmentos de core (torso/hips) onde o guard de Fluidos
    // já confirmou independência direcional e ZCR ≥ 1 antes desta chamada.
    const SINUOUS_AXIS_MIN_CORE = 0.15; // aceita ondulações predominantemente verticais
    const effectiveAxisMin = (seg === 'torso' || seg === 'hips')
      ? SINUOUS_AXIS_MIN_CORE
      : SINUOUS_AXIS_MIN;
    if (axisRatio < effectiveAxisMin || axisRatio > SINUOUS_AXIS_MAX) return false;

    // ZCR ≥ 2: padrão de onda, não curvatura simples
    const vxSigns    = slice.map(f => Math.sign(f.vx)).filter(s => s !== 0);
    const vySigns    = slice.map(f => Math.sign(f.vy)).filter(s => s !== 0);
    const countChanges = arr => arr.slice(1).filter((s, i) => s !== arr[i]).length;
    const hasWavePattern = countChanges(vxSigns) >= SINUOUS_ZCR_MIN
                        || countChanges(vySigns) >= SINUOUS_ZCR_MIN;
    if (!hasWavePattern) return false;

    // Speed média mínima: exclui micro-ruído Kalman
    const avgSpeed = slice.reduce((s, f) => s + f.speed, 0) / slice.length;
    return avgSpeed >= SINUOUS_SPEED_MIN;
  }

  // ─── DETECTOR DE PROPAGAÇÃO DE ONDA CORPORAL (body wave) ─────────────────────
  // Distingue ondulação coordenada e propagante (body wave real) de ondulação
  // local isolada. Complementa detectSinuous: sinuoso mede ondulação por segmento;
  // bodyWave verifica se múltiplos segmentos da cadeia anatômica formam uma onda
  // que VIAJA com defasagem temporal consistente — a marca de uma body wave.
  //
  // Mecanismo: correlação de Pearson com lag entre segmentos adjacentes da cadeia.
  // Onda propagante → lags de mesmo sinal (direção única) + correlação alta.
  // Validado: detecta propagação asc/desc; rejeita sincronia, independência e estática.
  const WAVE_CHAINS = {
    spine:    ['head', 'torso', 'hips'],   // cadeia vertebral (3 elos → 2 lags)
    // Fase 2: cadeias de membro (2 elos → 1 lag). Detectam waves que não passam
    // pela espinha — ondulação de braço (torso→mão) e de perna (hips→pé).
    // Validado: MIN_CORR=0.55 mantém 0% de falsos positivos mesmo com 1 lag.
    armLeft:  ['torso', 'arms_left'],
    armRight: ['torso', 'arms_right'],
    legLeft:  ['hips', 'legs_left'],
    legRight: ['hips', 'legs_right'],
  };

  const WAVE_WINDOW_FRAMES = secToFrames(0.500); // janela de análise da onda
  const WAVE_MAX_LAG       = secToFrames(0.200); // defasagem máxima entre segmentos (~6 frames)
  const WAVE_MIN_CORR      = 0.55;  // Pearson: correlação moderada-forte entre segmentos defasados
  const WAVE_MIN_AMPLITUDE = 0.08;  // amplitude vy mínima — descarta segmentos quase-parados

  // ── CORRELAÇÃO DE PEARSON COM LAG (utilitário compartilhado) ───────────────
  // Promovida ao escopo da função: é consumida por detectBodyWavePropagation
  // (canal vy da cadeia spine) E por detectSagittalWavePropagation (canal z_dev
  // da camada espacial). Estava aninhada dentro do primeiro detector — o segundo
  // a referenciava fora de escopo. Fecha apenas sobre WAVE_MAX_LAG, portanto a
  // promoção é semanticamente neutra: mesmo valor, mesmo comportamento.
  function normCorrLag(a, b) {
    let bestLag = 0, bestCorr = -Infinity;
    for (let lag = -WAVE_MAX_LAG; lag <= WAVE_MAX_LAG; lag++) {
      const pairs = [];
      for (let k = 0; k < a.length; k++) {
        const j = k + lag;
        if (j >= 0 && j < b.length) pairs.push([a[k], b[j]]);
      }
      if (pairs.length < 4) continue;
      const ma = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
      const mb = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
      let num = 0, da = 0, db = 0;
      for (const [x, y] of pairs) { num += (x-ma)*(y-mb); da += (x-ma)**2; db += (y-mb)**2; }
      const corr = num / (Math.sqrt(da*db) + 1e-9);
      if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
    }
    // GUARDA: se nenhum lag produziu ≥4 pares (janela curta demais), bestCorr
    // permanece -Infinity. Sem esta linha, -Infinity contamina o avgCorr de
    // detectBodyWavePropagation → NaN → toda comparação retorna false silenciosamente.
    if (bestCorr === -Infinity) return { lag: 0, corr: 0 };
    return { lag: bestLag, corr: bestCorr };
  }

  function detectBodyWavePropagation(chain) {
    const segs = WAVE_CHAINS[chain];
    if (!segs || segs.length < 2) return false;

    // Extrai janelas de vy alinhadas; aborta se qualquer segmento não qualifica.
    const signals = [];
    for (const seg of segs) {
      const vh = segmentData[seg]?.velocityHistory;
      if (!vh || vh.length < WAVE_WINDOW_FRAMES) return false;
      const slice = vh.slice(-WAVE_WINDOW_FRAMES);
      const amp = Math.max(...slice.map(f => Math.abs(f.vy)));
      if (amp < WAVE_MIN_AMPLITUDE) return false; // segmento parado → não há onda
      signals.push(slice.map(f => f.vy));
    }

    const lags = [], corrs = [];
    for (let i = 0; i < signals.length - 1; i++) {
      const { lag, corr } = normCorrLag(signals[i], signals[i+1]);
      lags.push(lag); corrs.push(corr);
    }

    // Propagação: todos os lags do mesmo sinal não-nulo (onda viaja numa direção)
    // E correlação média acima do limiar (sinais são versões defasadas, não ruído).
    const directional = lags.every(l => l >= 1) || lags.every(l => l <= -1);
    const avgCorr = corrs.reduce((a, b) => a + b, 0) / corrs.length;
    return directional && avgCorr >= WAVE_MIN_CORR;
  }

  // ─── DETECTOR DE ONDA SAGITAL (PROPAGAÇÃO EM PROFUNDIDADE) ────────────
  // Complementa detectBodyWavePropagation, que analisa vy da cadeia [head, torso, hips].
  // Esta função analisa o proxy geométrico z_dev derivado da camada espacial —
  // captura ondas onde a espinha ondula em profundidade (butoh, contemporâneo).
  //
  // Requer proxyHistory acumulado. Retorna false se histórico insuficiente.
  function detectSagittalWavePropagation() {
    if (proxyHistory.length < WAVE_WINDOW_FRAMES) return false;

    const slice = proxyHistory.slice(-WAVE_WINDOW_FRAMES);
    const sig_ht = slice.map(f => f.z_dev_ht);
    const sig_th = slice.map(f => f.z_dev_th);

    // Amplitudes mínimas — descarta janelas onde o sinal está no piso de ruído
    const amp_ht = Math.max(...sig_ht) - Math.min(...sig_ht);
    const amp_th = Math.max(...sig_th) - Math.min(...sig_th);
    if (amp_ht < 0.03 || amp_th < 0.03) return false;

    // Confiança média nas duas cadeias
    const conf_avg = slice.reduce((s,f) => s + Math.min(f.conf_z_ht, f.conf_z_th), 0) / slice.length;
    if (conf_avg < 0.3) return false;   // sinal predominantemente ruído

    // Correlação de Pearson com lag — reutiliza normCorrLag existente
    const { lag, corr } = normCorrLag(sig_ht, sig_th);
    const directional = Math.abs(lag) >= 1;
    return directional && corr >= WAVE_MIN_CORR;
  }

  // ─── DETECTOR DE ARCO FLUIDO — ronde de jambe, círculos de braço, spiral ─────
  //function detectFluidCircular(vHistArr, arcWindow, seg = '') {
  // DEPOIS:
  //function detectFluidCircular(vHistArr, arcWindow, seg = '', accelCeiling = 0.30) {
  function detectFluidCircular(vHistArr, arcWindow, seg = '', accelCeiling = 0.30, speedMax = 0.55) {
    if (!vHistArr || vHistArr.length < 4) return false;
    const slice = vHistArr.slice(-arcWindow);
    if (slice.length < 4) return false;

    // Variação média de speed normalizada pelo intervalo de tempo real.
    // Usa timestamps do histórico para ser independente de fps.
    // threshold baseado em u/s² (aceleração escalar média na janela).
    const avgAbsAccel = slice.length > 1
      ? slice.slice(1).reduce((sum, f, i) => {
          const dt = Math.max((f.time - slice[i].time), 1e-4);
          return sum + Math.abs(f.speed - slice[i].speed) / dt;
        }, 0) / (slice.length - 1)
      : 0;
    //if (avgAbsJerk > 0.08) return false;4
    //DEPOIS
    // Arcos fluidos admitem aceleração levemente maior que ondas — fase de impulso inicial do arco
    //if (avgAbsAccel > 0.30) return false; // u/s² — mais permissivo que sinuoso para cobrir arcos amplos
    //DEPOIS
    if (avgAbsAccel > accelCeiling) return false; // u/s² — teto parametrizado por contexto de esforço

    const avgAbsVx  = slice.reduce((s, f) => s + Math.abs(f.vx), 0) / slice.length;
    const avgAbsVy  = slice.reduce((s, f) => s + Math.abs(f.vy), 0) / slice.length;
    const avgAbsVz  = slice.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / slice.length;
    const maxAxis   = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor  = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);

    // Core (torso/hips): piso de axisRatio relaxado — arcos vertebrais podem ser
    // mais uniaxiais que arcos de membros distais
    const effectiveAxisMin = (seg === 'torso' || seg === 'hips')
      ? 0.20 : ARC_AXIS_RATIO_MIN; // 0.45 para arms/legs
    if (axisRatio < effectiveAxisMin || axisRatio > ARC_AXIS_RATIO_MAX) return false;

    const vxSigns      = slice.map(f => Math.sign(f.vx)).filter(s => s !== 0);
    const vySigns      = slice.map(f => Math.sign(f.vy)).filter(s => s !== 0);
    const countChanges = arr => arr.slice(1).filter((s, i) => s !== arr[i]).length;
    const zcrX = countChanges(vxSigns);
    const zcrY = countChanges(vySigns);

    // ZCR = 1 em pelo menos um eixo E < SINUOUS_ZCR_MIN em ambos
    // Complementar a detectSinuous (ZCR ≥ 2): cobre curvatura única sem onda
    const hasArcCurvature = (zcrX >= 1 || zcrY >= 1)
                         && zcrX < SINUOUS_ZCR_MIN
                         && zcrY < SINUOUS_ZCR_MIN;
    if (!hasArcCurvature) return false;

    const avgSpeed = slice.reduce((s, f) => s + f.speed, 0) / slice.length;
    //return avgSpeed >= SINUOUS_SPEED_MIN && avgSpeed <= 0.55;
    //DEPOIS
    return avgSpeed >= SINUOUS_SPEED_MIN && avgSpeed <= speedMax;
  }


/**
   * Classificador de trajetória curvilínea: distingue 'arco' de 'circular' em vocabulário
   * de dança não-percussivo (Fluidos, Leves, Pesado). Chamado APÓS detectFluidCircular
   * já ter confirmado curvatura — opera só como discriminador de forma.
   *
   * Critérios cinemáticos:
   *  - ZCR (zero-crossing rate): arco = 1 reversão; circular = 2+ reversões (laço fechado)
   *  - axisRatio: arco pode ser axial assimétrico; circular exige X≈Y (laço geométrico)
   *  - decay de velocidade: arco fluido decai levemente no final; circular mantém speed
   *
   * @param {Array}  vHistArr     histórico de velocidades do segmento
   * @param {number} arcWindow    janela em frames (curta para arco, longa para circular)
   * @param {Object} opts
   * @param {number} opts.axisRatioCircularMin  piso de axisRatio para classificar circular
   * @param {number} opts.axisRatioArcMax       teto de axisRatio para classificar arco
   * @param {number} opts.decayThreshold        finalSpeed/peakSpeed máximo para arco (null = ignora decay)
   * @param {number} opts.sustainThreshold      finalSpeed/peakSpeed mínimo para circular (null = ignora)
   * @param {number} opts.minCriteriaMatched    mínimo de critérios satisfeitos (default 2 de 3)
   * @returns {'arco' | 'circular' | null}
   */
  function classifyArcVsCircular(vHistArr, arcWindow, opts = {}) {
    if (!vHistArr || vHistArr.length < 4) return null;
    const slice = vHistArr.slice(-arcWindow);
    if (slice.length < 4) return null;

    const {
      axisRatioCircularMin = 0.60,
      axisRatioArcMax      = 0.78,
      decayThreshold       = 0.58,   // arco: finalSpeed < peakSpeed × 0.58
      sustainThreshold     = 0.55,   // circular: finalSpeed > peakSpeed × 0.55
      minCriteriaMatched   = 2,
    } = opts;

    // ZCR por eixo
    const vxSigns = slice.map(f => Math.sign(f.vx)).filter(s => s !== 0);
    const vySigns = slice.map(f => Math.sign(f.vy)).filter(s => s !== 0);
    const countChanges = arr => arr.slice(1).filter((s, i) => s !== arr[i]).length;
    const zcrMax = Math.max(countChanges(vxSigns), countChanges(vySigns));

    // axisRatio (mesmo cálculo de detectFluidCircular — mantém consistência)
    const avgAbsVx = slice.reduce((s, f) => s + Math.abs(f.vx),    0) / slice.length;
    const avgAbsVy = slice.reduce((s, f) => s + Math.abs(f.vy),    0) / slice.length;
    const avgAbsVz = slice.reduce((s, f) => s + Math.abs(f.vzAtt), 0) / slice.length;
    const maxAxis  = Math.max(avgAbsVx, avgAbsVy, avgAbsVz);
    const sumMinor = (avgAbsVx + avgAbsVy + avgAbsVz) - maxAxis;
    const axisRatio = sumMinor / (maxAxis + 1e-9);

    // perfil de velocidade — pico vs final
    const peakSpeed  = Math.max(...slice.map(f => f.speed));
    const tail       = slice.slice(-Math.max(2, Math.floor(slice.length * 0.25)));
    const finalSpeed = tail.reduce((s, f) => s + f.speed, 0) / tail.length;
    const speedRatio = finalSpeed / (peakSpeed + 1e-9);

    // Pontuação por tipo: cada critério contribui se satisfeito.
    // minCriteriaMatched=2 (de 3) → robusto a 1 critério ruidoso.
    let arcoScore     = 0;
    let circularScore = 0;

    // Critério 1 — ZCR
    if (zcrMax === 1) arcoScore++;
    if (zcrMax >= 2) circularScore++;

    // Critério 2 — axisRatio
    if (axisRatio <= axisRatioArcMax)      arcoScore++;
    if (axisRatio >= axisRatioCircularMin) circularScore++;

    // Critério 3 — perfil de velocidade (opcional; pulado quando thresholds são null)
    if (decayThreshold   !== null && speedRatio <  decayThreshold)   arcoScore++;
    if (sustainThreshold !== null && speedRatio >= sustainThreshold) circularScore++;

    // Desempate: prioriza o vencedor claro; empate retorna null (gesto ambíguo)
    if (arcoScore >= minCriteriaMatched && arcoScore > circularScore)     return 'arco';
    if (circularScore >= minCriteriaMatched && circularScore > arcoScore) return 'circular';
    return null;
  }


  const SEGMENTS = {
    head:       [0,1,2,3,4,5,6,7,8,9,10],
    torso:      [11,12],
    hips:       [23,24],
    arms:       [13,14,15,16,17,18,19,20,21,22],  // mantido para compatibilidade
    arms_left:  [13,15,17,19,21],    // MediaPipe: índices ímpares = esquerdo
    arms_right: [14,16,18,20,22],    // MediaPipe: índices pares  = direito
    legs:       [25,26,27,28,29,30,31,32],
    legs_left:  [25,27,29,31],       // MediaPipe: joelho/tornozelo/calcanhar/pé esquerdo
    legs_right: [26,28,30,32],       // MediaPipe: joelho/tornozelo/calcanhar/pé direito
    // ── Sub-segmentos Pesado — acumuladores lateralizados ─────────────────────
    // Não geram density counts; são excluídos de totalEffort e de LEVELS_GLOBAL_EXCLUDE.
    // Entram no pipeline de centróide/Kalman normalmente e recebem seu próprio
    // velocityHistory — suficiente para detectFluidCircular e isolamento.
    shoulder_left:  [11],       // ombro esq — isolamento individual
    shoulder_right: [12],       // ombro dir — isolamento individual
    forearm_left:   [13, 15],   // cotovelo esq + punho esq — antebraço esq
    forearm_right:  [14, 16],   // cotovelo dir + punho dir — antebraço dir
    forelegs_left:  [25, 27],   // joelho esq + tornozelo esq — tíbia esq
    forelegs_right: [26, 28],   // joelho dir + tornozelo dir — tíbia dir
    // ── Sub-segmentos Fundamentos — pontos terminais dos membros superiores ───
    // Usados exclusivamente pelo fundamentalsDetector (balanços/arcos de mão).
    // Subconjuntos de arms_left/right (kps 15/17/19/21 e 16/18/20/22).
    // Igualmente excluídos de totalEffort e density counts para evitar
    // tripla contagem com arms_left/right e forearm_left/right.
    hand_left:  [15, 17, 19, 21],   // punho esq + dedos esq (mindinho/indicador/polegar)
    hand_right: [16, 18, 20, 22],   // punho dir + dedos dir
    // ── Segmento global 'hands' — centróide agregado dos dois pares de mão ────
    // União dos kps de hand_left + hand_right. Consumido EXCLUSIVAMENTE pelo
    // fundamentalsDetector como um dos 5 grupos anatômicos do fundamento 'linear'
    // (Rodada 7). Compartilha kps com arms_left/right, forearm_left/right,
    // hand_left/right — entra em DENSITY_EXCLUDE_SEGS abaixo para evitar
    // quádrupla contagem no pipeline de esforço.
    hands:      [15, 17, 19, 21, 16, 18, 20, 22],
  };
  // Sub-segmentos: recebem detecção específica no pipeline de esforço (isolamento/
  // antebraço/tíbia) OU no de fundamentos (mãos para balanços/arcos), mas em ambos
  // os casos são excluídos de: totalEffort, densityCounts, LEVELS_GLOBAL_EXCLUDE.
  // Também excluem arms e legs globais de densityCounts para evitar dupla contagem
  // com arms_left/right e legs_left/right. hand_left/right são subconjuntos de
  // arms_left/right (kps 15/17/19/21 e 16/18/20/22) e por isso entram no mesmo
  // guard: caso contrário, um mesmo frame acumularia esforço 3× (arms_left +
  // forearm_left + hand_left compartilham kp 15).
  const HEAVY_SUBSEG_SEGS = new Set([
    'shoulder_left', 'shoulder_right',
    'forearm_left',  'forearm_right',
    'forelegs_left', 'forelegs_right',
    'hand_left',     'hand_right',
  ]);
  const DENSITY_EXCLUDE_SEGS = new Set([
    'arms', 'legs',                                   // globais: já cobertos pelos laterais
    'shoulder_left', 'shoulder_right',                // isolamento: não geram density
    'forearm_left',  'forearm_right',                 // sub-braço: não geram density
    'forelegs_left', 'forelegs_right',                // sub-perna: não geram density
    'hand_left',     'hand_right',                    // fundamentos-only: não geram density
    'hands',                                          // fundamentos-only (linear global): kps sobrepõem hand_left+hand_right e arms_left/right
  ]);

  const HEAVY_ISOLATION_RATIO   = 3.0;  // limiar de isolamento: ratio efetivo para ombro puro ≈ 3:1
                                         // (ombro é 1/4 da âncora → velocidade estabilizada = 0.75×real;
                                         //  contralateral recebe coupling espúrio de 0.25×real → ratio 3:1)
  const HEAVY_ISOLATION_WIN     = secToFrames(0.267); // janela de comparação contralateral (~8 frames)
  const HEAVY_ISOLATION_SPD_MIN = 0.04; // velocidade mínima do ombro ativo para qualificar isolamento

  const HEAVY_LIMB_SEGS = new Set(['forearm_left', 'forearm_right', 'forelegs_left', 'forelegs_right']);
  // ── PARÂMETROS DE ISOLAÇÃO ROTACIONAL DE CÍNGULOS (twist) PARA PESADO ───────
  // NOTA SEMÂNTICA: mede a variação do ÂNGULO (atan2) das linhas dos ombros e
  // dos quadris no plano XY da câmera. Isso é ROLL DIFERENCIAL entre cíngulos
  // (um ombro sobe/desce em contramovimento ao quadril homolateral), NÃO yaw
  // diferencial anatômico — a torção axial anatômica pura (rotação em torno do
  // eixo vertical) alteraria o COMPRIMENTO das linhas, não seu ângulo.
  // Counter-rotation aqui = contra-roll (sinais opostos de dAngle);
  // isolada = roll de um cíngulo enquanto o outro se mantém horizontal.
  // Limiar em °/s (invariante a fps): dShoulder/dHip são deltas de 1ª derivada
  // (°/frame) que ENCOLHEM com fps — normalizar por dt real e comparar VELOCIDADE
  // angular contra limiar fixo. NÃO usar ×fpsFactor (esse formato vale para
  // jerkNorm/3ª derivada, dominada por ruído — não para 1ª derivada).
  const TWIST_RATE_MIN_DEG_S   = 60.0;  // era: TWIST_DELTA_MIN_DEG (2.0°/frame) — 2.0×30fps = 60°/s
  const TWIST_NOISE_DEADBAND_DEG = 0.5; // zera delta sub-jitter antes da taxa (limita ruído em fps alto)
  const TWIST_ISOLATION_RATIO  = 4.0;   // razão adimensional (invariante a fps)
  const TWIST_COOLDOWN_S       = 0.20;  // evita recontar a mesma torção em frames consecutivos
  // Taxa relativa mínima da largura de ombros (fração de refWidth por segundo).
  // Uma pirueta a ω rad/s produz relRate pico ≈ |sin(θ)|·ω; máximo em θ=45°
  // ≈ 0.707·ω. Valor anterior (3.5/s) exigia ω ≥ ~5 rad/s ≈ 285°/s, filtrando
  // piruetas em ritmo de dança (1 volta/2-3s ≈ 120-180°/s). 1.5/s captura
  // até ~120°/s mantendo margem sobre swing lateral (~0.5/s típico).
  const SAG_WIDTH_REL_RATE_MIN_PER_S = 3;

  // ── Camada de lateralidade (canal binário confirmatório) ─────────────────
  // Detecta inversões de sign(x_R − x_L) em ombros/quadris — troca a cada 180°
  // de rotação axial real. Complementa o SAG (que dispara por |sagThetaAccum|
  // e é ambíguo pela natureza do módulo em acos(w/w_max)).
  const SIDE_DEADBAND_FRAC  = 0.4;   // fração de `_maxAbs` para aceitar sinal
  const SIDE_MIN_MAXABS     = 0.05;  // piso absoluto — bloqueia falsos cruzamentos
                                      // quando o vídeo INTEIRO é em zona de perfil
                                      // (nesse caso `_maxAbs` = ruído, deadband
                                      // relativo perde eficácia).
  const SIDE_MATCH_WINDOW_S = 0.50;   // dedup SAG↔lateralidade + emissão hips↔ombros

  const LEVELS = [
    { name: 'Muito Rápido', min: 2.0 },
    { name: 'Rápido',       min: 1.2 },
    { name: 'Moderado',     min: 0.55 },
    { name: 'Suave',        min: 0.3 },
    { name: 'Lento',        min: 0.15 },
    { name: 'Muito Lento',  min: 0.05 },
    { name: 'Em Pausa',     min: 0 }
  ];

  
  // ─── ATENUADORES DO EIXO Z ───────────────────────────────────────────────────
  // Z do MediaPipe monocular tem ruído empiricamente maior que X/Y.
  // Mesmo após o Kalman anisotrópico, o vz residual ainda entra nos cálculos.
  // Estes fatores atenuam a contribuição de vz sem eliminá-la completamente —
  // gestos reais com componente Z profunda (soco frontal, chute traseiro) ainda
  // são detectados, mas com limiar efetivo maior, reduzindo falsos positivos.

  const VZ_SPEED_WEIGHT  = 0.40;  // vz contribui 40% no speed total
                                  // Justificativa: ruído Z ~2.5x XY após Kalman anisotrópico
                                  // sqrt(0.4²) ≈ 0.4 → contribuição linear reduzida

  const VZ_JERK_WEIGHT   = 0.25;  // vz contribui 25% no jerk
                                  // Jerk é d²v/dt² — ruído se amplifica ao derivar duas vezes
                                  // peso menor evita que oscilação Z frame-a-frame vire jerk alto

    function speedXYZ(vx, vy, vz) {
      // Z já sai do Kalman anisotrópico com menor magnitude;
      // VZ_SPEED_WEIGHT mantido como segunda camada de segurança
      return Math.hypot(vx, vy, vz * VZ_SPEED_WEIGHT);
    }

    function attenuatedVz(vz) {
      return vz * VZ_SPEED_WEIGHT;
    }

    // NOVO: confiabilidade por eixo — usado nos detectores de gesto
    // para ponderar contribuição de cada componente separadamente
    function axisConfidence(absVx, absVy, absVz) {
      const total = absVx + absVy + absVz * VZ_SPEED_WEIGHT + 1e-9;
      return {
        cx: absVx / total,                      // participação XY em X
        cy: absVy / total,                      // participação XY em Y
        cz: (absVz * VZ_SPEED_WEIGHT) / total   // participação Z atenuada
      };
    }

  // ─── LIMIARES Z-AWARE ────────────────────────────────────────────────────────
  // Para gestos com componente Z dominante, o limiar de confirmação é elevado
  // em Z_CONFIRM_FACTOR para compensar o ruído residual do eixo Z.
  // Um soco frontal real (isPunchZ) terá absVz >> 0.35 com facilidade;
  // um ruído Z típico fica entre 0.02-0.08 após o Kalman anisotrópico.
  const Z_CONFIRM_FACTOR = 1.6;  // limiares Z elevados em 60%

  // Função auxiliar: verifica se Z é genuinamente dominante ou apenas ruidoso.
  // Critério duplo: Z absoluto acima de threshold E Z > XY * ratio
  // Isso elimina casos onde Z está alto mas XY também está (translação global
  // com ruído Z — não é gesto frontal real).
  function isZDominant(absVz, absVx, absVy, {
    absMin  = 0.28,   // Z mínimo absoluto para ser "dominante" (era 0.25 em isPunchZ)
    xyRatio = 0.85    // Z deve exceder max(X,Y) * ratio (era 0.80 em isPunchZ)
  } = {}) {
    return absVz > absMin * Z_CONFIRM_FACTOR          // threshold Z elevado
        && absVz > Math.max(absVx, absVy) * xyRatio;  // dominância sobre XY confirmada
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // Zero-referencial do intervalo analisado.
  // Declarado aqui (junto ao config) para garantir que todos os blocos que
  // calculam relativeTime — INTENSITY SERIES e oscillationData — usem o mesmo valor.
  // ── Rodada 27 — AQUECIMENTO POR TEMPO (opt-in, Movement Lab) ─────────────
  // config.analysisWarmupUntil = início do trecho (s). Os quadros ANTERIORES a
  // ele (fpsCalculate amostra até 3 s antes) passam pelo mesmo cálculo
  // cinemático do laço temporal — Kalman, referenciais, camada espacial,
  // payload postural — e alimentam o detector de fundamentos, mas não geram
  // histórico, contagens, esforço, postura nem séries. O detector só relata o
  // trecho (getReport filtra por startSec), então nada do aquecimento entra no
  // relatório. Sem o campo, PLAN_WARM_END = 0 e tudo segue como antes.
  const _warmUntil = Number.isFinite(config.analysisWarmupUntil) ? config.analysisWarmupUntil : null;
  const PLAN_WARM_END = _warmUntil === null
    ? 0
    : Math.max(0, processedFrames.findIndex(f => f.time >= _warmUntil - 1e-6));
  const analysisStartTime  = PLAN_WARM_END > 0
    ? processedFrames[PLAN_WARM_END].time              // zero = início do trecho, não do aquecimento
    : (processedFrames.length > 0 ? processedFrames[0].time : 0);
  // Offset absoluto: tempo do vídeo original em que o intervalo começa.
  // Passado via config.analysisOffsetTime por fpsCalculate.js.
  // Quando 0 (vídeo completo), relativeTime === tempo absoluto do vídeo.
  const analysisOffsetTime = config.analysisOffsetTime ?? 0;

  // ─── WARM-UP DE ANÁLISE ────────────────────────────────────────────────────
  // Frames iniciais usados APENAS para convergência do Kalman e população de
  // velocityHistory — não geram classificação, contagens nem entradas em
  // séries temporais. Resolve viés sistemático de borda em recortes:
  //   • Kalman parte de [0,0,0] → primeiros ~5 frames têm v subestimada
  //   • velocityHistory vazio → detectores de forma (ZCR, axisRatio) ficam
  //     impotentes por ~400ms (12 frames a 30fps)
  // 15 frames cobre gestureWindows.arc (12) + margem de convergência.
  // Configurável via config.analysisWarmupFrames (default = 15).
  // Quando processedFrames < WARMUP_FRAMES + 10, desabilita warm-up (dataset curto).
  // Rodada 27: com aquecimento por tempo, o laço temporal começa no 1º quadro
  // do trecho (PLAN_WARM_END) — os 15 quadros do warm-up legado não se aplicam.
  const WARMUP_FRAMES = PLAN_WARM_END > 0 ? PLAN_WARM_END - 1 : Math.min(
    config.analysisWarmupFrames ?? 15,
    Math.max(0, processedFrames.length - 10)
  );

  // ─── DETECTOR DE FUNDAMENTOS (pipeline paralelo, autônomo) ──────────────
  // Consome os mesmos samples cinemáticos que este loop já computa. Não lê
  // nem escreve nenhum acumulador de esforço; NÃO recebe effortLvl (o
  // detector desconhece o vocabulário Explosivo/Rápido/Pesado/etc. e
  // classifica presença por densidade temporal — PRESENCE_BANDS próprias).
  //
  // Exposto no return final como:
  //   global.fundamentalsReport   — relatório sobre o trecho processado
  //                                  (equivalente a getReport() sem range)
  //   global.fundamentalsDetector — a instância viva, para o consumidor
  //                                  emitir getReport({startSec, endSec})
  //                                  sob demanda em sub-recortes.
  // enableRangeReplay: true — garante que getReport({startSec, endSec})
  // REPROCESSA o intervalo em uma instância descartável, com cooldowns e
  // percentis P10/P90 calibrados sobre o próprio sub-range. Sem esta flag,
  // o filtro passivo (fundamentalsDetector.js L3492-3496) apenas filtra a
  // timeline global; a contagem de events herda cooldowns pré-range e pode
  // subcontabilizar disparos próximos à borda inicial do trecho selecionado.
  // Custo (documentado em fundamentalsDetector.js L666-668): +1,25 MB por
  // 3 min de vídeo (snapshots crus na timeline) e 30–200 ms de latência
  // por consulta a sub-ranges ≤ 15 s em mobile A14/SD 778G. Aceito pois a
  // semântica "recorrência real do trecho" é o contrato firme do gráfico.
  const fundamentalsDetector = new FundamentalsDetector({
    fps,
    enableRangeReplay: true
  });

  // INSERIR APÓS:
  // ─── LIMIARES DE SUBTIPO DE PAUSA ──────────────────────────────────────────
  const PAUSE_MICRO_LIMIT = config.pauseMicroLimit  || 0.35;  // ← mantém o pauseDramaticLimit atual
  const PAUSE_MID_LIMIT   = config.pauseMidLimit    || 2.0;   // ← início da "pausa" (antigo pauseTimeLimit)
  const PAUSE_LONG_LIMIT  = config.pauseLongLimit   || 5.0;   // ← início da "pausa longa"

  // ─── GUARD DE CO-OCORRÊNCIA DE CORE ──────────────────────────────────────
  // Impede que hips incremente effortCounts['Pausas'] quando torso já está
  // simultaneamente em pausa (= inatividade global, não freeze intencional de quadril).
  // torso não precisa do guard — freeze de tronco é sempre expressivo na dança.

  function isCoreCooccurrence(seg, segmentData) {
    if (seg !== 'hips') return false;  // aplica apenas ao quadril
    const torsoInactive = segmentData['torso']?._pauseFiredMicro === true;
    return torsoInactive;  // se torso já pausou neste evento → co-ocorrência
  }

  const segmentData  = {};
  const kalmans      = {};
  const lastJerk     = {};
  const lastSpeed    = {};
  const lastAccel    = {};
  const inactiveTime = {};
  const lastPos      = {};
  const isPausing    = {};
  const hasFiredPauseDramatic  = {};
  const _shoulderRefBuffer = [];   // buffer curto para suavização de shoulderRef (head)
  // Contador de frames consecutivos sem ombros visíveis. Alimenta a guarda de
  // oclusão da média móvel — evita referencial congelado no relativizador de head.
  let _shoulderRefMissStreak = 0;
  // Estado persistente do referencial dos pés entre frames.
  // Usado para computar velocidade dos pés (footVel) por diferença finita,
  // que é subtraída dos vetores de torso/hips para expor movimento próprio.
  // Iniciado como null — o primeiro frame com pés visíveis apenas alimenta o estado
  // sem calcular velocidade (padrão idêntico ao lastPos para segmentos).
  let lastFootRef = null;
  let lastFootRefTime = null;

  // Camada complementar — uma instância global por dançarino
  // Camada espacial complementar — proxies de profundidade e torção derivados
  // de proporções corporais. Uma instância por chamada de calculateExplosionPicos.
  // Janela de baseline = 2s a fps atual (mínimo 30 frames por segurança).
  const spatialProxy = new SpatialProxyLayer({ windowFrames: Math.max(30, secToFrames(2.0)) });
  let lastProxies = null;   // último snapshot para consumidores downstream
  const proxyHistory  = [];     // histórico curto para detectSagittalWavePropagation

  Object.keys(SEGMENTS).forEach(seg => {
    segmentData[seg] = {
      peaks: [],
      counts: {
        'Muito Rápido': 0,
        'Rápido':       0,
        'Moderado':     0,
        'Suave':        0,
        'Lento':        0,
        'Muito Lento':  0,
        'Em Pausa':     0
      },
      effortCounts: {
        'Explosivo':                     0,
        'Rápido':                        0,
        'Pesado':                        0,
        //'Pausas':                      0,
        'Fluidos':                       0,
        'Leves':                         0,    // ← suave sem peso (nova condition)
        'Minimalista':                   0     // ← micro-amplitude (condition original)
      },
      // Contribuição PONDERADA por segmento em cada nível. Mesma taxonomia de
      // effortCounts, mas os valores refletem count * pesoBase * moduladores
      // (Explosivo core weight, regime cinemático, deslocamento global) —
      // ou seja, é a fatia de totalEffort[level] atribuível especificamente
      // a este segmento. Consumido por renderExplosionChart para expor a
      // mesma dimensão semântica do renderEffortDoughnut, preservando
      // granularidade segmentar.
      effortWeighted: {
        'Explosivo':                     0,
        'Rápido':                        0,
        'Pesado':                        0,
        'Fluidos':                       0,
        'Leves':                         0,
        'Minimalista':                   0
      },
      // Acumuladores para categorias de forma/espaço (renderOverlapChart v2)
      motionShapeCounts: {
        sinuoso:    0,   // frames com ZCR ≥ 1 em qualquer segmento fluido
        estacado:   0,   // frames com jerk alto + duração de impulso ≤ 3 frames
        circular:   0,   // frames de trajetória curvilínea (todos os esforços) — alimenta motionShapeSummary
        linear:     0,   // frames em que detectLinear() retorna true (atualmente descartado)
      },
      // ── MULTI-LABEL: campos paralelos — effortCounts permanece inteiro e inalterado ──
      // effortFracCounts: contribuição fracionada ponderada por label (usado em effortSummary multi)
      // effortFrameCount: contagem inteira de frames em que o label esteve ativo (taxa de presença)
      // effortCoMatrix:   pares de labels ativos simultaneamente no mesmo frame
      effortFracCounts: {
        'Explosivo':                     0,
        'Rápido':                        0,
        'Pesado':                        0,
        'Fluidos':                       0,
        'Leves':                         0,
        'Minimalista':                   0
      },
      effortFrameCount: {
        'Explosivo':                     0,
        'Rápido':                        0,
        'Pesado':                        0,
        'Fluidos':                       0,
        'Leves':                         0,
        'Minimalista':                   0
      },
      // DEPOIS — adicionar três campos novos após effortCoMatrix:
      effortCoMatrix: {},

      // ── SOBREPOSIÇÃO SEMÂNTICA — campos isolados, nunca lidos pelos acumuladores existentes ──
      // overlapRaw:     contagem bruta de frames com sobreposição por par (absoluta, depende de fps)
      // overlapSustain: frames consecutivos satisfazendo o par (usado para filtro de sustentação)
      // overlapWindow:  buffer de agregação temporal (janela de 0.5s) para evitar saturação
      overlapRaw:     {},  // { 'Fluidos|Leves': 42, 'Rápido/Explosivo|Rápido': 7, ... }
      overlapSustain: {},  // { 'Fluidos|Leves': 3, ... } — frames consecutivos ativos
      overlapWindow:  {},  // { 'Fluidos|Leves': { frames: 0, windowStart: 0 } }
      // ── CAMADA DE INTENÇÃO MOTORA — acumulador por segmento ──────────────────
      // Registra os 5 sinais ortogonais frame a frame, separados da classificação.
      // Normalizado para médias [0,1] na fase de agregação final.
      // Exportado em segments[seg].motorIntentProfile — não interfere em effortCounts.
      motorIntentProfile: {
        frames:      0,
        dinamica:    0,   // taxa de variação (explosivo vs sustentado)
        energia:     0,   // amplitude de velocidade
        fluidez:     0,   // continuidade de fluxo
        resistencia: 0,   // esforço contra massa/gravidade
        impacto:     0    // peso dos eventos percussivos
      },

      impactCounts: {
        punch:     0,
        punchLeft:  0,
        punchRight: 0,
        punchDouble: 0,
        // ─── COTOVELADA ──────────────────────────────────────────────────────────
        elbow:      0,   // total de cotoveladas (arms_left + arms_right)
        elbowLeft:  0,   // cotovelada identificada em arms_left
        elbowRight: 0,   // cotovelada identificada em arms_right
        elbowDouble: 0,  // cotovelada dupla (ambos os cotovelos no mesmo frame; creditada a arms)
        // ─────────────────────────────────────────────────────────────────────────
        kick:      0,   // total global (legs + legs_left + legs_right)
        kickLeft:  0,   // chute identificado em legs_left
        kickRight: 0,   // chute identificado em legs_right
        kickDouble: 0,
        knee:      0,   // joelhada total
        kneeLeft:  0,   // joelhada em legs_left
        kneeRight: 0,   // joelhada em legs_right
        kneeDouble: 0,
        whip:      0,   // total global (arms/legs + laterais)
        whipLeft:  0,   // chicote identificado em arms_left ou legs_left
        whipRight: 0,   // chicote identificado em arms_right ou legs_right
        whipDouble: 0,   // chicote bilateral coordenado (creditado ao centróide global arms/legs)
        slash:      0,   // total global (arms/legs + laterais)
        slashLeft:  0,   // corte identificado em arms_left ou legs_left
        slashRight: 0,   // corte identificado em arms_right ou legs_right
        slashDouble: 0,   // corte bilateral coordenado (creditado ao centróide global arms/legs)
        pull:      0,   // total global (arms/legs + laterais)
        pullLeft:  0,   // puxão identificado em arms_left ou legs_left
        pullRight: 0,   // puxão identificado em arms_right ou legs_right
        pullDouble: 0,
        thrust:      0,   // ← furar — total global (arms/legs + laterais)
        thrustLeft:  0,   // furada identificada em arms_left ou legs_left
        thrustRight: 0,   // furada identificada em arms_right ou legs_right
        thrustDouble: 0,   // furada bilateral coordenada (creditada ao centróide global arms/legs)
        hit:    0,   // ← contração muscular / hit
        arc: 0,
        arcLeft:  0,   // arco em arms_left ou legs_left (dentro do cooldown)
        arcRight: 0,   // arco em arms_right ou legs_right (dentro do cooldown)
        arcDouble: 0,
        circular:      0,   // ocorrências de trajetória circular em Explosivo (evento com cooldown)
        circularLeft:  0,   // circular identificado em arms_left ou legs_left
        circularRight: 0,   // circular identificado em arms_right ou legs_right
        circularDouble: 0,   // círculo bilateral coordenado (molinete duplo; creditado ao global arms/legs)
        isolation: 0,  // ← isolamento percussivo de torso/ombro (popping, boogaloo)
        pauseMicro: 0,   // ← NOVO: espelha pauseEvents.micro
        pauseMid:   0,   // ← NOVO: espelha pauseEvents.mid
        pauseLong:  0    // ← NOVO: espelha pauseEvents.long
      },
      // ─── SUBTIPOS DE PAUSA ──────────────────────────────────────────────
      pauseEvents: {
        micro: 0,   // < 2 s
        mid:   0,   // 2 s – 5 s
        long:  0    // > 5 s
      },
      densityCounts:{
        heavyPull:       0,  // frames com puxada resistida (accel negativa sustentada)
        heavyPush:       0,  // frames com empurrão resistido (accel positiva sustentada)
        heavyIsometric:  0,  // frames classificados como altaResistencia por classifyHeavySubtype
        heavyDynamic:    0   // frames classificados como pesadoDenso por classifyHeavySubtype
      },
      fluidCounts: {
        sinuoso:  0,   // wave/ondulação: ZCR ≥ 2 dentro de Fluidos
        circular: 0,   // arco suave: ZCR = 1 dentro de Fluidos (ronde de jambe, círculo de braço)
        arco:     0   // alias semântico de circular fluido para exportação distinta
      },
      heavyShapeCounts: {
        sinuoso:  0,   // onda pesada: ZCR ≥ 2 dentro de Pesado (body wave contra gravidade)
        arco:     0,   // arco pesado: ZCR = 1 dentro de Pesado (balanço curvo com peso)
        circular: 0,   // circular pesado: trajetória circular com resistência isométrica ou dinâmica
        isolation:0,  // isolamento pesado: ombro ativo ≥ 3× contralateral (shoulder_left/right)
        // ── NOVO: torção axial entre cinturas escapular e pélvica em Pesado ──
        // twistCounter:  counter-rotation (hips e torso giram em sentidos opostos)
        // twistIsolated: rotação axial de um cíngulo enquanto o outro permanece estático
        twistCounter:  0,
        twistIsolated: 0,
        // ── NOVO: ONDAS PROPAGANTES EM PESADO ───────────────────────────────
        // Evento discreto (não duração), gated em Pesado, contado UMA vez por
        // cadeia-evento via cooldown por cadeia (lastHeavyWaveTime). Mutuamente
        // exclusivo com sinuoso/arco/circular.
        bodyWave:    0,   // propagação na cadeia axial spine (head→torso→hips)
        segmentWave: 0,   // propagação em cadeia de membro (armLeft/Right, legLeft/Right)
      },
      lightShapeCounts: {
        sinuoso:  0,   // gesto leve ondulante: ZCR ≥ 2 em Leves (port de bras sinuoso, micro-wave)
        arco:     0,   // gesto leve em arco: ZCR = 1 em Leves (port de bras curvo, dégagé suave)
        circular: 0    // trajetória circular leve: gesto curvo sem peso (ronde de bras, figura-8)
      },
      rapidShapeCounts: {
        // Sinuoso (ZCR ≥ 2) excluído: na faixa de Rápido, dois cruzamentos de zero
        // em 500ms equivalem a vibração percussiva — pertence a Explosivo, não a Rápido.
        arco:     0,   // sweep curvo rápido: ZCR = 1 em Rápido (meia-lua, giro, varrida contínua)
        circular: 0,    // trajetória circular rápida: allegro curvo, spinning sustentado
        // Sub-tipagem de forma sem gate de jerk explosivo — cobre gestos rápidos
        // com geometria idêntica aos de Explosivo mas em envelope de intensidade menor.
        linear:   0,   // slash rápido: trajetória linear sustentada sem pico jerk explosivo
        whip:     0,   // whip rápido: cascata proximal-distal em port de bras/leg swing
        thrust:   0,    // thrust rápido: extensão colinear com razão distal/proximal ≥ 1.3
        // ── NOVOS SUBTIPOS ─────────────────────────────────────────────
        pull:              0,   // retração rápida (jerk moderadamente negativo)
        chainWave:         0,   // cascata sub-whip (razão distal/proximal 1.0–1.8)
        zigzag:            0,   // mudanças angulares sem ZCR
        chestPopRapid:     0,   // isolamento torácico em envelope Rápido
        hipIsolationRapid: 0,   // isolamento de quadril em envelope Rápido
        // ── NOVOS SUBTIPOS SUSTENTADOS (frame-a-frame, sem cooldown) ──
        swingAlternating:  0,   // oscilação direcional (ZCR ≥ 1) em vx ou vy
        translationRapid:  0,   // locomoção coordenada torso+segmento (corrida, chassé)
        sustainedFlow:     0,   // fluxo Rápido sustentado sem evento discreto
        _detectSwingAltTrue:      0,  // instrumentação
        _detectTranslationTrue:   0,
        _detectSustainedTrue:     0,
        // ── DIAGNÓSTICO — remover após validação empírica ──────────────────────────
        // Expõe frequência de entrada no bloco e taxa de disparo por detector,
        // permitindo distinguir "detector não dispara" de "gesto ausente no vídeo".
        // Se após validar as contagens em vídeos representativos os detectores
        // dispararem consistentemente, estes campos podem ser removidos.
        _framesEnteredRapid:  0,  // frames em que o bloco foi executado (effortLvl=Rápido em membro)
        _framesEligibleBuffer: 0, // frames em que o buffer atendeu length mínimo
        _detectWhipTrue:      0,  // frames em que detectWhip retornou true (antes do cooldown)
        _detectLinearTrue:    0,  // frames em que detectLinear retornou true (antes do cooldown)
        _detectThrustTrue:    0,   // frames em que detectThrust retornou true (antes do cooldown)
        // NOVOS — frames em que o detector aprovou mas o cooldown rejeitou.
        // Permite distinguir "gesto ambíguo" (não_subtipado real) de
        // "gesto detectado durante cooldown" (não_subtipado aparente).
        _whipCooldownDropped:   0,
        _linearCooldownDropped: 0,
        _thrustCooldownDropped: 0,
        // ── DIAGNÓSTICOS DOS NOVOS ─────────────────────────────────────
        _detectChainWaveTrue: 0,
        _detectPullTrue:      0,
        _detectZigzagTrue:    0,
        _detectCoreIsoTrue:   0,   // torso ou hips: seg-específico no acumulador
        _chainWaveCooldownDropped: 0,
        _pullCooldownDropped:      0,
        _zigzagCooldownDropped:    0,
        _coreIsoCooldownDropped:   0,
      },
      segmentDensity:  0,
      sumSpeed:        0,
      speedCount:      0,
      avgSpeed:        0,
      frames:          0,
      choreoIntensity: 'Baixa',
      totalPauseTime:  0,
      verySlowTime:    0,
      verySlowAccum:   0,
      inhabitedPauseTime:   0,   // ← tempo em pausa ativa (sustentada, precedida de movimento)
      inhabitedPauseCount:  0,   // ← número de pausas habitadas detectadas
      _prePauseSpeed:       0,   // ← velocidade imediatamente antes de entrar em pausa

      _pauseSubtype: null,        // subtipo corrente da pausa em andamento
      _pauseFiredMicro: false,    // disparou micro nesta pausa?
      _pauseFiredMid:   false,    // disparou mid nesta pausa?
      effortPauseWeighted: 0,    // ← acumula peso fracionado por subtipo (usado na acumulação global)
      velocityHistory: []
    };

    kalmans[seg]      = new Kalman6DVariableDT({ 
      measNoise: config.measNoise || 0.008, 
      procNoise: config.procNoise || 0.002, 
      stationaryThreshold: config.stationaryThreshold || 0.0005,  /* ← NOVO*/ 
      zNoiseFactor:        config.zNoiseFactor        || Kalman6DVariableDT.Z_NOISE_FACTOR     // ← linha nova
    });

    lastSpeed[seg]    = 0;
    lastAccel[seg]    = 0;
    lastJerk[seg]     = 0;
    inactiveTime[seg] = 0;
    lastPos[seg]      = null;
    isPausing[seg]    = false;
    hasFiredPauseDramatic[seg] = false;
    // Acumuladores de peso modulado por regime cinemático (torso/hips/head).
    // Populados apenas para os pares (nível × segmento) elegíveis ao modulador:
    //   Rápido/Pesado/Fluidos × {torso, hips, head}  → todos os slots ativos
    //   Explosivo × head                             → apenas head
    //   Explosivo × {torso, hips}                    → NÃO acumula aqui
    //   (segue via _explosiveCoreDefaultAccum / explosiveCoreWeightAccum)
    // Slots inicializados por segmento respeitam essa matriz — evita reservar
    // memória e reconciliação em posições que jamais serão populadas.
    const _isCoreSeg = (seg === 'torso' || seg === 'hips');
    const _regimeSlots = _isCoreSeg
      ? { Rápido: 0, Pesado: 0, Fluidos: 0 }   // sem Explosivo — via canal explosiveCoreWeightAccum
      : { Explosivo: 0, Rápido: 0, Pesado: 0, Fluidos: 0 };
    segmentData[seg]._regimeDefaultAccum   = { ..._regimeSlots };
    segmentData[seg]._regimeEffectiveAccum = { ..._regimeSlots };
    // Acumuladores de peso modulado por acoplamento de membro à onda do core.
    // Só serão populados se seg ∈ LIMB_COUPLING_SEGS; caso contrário permanecem zerados
    // e a reconciliação final resulta em delta zero (sem efeito).
    segmentData[seg]._couplingDefaultAccum   = { Fluidos: 0, Leves: 0, Pesado: 0 };
    segmentData[seg]._couplingEffectiveAccum = { Fluidos: 0, Leves: 0, Pesado: 0 };

    // Acumuladores de continuidade para Rápido
    // _rapidConsecFrames: frames consecutivos com speed acima do piso de fluxo rápido.
    // Zerado quando speed cai abaixo do piso — garante que a sustentação é atual.
    // Separado do velocityHistory para não depender do tamanho do detectBuffer.
    segmentData[seg]._rapidConsecFrames = 0;
    // Acumulador de peso diferencial para Pesado isométrico vs dinâmico.
    // Em Pesado, frames isométricos (altaResistencia) têm peso de core maior
    // do que frames dinâmicos (pesadoDenso). O acumulador diferencia os dois
    // para aplicar ponderação na fase de acumulação global pós-loop.
    segmentData[seg]._heavyIsometricCount = 0;
    segmentData[seg]._heavyDynamicCount   = 0;
    // Acumuladores de consistência direcional para Leves.
    // Inicializados explicitamente para evitar NaN nos primeiros frames de cada segmento.
    // O reset por retomada de movimento (ramo "retomada") sobrescreve esses valores
    // em runtime — a inicialização aqui garante apenas o estado limpo no frame 0.
    segmentData[seg]._lightDirSignX   = 0;
    segmentData[seg]._lightDirSignY   = 0;
    segmentData[seg]._lightDirConsecX = 0;
    segmentData[seg]._lightDirConsecY = 0;
    segmentData[seg]._lightDirConsec  = 0;
    // Limiar de sustentação mínima para sobreposição semântica.
    // Calculado uma única vez por segmento com base no fps real.
    // sustainMin = 1: registra o par desde o primeiro frame onde dois labels coexistem.
    // A janela de 0.25s e o flush final ainda suavizam o dado bruto.
    segmentData[seg]._overlapSustainMin = 1;
  });

  // ── HELPER: elegibilidade de head para Explosivo/HIT ─────────────────────
  // Predicado único usado em duas verificações que sem ele divergiriam:
  //   (a) EFFORT_LEVELS Explosivo → headEligibleCond
  //   (b) Detector HIT no loop de subtipagem → headEligible
  // Regra:
  //   (i)  relSpeed > 0.02 nos últimos 3 frames
  //   (ii) cosAngle(head, torso) < 0.90 (ou torso quase parado → head isolada)
  // Manter a lógica em um único ponto evita drift entre os dois usos.
  const isHeadKineticallyExpressive = (vHistArr, refTime) => {
    // Janela temporal sub-frame precisa: EXATAMENTE 100ms em qualquer fps float
    // (29.97, 23.976, 59.94, etc.), sem erro de quantização de secToFrames.
    const recent = sliceByWindow(vHistArr, gestureWindows.headSustain, refTime);
    // Piso de amostras: ao menos 2 frames — evita decisão em janela com 1 amostra
    // (comum nos primeiros frames do vídeo ou após oclusão prolongada).
    if (recent.length < 2) return false;
    const relOk = recent.every(f => (f.relSpeed ?? f.speed) > 0.02);
    if (!relOk) return false;

    // Vetor/speed de torso do frame ATUAL (pré-cálculo currentFrameTorsoVec).
    // Fallback ao histórico quando indisponível — mesma semântica anterior.
    const torsoHistE = segmentData['torso'].velocityHistory;
    const torsoSpdE  = currentFrameTorsoSpeed > 0
      ? currentFrameTorsoSpeed
      : (torsoHistE.length > 0 ? torsoHistE[torsoHistE.length - 1].speed : 0);
    if (torsoSpdE < 0.008) return true;

    const headVecE  = lastVecFromHistory(segmentData['head'].velocityHistory);
    const torsoVecE = currentFrameTorsoVec
      ?? lastVecFromHistory(torsoHistE);
    return cosAngleBetween(headVecE, torsoVecE) < 0.90;
  };
  
// Fonte única de verdade — usada tanto em conditions() (l. ~1555) quanto no bloco
  // de subtipagem (l. ~4452). Duplicação anterior das listas causava drift silencioso
  // entre os dois pontos, quebrando o espelhamento e disparando [L4-SEM-SUBTIPO].
  //
  // Head foi removido explicitamente: gestos cervicais têm amplitude/energia baixas
  // demais para caracterizar impacto percussivo, e passavam o piso apenas por arrasto
  // não-relativizado (vide bug shoulderRef).
  const HIT_ELIGIBLE_SEGS_SHARED = Object.freeze(
    ['torso', 'arms', 'arms_left', 'arms_right']
  );

  // =============================
  // EFFORT LEVELS
  // =============================
  const EFFORT_LEVELS = [

    // ── EXPLOSIVO: socar / chutar / chicotear / cortar / puxar ───
    { name: 'Explosivo',
        conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz) => {
        
        // isArmSeg agrupa arms global + laterais — mesmo padrão de isLegSeg.
        //const isArmSeg = seg === 'arms' || seg === 'arms_left' || seg === 'arms_right';

        // Guard de piso: Explosivo exige jerk mínimo absoluto ou speed mínima muito alta.
        // Impede que isPull e isHit classifiquem frames de baixa energia cinética que
        // escapam dos guards dos outros níveis (que só bloqueiam jerk ACIMA de 1.0).
        // isPull usa jerkNorm negativo (< -1.2) — coberto pela magnitude abaixo.
        // isHit usa detectHit internamente com HIT_JERK_MIN — mas conditions não tinha piso.
        const hasMinimumExplosiveEnergy =
          Math.abs(jerkNorm) >= 0.8 * fpsFactor   // jerk mínimo para qualquer subtipo
          || speed > 0.35;                          // ou speed alta sem jerk (drop, queda)
        if (!hasMinimumExplosiveEnergy) return false;

        // isArmSeg agrupa arms global + laterais — mesmo padrão de isLegSeg.
        const isArmSeg = seg === 'arms' || seg === 'arms_left' || seg === 'arms_right';

        const isPunchH = isArmSeg
                     && xySpeed > 0.42
                     && absVx > absVy * 0.4
                     && Math.abs(accel) > 0.4
                     && jerkNorm > 1.8 * fpsFactor;

        // Uppercut: componente vertical dominante
        const isPunchUp = isArmSeg
                      && absVy > absVx * 0.9
                      && absVy > 0.30
                      && Math.abs(accel) > 0.35
                      && jerkNorm > 1.8 * fpsFactor;

        // PATCH (mesma lógica aplicada nos dois blocos):
        const isPunchZ = isArmSeg
              && isZDominant(absVz, absVx, absVy, { absMin: 0.25, xyRatio: 0.80 })
              && jerkNorm > 1.8 * fpsFactor
              // Guard adicional: soco real gera jerk XY de setup/retorno.
              // Ruído Z puro não gera jerk XY — filtra ~80% dos falsos positivos.
              && Math.hypot(absVx, absVy) > 0.08;

        const isPunch = isPunchH || isPunchUp || isPunchZ;

        // Cotovelada: cotovelo projetado com componente Z ou lateral dominante,
        // amplitude de xySpeed moderada (gesto mais curto que soco direto),
        // e jerk alto (movimento abrupto de alavanca do antebraço).
        // Detectada APENAS em arms_left/arms_right — não em arms global,
        // para não duplicar com isPunch do segmento agregado.
        const isElbow = (seg === 'arms_left' || seg === 'arms_right')
                     && !isPunch
                     && (
                        // Ramo Z: cotovelada frontal — Z elevado com threshold corrigido
                        isZDominant(absVz, absVx, absVy, { absMin: 0.20, xyRatio: 0.60 })
                        // Ramo XY: cotovelada lateral — inalterado, não usa Z
                        || absVx > absVy * 1.8
                      )
                     && xySpeed > 0.25 && xySpeed <= 0.55        // amplitude curta — não é soco longo
                     && Math.abs(accel) > 0.30
                     && jerkNorm > 1.5 * fpsFactor;

        const isLiftPhase  = absVy > absVx * 1.2;          // frontal alto
        const isLowPhase   = absVy < 0.15 && xySpeed > 0.32; // rasteira / chute baixo
        // chute traseiro: componente Z dominante na perna com quadril relativamente estável
        //SUBSTITUIR POR:
        const isBackKick = isZDominant(absVz, absVx, absVy, { absMin: 0.28, xyRatio: 0.85 })
                && legHipRatio > 2.2  // limiar de independência de perna elevado (era 1.8)
                // Guard: chute traseiro exige que o quadril esteja relativamente estável.
                // Se o corpo inteiro se move em Z (deslocamento cênico), legHipRatio
                // pode ser alto mas não é chute — verifica que hips não está em Z também.
                && (() => {
                    const hh = segmentData['hips'].velocityHistory;
                    if (hh.length < 2) return true;
                    const lastHip = hh[hh.length - 1];
                    const hipVzAtt = Math.abs(attenuatedVz(lastHip.vz ?? 0));
                    // Se hips também tem Z alto, é translação global — não é chute traseiro
                    return hipVzAtt < absVz * 0.50;
                  })();

        // isLegSeg agrupa legs global + laterais para evitar repetição nos critérios.
        // legs_left e legs_right usam os mesmos limiares cinemáticos de legs,
        // pois são o mesmo gesto físico — a distinção lateral é feita pela identidade do seg.
        const isLegSeg = seg === 'legs' || seg === 'legs_left' || seg === 'legs_right';

        const isKick  = isLegSeg
                    && speed > 0.4
                    && jerkNorm > 1.6 * fpsFactor
                    && legHipRatio > 2.5
                    && (isLiftPhase || xySpeed > 0.3)
                  || ( isLegSeg                              // variante baixa/traseira
                    && speed > 0.35
                    && jerkNorm > 1.4 * fpsFactor
                    && legHipRatio > 1.8
                    && (isLowPhase || isBackKick) );

        const proxHist = seg === 'arms'
                       ? (segmentData['torso']?.detectBuffer || segmentData['torso']?.velocityHistory)
                       : (segmentData['hips']?.detectBuffer  || segmentData['hips']?.velocityHistory);

        const isWhip  = !isPunch && !isKick && !isElbow
                     && (seg === 'arms' || isLegSeg)
                     && jerkNorm > 1.5 * fpsFactor
                     && detectWhip(proxHist, vHist, vHist?.length - 1);

        const isLinearFrame = detectLinear(vHist);
        if (isLinearFrame) segmentData[seg].motionShapeCounts.linear++;
        const isSlash = !isPunch && !isKick && !isWhip
                     //&& (isArmSeg || isLegSeg || seg === 'head')
                     && (isArmSeg || isLegSeg)
                     && jerkNorm > 1.4 * fpsFactor
                     && isLinearFrame;
                      

        // SUBSTITUIR POR:
        const isPull  = !isPunch && !isKick && !isWhip && !isSlash
                    // DEPOIS — consistente com bloco de subtipagem:
                    && (isArmSeg || isLegSeg)
                    && prevJerk > 0.8 * fpsFactor
                    && jerkNorm < -1.2 * fpsFactor
                    && speed > 0.25;

        //const proxHistThrust = seg === 'arms'
        const proxHistThrust = isArmSeg 
                            ? (segmentData['torso']?.detectBuffer || segmentData['torso']?.velocityHistory)
                            : (segmentData['hips']?.detectBuffer  || segmentData['hips']?.velocityHistory);

        const isThrust = !isPunch && !isKick && !isWhip && !isSlash && !isPull
                      && (seg === 'arms' || isLegSeg)
                      && jerkNorm > 1.5 * fpsFactor
                      && detectThrust(vHist, proxHistThrust);

        // (isArc era declarado apenas no bloco de subtipagem — mover para cá)
        const isArc = !isPunch && !isKick && !isWhip && !isSlash
                  && (seg === 'arms' || isLegSeg)
                  && jerkNorm > 1.5 * fpsFactor
                  //&& detectArc(vHist);
                  //DEPOIS
                  && detectArc(vHist, gestureWindows.arc); // ← passa janela calibrada
                  
        // [CORREÇÃO A+B+C+D] Hit restrito a head/torso/arms, com guards de segmento
        //const HIT_ELIGIBLE_SEGS_COND = ['head', 'torso', 'arms', 'arms_left', 'arms_right'];
        /*const HIT_ELIGIBLE_SEGS_COND = ['torso', 'arms', 'arms_left', 'arms_right'];
        const hitSegEligibleCond = HIT_ELIGIBLE_SEGS_COND.includes(seg);*/

        const hitSegEligibleCond = HIT_ELIGIBLE_SEGS_SHARED.includes(seg);

        // headEligibleCond endurecido: exige que a speed RELATIVA aos ombros esteja
        // acima de 0.02 nos últimos 3 frames E que o gesto atual não seja colinear
        // ao torso — a colinearidade denuncia arrasto por deslocamento global mesmo
        // quando relSpeed é > 0.02 por ruído Kalman.
        // Lógica delegada ao helper isHeadKineticallyExpressive (declarado no início
        // da função, próximo à definição de EFFORT_LEVELS) — mesma regra é usada
        // pelo detector HIT no loop de subtipagem, evitando drift entre os dois pontos.
        /*const headEligibleCond = seg !== 'head'
          ? true
          : isHeadKineticallyExpressive(vHist, curr.time);*/
              
        const torsoEligibleCond = seg !== 'torso'
          ? true
          : (() => {
              const hh = segmentData['hips'].velocityHistory;
              const hSpd = hh.length > 0 ? hh[hh.length - 1].speed : 0;
              return hSpd < 0.01 || (speed / (hSpd + 1e-9)) >= 1.6;
            })();

        const isHit = !isPunch && !isKick && !isWhip && !isSlash && !isPull && !isThrust
                  && hitSegEligibleCond
                  //&& headEligibleCond
                  && torsoEligibleCond
                  && detectHit(vHist, jerkNorm, fpsFactor);

        return isPunch || isElbow || isKick || isWhip || isSlash || isPull || isArc || isThrust || isHit;
      }
    },

    // ── RÁPIDO ────────────────────────────────────────────────────
    { name: 'Rápido',
      conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed) => {
        // ── GUARD SUPERIOR: exclui zona de Explosivo ────────────────────────────
        // jerkNorm > 1.0 → Rápido/Explosivo já capturou este frame (EFFORT_LEVELS.find
        // para no primeiro match — Explosivo vem antes de Rápido na lista).
        // Guard redundante por segurança de ordenação, mantido explícito.
        if (Math.abs(jerkNorm) > 1.0 * fpsFactor) return false;

        // ── NOVO GUARD DE HEAD ──────────────────────────────────────────────────
        // Head em fluxo rápido sustentado durante locomoção (chest lead, câmera em
        // pan rápido, corrida) não é gesto cervical expressivo — é arrasto.
        // isRapidFlow (avaliado abaixo) valida sustentação cinemática mas não
        // discrimina origem. cosMax = 0.92 alinhado a isFluidHead.
        // Degrada com segurança para "não bloqueia" quando torso está quase parado
        // (o gesto de cabeça é claramente isolado) ou quando o histórico está vazio
        // (cosAngleBetween retorna 0 → passa).
        if (seg === 'head') {
          const headHistR  = segmentData['head'].velocityHistory;
          const torsoHistH = segmentData['torso'].velocityHistory;
          const headVecR   = lastVecFromHistory(headHistR);
          const torsoVecR  = lastVecFromHistory(torsoHistH);
          // Precondição: exigir histórico mínimo de torso (2 frames) para
          // avaliação direcional confiável. Sem isso, o guard degrada para
          // "não bloqueia" — favorecendo head assimetricamente durante warm-up
          // e após oclusão de torso. Aqui degrada para "não classifica" (return false),
          // consistente com a semântica de "sinal insuficiente para decidir".
          if (torsoHistH.length < 2) return false;
          const lastTorsoSpd = torsoHistH[torsoHistH.length - 1].speed;
          if (lastTorsoSpd >= 0.008) {
            const cos = cosAngleBetween(headVecR, torsoVecR);
            if (cos >= 0.92) return false;
          }
        }

        // ── GUARD DE CORE: torso e hips ─────────────────────────────────────────
        // (bloco existente inalterado)
        if (seg === 'torso' || seg === 'hips') {
          // Vetores lidos aqui (uma vez) e reaproveitados nos dois blocos.
          // lastVecFromHistory devolve {vx:0, vy:0} quando o histórico está vazio,
          // então o cosAngleBetween cai em 0 (branch de magA/magB nulos) e o
          // guard direcional degrada com segurança para "não bloqueia".
          const torsoHistR   = segmentData['torso'].velocityHistory;
          const hipHistR     = segmentData['hips'].velocityHistory;
          const lastTorsoSpd = torsoHistR.length > 0
            ? torsoHistR[torsoHistR.length - 1].speed
            : 0;
          const torsoVecR = lastVecFromHistory(torsoHistR);
          const hipVecR   = lastVecFromHistory(hipHistR);

          if (seg === 'torso') {
            const isIndependent = currentFrameHipSpeed < 0.01
              || (speed / (currentFrameHipSpeed + 1e-9)) >= 1.5;
            if (!isIndependent) return false;

            // ── NOVO GUARD DIRECIONAL ────────────────────────────────────
            // Ratio-only aprova translação global quando torso acelera ~50%
            // mais que hips na MESMA direção (caminhada dinâmica de tronco
            // levemente inclinado). cosMax = 0.90 alinhado ao teto de
            // isFluidTorso — permite início ligeiramente colinear seguido
            // de divergência (chest pop com preparação para frente).
            if (currentFrameHipSpeed >= 0.008) {
              const cos = cosAngleBetween(torsoVecR, hipVecR);
              if (cos >= 0.90) return false;
            }
          }

          if (seg === 'hips') {
            const isIsolatedSwing = speed > 0.15 && speed <= 0.45
                                && Math.abs(accel) > 0.20
                                && speed > lastTorsoSpd * 0.80;
            if (!isIsolatedSwing) return false;

            // ── NOVO GUARD DIRECIONAL ────────────────────────────────────
            // Ratio+accel só reprovava quando hips era MUITO mais lento que
            // torso; oscilações passivas com magnitude próxima e mesma
            // direção do torso continuavam entrando. cosMax = 0.88 alinhado
            // a isHipIsolated — mantém consistência inter-categoria.
            if (lastTorsoSpd >= 0.008) {
              const cos = cosAngleBetween(hipVecR, torsoVecR);
              if (cos >= 0.88) return false;
            }
          }
        }

        // ── GUARD PRINCIPAL: fluxo contínuo via isRapidFlow ─────────────────────
        // isRapidFlow confirma que:
        //   (a) a velocidade está na faixa de fluxo rápido [0.18, 0.70]
        //   (b) a velocidade foi sustentada nos últimos frames (não é pico pontual)
        //   (c) a desaceleração não é abrupta (critério "menor desaceleração abrupta")
        //   (d) o frame atual não é o rabo de decaimento de um pico Explosivo
        //
        // vHist aqui é o detectBuffer — janela curta calibrada por WHIP_WINDOW * 2
        // (~333ms a 30fps). Cobre exatamente a janela de sustentação de isRapidFlow
        // (sustainWindow = 5 frames = ~167ms), com margem para os frames de contexto.
        //if (!isRapidFlow(speed, accel, jerkNorm, fpsFactor, vHist)) return false;
        if (!isRapidFlow(speed, accel, jerkNorm, fpsFactor, vHist, { 
          sustainWindow: config.gestureWindows?.rapid ?? Math.max(1, Math.round(0.167 * fps))})) return false;

        // ── CRITÉRIO BASE (mantido como âncora cinemática) ──────────────────────
        // jerkNorm > 0.5: fluxo real tem variação de aceleração — não é translação estática.
        // Redundante com isRapidFlow.jerkFloor = 0.05 * fpsFactor, mas explícito
        // para manter legibilidade da hierarquia de critérios.
        // accel > 0.15: mantido como filtro de segurança para segmentos que
        // passaram pelos guards mas têm aceleração muito baixa (locomoção cênica).
        return Math.abs(jerkNorm) > 0.5 * fpsFactor && speed > 0.18 && Math.abs(accel) > 0.15;
      }
    },


    // ── POSE / PAUSA ABRUPTA ──────────────────────────────────────
    /*{ name: 'Pausas',
      conditions: (jerkNorm, speed, accel, prevJerk, seg) => {
        // Guard: se já está em pausa ativa (inactiveTime acumulando), NÃO conta aqui.
        // O mecanismo de inatividade é a fonte canônica de effortCounts['Pausas'].
        // Este ramo detecta APENAS a frenagem abrupta que ainda NÃO entrou em inactividade.
        if (isPausing[seg] || hasFiredPauseDramatic[seg]) return false;
        if (inactiveTime[seg] > 0) return false; // ← NOVO GUARD: já está contabilizando por inatividade
        return jerkNorm < -1.5 * fpsFactor && speed > 0.1 && prevJerk > 0.3 * fpsFactor;
      }
    },*/

    // ── PESADO / DENSO — ALTA RESISTÊNCIA ────────────────────────
    { name: 'Pesado',
      conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed) => {
        // ── GUARD DE EXCLUSÃO: frames que claramente pertencem a isPull de Explosivo ──
        // isPull em Rápido/Explosivo exige prevJerk alto E jerkNorm muito negativo E speed alto.
        // Esses frames passam pelo guard superior de jerk (< 1.0) mas têm perfil de
        // frenagem explosiva — não são Pesado. O guard abaixo os exclui explicitamente.
        if (prevJerk > 0.8 * fpsFactor && jerkNorm < -1.2 * fpsFactor && speed > 0.25) return false;

        // Leitura do histórico de torso para guard de hips.
        // torso já processou neste frame (ordem de iteração: head→torso→hips→arms→legs).
        const torsoHistH   = segmentData['torso'].velocityHistory;
        const lastTorsoSpd = torsoHistH.length > 0
          ? torsoHistH[torsoHistH.length - 1].speed
          : 0;

        // ── DELEGATE: isHeavyMotion encapsula todos os critérios ──────────────────
        // Inclui: guard de core (torso e hips), subtipagem isométrico/dinâmico,
        // verificação temporal de sustentação, puxada resistida em membros laterais.
        // vHist = detectBuffer do segmento — janela curta para critério temporal.
        /*return isHeavyMotion(
          speed,
          accel,
          jerkNorm,
          fpsFactor,
          vHist,
          seg,
          currentFrameHipSpeed,
          lastTorsoSpd
        );*/

        // DEPOIS:
        const hipsVec  = lastVecFromHistory(segmentData['hips']?.velocityHistory);
        const torsoVec = lastVecFromHistory(segmentData['torso']?.velocityHistory);
        // ── NOVO ─ vetor de head para guard direcional em isHeavyMotion.
        // Fecha a última lacuna (Pesado) na cobertura anti-deslocamento global de head.
        // Retrocompatível: motionGuards.isHeavyMotion recebe headVec com default null.
        const headVec  = lastVecFromHistory(segmentData['head']?.velocityHistory);

        return isHeavyMotion(
          speed, accel, jerkNorm, fpsFactor,
          vHist, seg,
          currentFrameHipSpeed,
          lastTorsoSpd,
          gestureWindows.pull,
          hipsVec,
          torsoVec,
          headVec            // ← NOVO — permite guard direcional em head dentro do isHeavyMotion
        );
        // No ponto de chamada de isHeavyMotion no calculator, passar o valor:
        /*isHeavyMotion(speed, accel, jerkNorm, fpsFactor, detectBuffer, seg,
                      currentFrameHipSpeed, lastTorsoSpeed,
                      config.gestureWindows?.pull ?? Math.max(1, Math.round(0.167 * fps)))*/
      }
    },

    // ── FLUIDOS ───────────────────────────────────────────────────
    { name: 'Fluidos',
      conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed) => {
        // Fluidos usa jerkNorm pré-damping (passado via jerkForEval no EFFORT_LEVELS.find).
        // CORE_DAMPING pode suprimir jerks entre 0.04 e 0.062 em torso/hips,
        // criando falsos negativos de jerk que bloqueiam ondulações de tronco lentas.

        // ── GUARD SUPERIOR ────────────────────────────────────────────────────
        if (Math.abs(jerkNorm) >= 1.0 * fpsFactor) return false;

        // Referências compartilhadas para guards de segmento
        const torsoVelHist = segmentData['torso'].velocityHistory;
        const torsoVec     = lastVecFromHistory(torsoVelHist);
        const torsoSpd     = torsoVelHist.length > 0
          ? torsoVelHist[torsoVelHist.length - 1].speed
          : 0;

        // ── GUARD HIPS ────────────────────────────────────────────────────────
        // isFluidHip verifica: range de speed [0.10, 0.38], accel < 0.10,
        // sem queda brusca no frame anterior, ZCR ≥ 1 (com fallback de oclusão).
        // isHipIsolated verifica divergência direcional do quadril em relação ao torso.
        if (seg === 'hips') {
          const hipVelHist = segmentData['hips'].velocityHistory;
          const lastHipSpd = hipVelHist.length > 0
            ? hipVelHist[hipVelHist.length - 1].speed
            : 0;
          //if (!isFluidHip(speed, accel, lastHipSpd, hipVelHist, fps)) return false;
          //DEPOIS
          if (!isFluidHip(speed, accel, lastHipSpd, hipVelHist, fps, {
            windowSec: gestureWindows.fluidZCR,
            occlusionWindowSec: gestureWindows.fluidZCROcclusion
          })) return false;
          const hipVec = lastVecFromHistory(hipVelHist);
          if (!isHipIsolated(speed, lastHipSpd, hipVec, torsoVec)) return false;
          // Guard de consistência com critério base: hips aprovado por isFluidHip
          // pode ter speed entre 0.10 e 0.12 — abaixo do piso do critério base (0.12).
          // Alinhamento explícito para evitar que frames aprovados pelo guard
          // sejam silenciosamente descartados pelo critério base.
          // Substitui a verificação implícita pelo guard explícito aqui:
          if (speed <= 0.10) return false; // piso de isFluidHip (redundante mas explícito)
          return Math.abs(accel) < 0.20 && Math.abs(jerkNorm) < 0.04 * fpsFactor;
        }

        // ── GUARD TORSO ──────────────────────────────────────────────────────
        // isFluidTorso verifica: independência de hips (ratio + cosAngle), sem queda
        // brusca, ZCR ≥ 1 (ondulação vertebral detectada).
        // Substitui o guard inline de ratio-only que não filtrava translação suave
        // para frente quando torso acelerava ligeiramente mais rápido que hips.
        if (seg === 'torso') {
          const hipVec = lastVecFromHistory(segmentData['hips'].velocityHistory);
          const torsoFullHist = segmentData['torso'].velocityHistory;
          //if (!isFluidTorso(speed, accel, torsoFullHist, fps, torsoVec, hipVec, currentFrameHipSpeed)) return false;
          //DEPOIS
          if (!isFluidTorso(speed, accel, torsoFullHist, fps, torsoVec, hipVec, currentFrameHipSpeed, {
            windowSec: gestureWindows.fluidZCR,
            occlusionWindowSec: gestureWindows.fluidZCROcclusion
          })) return false;
        }

        // ── GUARD HEAD ────────────────────────────────────────────────────────
        // isFluidHead verifica: faixa de speed [0.08, 0.55], accel < 0.20,
        // isolamento de torso (cosAngle < 0.92), continuidade, ZCR ≥ 1.
        // Sem este guard, qualquer deslocamento de cabeça contido durante locomoção
        // classifica como Fluido pelo critério base.
        if (seg === 'head') {
          const headVelHist = segmentData['head'].velocityHistory;
          const headVec     = lastVecFromHistory(headVelHist);
          //if (!isFluidHead(speed, accel, headVelHist, fps, headVec, torsoVec, torsoSpd)) return false;
          //DEPOIS
          if (!isFluidHead(speed, accel, headVelHist, fps, headVec, torsoVec, torsoSpd, {
            windowSec: gestureWindows.fluidZCR,
            occlusionWindowSec: gestureWindows.fluidZCROcclusion
          })) return false;
          // Head tem speedMin 0.08 (menor que o critério base 0.12).
          // Guard de consistência: head aprovado com speed entre 0.08 e 0.12
          // retorna diretamente com critério base ajustado ao piso de head.
          if (speed < 0.08) return false;
          return Math.abs(accel) < 0.20 && Math.abs(jerkNorm) < 0.04 * fpsFactor;
        }

        // ── GUARD ARMS ────────────────────────────────────────────────────────
        // isFluidArm verifica: sem queda brusca, isolamento de torso (cosAngle < 0.88),
        // ZCR ≥ 1 (sinuosidade de braço).
        const isArmSegFluido = seg === 'arms' || seg === 'arms_left' || seg === 'arms_right';
        if (isArmSegFluido) {
          const armVelHistory = segmentData[seg].velocityHistory;
          const armVec        = lastVecFromHistory(armVelHistory);
          //if (!isFluidArm(speed, accel, armVelHistory, fps, armVec, torsoVec, torsoSpd)) return false;
          //DEPOIS
          if (!isFluidArm(speed, accel, armVelHistory, fps, armVec, torsoVec, torsoSpd, {
            windowSec: gestureWindows.fluidZCR,
            occlusionWindowSec: gestureWindows.fluidZCROcclusion
          })) return false;
        }

        // ── GUARD LEGS ────────────────────────────────────────────────────────
        // isFluidLeg verifica: sem queda brusca, isolamento de hips (cosAngle < 0.86),
        // ZCR ≥ 1 (sinuosidade de perna).
        // Guard ausente na versão anterior — legs passava direto para o critério base,
        // aprovando step de caminhada suave e locomoção cênica contida.
        const isLegSegFluido = seg === 'legs' || seg === 'legs_left' || seg === 'legs_right';
        if (isLegSegFluido) {
          const legVelHistory = segmentData[seg].velocityHistory;
          const legVec        = lastVecFromHistory(legVelHistory);
          const hipVec        = lastVecFromHistory(segmentData['hips'].velocityHistory);
          //if (!isFluidLeg(speed, accel, legVelHistory, fps, legVec, hipVec, currentFrameHipSpeed)) return false;
          //DEPOIS
          if (!isFluidLeg(speed, accel, legVelHistory, fps, legVec, hipVec, currentFrameHipSpeed, {
            windowSec: gestureWindows.fluidZCR,
            occlusionWindowSec: gestureWindows.fluidZCROcclusion
          })) return false;
        }

        // ── CRITÉRIO BASE ─────────────────────────────────────────────────────
        // Todos os segmentos (exceto head e hips que retornam acima) convergem aqui.
        // piso de 0.12 alinhado com isFluidHip (que usa > 0.10) — hips retornou
        // antes deste ponto então a inconsistência de piso está resolvida.
        return Math.abs(accel) < 0.20 && speed > 0.12 && speed <= 0.55
            && Math.abs(jerkNorm) < 0.04 * fpsFactor;
      }
    },

    // ── LEVES ─────────────────────────────────────────────────────
    { name: 'Leves',
      conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed) => {
        // _lightDirConsec é atualizado antes de EFFORT_LEVELS.find() no loop temporal.
        const dirConsec = segmentData[seg]._lightDirConsec || 0;

        // Pré-filtro fps-aware: o limiar real de dirConsec vem de dirConsecMin,
        // calculado em frames a partir de uma referência temporal fixa em segundos.
        // isLightweightMotion mantém LIGHT_DIR_CONSEC_MIN = 1 internamente como fallback.
        const isLegSeg = seg === 'legs' || seg === 'legs_left' || seg === 'legs_right';
        if (dirConsec < (isLegSeg ? dirConsecMin.legs : dirConsecMin.default)) return false;


        // ── VETORES PARA GUARDS DE COLINEARIDADE ──────────────────────────────
        // segVec: vetor do segmento atual — último frame do velocityHistory.
        // torsoVec / hipVec: referências de core — lidos do histórico já atualizado.
        // torso e hips já processaram antes de arms/legs/head na ordem de iteração
        // (head→torso→hips→arms→legs), portanto a leitura é sempre do frame atual.
        // Para torso e hips, o próprio segmento é o segVec — os guards de colinearidade
        // comparam contra o outro segmento de core (hips compara com torso e vice-versa).
        const segVec   = lastVecFromHistory(segmentData[seg].velocityHistory);
        const torsoVec = lastVecFromHistory(segmentData['torso'].velocityHistory);
        const hipVec   = lastVecFromHistory(segmentData['hips'].velocityHistory);

        const torsoHist  = segmentData['torso'].velocityHistory;
        const torsoSpeed = torsoHist.length > 0
          ? torsoHist[torsoHist.length - 1].speed
          : 0;

        return isLightweightMotion(
          speed,
          accel,
          jerkNorm,       // pré-damping para core — consistente com Fluidos
          fpsFactor,
          dirConsec,
          currentFrameHipSpeed,
          seg,
          segVec,         // ← novo: vetor do segmento para guards de colinearidade
          torsoVec,       // ← novo: referência direcional de torso
          hipVec,         // ← novo: referência direcional de hips
          torsoSpeed      // ← novo: speed de torso para threshold de torso quase parado
        );
      }
    },

    // ─── DEPOIS ──────────────────────────────────────────────────────────────────
    // ── MINIMALISTA (semântica original de 'Leves' — micro-amplitude) ─────────
    // Comportamento: idêntico ao bloco 'Leves' original, renomeado.
    // Recebe todos os frames que não foram capturados pela nova condition 'Leves'.
    // Nenhum limiar foi alterado — apenas o nome da category muda.
    { name: 'Minimalista',
      conditions: (jerkNorm, speed, accel, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed) => {
        if (Math.abs(jerkNorm) >= 0.04 * fpsFactor) return false;

        if (seg === 'torso' || seg === 'hips' || seg === 'head') {
          // Referências vetoriais compartilhadas — segue o mesmo padrão de Rápido/Fluidos.
          const torsoHistM   = segmentData['torso'].velocityHistory;
          const hipHistM     = segmentData['hips'].velocityHistory;
          const lastTorsoSpd = torsoHistM.length > 0
            ? torsoHistM[torsoHistM.length - 1].speed
            : 0;
          const torsoVecM = lastVecFromHistory(torsoHistM);
          const hipVecM   = lastVecFromHistory(hipHistM);

          if (seg === 'torso') {
            const isIndependent = currentFrameHipSpeed < 0.01
              || (speed / (currentFrameHipSpeed + 1e-9)) >= 1.4;
            if (!isIndependent) return false;

            // ── NOVO GUARD DIRECIONAL ────────────────────────────────────
            // Micro-inclinação de tronco na MESMA direção do quadril durante
            // caminhada lenta atende jerk<0.04, speed<0.12, accel<0.09 e
            // ratio≥1.4 — passava para Minimalista. cosMax = 0.92 mais
            // permissivo que Fluidos porque contenção expressiva admite
            // micro-alinhamento inicial (ex.: leve inclinação pré-gesto).
            if (currentFrameHipSpeed >= 0.008) {
              const cos = cosAngleBetween(torsoVecM, hipVecM);
              if (cos >= 0.92) return false;
            }
          }

          if (seg === 'hips') {
            if (speed >= 0.07 || Math.abs(accel) >= 0.04) return false;

            // ── NOVO GUARD DIRECIONAL ────────────────────────────────────
            // Único guard de discriminação global existente antes: nenhum.
            // Micro-balanço de quadril colinear ao torso durante locomoção
            // lenta entrava direto. cosMax = 0.92 — idêntico ao de torso
            // para simetria semântica dentro de Minimalista.
            if (lastTorsoSpd >= 0.008) {
              const cos = cosAngleBetween(hipVecM, torsoVecM);
              if (cos >= 0.92) return false;
            }
          }

          if (seg === 'head') {
            // ── NOVO GUARD DIRECIONAL PARA HEAD ──────────────────────────
            // Head não era contemplado em Minimalista: qualquer micro-drift
            // de cabeça arrastado passivamente por locomoção contida entrava
            // (speed<0.12 + accel<0.09 + jerk<0.04). cosMax = 0.94 —
            // consistente com o teto permissivo de isFluidHead (0.92)
            // acrescido de margem para a amplitude ainda menor típica de
            // micro-gestos cervicais minimalistas.
            const headHistM = segmentData['head'].velocityHistory;
            const headVecM  = lastVecFromHistory(headHistM);
            if (lastTorsoSpd >= 0.008) {
              const cos = cosAngleBetween(headVecM, torsoVecM);
              if (cos >= 0.94) return false;
            }
          }
        }

        return speed > verySlowThreshold && speed <= 0.12
            && Math.abs(accel) < 0.09;
      }
    }
  ];

  // =============================
  // ANÁLISE DE POSTURA, SALTOS E GIROS
  // =============================
  const postureAnalysis = {
    timeDistribution: {
      standing: 0,
      inclined: 0,
      crouched: 0,
      ground:   0
    },
    events: {
      jumps: [],
      spins: [],
      // Eventos discretos de torção/isolação rotacional detectados no canal axial
      // quando a assinatura de bloco falha (samba shoulders, isolação de quadril).
      // Consumido como DADO COMPLEMENTAR — NÃO alimenta renderPostureEventChart
      // (o chart consome apenas spins, que representam giros de corpo inteiro).
      rotationalIsolations: []
    },
    metrics: {
      totalJumps:           0,
      totalSpins:           0,
      jumpFrequencyPerMin:  0,
      spinFrequencyPerMin:  0,
      jumpPercentage:       0,
      spinPercentage:       0
    },
    history:      [],
    // Rodada 8 (aditivo): trajetória por frame — centro do quadril (x), escala
    // corporal, altura do tronco e frente/costas. Consumida por drawFundamentals.js (Direções).
    // Nenhuma métrica existente lê este campo.
    trajectory:   [],
    totalFrames:  Math.max(1, processedFrames.length - (WARMUP_FRAMES + 1)),
    // videoDuration: intervalo temporal EFETIVAMENTE COBERTO pelas iterações do
    // loop principal. O loop começa em i = WARMUP_FRAMES + 1 e o primeiro `dt`
    // computado é curr.time - prev.time = time[WARMUP_FRAMES+1] - time[WARMUP_FRAMES].
    // Portanto Σ dt = time[length-1] - time[WARMUP_FRAMES]. Usar WARMUP_FRAMES + 1
    // como referência subtraía 1 frame do denominador, superestimando frequências
    // (jump/spin per min) e subestimando o fator de escala do motionShapeSummary.
    videoDuration: (processedFrames[processedFrames.length - 1]?.time ?? 0)
                - (processedFrames[Math.min(WARMUP_FRAMES,     processedFrames.length - 1)]?.time ?? 0)
                || 1
  };

  const totalEffort = {
    'Explosivo':                     0,
    'Rápido':                        0,
    'Pesado':                        0,
    //'Pausas':                      0,
    'Fluidos':                       0,
    'Leves':                         0,
    'Minimalista':                   0    // ← semântica antiga: micro-amplitude
  };

  // =============================================
  // CONTADORES GLOBAIS PARA SUBTIPOS NO TOOLTIP
  // =============================================
  let rapidFlowCount = 0;           // Rápido - fluxo contínuo
  let fluidFlowCount = 0;           // Fluidos - fluxo encadeado
  let lightArticulationCount = 0;   // Leves - leveza com articulação
  let minimalistControlCount = 0;   // Minimalista - contenção expressiva
  let explosiveImpactCount   = 0;   // Explosivo - impacto percussivo
  let heavyDensityCount      = 0;   // Pesado - resistência/densidade


  // SUBSTITUIR POR:
  const segmentWeights = {
    'Explosivo': {
    head: 0.15,
    torso: 0.65,   // ↑ de 0.50 — drops e chest pops
    hips: 0.55,    // ↑ de 0.35 — quebradas, drops de quadril
    arms: 2.5, arms_left: 1.25, arms_right: 1.25,
    legs: 1.9, legs_left: 0.95, legs_right: 0.95
    },
    'Rápido': {
      head: 0.15,
      // [P3] Torso e hips elevados modestamente após endurecimento dos limiares
      // de entrada (Parte A). Frames que agora chegam aqui têm speed > 0.18 /
      // accel > 0.25 para torso e speed > 0.15 / accel > 0.20 para hips —
      // energia cinética confirmadamente dinâmica, não transição de postura.
      // Mantidos bem abaixo de Rápido/Explosivo (0.65 / 0.55) para preservar
      // a hierarquia de expressividade entre as duas categorias de alta energia.
      torso: 0.30,
      hips:  0.18,
      arms: 2.5, arms_left: 1.25, arms_right: 1.25,
      legs: 1.9, legs_left: 0.95, legs_right: 0.95
    },
    'Pesado': {
      // torso/hips elevados: absorvem expressividade isométrica (antes em 'Alta Resistência').
      // O novo guard de hips em isHeavyMotion garante que só frames genuínos chegam aqui,
      // portanto o peso pode ser mais generoso sem risco de inflação por translação global.
      head: 0.5,
      torso: 0.72,
      hips:  0.60,
      arms: 2.0, arms_left: 2.0, arms_right: 2.0,
      legs: 2.0, legs_left: 2.0, legs_right: 2.0
    },
    'Pausas': {
      head: 0.8,
      torso: 0.60,   // ↓ de 0.90 — co-ocorrência simétrica + redução de base
      hips: 0.30,    // ↓ de 0.50 — bloqueado por guard quando torso pausa
      arms: 2.0, arms_left: 2.0, arms_right: 2.0, 
      legs: 1.5, legs_left: 1.5, legs_right: 1.5
    },
    'Fluidos': {
      head: 0.9,
      torso: 0.70,   // ↓ de 0.80 — pequena redução de segurança
      hips: 0.50,    // ↓ de 0.75 — ZCR guard filtra caminhada; base reduzida
      arms: 2.0, arms_left: 2.0, arms_right: 2.0, 
      legs: 1.6, legs_left: 1.6, legs_right: 1.6
    },
    'Leves':{
      // Braços recebem peso alto: port de bras, gesto etéreo — máxima expressividade leve.
      // Torso/hips conservadores: leveza de core corre risco de overlap com Fluidos.
      head:  0.85,
      torso: 0.50,
      hips:  0.35,
      arms:  2.2, arms_left: 2.2, arms_right: 2.2,
      legs:  1.6, legs_left: 1.6, legs_right: 1.6
    },
 
    // ── MINIMALISTA (semântica antiga — micro-amplitude) ─────────────────────
   'Minimalista': {
      // Head elevado: micro-olhar, inclinação discreta são muito expressivos.
      // Braços reduzidos de 2.5→1.8: amplitude pequena tem menor expressividade.
      head:  1.2,
      torso: 0.55,
      hips:  0.40,
      arms:  1.8, arms_left: 1.8, arms_right: 1.8,
      legs:  1.5, legs_left: 1.5, legs_right: 1.5
    }
  };

  // Guard genérico: qualquer nível deve declarar head EXPLICITAMENTE (0 se inelegível,
  // valor > 0 caso contrário) — fallback `?? 1.0` em l. 5497 é armadilha silenciosa.
  ['Rápido', 'Pesado', 'Fluidos', 'Leves', 'Minimalista'].forEach(lvl => {
    if (segmentWeights[lvl]?.head === undefined) {
      console.warn(`[explosionCalculator] segmentWeights.${lvl}.head não declarado — fallback ?? 1.0 seria aplicado.`);
    }
  });

  let lastHipY          = null;
  let lastShoulderAngle = null;
  let lastHipVelocityY  = 0;
  // Cooldown de salto: evita que a mesma parábola dispare mais de uma vez.
  // 450ms cobre o pico de subida + margem sobre a aterrissagem — em saltinhos
  // consecutivos a 2 Hz (500ms/ciclo), cada salto ainda é contado separadamente.
  let lastJumpTime      = -Infinity;
  const JUMP_COOLDOWN_S = 0.45;

  let spinAccum         = 0;
  let spinNetAccum      = 0;          // (Ins. 5c) caminho angular ASSINADO (Σ Δθ) — critério de disparo
  let lastSpinContribTime = null;     // (Ins. 5) marca decaimento do acumulador frontal
  let lastSpinSign      = 0;          // (Ins. 5b) sinal da última contribuição (para reversões)
  let spinReversals     = 0;          // (Ins. 5b) reversões acumuladas na janela ativa
  
  // ── Limiares de giro — GRANDEZAS FÍSICAS, invariantes a fps ──────────────────
  // Instantâneo: velocidade angular do eixo do tronco em °/s (não °/frame).
  //   35°/frame @30fps = 1050°/s → mantém a calibração original nesse fps.
  const SPIN_INSTANT_MIN_DEG_S = 1050;
  // Caminho acumulado (°) para contar 1 giro. NÃO multiplicar por fpsFactor:
  // Σ|Δθ| já é invariante; o deadband abaixo remove o ruído que se integra em fps alto.
  const SPIN_ACCUM_MIN_DEG     = 120;
  const SPIN_NOISE_DEADBAND_DEG = 3;   // per-frame; impede integração de jitter
  // ── Canal sagital (pirueta axial) — acumulador e gatilho PRÓPRIOS ────────────
  let sagThetaAccum     = 0;
  let sagNetThetaAccum = 0;   // (Ins. 5c) integral ASSINADA do canal axial
  let lastSagContribTime = null;      // (Ins. 5) marca decaimento do acumulador axial
  let lastSagSign       = 0;          // (Ins. 5b) idem para o canal axial
  let sagReversals      = 0;          // (Ins. 5b) idem
  let lastSagTheta      = null;
  // Uma rotação axial completa produz θ_SAG oscilando 0→90→0→90→0 (dois picos
  // por rotação, por causa de `θ = acos(w/refWidth)` mapear em [0°, 90°]).
  // Σ|dTheta| bruto acumula 2×90° = 180° por rotação real.
  const SAG_ACCUM_MIN_DEG = 180;
  // Teto de reversões PRÓPRIO do canal SAG: `SPIN_MAX_REVERSALS = 3` é do canal
  // frontal, onde reversões são sinal de oscilação. No SAG, cada rotação real
  // já produz 2 reversões estruturais (subida + descida de θ) → o teto 3 zerava
  // o acumulador uma vez por rotação. 8 permite ~2-3 rotações consecutivas antes
  // de fazer housekeeping — se houver oscilação verdadeira, o timeout SPIN_MEMORY_S
  // continua atuando.
  const SAG_MAX_REVERSALS = 8;

  // ── Estado da camada de lateralidade ─────────────────────────────────────
  // Reversal = cruzamento confirmado de sign(x_R − x_L) fora do deadband.
  // Cada rotação axial completa produz 2 reversões (cruza 90° e 270°).
  // Emissão autônoma requer sincronia ombros↔hips na janela SIDE_MATCH_WINDOW_S.
  let latLastShSign = 0, latLastHpSign = 0;
  let latShReversals = 0, latHpReversals = 0;
  let latLastShReversalTime = -Infinity, latLastHpReversalTime = -Infinity;
  let latShMaxAbs = 0,   latHpMaxAbs = 0;
  let latShRevAccumForEmit = 0, latHpRevAccumForEmit = 0;
  // Timestamps das últimas emissões — usados para dedup entre SAG e lateralidade.
  let lastLateralityEmitTime = -Infinity, lastSagEmitTime = -Infinity;

  // Estado para detecção de torção axial em Pesado (frame anterior)
  let lastShoulderLineAngle = null;
  let lastHipLineAngle      = null;
  let lastHeavyTwistTime    = -Infinity;
  let lastTwistLineTime     = null;   // tempo da última amostra dos ângulos de linha (dt real do canal)
  let currentPosture    = 'standing';

  const SPIN_MEMORY_S = 0.8;
  const SPIN_MAX_REVERSALS = 3;       // (Ins. 5b) mais de 3 reversões = oscilação, não giro
                                      // um giro real tem 0-1 reversão (ida e volta = duas)

  // Adicionar no escopo de calculateExplosionPicos, junto aos outros estados:
  const lastHitTime = {};   // { [seg]: timestamp do último hit registrado }
  const HIT_COOLDOWN_S = 0.15; // 150ms — duração típica de contração percussiva

  // No escopo global (fora do forEach de segmentos):
  // ── COOLDOWN DE EVENTOS DISCRETOS ──────────────────────────────────────────
  // Previne acúmulo incremental por segmento para gestos que são eventos únicos.
  // hit: contração percussiva — evento global (um chest pop não é três contrações)
  // whip: cascata proximal→distal — event por cadeia cinética (braços ≠ pernas)
  let lastGlobalHitTime  = -Infinity;
  const HIT_GLOBAL_COOLDOWN_S  = 0.18; // 180ms — duração de uma contração percussiva


  // Whip por cadeia: arms (torso→braço) e legs (hips→perna) são independentes
  // mas arms/arms_left/arms_right são a mesma cadeia — só uma conta
  let lastWhipTime = { arms: -Infinity, legs: -Infinity };
  const WHIP_COOLDOWN_S = 0.20; // 200ms — duração mínima de um chicote completo
                                // cobre WHIP_WINDOW=5 frames a 30fps (~167ms) + margem
  // Thrust usa mesma estrutura de cadeia do whip — gesto linear sustentado
  // é fisicamente incompatível com whip no mesmo membro na mesma janela
  let lastThrustTime = { arms: -Infinity, legs: -Infinity };
  const THRUST_COOLDOWN_S = 0.27; // 267ms — cobre THRUST_LINEARITY_WINDOW=8 frames a 30fps + margem
                                  // Inserir nas declarações de cooldown antes do loop (após linha 944):
                                  // INSERIR após as declarações de cooldown existentes (~linha 1189):
  let lastElbowTime = { arms: -Infinity };
  const ELBOW_COOLDOWN_S = 0.25; // 250ms — cotovelada tem amplitude menor que soco

  // INSERIR após as declarações de cooldown existentes (~linha 1189):
  let lastArcTime = { arms: -Infinity, legs: -Infinity };
  //const ARC_COOLDOWN_S = 0.22; // 220ms — mesma janela de slash (detectArc reutiliza SLASH_LINEARITY_WINDOW)
  //DEPOIS
  const ARC_COOLDOWN_S = 0.40; // 400ms — espelha gestureWindows.arc; impede recontagem do mesmo gesto
  
  // Acumulador global de body waves. Body wave é propriedade do CORPO, não de um
  // segmento — por isso um contador único, não por-segmento. Conta frames em que
  // a cadeia spine está em propagação coordenada. Cooldown evita recontar a mesma
  // onda em frames consecutivos (uma onda dura ~0.5-1s = 15-30 frames).
  let bodyWaveCount = 0;
  let lastBodyWaveTime = -Infinity;
  const BODY_WAVE_COOLDOWN_S = 0.50; // uma onda completa por janela de 500ms
  // Breakdown por cadeia — qual região do corpo originou cada wave detectada.
  // Não infla bodyWaveCount: registra a cadeia que disparou o evento já contado.
  const bodyWaveByChain = { spine: 0, armLeft: 0, armRight: 0, legLeft: 0, legRight: 0 };

  // Cooldown de circular por cadeia — espelha o padrão de lastArcTime.
  // arms e legs são independentes: arco de braço não bloqueia arco de perna.
  let lastCircularTime = { arms: -Infinity, legs: -Infinity };

  // Cooldown para arco pesado: análogo a ARC_COOLDOWN_S de Explosivo.
  // arms = braço (forearm_left/right incluídos); legs = perna (forelegs_left/right incluídos).
  let lastHeavyArcoTime = { arms: -Infinity, legs: -Infinity };
  const HEAVY_ARC_COOLDOWN_S = 0.40; // espelha gestureWindows.arc — impede recontagem do mesmo arco

  // Cooldown POR CADEIA para ondas propagantes em Pesado (body/segment wave).
  // Independente do bodyWaveCount global: aquele conta ondas em qualquer esforço;
  // este só quando o segmento está classificado Pesado. Absorve os múltiplos
  // elos da mesma cadeia no mesmo frame (spine: 3 elos → 3 avaliações; 1ª conta).
  let lastHeavyWaveTime = {
    spine: -Infinity, armLeft: -Infinity, armRight: -Infinity,
    legLeft: -Infinity, legRight: -Infinity,
  };
  const HEAVY_WAVE_COOLDOWN_S = 0.50; // espelha WAVE_WINDOW_FRAMES (500ms)

  let lastPullTime = { arms: -Infinity, legs: -Infinity };
  const PULL_COOLDOWN_S = 0.10; // 100ms — pull é pontual (1-2 frames),
                                // cooldown cobre apenas duplicação por segmento
  // Inserir nas declarações de cooldown (após linha 950):
  let lastPunchTime = { arms: -Infinity };
  const PUNCH_COOLDOWN_S = 0.33; // 330ms — cobre ciclo completo de extensão+retorno
                                  // impede recontagem em frames consecutivos do mesmo soco
  // Kick: sem janela de detecção — mesmo padrão do punch
  // Duração de um chute completo (extensão + retorno): ~400ms
  // Cadeia separada por membro: kick esquerdo ≠ kick direito são eventos independentes
  let lastKickTime = { legs: -Infinity };
  const KICK_COOLDOWN_S = 0.40; // 400ms — chute tem amplitude maior que soco
  // Knee: sem janela de detecção, 2 segmentos elegíveis máximo
  // Duração de uma joelhada completa: ~250ms (menor que chute)
  let lastKneeTime = { legs: -Infinity };
  const KNEE_COOLDOWN_S = 0.25;
  // Slash: janela de 6 frames + até 7 segmentos elegíveis = maior inflação do sistema
  // Duração de um corte completo: ~220ms (SLASH_LINEARITY_WINDOW=6 frames a 30fps = 200ms + margem)
  // Cadeia por membro: arms e legs independentes; head cadeia própria
  //let lastSlashTime = { arms: -Infinity, legs: -Infinity, head: -Infinity };
  let lastSlashTime = { arms: -Infinity, legs: -Infinity}
  const SLASH_COOLDOWN_S = 0.22;
// ── COOLDOWNS E TRACKERS DE SUB-TIPAGEM DE RÁPIDO ──────────────────────────
  // Espelham os cooldowns de Explosivo (mesma duração física dos gestos —
  // um slash é um slash independente do jerk), com trackers separados para
  // impedir que um gesto de Explosivo e um homônimo de Rápido colidam.
  //
  // Chaves 'arms'/'legs' apenas — cabeça não é elegível para linear/whip/thrust
  // em Rápido (mesma restrição estilística de Explosivo).
  let lastRapidLinearTime = { arms: -Infinity, legs: -Infinity };
  let lastRapidWhipTime   = { arms: -Infinity, legs: -Infinity };
  let lastRapidThrustTime = { arms: -Infinity, legs: -Infinity };
  const RAPID_LINEAR_COOLDOWN_S = 0.22; // espelha SLASH_COOLDOWN_S
  const RAPID_WHIP_COOLDOWN_S   = 0.20; // espelha WHIP_COOLDOWN_S
  const RAPID_THRUST_COOLDOWN_S = 0.27; // espelha THRUST_COOLDOWN_S

  // ── TRACKERS DOS NOVOS SUBTIPOS ────────────────────────────────────────
  // Membros: chainWave/pull/zigzag usam mesma chaveação 'arms'/'legs'.
  // Core: chestPop/hipIso usam chaveação 'torso'/'hips' (segmento-específico).
  let lastRapidChainWaveTime = { arms: -Infinity, legs: -Infinity };
  let lastRapidPullTime      = { arms: -Infinity, legs: -Infinity };
  let lastRapidZigzagTime    = { arms: -Infinity, legs: -Infinity };
  let lastRapidCoreIsoTime   = { torso: -Infinity, hips: -Infinity };
  const RAPID_CHAINWAVE_COOLDOWN_S = 0.20; // espelha RAPID_WHIP_COOLDOWN_S — mesma família
  const RAPID_PULL_COOLDOWN_S      = 0.25; // pull é gesto mais longo que slash
  const RAPID_ZIGZAG_COOLDOWN_S    = 0.30; // zigzag requer janela de decisão maior
  const RAPID_CORE_ISO_COOLDOWN_S  = 0.30; // isolamento de core: cooldown maior evita rajadas

  // ── MATRIZ DE COEXISTÊNCIA MULTI-LABEL (numérica) ─────────────────────────
  // Valor numérico [0.0, 1.0]:
  //   1.00 = coexistência plena → pesos integrais e simultâneos por label
  //   0.10–0.90 = coexistência parcial → peso do label escalado pelo fator
  //   0.00–0.09 = mutuamente exclusivos → label descartado por resolveCompatibility
  //
  // PRINCÍPIO DE DESACOPLAMENTO:
  // Cada label descreve uma dimensão motora independente:
  //   explosivo  → impacto (aceleração percussiva pontual)
  //   rápido     → energia cinética sustentada
  //   pesado     → resistência (esforço contra massa/gravidade)
  //   fluido     → fluidez (continuidade de fluxo)
  //   leve       → ausência de peso + fluidez distal
  //   minimalista→ baixa amplitude com controle
  //
  // Um frame pode satisfazer múltiplas dimensões simultaneamente:
  // ex.: explosão no core (impacto alto) com braços em continuidade (fluidez alta) = 0.50
  const EFFORT_COMPAT = {
    'Explosivo': {
      'Pesado':                        1.00,  // percussão com massa / impacto resistido
      'Rápido':                        1.00,  // fluxo rápido que culmina em evento percussivo
      'Fluidos':                       0.50,  // explosão no core + membros em continuidade
      'Leves':                         0.45,  // snap etéreo / impulso de baixo peso
      'Minimalista':                   0.20   // micro-pop / isolamento percussivo sutil
    },
    'Rápido': {
      'Pesado':                        1.00,  // fluxo veloz com resistência (leg drag, port de bras)
      'Fluidos':                       1.00,  // allegro fluido / fluxo contínuo veloz
      'Leves':                         1.00,  // allegro leve / flutter battement
      'Minimalista':                   0.25   // velocidade + amplitude mínima (vibrato rápido)
    },
    'Pesado': {
      'Fluidos':     1.00,  // queda em câmera lenta / densidade ondulante sustentada
      'Leves':       0.20,  // tensão isométrica com leveza distal (port de bras pesado)
      'Minimalista': 1.00   // tensão isométrica de baixíssima amplitude
    },
    'Fluidos': {
      'Leves':       1.00,  // adagio suave — fluido e leve simultaneamente
      'Minimalista': 0.30   // ondulação muito pequena: limite semântico de Fluidos
    },
    'Leves': {
      'Minimalista': 1.00   // borda inferior de Leve converge com Minimalista
    }
  };

  // ── RESOLUÇÃO DE COMPATIBILIDADE (retorna string[] — backward compat mantido) ──
  // Threshold 0.10: label incluído se compatibilidade mínima com todos os aceitos ≥ 0.10.
  // Com EFFORT_COMPAT numérico, o teste `=== true` é substituído por `>= 0.10`.
  function resolveCompatibility(labelNames) {
    if (labelNames.length <= 1) return labelNames;
    const valid = [labelNames[0]];
    for (let i = 1; i < labelNames.length; i++) {
      const incoming = labelNames[i];
      const minCompat = valid.reduce((min, existing) => {
        const fwd = EFFORT_COMPAT[existing]?.[incoming] ?? 0;
        const rev = EFFORT_COMPAT[incoming]?.[existing]  ?? 0;
        return Math.min(min, Math.max(fwd, rev));
      }, 1.0);
      if (minCompat >= 0.10) valid.push(incoming);
      // Abaixo de 0.10 = mutuamente exclusivos: label de maior prioridade prevalece
    }
    return valid;
  }

  // ── ESCALAS DE COEXISTÊNCIA SIMULTÂNEA ───────────────────────────────────────
  // Retorna Map<labelName, scale> onde scale ∈ [0.10, 1.0].
  // O label de referência (primeiro aceito) tem scale = 1.0.
  // Labels coexistentes parcialmente têm scale = minCompat (valor do EFFORT_COMPAT).
  // Usado exclusivamente por effortFracCounts — não toca effortCounts nem effortFrameCount.
  function resolveCompatibilityScales(labelNames) {
    const scales = new Map();
    if (labelNames.length === 0) return scales;
    scales.set(labelNames[0], 1.0);
    for (let i = 1; i < labelNames.length; i++) {
      const incoming = labelNames[i];
      let minCompat = 1.0;
      for (const [existing] of scales) {
        const fwd = EFFORT_COMPAT[existing]?.[incoming] ?? 0;
        const rev = EFFORT_COMPAT[incoming]?.[existing]  ?? 0;
        minCompat = Math.min(minCompat, Math.max(fwd, rev));
      }
      if (minCompat >= 0.10) scales.set(incoming, minCompat);
    }
    return scales;  // Map usado pelo passo de pesos simultâneos
  }


// ── FUNÇÕES DE MÉRITO PARA SOBREPOSIÇÃO SEMÂNTICA ────────────────────────────
  // Avaliam se o frame está no DOMÍNIO de cada label (faixas cinemáticas básicas),
  // sem guards de ZCR, colinearidade ou isolamento que protegem effortCounts de
  // falsos positivos mas impedem a detecção de co-ocorrência semântica genuína.
  // Usadas EXCLUSIVAMENTE no Passo 4 (overlapRaw). Nenhum outro acumulador é tocado.
  function overlapMeritFor(labelName, spd, jrkNorm, acc) {
    // PROPÓSITO: detectar quando dois labels têm domínios cinemáticos sobrepostos
    // num mesmo frame/segmento — independente de conditions() ou EFFORT_LEVELS.find().
    // Critérios são MAIS PERMISSIVOS que conditions() por design.
    //
    // DIFERENÇA CHAVE em relação a conditions():
    //   • Rápido: sem piso de jerk — domínio definido por velocidade sustentada,
    //     não por variação de aceleração. O piso 0.05×fpsFactor em conditions()
    //     existe para distinguir Rápido de deslocamento estático, mas aqui bloquearia
    //     a co-ocorrência com Fluidos (jerk baixo) e Leves (jerk muito baixo).
    //   • Leves: speed ceiling expandido de 0.25 → 0.35 para permitir co-ocorrência
    //     com Rápido (que começa em 0.18) em movimento leve-rápido.
    //   • Demais labels: inalterados.
    //
    // Esta função alimenta EXCLUSIVAMENTE: overlapRaw → overlapRate → overlapSemantic
    // Nenhum acumulador de classificação primária (effortCounts, effortLvl, etc.) é tocado.
    switch (labelName) {
      case 'Explosivo':
        // Domínio: jerk alto OU velocidade muito elevada — espelha hasMinimumExplosiveEnergy
        // em conditions(). O AND original era mais restritivo que conditions() sem razão:
        // frames explosivos por velocidade alta (drop, queda, projeção com jrk moderado)
        // ficavam fora do domínio de overlap mesmo sendo detectados por conditions().
        return (Math.abs(jrkNorm) >= 0.8 * fpsFactor || spd > 0.35) && spd > 0.20;

      case 'Rápido':
        // Domínio: velocidade sustentada moderada-alta.
        // SEM piso de jerk: domínio de Rápido = speed, não jerk.
        // O piso 0.05×fpsFactor existia em conditions() para separar Rápido de
        // estático — aqui bloqueava Rápido+Fluidos (jerk muito baixo em allegro suave).
        return spd >= 0.18 && spd <= 0.75
            && Math.abs(acc) <= 0.45;

      case 'Pesado':
        // Domínio: jerk contido + aceleração relevante.
        // |acc| floor reduzido 0.04 → 0.02: captura isométrico de baixa intensidade
        // (acc em [0.02, 0.04)) que conditions() detecta via isHeavyMotion mas que
        // ficava fora do domínio de overlap com o piso original.
        return Math.abs(jrkNorm) < 1.0 * fpsFactor
            && spd >= 0.04 && spd <= 0.58
            && Math.abs(acc) >= 0.02 && Math.abs(acc) <= 0.58;

      case 'Fluidos':
        // Domínio: velocidade presente + jerk muito baixo (sem restrição adicional)
        return spd >= 0.10 && spd <= 0.58
            && Math.abs(jrkNorm) < 0.08 * fpsFactor
            && Math.abs(acc) < 0.25;

      case 'Leves':
        // Domínio: amplitude leve + jerk suave.
        // Speed ceiling expandido 0.25 → 0.35: permite co-ocorrência com Rápido
        // (spd >= 0.18) em movimento leve-rápido. Não afeta conditions('Leves').
        return spd >= 0.06 && spd <= 0.35
            && Math.abs(jrkNorm) < 0.06 * fpsFactor
            && Math.abs(acc) <= 0.20;

      case 'Minimalista':
        // Domínio: micro-amplitude com controle (sem restrição adicional)
        return spd > verySlowThreshold && spd <= 0.13
            && Math.abs(jrkNorm) < 0.05 * fpsFactor
            && Math.abs(acc) < 0.10;

      default:
        return false;
    }
  }

  // Lista canônica de labels na ordem de prioridade — espelha EFFORT_LEVELS
  const EFFORT_LABEL_NAMES = [
    'Explosivo', 'Rápido', 'Pesado',
    'Fluidos', 'Leves', 'Minimalista'
  ];

  // =============================================================================
  // MODULADORES DE PESO DO CORE POR REGIME CINEMÁTICO
  // =============================================================================
  // Multiplicadores aplicados sobre segmentWeights[level][seg] para torso/hips/head
  // quando o frame é classificado no nível correspondente.
  //
  // Interpretação semântica:
  //   isolated  → movimento próprio expressivo (chest pop, ondulação vertebral,
  //               head roll, contração isométrica) → peso cheio ou bônus.
  //   ambiguous → zona intermediária → peso levemente reduzido.
  //   coherent  → arrasto por deslocamento global → peso reduzido.
  //
  // Explosivo × {torso, hips} NÃO usa esta tabela — segue via explosiveCoreWeight
  // (mecanismo existente, mantido intacto). Explosivo × head USA esta tabela.
  //
  // Leves e Minimalista não são modulados: nesses regimes a distinção
  // isolamento/deslocamento entra em zona de ruído do Kalman.
  const CORE_REGIME_WEIGHT_MULT = {
    'Explosivo': { isolated: 1.00, ambiguous: 0.80, coherent: 0.60 }, // apenas head
    'Rápido':    { isolated: 1.00, ambiguous: 0.80, coherent: 0.65 },
    'Pesado':    { isolated: 1.10, ambiguous: 0.85, coherent: 0.70 },
    'Fluidos':   { isolated: 1.00, ambiguous: 0.85, coherent: 0.70 }
  };

  // Conjuntos auxiliares para lookup rápido no loop temporal
  const REGIME_MODULATED_LEVELS = new Set(Object.keys(CORE_REGIME_WEIGHT_MULT));
  const REGIME_MODULATED_SEGS   = new Set(['torso', 'hips', 'head']);

  // =============================================================================
  // MODULADORES DE ACOPLAMENTO DE MEMBRO À ONDA DO CORE (arms/legs)
  // =============================================================================
  // Contrapartida simétrica de CORE_REGIME_WEIGHT_MULT. Aplicado sobre
  // segmentWeights[level][seg] para arms_left/right e legs_left/right APENAS
  // quando o core (torso para arms, hips para legs) está em regime sinuoso,
  // circular ou propagante nesta janela.
  //
  // Só se aplica a Fluidos, Leves e Pesado — categorias onde sinuosidade é
  // semanticamente central e o risco de dupla contagem é maior.
  // NÃO se aplica a Rápido/Explosivo: nessas qualidades a onda do core não
  // conduz passivamente distal (jerk alto rompe o acoplamento).
  //
  // Interpretação semântica:
  //   autonomous → membro executa gesto próprio (port de bras, arabesque)
  //                simultaneamente à onda do core → peso pleno.
  //   ambiguous  → zona intermediária → peso levemente reduzido.
  //   driven     → membro é conduzido pela onda do core → peso reduzido.
  //
  // Valores mais suaves que CORE_REGIME_WEIGHT_MULT porque o acoplamento
  // biomecânico membro↔core é fisicamente mais fraco que o acoplamento
  // core↔locomoção (feet drag), e o risco de subvalorizar port de bras
  // legítimo durante body wave é alto.
  const LIMB_COUPLING_WEIGHT_MULT = {
    'Fluidos': { autonomous: 1.00, ambiguous: 0.90, driven: 0.75 },
    'Leves':   { autonomous: 1.00, ambiguous: 0.92, driven: 0.80 },
    'Pesado':  { autonomous: 1.00, ambiguous: 0.92, driven: 0.82 }
  };

  const LIMB_COUPLING_LEVELS = new Set(Object.keys(LIMB_COUPLING_WEIGHT_MULT));
  const LIMB_COUPLING_SEGS   = new Set([
    'arms_left', 'arms_right', 'legs_left', 'legs_right'
  ]);
  // NOTA: 'arms' e 'legs' globais NÃO entram — já são espelhados por left/right
  // no bloco de exclusão global (LEVELS_GLOBAL_EXCLUDE) para evitar dupla contagem.

  // =============================
  // WARM-UP DE ANÁLISE
  // =============================
  // Alimenta o Kalman de cada segmento e popula velocityHistory sem registrar
  // contadores, séries temporais, pausas, ou efforCounts. Apenas o estado
  // interno dos filtros é atualizado — o output é descartado.
  // Eliminados aqui: viés do Kalman frio + zona cega dos detectores de forma.
  // Rodada 27 — aquecimento por tempo (opt-in). Blocos marcados [literal] são o
  // texto do laço temporal abaixo; o passo por segmento repete centróide,
  // âncoras, Kalman, ramo de pausa, velocidade, aceleração, jerk e
  // amortecimento do core, sem histórico nem contagens.
  if (PLAN_WARM_END > 0) {
  for (let i = 1; i < PLAN_WARM_END; i++) {
    const prev = processedFrames[i - 1];
    const curr = processedFrames[i];
    const dt   = curr.time - prev.time || frameDuration;
    const _fundamentalsFrameSnapshot = { timestamp: curr.time, segments: {}, proxies: null, jointAngles: null };
    // [literal] camada espacial
    {
      const kp    = curr.stabilized;
      const nose  = kp?.[0];
      // Landmarks das orelhas (MediaPipe Pose: LEFT_EAR=7, RIGHT_EAR=8) —
      // consumidos por SpatialProxyLayer para rot_mag_ce (rotação axial cervical).
      // São OPCIONAIS: baixa visibilidade não invalida o frame para os demais
      // canais; apenas rot_mag_ce/conf_rot_ce são zerados pelo guard interno.
      const earL  = kp?.[7],  earR = kp?.[8];
      const shL   = kp?.[11], shR = kp?.[12];
      const hpL   = kp?.[23], hpR = kp?.[24];
      const minVis = 0.5;
      const ok =
        nose?.visibility > minVis &&
        shL?.visibility  > minVis && shR?.visibility  > minVis &&
        hpL?.visibility  > minVis && hpR?.visibility  > minVis;
      // Orelhas exigem gate INDIVIDUAL — só injetadas quando AMBAS visíveis.
      // O gate 'ok' geral (nose+ombros+quadris) permanece autoridade sobre a
      // atualização do proxy; earsOk apenas condiciona a inclusão do par cervical.
      const earsOk = earL?.visibility > minVis && earR?.visibility > minVis;

      if (ok) {
        const torsoMid = { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 };
        const hipsMid  = { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 };
        lastProxies = spatialProxy.update(
          {
            head: nose, torso: torsoMid, hips: hipsMid,
            shoulderL: shL, shoulderR: shR,
            hipL: hpL, hipR: hpR,
            // Rodada 8 — earL/earR só entram quando o par passa pelo gate de
            // visibilidade; caso contrário null → SpatialProxyLayer.update aplica
            // o guard interno (w_ce=0, rot_mag_ce=0, conf_rot_ce=0).
            earL: earsOk ? earL : null,
            earR: earsOk ? earR : null
          },
          curr.bodyScale || 1
        );
        proxyHistory.push({ time: curr.time, ...lastProxies });
        // Limita a 2s de histórico — janela usada por detectSagittalWavePropagation
        //const maxHist = Math.max(30, Math.round((config.fps || 30) * 2));
        const maxHist = Math.max(30, secToFrames(2.0));
        if (proxyHistory.length > maxHist) proxyHistory.shift();
            } else {
        lastProxies = null;   // visibilidade insuficiente — downstream deve ignorar
      }
    }
    _fundamentalsFrameSnapshot.proxies = lastProxies;
    // [literal] payload postural dos pulsos
    {
      const kp = curr.stabilized;
      const minVis = 0.5;

      const shL   = kp?.[11], shR   = kp?.[12];
      const hpL   = kp?.[23], hpR   = kp?.[24];
      const knL   = kp?.[25], knR   = kp?.[26];
      const anL   = kp?.[27], anR   = kp?.[28];

      const visShL = shL?.visibility > minVis;
      const visShR = shR?.visibility > minVis;
      const visHpL = hpL?.visibility > minVis;
      const visHpR = hpR?.visibility > minVis;
      const visKnL = knL?.visibility > minVis;
      const visKnR = knR?.visibility > minVis;
      const visAnL = anL?.visibility > minVis;
      const visAnR = anR?.visibility > minVis;

      // torsoMidY: Y do midpoint de {shL, shR, hpL, hpR}. Exige AMBOS os
      // ombros e AMBOS os quadris visíveis — sem fallback unilateral porque
      // uma metade oculta enviesa o baricentro no Y (assimetria vertical do
      // dançarino em torção lateral). null se falhar.
      const torsoMidY = (visShL && visShR && visHpL && visHpR)
        ? (shL.y + shR.y + hpL.y + hpR.y) / 4
        : null;

      // kneeAngle por perna: ângulo em graus no vértice joelho, entre vetores
      // knee→hip e knee→ankle. Computado em 2D (x, y) — coerente com a
      // convenção do SpatialProxyLayer (Z é o ruidoso, descartado). Requer os
      // 3 landmarks da perna visíveis; null caso contrário (fallback #7).
      const computeKneeAngle = (hip, knee, ankle, vh, vk, va) => {
        if (!(vh && vk && va)) return null;
        const ux = hip.x - knee.x, uy = hip.y - knee.y;
        const vx = ankle.x - knee.x, vy = ankle.y - knee.y;
        const nu = Math.hypot(ux, uy), nv = Math.hypot(vx, vy);
        if (nu < 1e-9 || nv < 1e-9) return null;
        let cos = (ux * vx + uy * vy) / (nu * nv);
        // Clamp para lidar com ruído numérico que empurra |cos| ligeiramente > 1.
        if (cos > 1)  cos = 1;
        if (cos < -1) cos = -1;
        return Math.acos(cos) * 180 / Math.PI;
      };
      const kneeAngleL = computeKneeAngle(hpL, knL, anL, visHpL, visKnL, visAnL);
      const kneeAngleR = computeKneeAngle(hpR, knR, anR, visHpR, visKnR, visAnR);

      // torsoToKneeDist: distância euclidiana 2D entre torsoMid (baricentro
      // do tronco) e kneeMid (midpoint dos joelhos). Requer torsoMidY válido
      // E ao menos um joelho visível para kneeMid — se ambos joelhos visíveis,
      // midpoint; se só um, usa o único. null se torsoMid falhou OU nenhum
      // joelho visível. Serve como tie-breaker (#5) E como fallback primário
      // do sinal postural quando kneeAngle está indisponível (#7 ≡ #5).
      let torsoToKneeDist = null;
      if (torsoMidY !== null && (visKnL || visKnR)) {
        const torsoMidX = (shL.x + shR.x + hpL.x + hpR.x) / 4;
        let kneeMidX, kneeMidY;
        if (visKnL && visKnR) {
          kneeMidX = (knL.x + knR.x) / 2;
          kneeMidY = (knL.y + knR.y) / 2;
        } else if (visKnL) {
          kneeMidX = knL.x; kneeMidY = knL.y;
        } else {
          kneeMidX = knR.x; kneeMidY = knR.y;
        }
        torsoToKneeDist = Math.hypot(torsoMidX - kneeMidX, torsoMidY - kneeMidY);
      }

      // ── Rodada B5 — TRAJETÓRIA POSICIONAL 2D DOS BARICENTROS ────────────────
      // hipCenter/shoulderCenter são pontos MÉDIOS (Kalman-estabilizados) usados
      // pelo classifyArcTrajectory (fundamentalsDetector B5) para:
      //   • confirmar balanços em arco lateral (subtipo aterrado/suspenso)
      //   • vetar pulsos quando o quadril descreve arco X-dominante pronunciado
      // Exigem AMBOS os ombros / AMBOS os quadris visíveis (mesmo gate de
      // torsoMidY — assimetria unilateral enviesa o baricentro em X). null se
      // falhar; classifyArcTrajectory trata null como "amostra ausente na janela".
      const hipCenter = (visHpL && visHpR)
        ? { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 }
        : null;
      const shoulderCenter = (visShL && visShR)
        ? { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 }
        : null;

            _fundamentalsFrameSnapshot.postural = {
        torsoMidY,
        kneeAngleL,
        kneeAngleR,
        torsoToKneeDist,
        // Rodada B5 — canal posicional 2D (adicionado; consumidores anteriores
        // ignoram silenciosamente por não referenciar as novas chaves).
        hipCenter,
        shoulderCenter,
        visibility: {
          shoulders: visShL && visShR,
          hips:      visHpL && visHpR,
          kneeL: visKnL, kneeR: visKnR,
          ankleL: visAnL, ankleR: visAnR
        }
      };
    }
    // [literal] ângulos articulares
    {
      const kp = curr.stabilized;
      const shL = kp?.[11], shR = kp?.[12];
      const elL = kp?.[13], elR = kp?.[14];
      const wrL = kp?.[15], wrR = kp?.[16];
      const ixL = kp?.[19], ixR = kp?.[20];
      const hpL = kp?.[23], hpR = kp?.[24];
      const minVis = 0.5;

      // Ângulo em GRAUS no vértice V formado por (V→A) e (V→B). Reusa o padrão
      // canônico do projeto (idêntico ao computeKneeAngle acima) — 2D, clamp de
      // cos para lidar com ruído numérico. Retorna null se qualquer landmark
      // falha visibility ou se os vetores são degenerados.
      const angleAtVertex = (A, V, B, vA, vV, vB) => {
        if (!(vA && vV && vB)) return null;
        const ux = A.x - V.x, uy = A.y - V.y;
        const wx = B.x - V.x, wy = B.y - V.y;
        const nu = Math.hypot(ux, uy), nw = Math.hypot(wx, wy);
        if (nu < 1e-9 || nw < 1e-9) return null;
        let cos = (ux * wx + uy * wy) / (nu * nw);
        if (cos > 1)  cos = 1;
        if (cos < -1) cos = -1;
        return Math.acos(cos) * 180 / Math.PI;
      };

      const vis = pt => (pt?.visibility ?? 0) > minVis;

      _fundamentalsFrameSnapshot.jointAngles = {
        elbow_left:     angleAtVertex(shL, elL, wrL, vis(shL), vis(elL), vis(wrL)),
        elbow_right:    angleAtVertex(shR, elR, wrR, vis(shR), vis(elR), vis(wrR)),
        wrist_left:     angleAtVertex(elL, wrL, ixL, vis(elL), vis(wrL), vis(ixL)),
        wrist_right:    angleAtVertex(elR, wrR, ixR, vis(elR), vis(wrR), vis(ixR)),
        shoulder_left:  angleAtVertex(hpL, shL, elL, vis(hpL), vis(shL), vis(elL)),
        shoulder_right: angleAtVertex(hpR, shR, elR, vis(hpR), vis(shR), vis(elR))
      };
    }
    // [literal] referencial dos ombros
    let shoulderRefX = 0, shoulderRefY = 0, shoulderRefZ = 0, shoulderRefCount = 0;
    [11, 12].forEach(idx => {
      const p = curr.stabilized[idx];
      if (p?.visibility > 0.5) {
        shoulderRefX += p.x;
        shoulderRefY += p.y;
        shoulderRefZ += (p.z ?? 0);
        shoulderRefCount++;
      }
    });
    // Referencial bruto do frame: null quando ambos os ombros estão ocluídos.
    const shoulderRefRaw = shoulderRefCount > 0
      ? { x: shoulderRefX / shoulderRefCount,
          y: shoulderRefY / shoulderRefCount,
          z: shoulderRefZ / shoulderRefCount }
      : null;

    // Média móvel (janela 5) de shoulderRef — suaviza jitter do MediaPipe nos
    // ombros, que de outro modo contamina o cx/cy/cz relativizado da cabeça.
    // `_shoulderRefBuffer` já está declarado no escopo da função (linha 1068),
    // fora do loop temporal — persiste entre frames. Correto.
    //
    // GUARDA DE OCLUSÃO: sem ela, o buffer retém os últimos 5 valores válidos
    // indefinidamente e `shoulderRef` jamais volta a ser null — a cabeça passaria
    // a ser relativizada contra um referencial CONGELADO durante a oclusão,
    // inflando artificialmente a velocidade de `head` sob translação global.
    // Após 5 frames consecutivos sem ombros, o buffer é esvaziado e o
    // comportamento degrada graciosamente para o modo absoluto (shoulderRef = null).
    if (shoulderRefRaw) {
      _shoulderRefMissStreak = 0;
      _shoulderRefBuffer.push(shoulderRefRaw);
      if (_shoulderRefBuffer.length > 5) _shoulderRefBuffer.shift();
    } else if (++_shoulderRefMissStreak > 5) {
      _shoulderRefBuffer.length = 0;
    }

    const n = _shoulderRefBuffer.length;
    const shoulderRef = n > 0
      ? {
          x: _shoulderRefBuffer.reduce((s, e) => s + e.x, 0) / n,
          y: _shoulderRefBuffer.reduce((s, e) => s + e.y, 0) / n,
          z: _shoulderRefBuffer.reduce((s, e) => s + e.z, 0) / n,
        }
      : null;
    // [literal] referencial dos pés
    let footRefX = 0, footRefY = 0, footRefZ = 0, footRefCount = 0;
    [27, 28].forEach(idx => {
      const p = curr.stabilized[idx];
      if (p?.visibility > 0.5) {
        footRefX += p.x;
        footRefY += p.y;
        footRefZ += (p.z ?? 0);
        footRefCount++;
      }
    });
    const footRef = footRefCount > 0
      ? { x: footRefX / footRefCount,
          y: footRefY / footRefCount,
          z: footRefZ / footRefCount }
      : null;

      // ── VELOCIDADE DO REFERENCIAL DOS PÉS ─────────────────────────────────
    // Diferença finita entre footRef atual e anterior. É a componente de
    // translação global que será subtraída dos vetores de torso e hips a
    // jusante do Kalman (não altera a entrada do Kalman — mantém retrocompat).
    //
    // Se qualquer um dos frames tem pés ocluídos (footRef null), footVel = null
    // → o bloco de relativização a jusante degrada para speed absoluto.
    let footVel = null;
    if (footRef && lastFootRef && lastFootRefTime !== null) {
      const dtFoot = Math.max(curr.time - lastFootRefTime, 1e-6);
      footVel = {
        vx: (footRef.x - lastFootRef.x) / dtFoot,
        vy: (footRef.y - lastFootRef.y) / dtFoot,
        vz: (footRef.z - lastFootRef.z) / dtFoot
      };
    }
    // Atualiza estado para o próximo frame (só se pés visíveis neste frame).
    if (footRef) {
      lastFootRef = footRef;
      lastFootRefTime = curr.time;
    }

    // Rodada J1: anexa footVel ao snapshot do fundamentalsDetector. Consumido
    // EXCLUSIVAMENTE pelo veto de salto no detector de pulsos (helper
    // _isJumpAroundPeak). Quando footVel é null (tornozelos ocluídos ou primeiro
    // frame após oclusão), o detector aplica fallback permissivo D4a e aceita
    // todos os picos como pulso — retrocompat. Posicionamento LEXICAL obrigatório:
    // após a atribuição condicional de footVel (linhas 2926–2934) — mover para
    // antes disso viola a TDZ do `let footVel` e dispara ReferenceError.
    _fundamentalsFrameSnapshot.footVel = footVel;
    Object.keys(SEGMENTS).forEach(seg => {
      let sumX = 0, sumY = 0, sumZ = 0, count = 0;
      SEGMENTS[seg].forEach(kp => {
        const p0 = prev.stabilized[kp];
        const p1 = curr.stabilized[kp];
        if (p0?.visibility > 0.5 && p1?.visibility > 0.5) {
          sumX += p1.x; sumY += p1.y; sumZ += (p1.z ?? 0); count++;
        }
      });
      if (!count) return;
      let cx = sumX / count, cy = sumY / count, cz = sumZ / count;
      let anchorX = 0, anchorY = 0, anchorZ = 0, anchorCount = 0;
      [11, 12, 23, 24].forEach(idx => {
        const p = curr.stabilized[idx];
        if (p?.visibility > 0.6) { anchorX += p.x; anchorY += p.y; anchorZ += (p.z ?? 0); anchorCount++; }
      });
      if (anchorCount >= 3 && seg !== 'torso' && seg !== 'hips' && seg !== 'head') {
        cx -= anchorX / anchorCount; cy -= anchorY / anchorCount; cz -= anchorZ / anchorCount;
      } else if (seg === 'head' && shoulderRef) {
        cx -= shoulderRef.x; cy -= shoulderRef.y; cz -= shoulderRef.z;
      }
      const bodyScale = curr.bodyScale || 1;
      let segVisibility = 0, segPresence = 0, segKpCount = 0;
      SEGMENTS[seg].forEach(kp => {
        const p = curr.stabilized[kp];
        if (p) { segVisibility += p.visibility ?? 0; segPresence += p.presence ?? p.visibility ?? 0; segKpCount++; }
      });
      const state = kalmans[seg].apply({
        px: cx, py: cy, pz: cz,
        visibility: segKpCount > 0 ? segVisibility / segKpCount : 0,
        presence:   segKpCount > 0 ? segPresence / segKpCount : 0,
        timestamp:  curr.time,
        bodyScale
      });
      const scaleAdj = Math.min(Math.max(bodyScale, 0.5), 2.0);
      if (lastPos[seg]) {
        const motion = Math.hypot(cx - lastPos[seg].x, cy - lastPos[seg].y, cz - lastPos[seg].z);
        const motionRate = motion / (dt || frameDuration);
        const speedInner = Math.hypot(state.vx, state.vy, state.vz);
        if (state.isStationary || (speedInner < speedThreshold * scaleAdj && motionRate < motionRateThreshold * scaleAdj)) {
          lastPos[seg] = { x: cx, y: cy, z: cz };   // ramo de pausa: sem velocidade no quadro
          return;
        }
      }
      lastPos[seg] = { x: cx, y: cy, z: cz };
      const speed = speedXYZ(state.vx, state.vy, state.vz) / scaleAdj;
      const vx = state.vx / scaleAdj, vy = state.vy / scaleAdj, vz = state.vz / scaleAdj;
      const dtClamped = Math.min(Math.max(dt, frameDuration * CLAMP_MIN_FACTOR), frameDuration * CLAMP_MAX_FACTOR);
      const accel = (speed - lastSpeed[seg]) / dtClamped;
      const jerk  = (accel - lastAccel[seg]) / dtClamped;
      const jerkNorm = jerk * (frameDuration / dtClamped);
      const isHighJerk = Math.abs(jerkNorm) >= 0.5 * fpsFactor;
      const CORE_DAMPING = (seg === 'torso' || seg === 'hips')
        ? (isHighJerk ? 0.82 : 0.65)
        : (seg === 'head') ? (isHighJerk ? 0.85 : 0.70) : 1;
      lastJerk[seg]  = jerkNorm * CORE_DAMPING;
      lastSpeed[seg] = speed;
      lastAccel[seg] = accel * CORE_DAMPING;
      _fundamentalsFrameSnapshot.segments[seg] = { vx, vy, vz, speed };
    });
    fundamentalsDetector.processFrame(_fundamentalsFrameSnapshot);
  }
  // o trecho começa sem pausa em curso (as pausas do aquecimento não contam)
  Object.keys(SEGMENTS).forEach(seg => { inactiveTime[seg] = 0; isPausing[seg] = false; });
  } else
  for (let i = 1; i <= WARMUP_FRAMES && i < processedFrames.length; i++) {
    const prev = processedFrames[i - 1];
    const curr = processedFrames[i];
    const dt   = curr.time - prev.time || frameDuration;

    Object.keys(SEGMENTS).forEach(seg => {
      const cx = curr[seg]?.x, cy = curr[seg]?.y, cz = curr[seg]?.z;
      if (cx == null || cy == null) return;

      const state = kalmans[seg].apply({
        px: cx, py: cy, pz: cz ?? 0,
        visibility: curr[seg]?.visibility ?? 1,
        presence:   curr[seg]?.presence,
        timestamp:  curr.time,
        bodyScale:  curr.bodyScale ?? 1
      });

      // Popula velocityHistory para que detectores temporais já tenham janela
      // suficiente no primeiro frame classificado.
      const speedRaw = Math.hypot(state.vx, state.vy, state.vz);
      const scaleAdj = curr.bodyScale ?? 1;
      const speed   = speedRaw / scaleAdj;
      const vx      = state.vx / scaleAdj;
      const vy      = state.vy / scaleAdj;
      const vz      = state.vz / scaleAdj;
      const vzAtt   = vz * (typeof VZ_SPEED_WEIGHT !== 'undefined' ? VZ_SPEED_WEIGHT : 1);

      segmentData[seg].velocityHistory.push({
        time: curr.time, speed, vx, vy, vz, vzAtt
      });
    });
  }

  // =============================
  // LOOP TEMPORAL
  // =============================
  // Começa após o warm-up: o primeiro frame classificado é WARMUP_FRAMES + 1.
  for (let i = Math.max(1, WARMUP_FRAMES + 1); i < processedFrames.length; i++) {
    const prev = processedFrames[i - 1];
    const curr = processedFrames[i];
    const dt   = curr.time - prev.time || frameDuration;

    // Snapshot cinemático deste frame — populado no forEach principal de
    // segmentos e consumido pelo fundamentalsDetector logo após o forEach.
    // Reset por frame garante que nenhum segmento carregue valor obsoleto.
    // Rodada 6: campo 'proxies' inicializado como null; anexado após a
    // atualização do SpatialProxyLayer abaixo (permanece null se visibilidade
    // insuficiente — detector trata graciosamente via guard interno).
    // Rodada B9: campo 'jointAngles' inicializado como null; anexado após o
    // bloco postural (usa mesmo esquema de gate por visibilidade). Consumido
    // por fundamentalsDetector.detectIsolacaoAngular; permanece null quando
    // o par de landmarks da junta correspondente está ocluído.
    const _fundamentalsFrameSnapshot = { timestamp: curr.time, segments: {}, proxies: null, jointAngles: null };

    // ── ATUALIZAÇÃO DA CAMADA ESPACIAL COMPLEMENTAR ───────────────────────
    // Executa UMA vez por frame, antes de qualquer iteração por segmento,
    // para que `lastProxies` esteja disponível a todos os segmentos do frame.
    // Landmarks: nose(0), shoulderL(11), shoulderR(12), hipL(23), hipR(24).
    // Torso e hips são midpoints entre pares — evita depender de landmark único.
    {
      const kp    = curr.stabilized;
      const nose  = kp?.[0];
      // Landmarks das orelhas (MediaPipe Pose: LEFT_EAR=7, RIGHT_EAR=8) —
      // consumidos por SpatialProxyLayer para rot_mag_ce (rotação axial cervical).
      // São OPCIONAIS: baixa visibilidade não invalida o frame para os demais
      // canais; apenas rot_mag_ce/conf_rot_ce são zerados pelo guard interno.
      const earL  = kp?.[7],  earR = kp?.[8];
      const shL   = kp?.[11], shR = kp?.[12];
      const hpL   = kp?.[23], hpR = kp?.[24];
      const minVis = 0.5;
      const ok =
        nose?.visibility > minVis &&
        shL?.visibility  > minVis && shR?.visibility  > minVis &&
        hpL?.visibility  > minVis && hpR?.visibility  > minVis;
      // Orelhas exigem gate INDIVIDUAL — só injetadas quando AMBAS visíveis.
      // O gate 'ok' geral (nose+ombros+quadris) permanece autoridade sobre a
      // atualização do proxy; earsOk apenas condiciona a inclusão do par cervical.
      const earsOk = earL?.visibility > minVis && earR?.visibility > minVis;

      if (ok) {
        const torsoMid = { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 };
        const hipsMid  = { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 };
        lastProxies = spatialProxy.update(
          {
            head: nose, torso: torsoMid, hips: hipsMid,
            shoulderL: shL, shoulderR: shR,
            hipL: hpL, hipR: hpR,
            // Rodada 8 — earL/earR só entram quando o par passa pelo gate de
            // visibilidade; caso contrário null → SpatialProxyLayer.update aplica
            // o guard interno (w_ce=0, rot_mag_ce=0, conf_rot_ce=0).
            earL: earsOk ? earL : null,
            earR: earsOk ? earR : null
          },
          curr.bodyScale || 1
        );
        proxyHistory.push({ time: curr.time, ...lastProxies });
        // Limita a 2s de histórico — janela usada por detectSagittalWavePropagation
        //const maxHist = Math.max(30, Math.round((config.fps || 30) * 2));
        const maxHist = Math.max(30, secToFrames(2.0));
        if (proxyHistory.length > maxHist) proxyHistory.shift();
            } else {
        lastProxies = null;   // visibilidade insuficiente — downstream deve ignorar
      }
    }

    // Rodada 6: anexa proxies ao snapshot do fundamentalsDetector. Executa
    // UMA vez por frame após a atualização do SpatialProxyLayer, antes do
    // loop de segmentos. Se lastProxies é null (visibilidade poor), o snapshot
    // mantém proxies:null e o detector pula silenciosamente detectWavePropagante
    // e postureGuard (backward compat via guard interno em processFrame).
    _fundamentalsFrameSnapshot.proxies = lastProxies;

    // ── PAYLOAD POSTURAL PARA O NOVO DETECTOR DE PULSOS (Rodada B4) ──────────
    // Substitui o esquema kinemático (findPulseAccents + composto axial de vy).
    // Fornece ao fundamentalsDetector os sinais posturais necessários para o
    // classificador transicional:
    //   • torsoMidY         — Y do baricentro do tronco (midpoint de shoulders
    //                         e hips, per redação original do critério: "ponto
    //                         médio torso (shoulders + hips)"). Sinal PRIMÁRIO
    //                         de estado (decisões #3.c + #8.b).
    //   • kneeAngleL/R      — ângulo articular hip↔knee↔ankle em graus, por
    //                         perna. Sinal SECUNDÁRIO transicional (decisão
    //                         #4.a: transição flexão↔extensão dispara evento).
    //                         null quando a cadeia da perna correspondente
    //                         está ocluída (fallback #7 ≡ #5 no detector).
    //   • torsoToKneeDist   — distância euclidiana 2D entre torsoMid e kneeMid.
    //                         TIE-BREAKER (decisão #5) quando os dois sinais
    //                         acima discordam. Também sinal PRIMÁRIO de fallback
    //                         quando kneeAngle está indisponível (#7 ≡ #5).
    //   • visibility        — flags booleanas por landmark-chave, permitem ao
    //                         detector aplicar a política de fallback #7 sem
    //                         reprocessar landmarks brutos.
    //
    // Convenção MediaPipe preservada: Y cresce para BAIXO. Portanto torsoMidY
    // MAIOR = tronco mais próximo do chão (aterrado); torsoMidY MENOR = tronco
    // mais alto (suspenso). O detector opera em percentil (P10/P90 rolling)
    // sobre a janela — a semântica direcional fica implícita no percentil e
    // não depende de inversão de sinal.
    //
    // Posicionamento LEXICAL obrigatório: após atribuição de proxies (linha
    // acima), antes do loop forEach de segmentos. Reusa `kp = curr.stabilized`
    // já lido pelo bloco SpatialProxyLayer — zero recomputação de acesso.
    {
      const kp = curr.stabilized;
      const minVis = 0.5;

      const shL   = kp?.[11], shR   = kp?.[12];
      const hpL   = kp?.[23], hpR   = kp?.[24];
      const knL   = kp?.[25], knR   = kp?.[26];
      const anL   = kp?.[27], anR   = kp?.[28];

      const visShL = shL?.visibility > minVis;
      const visShR = shR?.visibility > minVis;
      const visHpL = hpL?.visibility > minVis;
      const visHpR = hpR?.visibility > minVis;
      const visKnL = knL?.visibility > minVis;
      const visKnR = knR?.visibility > minVis;
      const visAnL = anL?.visibility > minVis;
      const visAnR = anR?.visibility > minVis;

      // torsoMidY: Y do midpoint de {shL, shR, hpL, hpR}. Exige AMBOS os
      // ombros e AMBOS os quadris visíveis — sem fallback unilateral porque
      // uma metade oculta enviesa o baricentro no Y (assimetria vertical do
      // dançarino em torção lateral). null se falhar.
      const torsoMidY = (visShL && visShR && visHpL && visHpR)
        ? (shL.y + shR.y + hpL.y + hpR.y) / 4
        : null;

      // kneeAngle por perna: ângulo em graus no vértice joelho, entre vetores
      // knee→hip e knee→ankle. Computado em 2D (x, y) — coerente com a
      // convenção do SpatialProxyLayer (Z é o ruidoso, descartado). Requer os
      // 3 landmarks da perna visíveis; null caso contrário (fallback #7).
      const computeKneeAngle = (hip, knee, ankle, vh, vk, va) => {
        if (!(vh && vk && va)) return null;
        const ux = hip.x - knee.x, uy = hip.y - knee.y;
        const vx = ankle.x - knee.x, vy = ankle.y - knee.y;
        const nu = Math.hypot(ux, uy), nv = Math.hypot(vx, vy);
        if (nu < 1e-9 || nv < 1e-9) return null;
        let cos = (ux * vx + uy * vy) / (nu * nv);
        // Clamp para lidar com ruído numérico que empurra |cos| ligeiramente > 1.
        if (cos > 1)  cos = 1;
        if (cos < -1) cos = -1;
        return Math.acos(cos) * 180 / Math.PI;
      };
      const kneeAngleL = computeKneeAngle(hpL, knL, anL, visHpL, visKnL, visAnL);
      const kneeAngleR = computeKneeAngle(hpR, knR, anR, visHpR, visKnR, visAnR);

      // torsoToKneeDist: distância euclidiana 2D entre torsoMid (baricentro
      // do tronco) e kneeMid (midpoint dos joelhos). Requer torsoMidY válido
      // E ao menos um joelho visível para kneeMid — se ambos joelhos visíveis,
      // midpoint; se só um, usa o único. null se torsoMid falhou OU nenhum
      // joelho visível. Serve como tie-breaker (#5) E como fallback primário
      // do sinal postural quando kneeAngle está indisponível (#7 ≡ #5).
      let torsoToKneeDist = null;
      if (torsoMidY !== null && (visKnL || visKnR)) {
        const torsoMidX = (shL.x + shR.x + hpL.x + hpR.x) / 4;
        let kneeMidX, kneeMidY;
        if (visKnL && visKnR) {
          kneeMidX = (knL.x + knR.x) / 2;
          kneeMidY = (knL.y + knR.y) / 2;
        } else if (visKnL) {
          kneeMidX = knL.x; kneeMidY = knL.y;
        } else {
          kneeMidX = knR.x; kneeMidY = knR.y;
        }
        torsoToKneeDist = Math.hypot(torsoMidX - kneeMidX, torsoMidY - kneeMidY);
      }

      // ── Rodada B5 — TRAJETÓRIA POSICIONAL 2D DOS BARICENTROS ────────────────
      // hipCenter/shoulderCenter são pontos MÉDIOS (Kalman-estabilizados) usados
      // pelo classifyArcTrajectory (fundamentalsDetector B5) para:
      //   • confirmar balanços em arco lateral (subtipo aterrado/suspenso)
      //   • vetar pulsos quando o quadril descreve arco X-dominante pronunciado
      // Exigem AMBOS os ombros / AMBOS os quadris visíveis (mesmo gate de
      // torsoMidY — assimetria unilateral enviesa o baricentro em X). null se
      // falhar; classifyArcTrajectory trata null como "amostra ausente na janela".
      const hipCenter = (visHpL && visHpR)
        ? { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 }
        : null;
      const shoulderCenter = (visShL && visShR)
        ? { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 }
        : null;

            _fundamentalsFrameSnapshot.postural = {
        torsoMidY,
        kneeAngleL,
        kneeAngleR,
        torsoToKneeDist,
        // Rodada B5 — canal posicional 2D (adicionado; consumidores anteriores
        // ignoram silenciosamente por não referenciar as novas chaves).
        hipCenter,
        shoulderCenter,
        visibility: {
          shoulders: visShL && visShR,
          hips:      visHpL && visHpR,
          kneeL: visKnL, kneeR: visKnR,
          ankleL: visAnL, ankleR: visAnR
        }
      };
    }

    // ── ÂNGULOS ARTICULARES DE MEMBROS SUPERIORES (Rodada B9) ────────────────
    // Payload para fundamentalsDetector.detectIsolacaoAngular. Consumido para
    // isolação angular (categoria 4 da taxonomia — tutting grosso: cotovelo,
    // pulso, ombro por lado). Tutting FINO de dedos individuais está fora do
    // escopo por limitação de pipeline (MediaPipe Pose expõe só 3 pontos/mão:
    // pinky_MCP/index_MCP/thumb_CMC — sem juntas de falanges).
    //
    // Bloco INDEPENDENTE do postural: faz sua própria leitura de landmarks e
    // aplica gate por visibilidade individual. Cada junta é null quando
    // qualquer um dos 3 landmarks que a definem está ocluído (visibility ≤
    // minVis). Detector trata null como "junta não observada" — subtipo
    // correspondente não dispara nesse frame, sem invalidar as outras juntas.
    //
    // Landmarks MediaPipe Pose usados:
    //   SHOULDER: 11(L), 12(R)   ELBOW: 13(L), 14(R)   WRIST: 15(L), 16(R)
    //   INDEX_MCP: 19(L), 20(R)  HIP:  23(L), 24(R)
    //
    // Definição dos ângulos (em graus, calculados em 2D — Z é ruidoso):
    //   elbow_θ    = ∠ em ELBOW entre (ELBOW→SHOULDER) e (ELBOW→WRIST)
    //                Estende (180°) ↔ flexiona (0°).
    //   wrist_θ    = ∠ em WRIST entre (WRIST→ELBOW) e (WRIST→INDEX_MCP)
    //                Alinhado com antebraço (180°) ↔ flexionado (0°).
    //   shoulder_θ = ∠ em SHOULDER entre (SHOULDER→HIP) e (SHOULDER→ELBOW)
    //                Braço abaixado (0°) ↔ braço horizontal (90°) ↔ acima (180°).
    {
      const kp = curr.stabilized;
      const shL = kp?.[11], shR = kp?.[12];
      const elL = kp?.[13], elR = kp?.[14];
      const wrL = kp?.[15], wrR = kp?.[16];
      const ixL = kp?.[19], ixR = kp?.[20];
      const hpL = kp?.[23], hpR = kp?.[24];
      const minVis = 0.5;

      // Ângulo em GRAUS no vértice V formado por (V→A) e (V→B). Reusa o padrão
      // canônico do projeto (idêntico ao computeKneeAngle acima) — 2D, clamp de
      // cos para lidar com ruído numérico. Retorna null se qualquer landmark
      // falha visibility ou se os vetores são degenerados.
      const angleAtVertex = (A, V, B, vA, vV, vB) => {
        if (!(vA && vV && vB)) return null;
        const ux = A.x - V.x, uy = A.y - V.y;
        const wx = B.x - V.x, wy = B.y - V.y;
        const nu = Math.hypot(ux, uy), nw = Math.hypot(wx, wy);
        if (nu < 1e-9 || nw < 1e-9) return null;
        let cos = (ux * wx + uy * wy) / (nu * nw);
        if (cos > 1)  cos = 1;
        if (cos < -1) cos = -1;
        return Math.acos(cos) * 180 / Math.PI;
      };

      const vis = pt => (pt?.visibility ?? 0) > minVis;

      _fundamentalsFrameSnapshot.jointAngles = {
        elbow_left:     angleAtVertex(shL, elL, wrL, vis(shL), vis(elL), vis(wrL)),
        elbow_right:    angleAtVertex(shR, elR, wrR, vis(shR), vis(elR), vis(wrR)),
        wrist_left:     angleAtVertex(elL, wrL, ixL, vis(elL), vis(wrL), vis(ixL)),
        wrist_right:    angleAtVertex(elR, wrR, ixR, vis(elR), vis(wrR), vis(ixR)),
        shoulder_left:  angleAtVertex(hpL, shL, elL, vis(hpL), vis(shL), vis(elL)),
        shoulder_right: angleAtVertex(hpR, shR, elR, vis(hpR), vis(shR), vis(elR))
      };
    }

    // Candidato a hit do frame — o segmento de maior jerk vira a origem da contração.
    // Resetado a cada frame; consumido após o loop de segmentos.
    let hitCandidate = null;

    // Candidato a pull por cadeia — coleta quais segmentos da cadeia dispararam no
    // frame para classificar o puxão em unilateral (esq/dir) ou bilateral (duplo).
    // Resetado a cada frame; consumido após o loop de segmentos.
    const pullFrame = {
      arms: { left: false, right: false, global: false },
      legs: { left: false, right: false, global: false },
    };

    // Candidato a whip por cadeia — mesma estrutura do pullFrame.
    // Classifica o chicote em unilateral (esq/dir) ou bilateral coordenado (duplo).
    const whipFrame = {
      arms: { left: false, right: false, global: false },
      legs: { left: false, right: false, global: false },
    };

    // Candidato a slash — duas cadeias bilaterais (arms, legs).
    // Classifica o slash em unilateral (esq/dir) ou bilateral coordenado (duplo).
    const slashFrame = {
      arms: { left: false, right: false, global: false },
      legs: { left: false, right: false, global: false },
    };

    // Candidato a thrust por cadeia — mesma estrutura do pullFrame (duas cadeias, sem head).
    // Classifica a furada em unilateral (esq/dir) ou bilateral coordenada (duplo).
    const thrustFrame = {
      arms: { left: false, right: false, global: false },
      legs: { left: false, right: false, global: false },
    };

    // Candidato a punch — cadeia ÚNICA (arms). Socos são exclusivamente de braço.
    // Classifica o soco em unilateral (esq/dir) ou duplo simultâneo (ambos os punhos).
    const punchFrame = { left: false, right: false, global: false };

    // Candidato a elbow — apenas laterais (arms global NÃO é elegível para cotovelada).
    // Sem campo global: elbowDouble surge só de ambos os cotovelos no mesmo frame.
    const elbowFrame = { left: false, right: false };

    // Candidato a kick — cadeia ÚNICA (legs), análogo ao punch. Global elegível.
    // Classifica o chute em unilateral (esq/dir) ou duplo simultâneo (ambas as pernas).
    const kickFrame = { left: false, right: false, global: false };

    // Candidato a circular (Explosivo) por cadeia — duas cadeias (arms, legs).
    // circularDouble = círculo bilateral coordenado (molinete duplo, windmill).
    const circularFrame = {
      arms: { left: false, right: false, global: false },
      legs: { left: false, right: false, global: false },
    };

    // Candidato a pull por cadeia — prioriza o segmento lateral sobre o global,
    // evitando que 'arms'/'legs' (iterados primeiro) creditem o pull sem lado.
    //const pullCandidate = { arms: null, legs: null };

    // [CORREÇÃO C] Pré-computa posição média dos ombros no frame atual
    // para relativizar a cabeça frame a frame.
    let shoulderRefX = 0, shoulderRefY = 0, shoulderRefZ = 0, shoulderRefCount = 0;
    [11, 12].forEach(idx => {
      const p = curr.stabilized[idx];
      if (p?.visibility > 0.5) {
        shoulderRefX += p.x;
        shoulderRefY += p.y;
        shoulderRefZ += (p.z ?? 0);
        shoulderRefCount++;
      }
    });
    // Referencial bruto do frame: null quando ambos os ombros estão ocluídos.
    const shoulderRefRaw = shoulderRefCount > 0
      ? { x: shoulderRefX / shoulderRefCount,
          y: shoulderRefY / shoulderRefCount,
          z: shoulderRefZ / shoulderRefCount }
      : null;

    // Média móvel (janela 5) de shoulderRef — suaviza jitter do MediaPipe nos
    // ombros, que de outro modo contamina o cx/cy/cz relativizado da cabeça.
    // `_shoulderRefBuffer` já está declarado no escopo da função (linha 1068),
    // fora do loop temporal — persiste entre frames. Correto.
    //
    // GUARDA DE OCLUSÃO: sem ela, o buffer retém os últimos 5 valores válidos
    // indefinidamente e `shoulderRef` jamais volta a ser null — a cabeça passaria
    // a ser relativizada contra um referencial CONGELADO durante a oclusão,
    // inflando artificialmente a velocidade de `head` sob translação global.
    // Após 5 frames consecutivos sem ombros, o buffer é esvaziado e o
    // comportamento degrada graciosamente para o modo absoluto (shoulderRef = null).
    if (shoulderRefRaw) {
      _shoulderRefMissStreak = 0;
      _shoulderRefBuffer.push(shoulderRefRaw);
      if (_shoulderRefBuffer.length > 5) _shoulderRefBuffer.shift();
    } else if (++_shoulderRefMissStreak > 5) {
      _shoulderRefBuffer.length = 0;
    }

    const n = _shoulderRefBuffer.length;
    const shoulderRef = n > 0
      ? {
          x: _shoulderRefBuffer.reduce((s, e) => s + e.x, 0) / n,
          y: _shoulderRefBuffer.reduce((s, e) => s + e.y, 0) / n,
          z: _shoulderRefBuffer.reduce((s, e) => s + e.z, 0) / n,
        }
      : null;
    // ── PRÉ-COMPUTA REFERENCIAL DOS PÉS (tornozelos 27, 28) ─────────────────
    // Análogo a shoulderRef, mas serve para relativizar torso e hips.
    // Racional semântico: os pés são a base física de translação corporal
    // no espaço. Durante isolamento genuíno (chest pop, hip drop com pés
    // estáveis), footRef é ~constante → relSpeed ≈ speed absoluto.
    // Durante locomoção (caminhada, corrida, salto), footRef segue o
    // deslocamento global → subtração expõe o movimento próprio de torso/hips.
    //
    // Fallback: se ambos tornozelos ocluídos, footRef = null e o bloco de
    // subtração a jusante degrada graciosamente para o comportamento absoluto
    // atual (torso/hips permanecem no referencial da câmera).
    let footRefX = 0, footRefY = 0, footRefZ = 0, footRefCount = 0;
    [27, 28].forEach(idx => {
      const p = curr.stabilized[idx];
      if (p?.visibility > 0.5) {
        footRefX += p.x;
        footRefY += p.y;
        footRefZ += (p.z ?? 0);
        footRefCount++;
      }
    });
    const footRef = footRefCount > 0
      ? { x: footRefX / footRefCount,
          y: footRefY / footRefCount,
          z: footRefZ / footRefCount }
      : null;

      // ── VELOCIDADE DO REFERENCIAL DOS PÉS ─────────────────────────────────
    // Diferença finita entre footRef atual e anterior. É a componente de
    // translação global que será subtraída dos vetores de torso e hips a
    // jusante do Kalman (não altera a entrada do Kalman — mantém retrocompat).
    //
    // Se qualquer um dos frames tem pés ocluídos (footRef null), footVel = null
    // → o bloco de relativização a jusante degrada para speed absoluto.
    let footVel = null;
    if (footRef && lastFootRef && lastFootRefTime !== null) {
      const dtFoot = Math.max(curr.time - lastFootRefTime, 1e-6);
      footVel = {
        vx: (footRef.x - lastFootRef.x) / dtFoot,
        vy: (footRef.y - lastFootRef.y) / dtFoot,
        vz: (footRef.z - lastFootRef.z) / dtFoot
      };
    }
    // Atualiza estado para o próximo frame (só se pés visíveis neste frame).
    if (footRef) {
      lastFootRef = footRef;
      lastFootRefTime = curr.time;
    }

    // Rodada J1: anexa footVel ao snapshot do fundamentalsDetector. Consumido
    // EXCLUSIVAMENTE pelo veto de salto no detector de pulsos (helper
    // _isJumpAroundPeak). Quando footVel é null (tornozelos ocluídos ou primeiro
    // frame após oclusão), o detector aplica fallback permissivo D4a e aceita
    // todos os picos como pulso — retrocompat. Posicionamento LEXICAL obrigatório:
    // após a atribuição condicional de footVel (linhas 2926–2934) — mover para
    // antes disso viola a TDZ do `let footVel` e dispara ReferenceError.
    _fundamentalsFrameSnapshot.footVel = footVel;

      // ─── DEPOIS ──────────────────────────────────────────────────────────────────

      // ── PRÉ-CÁLCULO DE SPEED DO QUADRIL PARA O FRAME ATUAL ──────────────────
      // Problema: dentro do forEach de segmentos, a ordem de iteração é
      // head → torso → hips → arms → ...
      // Quando torso é processado, hips ainda não rodou o Kalman neste frame.
      // Qualquer leitura de hipHist[last].speed dentro dos guards de torso
      // retorna o speed de hips do frame anterior — potencialmente defasado.
      //
      // Solução: calcula o speed de hips uma vez, antes do forEach de segmentos,
      // usando os mesmos keypoints e a mesma lógica de centroide do loop principal.
      // O resultado (currentFrameHipSpeed) é passado como parâmetro adicional
      // às conditions de EFFORT_LEVELS, substituindo a leitura do histórico.
      //
      // Quando hips está occluded neste frame (count === 0), currentFrameHipSpeed
      // cai para o último valor conhecido do histórico — mesma semântica do código
      // original, mas explicitamente documentada.
      let currentFrameHipSpeed = 0;
      {
        let hSumX = 0, hSumY = 0, hSumZ = 0, hCount = 0;
        SEGMENTS['hips'].forEach(kp => {
          const p0 = prev.stabilized[kp];
          const p1 = curr.stabilized[kp];
          if (p0?.visibility > 0.5 && p1?.visibility > 0.5) {
            hSumX += p1.x; hSumY += p1.y; hSumZ += (p1.z ?? 0); hCount++;
          }
        });

        // DEPOIS — no bloco if (hCount > 0):
        if (hCount > 0) {
          const hCx = hSumX / hCount;
          const hCy = hSumY / hCount;
          const hCz = hSumZ / hCount;
          // Estima speed sem avançar o Kalman
          const hipHist = segmentData['hips'].velocityHistory;
          if (hipHist.length > 0) {
            const lastH = hipHist[hipHist.length - 1];
            const prevFrame = processedFrames[i - 1];
            const prevHips = SEGMENTS['hips'].reduce((acc, kp) => {
              const p = prevFrame.stabilized[kp];
              if (p?.visibility > 0.5) { acc.x += p.x; acc.y += p.y; acc.n++; }
              return acc;
            }, { x: 0, y: 0, n: 0 });
            if (prevHips.n > 0) {
              const dx = hCx - prevHips.x / prevHips.n;
              const dy = hCy - prevHips.y / prevHips.n;
              currentFrameHipSpeed = Math.hypot(dx, dy) / (dt || frameDuration);
            } else {
              currentFrameHipSpeed = lastH.speed;
            }
          }
          // NÃO chamar kalmans['hips'].apply() aqui
        }
      }

      // ── PRÉ-CÁLCULO DE VETOR DE TORSO PARA O FRAME ATUAL ─────────────────────
      // Mesma motivação de currentFrameHipSpeed (l. ~2341): head é iterado ANTES
      // de torso no forEach de segmentos (ordem head → torso → hips → arms → ...).
      // Sem este pré-cálculo, isHeadKineticallyExpressive lê o torso do frame t−1
      // quando checa cosAngle(head, torso) — introduzindo defasagem de 1 frame
      // (~33ms @30fps) que pode inverter o resultado do guard em gestos rápidos.
      //
      // Só é usado como fallback: se o histórico de torso ainda estiver vazio
      // (primeiros frames), o helper cai para o comportamento anterior.
      currentFrameTorsoVec = null;      // reset por frame (declarada no escopo da função)
      currentFrameTorsoSpeed = 0;
      {
        let tSumX = 0, tSumY = 0, tCount = 0;
        let tSumXPrev = 0, tSumYPrev = 0;
        SEGMENTS['torso'].forEach(kp => {
          const p0 = prev.stabilized[kp];
          const p1 = curr.stabilized[kp];
          if (p0?.visibility > 0.5 && p1?.visibility > 0.5) {
            tSumX += p1.x; tSumY += p1.y;
            tSumXPrev += p0.x; tSumYPrev += p0.y;
            tCount++;
          }
        });
        if (tCount > 0 && dt > 0) {
          const cx = tSumX / tCount, cy = tSumY / tCount;
          const cxP = tSumXPrev / tCount, cyP = tSumYPrev / tCount;
          const vx = (cx - cxP) / dt;
          const vy = (cy - cyP) / dt;
          currentFrameTorsoVec = { vx, vy };
          currentFrameTorsoSpeed = Math.hypot(vx, vy);
        }
      }

      // ── FLAG DE ONDA ATIVA NO CORE (frame atual) ─────────────────────────────
      // Consumido por limbCouplingRegime abaixo. Calculado uma vez por frame para
      // evitar recomputação por segmento. Considera três canais complementares:
      //   1. propagação vy na cadeia spine (detectBodyWavePropagation)
      //   2. propagação sagital em profundidade (detectSagittalWavePropagation)
      //   3. sinuosidade local em torso OU hips (detectSinuous)
      //   4. curvatura circular em torso OU hips (detectFluidCircular)
      // Semântica: qualquer sinal de ondulação/circularidade no core é suficiente
      // para ativar o gate; a decisão fina fica com limbCouplingRegime via cos/ratio.
      const _torsoVHist = segmentData['torso']?.velocityHistory;
      const _hipsVHist  = segmentData['hips']?.velocityHistory;
      const _sinTorso   = _torsoVHist
        ? detectSinuous(_torsoVHist, secToFrames(gestureWindows.sinuous), 'torso')
        : false;
      const _sinHips    = _hipsVHist
        ? detectSinuous(_hipsVHist, secToFrames(gestureWindows.sinuous), 'hips')
        : false;
      const _circTorso  = !_sinTorso && _torsoVHist
        ? detectFluidCircular(_torsoVHist, gestureWindows.arc, 'torso')
        : false;
      const _circHips   = !_sinHips  && _hipsVHist
        ? detectFluidCircular(_hipsVHist, gestureWindows.arc, 'hips')
        : false;
      const _spineProp  = detectBodyWavePropagation('spine');
      const _sagProp    = detectSagittalWavePropagation();

      const coreIsWaveActive = _sinTorso || _sinHips || _circTorso || _circHips
                            || _spineProp || _sagProp;
      
      Object.keys(SEGMENTS).forEach(seg => {
        let sumX = 0, sumY = 0, sumZ = 0, count = 0;

        SEGMENTS[seg].forEach(kp => {
          const p0 = prev.stabilized[kp];
          const p1 = curr.stabilized[kp];
          if (p0?.visibility > 0.5 && p1?.visibility > 0.5) {
            sumX += p1.x;
            sumY += p1.y;
            sumZ += (p1.z ?? 0);
            count++;
          }
        });

        if (!count) {
          inactiveTime[seg] += dt;
          return;
        }

        segmentData[seg].frames++;

        let cx = sumX / count;
        let cy = sumY / count;
        let cz = sumZ / count;

        // Estabilização por referencial canônico do tronco
        // Remove translação global (câmera em movimento, deslocamento cênico)
        // Ancora em ombros + quadril — pontos mais estáveis entre frames
        const anchorIndices = [11, 12, 23, 24];
        let anchorX = 0, anchorY = 0, anchorZ = 0, anchorCount = 0;
        anchorIndices.forEach(idx => {
          const p = curr.stabilized[idx];
          if (p?.visibility > 0.6) {
            anchorX += p.x; anchorY += p.y;
            anchorZ += (p.z ?? 0); anchorCount++;
          }
        });
        // Só aplica estabilização se âncoras suficientes — evita corrupção por oclusão
        if (anchorCount >= 3 && seg !== 'torso' && seg !== 'hips' && seg !== 'head') {
          // Torso e hips não são relativizados — eles SÃO o referencial
          // Demais segmentos (arms/legs/sub-segmentos): posição relativa ao core [11,12,23,24]
          cx -= anchorX / anchorCount;
          cy -= anchorY / anchorCount;
          cz -= anchorZ / anchorCount;
        }
        // ── Relativização de head ao referencial de ombros ───────────────────
        // Consome shoulderRef (calculado logo antes do forEach de segmentos).
        // Sem essa subtração, o campo relSpeed registrado abaixo permanece igual
        // à speed absoluta — contradizendo os comentários em torno de
        // entry.relSpeed e do detector HIT (headEligible).
        // Head deve ser relativizada aos OMBROS (não ao core completo) para que:
        //   • Um giro de tronco não arraste head na leitura relativa.
        //   • Uma translação global desloque ombros e head juntos — subtrair
        //     shoulderRef zera essa componente comum.
        // Consequência: relSpeed de head passa a refletir movimento cervical
        // isolado; isHeadKineticallyExpressive endurece automaticamente pelo
        // gate relSpeed > 0.02, e o cosAngle passa a operar sobre vetores
        // efetivamente relativos.
        else if (seg === 'head' && shoulderRef) {
          cx -= shoulderRef.x;
          cy -= shoulderRef.y;
          cz -= shoulderRef.z;
        }

      const bodyScale = curr.bodyScale || 1;

      // Visibility e presence médios do segmento — agrega dos keypoints constituintes
      let segVisibility = 0, segPresence = 0, segKpCount = 0;
      SEGMENTS[seg].forEach(kp => {
        const p = curr.stabilized[kp];
        if (p) {
          segVisibility += p.visibility ?? 0;
          segPresence   += p.presence   ?? p.visibility ?? 0; // fallback: usa visibility
          segKpCount++;
        }
      });
      const avgVisibility = segKpCount > 0 ? segVisibility / segKpCount : 0;
      const avgPresence   = segKpCount > 0 ? segPresence   / segKpCount : 0;

      const state = kalmans[seg].apply({
        px: cx, py: cy, pz: cz,
        visibility: avgVisibility, // ← real, não mais constante 1
        presence:   avgPresence,   // ← novo campo para R dinâmico
        timestamp:  curr.time,
        bodyScale
      });

      // ── FATOR DE AJUSTE DE ESCALA CORPORAL (P7 / P8 / P9 corrigidos) ──────────
      // scaleAdj compensa a distância à câmera nos limiares de classificação.
      // Corpo próximo (bodyScale alto) → velocidades absolutas maiores para o mesmo
      // gesto físico → limiares aumentam proporcionalmente para não superclassificar.
      // Corpo distante (bodyScale baixo) → limiares diminuem para não subclassificar.
      // Clamp em [0.5, 2.0] evita compensações extremas em frames com bodyScale anômalo.
      const scaleAdj = Math.min(Math.max(bodyScale, 0.5), 2.0);

      // ── DETECÇÃO DE PAUSA POR INATIVIDADE ────────────────────────
      if (lastPos[seg]) {
        const motion = Math.hypot(
          cx - lastPos[seg].x,
          cy - lastPos[seg].y,
          cz - lastPos[seg].z
        );

        // Taxa de deslocamento (u/s) — dimensionalmente análoga a speedInner.
        // Substitui a comparação `motion < motionThreshold` (u/frame, fps-dependente):
        // sob captura ideal, per-frame `motion` escala com dt=1/fps, produzindo
        // superdetecção de pausa em fps alto e subdetecção em fps baixo.
        // `motionRateThreshold` = motionThreshold × 30 preserva o comportamento
        // calibrado a 30 fps e torna o gatilho fps-invariante.
        const motionRate = motion / (dt || frameDuration);

        const speedInner = Math.hypot(state.vx, state.vy, state.vz);

        if (state.isStationary || (speedInner < speedThreshold * scaleAdj && motionRate < motionRateThreshold * scaleAdj)) {
          console.log('Estado da Velocidade: '+ state.isStationary);
          // Grava velocidade pré-pausa apenas na transição (inactiveTime ainda é 0)
          //if (inactiveTime[seg] === 0) {
          const inPause = state.isStationary || motionRate < motionRateThreshold;
          if (inPause) {
            segmentData[seg]._prePauseSpeed = lastSpeed[seg];  // velocidade do frame anterior
          }

          inactiveTime[seg] += dt;
          //console.log('Valor da última pausa detectada: '+ inactiveTime[seg]);

          // SUBSTITUIR POR:
          // ── RAMO: corpo em pausa ─────────────────────────────────────────────
          if (inactiveTime[seg] >= PAUSE_LONG_LIMIT) {
            // ► PAUSA LONGA (> 5 s) — dispara apenas uma vez por pausa
            if (!segmentData[seg]._pauseFiredMid) {   // _pauseFiredMid garante que mid já foi contado
              // mid também ainda não foi: conta ambos na transição tardia
              if (!segmentData[seg]._pauseFiredMicro) {
                  // Peso de pausa escalonado por subtipo (apenas torso e hips; demais usam peso fixo da tabela)
                  // Subtipo identificado pelo ramo em que o código se encontra:
                  //   PAUSE_MICRO_LIMIT → multiplicador 0.4 (micro-pausa, pode ser inatividade não intencional)
                  //   PAUSE_MID_LIMIT   → multiplicador 0.7 (pausa expressiva confirmada)
                  //   PAUSE_LONG_LIMIT  → multiplicador 1.0 (freeze prolongado, alto valor coreográfico)

                  if (!isCoreCooccurrence(seg, segmentData)) {
                    //segmentData[seg].effortCounts['Pausas']++;
                    // Acumula peso fracionado para torso e hips
                    if (seg === 'torso' || seg === 'hips') {
                      const pauseSubtypeMultiplier =
                        inactiveTime[seg] >= PAUSE_LONG_LIMIT  ? 1.0 :
                        inactiveTime[seg] >= PAUSE_MID_LIMIT   ? 0.7 : 0.4;
                      segmentData[seg].effortPauseWeighted += pauseSubtypeMultiplier;
                    }
                  }
                 /*const { block: pauseBlocked } = coreCooccurrenceGuard(seg, segmentData);
                  if (!pauseBlocked) {
                    segmentData[seg].effortCounts['Pausas']++;
                    const increment = calcPauseWeightedIncrement(
                      seg, segmentData,
                      //segmentWeights['Pausas'],
                      segmentData[seg].effortPauseWeighted,
                      inactiveTime[seg],
                      PAUSE_MICRO_LIMIT, PAUSE_MID_LIMIT, PAUSE_LONG_LIMIT
                    );
                    segmentData[seg].effortPauseWeighted += increment;
                  }*/
                  segmentData[seg]._pauseFiredMicro = true;
              }
              segmentData[seg].pauseEvents.mid++;
              segmentData[seg]._pauseFiredMid = true;
            }
            // A pausa longa é uma transição incremental: conta mid→long apenas 1x
            if (segmentData[seg]._pauseSubtype !== 'long') {
              segmentData[seg].pauseEvents.long++;
              segmentData[seg].impactCounts.pauseLong++;   // ← espelho
              segmentData[seg]._pauseSubtype = 'long';
            }

            segmentData[seg].counts['Em Pausa']++;
            segmentData[seg].totalPauseTime += dt;
            isPausing[seg] = true;
            lastPos[seg] = { x: cx, y: cy, z: cz };
            return;

          } else if (inactiveTime[seg] >= PAUSE_MID_LIMIT) {
            // ► PAUSA (2 s – 5 s)
            if (!segmentData[seg]._pauseFiredMicro) {
              // Peso de pausa escalonado por subtipo (apenas torso e hips; demais usam peso fixo da tabela)
              // Subtipo identificado pelo ramo em que o código se encontra:
              //   PAUSE_MICRO_LIMIT → multiplicador 0.4 (micro-pausa, pode ser inatividade não intencional)
              //   PAUSE_MID_LIMIT   → multiplicador 0.7 (pausa expressiva confirmada)
              //   PAUSE_LONG_LIMIT  → multiplicador 1.0 (freeze prolongado, alto valor coreográfico)

              if (!isCoreCooccurrence(seg, segmentData)) {
                //segmentData[seg].effortCounts['Pausas']++;
                // Acumula peso fracionado para torso e hips
                if (seg === 'torso' || seg === 'hips') {
                  const pauseSubtypeMultiplier =
                    inactiveTime[seg] >= PAUSE_LONG_LIMIT  ? 1.0 :
                    inactiveTime[seg] >= PAUSE_MID_LIMIT   ? 0.7 : 0.4;
                  segmentData[seg].effortPauseWeighted += pauseSubtypeMultiplier;
                }
              }
             /*const { block: pauseBlocked } = coreCooccurrenceGuard(seg, segmentData);
              if (!pauseBlocked) {
                segmentData[seg].effortCounts['Pausas']++;
                const increment = calcPauseWeightedIncrement(
                  seg, segmentData,
                  //segmentWeights['Pausas'],
                  segmentData[seg].effortPauseWeighted,
                  inactiveTime[seg],
                  PAUSE_MICRO_LIMIT, PAUSE_MID_LIMIT, PAUSE_LONG_LIMIT
                );
                segmentData[seg].effortPauseWeighted += increment;
              }*/
              segmentData[seg]._pauseFiredMicro = true;
            }
            if (!segmentData[seg]._pauseFiredMid) {
              segmentData[seg].pauseEvents.mid++;
              segmentData[seg].impactCounts.pauseMid++;    // ← espelho
              segmentData[seg]._pauseFiredMid = true;
              segmentData[seg]._pauseSubtype  = 'mid';

              // pausa habitada (mesma lógica anterior)
              const INHABITED_SPEED_PRIOR = 0.12;
              if (segmentData[seg]._prePauseSpeed >= INHABITED_SPEED_PRIOR) {
                segmentData[seg].inhabitedPauseTime  += inactiveTime[seg];
                segmentData[seg].inhabitedPauseCount += 1;
              }
            }

            segmentData[seg].counts['Em Pausa']++;
            segmentData[seg].totalPauseTime += dt;
            isPausing[seg] = true;
            lastPos[seg] = { x: cx, y: cy, z: cz };
            return;

          } else if (inactiveTime[seg] >= PAUSE_MICRO_LIMIT) {
            // ► MICRO PAUSA (0.35 s – 2 s) — equivalente ao antigo pauseDramaticLimit
            if (!segmentData[seg]._pauseFiredMicro) {
              // Peso de pausa escalonado por subtipo (apenas torso e hips; demais usam peso fixo da tabela)
              // Subtipo identificado pelo ramo em que o código se encontra:
              //   PAUSE_MICRO_LIMIT → multiplicador 0.4 (micro-pausa, pode ser inatividade não intencional)
              //   PAUSE_MID_LIMIT   → multiplicador 0.7 (pausa expressiva confirmada)
              //   PAUSE_LONG_LIMIT  → multiplicador 1.0 (freeze prolongado, alto valor coreográfico)

              if (!isCoreCooccurrence(seg, segmentData)) {
                //segmentData[seg].effortCounts['Pausas']++;
                // Acumula peso fracionado para torso e hips
                if (seg === 'torso' || seg === 'hips') {
                  const pauseSubtypeMultiplier =
                    inactiveTime[seg] >= PAUSE_LONG_LIMIT  ? 1.0 :
                    inactiveTime[seg] >= PAUSE_MID_LIMIT   ? 0.7 : 0.4;
                  segmentData[seg].effortPauseWeighted += pauseSubtypeMultiplier;
                }
              }
             /*const { block: pauseBlocked } = coreCooccurrenceGuard(seg, segmentData);
              if (!pauseBlocked) {
                segmentData[seg].effortCounts['Pausas']++;
                const increment = calcPauseWeightedIncrement(
                  seg, segmentData,
                  //segmentWeights['Pausas'],
                  segmentData[seg].effortPauseWeighted,
                  inactiveTime[seg],
                  PAUSE_MICRO_LIMIT, PAUSE_MID_LIMIT, PAUSE_LONG_LIMIT
                );
                segmentData[seg].effortPauseWeighted += increment;
              }*/
              segmentData[seg].pauseEvents.micro++;
              segmentData[seg].impactCounts.pauseMicro++;  // ← espelho direto
              segmentData[seg]._pauseFiredMicro = true;
              segmentData[seg]._pauseSubtype    = 'micro';
              hasFiredPauseDramatic[seg] = true;  // ← mantém compatibilidade com guard de EFFORT_LEVELS
            }
          }

          isPausing[seg] = true;
          lastPos[seg] = { x: cx, y: cy, z: cz };
          return;

        } else {
          // ── RAMO: retomada de movimento ──────────────────────────────────
          const wasPausing = isPausing[seg];

          segmentData[seg]._prePauseSpeed = lastSpeed[seg];
          inactiveTime[seg] = 0;
          isPausing[seg]    = false;
          hasFiredPauseDramatic[seg] = false;

          // ── PERSISTÊNCIA DE FLUIDOS/PESADO ───────────────────────────────────────
          // Conta quantos frames consecutivos o segmento satisfez as condições de Fluidos
          // ou Pesado/Denso. A classificação só é confirmada após FLUID_PERSIST_FRAMES
          // consecutivos, evitando que frames de transição ou de fronteira de aceleração
          // alternem entre as duas categorias frame a frame.
          //segmentData[seg]._fluidConsec  = 0;   // frames consecutivos satisfazendo Fluidos
          //segmentData[seg]._heavyConsec  = 0;   // frames consecutivos satisfazendo Pesado
          //segmentData[seg]._lastConfirmedEffort = null;  // última categoria confirmada pelo gate
          
          // ── CONSISTÊNCIA DIRECIONAL PARA LEVES ───────────────────────────────────
          // Registra o sinal (positivo/negativo) do eixo dominante nos últimos frames
          // para distinguir micro-movimento intencional (sinal consistente) de ruído
          // residual do Kalman (sinal que alterna aleatoriamente).
          // _lightDirSignX/Y: último sinal registrado em cada eixo (+1, -1 ou 0)
          // _lightDirConsec: quantos frames consecutivos o sinal dominante foi mantido
          segmentData[seg]._lightDirSignX  = 0;
          segmentData[seg]._lightDirSignY  = 0;
          segmentData[seg]._lightDirConsec = 0;

          // Reset dos flags de subtipo ao retomar movimento
          segmentData[seg]._pauseFiredMicro = false;
          segmentData[seg]._pauseFiredMid   = false;
          segmentData[seg]._pauseSubtype    = null;

          //console.log('RAMO FINAL: retomada de movimento...' +isPausing[seg]);

          if (speedInner < verySlowThreshold && !wasPausing) {
            segmentData[seg].verySlowTime  += dt;
            segmentData[seg].verySlowAccum += dt;
            /*if (segmentData[seg].verySlowAccum >= 1.0) {
              segmentData[seg].counts['Muito Lento']++;
              segmentData[seg].verySlowAccum = 0;
            }*/
          }
        }
      }

      lastPos[seg] = { x: cx, y: cy, z: cz };

      // ── VELOCIDADES E DERIVADAS ────────────────────────────────
      // speedRaw: velocidade em coordenadas originais MediaPipe (sem escala).
      // speed: velocidade normalizada por distância à câmera — usada em todas as
      // classificações de esforço para que o mesmo gesto físico produza o mesmo
      // valor independentemente de o corpo estar próximo ou distante (P7/P8 corrigidos).
      //const speedRaw = Math.hypot(state.vx, state.vy, state.vz);
      //SUBSTITUIR POR:
      const speedRaw = speedXYZ(state.vx, state.vy, state.vz);
      const speed    = speedRaw / scaleAdj;   // ← normalização a jusante do Kalman
      const vx       = state.vx / scaleAdj;
      const vy       = state.vy / scaleAdj;
      const vz       = state.vz / scaleAdj;  // vz real (para detectores que comparam dominância)
      const vzAtt    = vz * VZ_SPEED_WEIGHT;  // PATCH Z: vz atenuado para speed/jerk/detectLinear
      const absVx    = Math.abs(vx);
      const absVy    = Math.abs(vy);
      const xySpeed  = Math.hypot(vx, vy);

      // Atualiza histórico de velocidade
      // [CORREÇÃO C] Para head: registra relSpeed (já é relativo pois cx/cy/cz
      // foram relativizados antes do Kalman). Campo relSpeed usado por headEligibleCond.
      //
      // CORREÇÃO GRÁFICO OSCILAÇÕES: velocityHistory é mantido completo (sem shift)
      // para que o oscillationData cubra todo o período de análise.
      // O buffer curto de detecção (detectBuffer) é separado e continua sendo truncado.
      const vHistArr = segmentData[seg].velocityHistory;

      // DEPOIS (entry declarado ANTES de qualquer mutação/push):
      // Campos absolutos do frame. `vzAtt` é OBRIGATÓRIO aqui — não é opcional:
      // detectHit (linha 313), detectLinear e detectThrust leem `f.vzAtt`
      // diretamente das entries do histórico. A versão comentada em "ANTES"
      // omitia vzAtt; replicá-la produziria `undefined` → NaN silencioso nos
      // detectores (pior que o crash, pois não gera log).
      const entry = { time: curr.time, speed, vx, vy, vz, vzAtt };
      // ANTES (entry no velocityHistory):
      //   const entry = { time: curr.time, speed, vx, vy, vz };
      // ── RELATIVIZAÇÃO PÓS-KALMAN PARA torso E hips ────────────────────────
      // Head já é relativizado pré-Kalman (subtração de shoulderRef em cx/cy/cz
      // antes de kalman.apply). Torso e hips permanecem em coordenadas absolutas
      // no Kalman por decisão arquitetural (eles SÃO o referencial dos demais
      // segmentos). Aqui derivamos relSpeed/relVx/relVy/relVz de forma PARALELA
      // ao vetor absoluto, subtraindo footVel (velocidade dos tornozelos calculada
      // por diferença finita simples). Campos absolutos (speed/vx/vy/vz) NÃO são
      // alterados — todos os guards existentes continuam consumindo os mesmos valores.
      //
      // Semântica:
      //   • pés parados (isolamento genuíno): footVel ≈ 0 → relSpeed ≈ speed
      //   • locomoção com core arrastado: footVel ≈ vTorso → relSpeed ≈ 0
      //   • movimento próprio durante locomoção: relSpeed captura a componente própria
      //
      // Fallback: footVel null (pés ocluídos ou primeiro frame) → relSpeed = speed
      // → comportamento absoluto atual preservado.
      if (seg === 'head') {
        entry.relSpeed = speed; // head já foi relativizado pré-Kalman
      } else if ((seg === 'torso' || seg === 'hips') && footVel) {
        const relVx = vx - footVel.vx;
        const relVy = vy - footVel.vy;
        const relVz = vz - footVel.vz;
        entry.relVx = relVx;
        entry.relVy = relVy;
        entry.relVz = relVz;
        entry.relVzAtt = relVz * VZ_SPEED_WEIGHT;
        entry.relSpeed = speedXYZ(relVx, relVy, relVz);
      } else if (seg === 'torso' || seg === 'hips') {
        // Fallback quando footVel indisponível: relSpeed = speed absoluto
        entry.relSpeed = speed;
        entry.relVx = vx;
        entry.relVy = vy;
        entry.relVz = vz;
        entry.relVzAtt = vzAtt;
      }
      vHistArr.push(entry); // histórico completo — NÃO sofre shift

      // Buffer curto exclusivo para os detectores de gesto (whip, slash, hit, etc.)
      if (!segmentData[seg].detectBuffer) segmentData[seg].detectBuffer = [];
      segmentData[seg].detectBuffer.push(entry);
      //const whipBufferSize = Math.max(WHIP_WINDOW * 2, Math.round(0.333 * fps));
      //DEPOIS
      const whipBufferSize = Math.max(WHIP_WINDOW * 2, Math.round(0.500 * fps)); // 500ms: cobre gestureWindows.arc (400ms) + margem
      if (segmentData[seg].detectBuffer.length > whipBufferSize) segmentData[seg].detectBuffer.shift();

      // Clamp do dt e cálculo de accel / jerk.
      // Em CFR: janela [0,5×, 2,0×] frameDuration (baseline).
      // Em VFR: janela [0,25×, 4,0×] frameDuration — preserva variação real
      // sem quebrar a normalização de jerkNorm quando um frame tem dt anômalo.
      const dtClamped = Math.min(
        Math.max(dt, frameDuration * CLAMP_MIN_FACTOR),
        frameDuration * CLAMP_MAX_FACTOR
      );
      const accel     = (speed - lastSpeed[seg]) / dtClamped;
      const jerk      = (accel - lastAccel[seg]) / dtClamped;

      // [F1 CORRIGIDO] jerkNorm é o valor unificado usado em TODAS as avaliações
      const jerkNorm = jerk * (frameDuration / dtClamped);
      const prevJerk = lastJerk[seg];

      // ───────────────────────────────────────────────
      // 🧠 FÍSICA DE DANÇA — RESISTÊNCIA REAL
      // ───────────────────────────────────────────────
      const resistance = Math.abs(accel) / (Math.abs(speed) + 1e-6);

      // Peso por papel corporal (expressividade na dança)
      const SEGMENT_ROLE_WEIGHT = {
        head: 0.8,
        torso: 0.6,
        hips: 0.6,
        arms: 1.2,
        arms_left: 1.2,
        arms_right: 1.2,
        legs: 1.1,
        // Perna individual: peso ligeiramente maior que o global para capturar
        // assimetria expressiva de chutes unilaterais (lei de Forsythe).
        legs_left:  1.15,
        legs_right: 1.15
      };

      const isHighJerk = Math.abs(jerkNorm) >= 0.5 * fpsFactor;  // ← declaração local, antes do CORE_DAMPING
      // Redução de influência do core (cabeça + tronco + quadril).
      // Head incluído: (1) faz parte da cadeia vertebral (spine: head/torso/hips),
      // (2) tem amplitude física intrínseca menor — jerk pleno amplifica ruído
      // Kalman residual desproporcionalmente contra os demais segmentos,
      // (3) sem damping, head satura os gates de Pesado/Rápido/Fluidos e domina
      // o gráfico agregado mesmo após a remoção de Explosivo.
      // Fator de head levemente mais suave (0.70 / 0.85) porque:
      //   • head já é relativizado pré-Kalman via shoulderRef → speed absoluto
      //     menor que torso/hips → damping muito agressivo mataria sinal genuíno.
      //   • gestos cervicais expressivos (head roll, snap, isolação) devem
      //     permanecer detectáveis em Rápido e Fluidos.
      const CORE_DAMPING = (seg === 'torso' || seg === 'hips')
        ? (isHighJerk ? 0.82 : 0.65)   // percussivo: 0.82 | fluido/leve: 0.65
        : (seg === 'head')
          ? (isHighJerk ? 0.85 : 0.70) // head: damping intermediário — vide bloco acima
          : 1;
      const jerkNormDamped = jerkNorm * CORE_DAMPING;
      const accelDamped    = accel    * CORE_DAMPING;

      lastJerk[seg]  = jerkNormDamped;
      lastSpeed[seg] = speed;
      lastAccel[seg] = accelDamped;

      // Decomposição: velocidade local = velocidade do segmento - movimento global
      // Movimento global estimado pelo centroide de torso+hips (centro de massa proxy)
      const torsoHist = segmentData['torso'].velocityHistory;
      const hipsHist  = segmentData['hips'].velocityHistory;
      const globalVx  = torsoHist.length > 0 && hipsHist.length > 0
        ? (torsoHist[torsoHist.length-1].vx + hipsHist[hipsHist.length-1].vx) / 2
        : 0;
      const globalVy  = torsoHist.length > 0 && hipsHist.length > 0
        ? (torsoHist[torsoHist.length-1].vy + hipsHist[hipsHist.length-1].vy) / 2
        : 0;

      // Velocidade local: componente expressiva isolada do deslocamento cênico
      const localVx    = state.vx / scaleAdj - globalVx;
      const localVy    = state.vy / scaleAdj - globalVy;
      const localSpeed = Math.hypot(localVx, localVy); // Z excluído: globalVz não confiável

      // Registra no entry de velocityHistory para uso no oscillationData
      entry.localSpeed = parseFloat(localSpeed.toFixed(4));
      entry.localVx    = parseFloat(localVx.toFixed(4));
      entry.localVy    = parseFloat(localVy.toFixed(4));

      /*if (Math.abs(jerkNorm) >= 0.5 * fpsFactor) {
        segmentData[seg].peaks.push(Math.abs(jerkNorm));
      }*/
     if (Math.abs(jerkNormDamped) >= 0.5 * fpsFactor) {
        segmentData[seg].peaks.push(Math.abs(jerkNormDamped));
      }
      
      // [F4 CORRIGIDO] legHipRatio calculado UMA vez aqui e passado como argumento
      // a conditions E reutilizado no bloco de subtipagem — sem variáveis *2.
      const hipHistGlobal  = segmentData['hips'].velocityHistory;
      const lastHipSpeed   = hipHistGlobal.length > 0
        ? hipHistGlobal[hipHistGlobal.length - 1].speed
        : 0;
      const legHipRatio    = lastHipSpeed > 0.01
        ? Math.min(speed / lastHipSpeed, 15)
        : (speed > 0.35 ? 4.0 : 0);

      // Para os detectores de gesto usa-se o buffer curto (detectBuffer),
      // preservando o velocityHistory completo para o gráfico de oscilações.
      const vHist = segmentData[seg].detectBuffer;
      //const absVz  = Math.abs(state.vz);   // ← calculado aqui, onde state existe
      const absVz  = Math.abs(vzAtt);

      // ══════════════════════════════════════════════════════════════════════
      // CAMADA DE INTENÇÃO MOTORA — 5 dimensões ortogonais desacopladas
      // ══════════════════════════════════════════════════════════════════════
      // Calculado após vHist e antes das classificações de esforço.
      // As dimensões são INDEPENDENTES entre si: um frame pode ter alta dinâmica
      // E alta fluidez simultaneamente (swing rápido e suave), sem que uma
      // cancele a outra — esta é a base do desacoplamento multi-label.
      //
      // Mapeamento semântico:
      //   dinamica    → Rápido/Explosivo  (quão abrupta é a mudança de velocidade)
      //   energia     → Rápido            (amplitude de velocidade normalizada)
      //   fluidez     → Fluidos / Leves   (continuidade de fluxo; inverso de irregularidade)
      //   resistencia → Pesado            (esforço contra massa em baixa velocidade)
      //   impacto     → Rápido/Explosivo  (evento percussivo: jerk alto + decaimento)
      const motorDim = (() => {
        // Janela de energia local — 200ms sub-frame preciso, invariante a fps float.
        // Antes: .slice(-6) → 100ms @60fps, 250ms @24fps — dimensões motoras
        // dependentes da taxa de amostragem, não do movimento real.
        const vArr = sliceByWindow(vHist ?? [], 0.200, curr.time);
        const avgSpeedLocal = vArr.length > 1
          ? vArr.reduce((s, f) => s + f.speed, 0) / vArr.length
          : speed;

        // DINÂMICA: taxa de variação (jerk relativo ao piso explosivo)
        // Usa jerkNorm pré-damping — sinal físico real, sem amortecimento de core.
        const dinamica = Math.min(1, Math.abs(jerkNorm) / (3.0 * fpsFactor));

        // ENERGIA: amplitude de velocidade normalizada ao intervalo [0, 1.5]
        const energia = Math.min(1, speed / 1.5);

        // FLUIDEZ: 1 − variação relativa de speed (baixa variação = alto fluxo contínuo)
        const speedVariance = vArr.length > 2
          ? vArr.reduce((s, f) => s + Math.abs(f.speed - avgSpeedLocal), 0) / vArr.length
          : Math.abs(speed - avgSpeedLocal);
        const fluidez = Math.max(0, 1 - speedVariance / (avgSpeedLocal + 0.05));

        // RESISTÊNCIA: aceleração relativa à velocidade na faixa de Pesado [0.02, 0.55]
        // Alta accel com baixa velocidade = esforço isométrico ou resistido.
        const resistencia = (speed > 0.02 && speed <= 0.55)
          ? Math.min(1, Math.abs(accel) / (speed + 0.05))
          : 0;

        // IMPACTO: componente percussivo — jerk excedendo o piso explosivo × gate de speed
        const jerkExcess = Math.max(0, Math.abs(jerkNorm) - 1.0 * fpsFactor);
        const speedGate  = speed > 0.15 ? 1.0 : speed / 0.15; // rampa abaixo do piso
        const impacto    = Math.min(1, (jerkExcess / (2.0 * fpsFactor)) * speedGate);

        return { dinamica, energia, fluidez, resistencia, impacto };
      })();

      // ── ATUALIZAÇÃO DE CONSISTÊNCIA DIRECIONAL (isLightweightMotion) ─────────────
      // Rastreia X e Y INDEPENDENTEMENTE — resolve o bug de reset em gestos diagonais.
      // Problema original: o contador era compartilhado e resetava quando o eixo
      // dominante alternava entre X e Y frame a frame (comum após suavização Kalman).
      // Solução: dois contadores separados (_lightDirConsecX e _lightDirConsecY).
      // _lightDirConsec passa a ser o MAIOR dos dois — o eixo com sinal mais estável
      // é o que conta para a decisão de leveza, independente de qual eixo é dominante.
      {
        const currentSignX = vx > 0 ? 1 : (vx < 0 ? -1 : 0);
        const currentSignY = vy > 0 ? 1 : (vy < 0 ? -1 : 0);
 
        // ── Eixo X: atualiza independentemente do eixo dominante ────────────
        if (currentSignX !== 0) {
          if (segmentData[seg]._lightDirSignX === currentSignX) {
            segmentData[seg]._lightDirConsecX++;
          } else {
            segmentData[seg]._lightDirConsecX = 1;
            segmentData[seg]._lightDirSignX   = currentSignX;
          }
        }
        // Se currentSignX === 0 (vx exatamente zero após Kalman): não reseta.
        // Um único frame com vx=0 não invalida a consistência anterior do eixo.
 
        // ── Eixo Y: atualiza independentemente ──────────────────────────────
        if (currentSignY !== 0) {
          if (segmentData[seg]._lightDirSignY === currentSignY) {
            segmentData[seg]._lightDirConsecY++;
          } else {
            segmentData[seg]._lightDirConsecY = 1;
            segmentData[seg]._lightDirSignY   = currentSignY;
          }

        }
 
        // ── _lightDirConsec: maior entre os dois eixos ───────────────────────
        // isLightweightMotion lê apenas _lightDirConsec — sem alteração na função.
        // O maior valor representa o eixo com direção mais estável, que é o
        // critério semântico correto: se QUALQUER eixo manteve direção consistente
        // por ≥ 2 frames, o movimento tem intenção direcional real.
        segmentData[seg]._lightDirConsec = Math.max(
          segmentData[seg]._lightDirConsecX,
          segmentData[seg]._lightDirConsecY
        );
        // ── ATUALIZAÇÃO DE CONTINUIDADE DE FLUXO RÁPIDO ──────────────────────────
        // _rapidConsecFrames conta frames consecutivos com speed acima do piso de
        // isRapidFlow (speedMin * sustainRatio = 0.18 * 0.65 ≈ 0.117).
        // Quando speed cai abaixo desse piso, o acumulador é zerado — a continuidade
        // precisa ser *atual*, não histórica. Isso impede que um burst de Explosivo
        // seguido de queda brusca "herde" crédito de fluxo do movimento anterior.
        // O valor é lido por isRapidFlow via detectBuffer, que já contém o histórico
        // de velocidades da janela recente — _rapidConsecFrames serve apenas como
        // estado incremental eficiente, evitando re-varrer o histórico inteiro por frame.
        {
          const RAPID_SUSTAIN_FLOOR = 0.18 * 0.65; // espelho de speedMin * sustainRatio em isRapidFlow
          if (speed >= RAPID_SUSTAIN_FLOOR) {
            segmentData[seg]._rapidConsecFrames = (segmentData[seg]._rapidConsecFrames || 0) + 1;
          } else {
            segmentData[seg]._rapidConsecFrames = 0;
          }
        }
      }

      // ── ACUMULAÇÃO DE INTENÇÃO MOTORA ─────────────────────────────────────
      // Soma frame a frame; normalizado em médias na fase de agregação final.
      // Completamente isolado dos acumuladores de effortCounts.
      segmentData[seg].motorIntentProfile.dinamica    += motorDim.dinamica;
      segmentData[seg].motorIntentProfile.energia     += motorDim.energia;
      segmentData[seg].motorIntentProfile.fluidez     += motorDim.fluidez;
      segmentData[seg].motorIntentProfile.resistencia += motorDim.resistencia;
      segmentData[seg].motorIntentProfile.impacto     += motorDim.impacto;
      segmentData[seg].motorIntentProfile.frames++;

      // Para Fluidos: o jerk avaliado deve ser o valor pré-damping (jerkNorm),
      // pois o CORE_DAMPING pode criar falsos positivos em torso/hips
      // ao empurrar jerks entre 0.04 e 0.062 para abaixo do limiar de Fluidos.
      // A solução é passar jerkNorm (não amortecido) como parâmetro adicional
      // para que cada classificação use o valor adequado internamente.
      const matchedLevel = EFFORT_LEVELS.find(l => {
        // Fluidos usa jerkNorm pré-damping para evitar falsos positivos de CORE_DAMPING
        // Fluidos e Rápido usam jerkNorm pré-damping.
        // Justificativa para Rápido: isRapidFlow usa jerkFloor = 0.05 * fpsFactor.
        // Com CORE_DAMPING = 0.65 para torso/hips em frames não-percussivos,
        // um jerkNorm de 0.077 (> 0.05) seria amortecido para 0.050 (= limiar),
        // fazendo isRapidFlow retornar false por margem de ponto flutuante.
        // O valor pré-damping é o sinal físico real — o damping é apenas uma
        // atenuação de peso, não uma reinterpretação do movimento.
        const jerkForEval = (l.name === 'Fluidos' || l.name === 'Rápido')
        //const jerkForEval = l.name === 'Fluidos'
          ? jerkNorm       // valor original, sem amortecimento de core
          : jerkNormDamped; // demais classificações: valor amortecido (comportamento atual)
          // currentFrameHipSpeed: speed bruto de hips calculado antes do forEach de segmentos.
          // Garante que os guards de torso não leiam hips defasado (P2 corrigido).
        return l.conditions(jerkForEval, speed, accelDamped, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed);
      
      });

      const effortLvl = matchedLevel?.name;

      // Snapshot para o fundamentalsDetector — reusa vx/vy/vz/speed já
      // computados na l.~3316. Zero recomputação. Segmentos fora do
      // vocabulário do detector (sub-segmentos Pesado: shoulder_left,
      // forearm_left, forelegs_*) são ignorados silenciosamente por
      // _pushBuffer — gravar todos é seguro. effortLevel NÃO é mais
      // injetado: o detector é agora autônomo do vocabulário de esforço
      // (Explosivo/Rápido/Pesado/Fluidos/Leves/Minimalista) e classifica
      // fundamentos por densidade temporal (PRESENCE_BANDS próprias).
      _fundamentalsFrameSnapshot.segments[seg] = {
        vx, vy, vz, speed
      };

      // ── ACUMULAÇÃO POR REGIME CINEMÁTICO DO CORE ───────────────────────────
      // Modula peso de torso/hips/head em Rápido/Pesado/Fluidos, e head em Explosivo.
      // Explosivo × {torso,hips} NÃO passa por aqui — continua via
      // explosiveCoreWeightAccum (bloco em ~l. 3800+ existente).
      //
      // Não altera effortCounts nem effortLvl — apenas prepara reconciliação final.
      if (effortLvl
          && REGIME_MODULATED_LEVELS.has(effortLvl)
          && REGIME_MODULATED_SEGS.has(seg)
          && !(effortLvl === 'Explosivo' && (seg === 'torso' || seg === 'hips'))) {

        const refSegName = (seg === 'hips') ? 'torso' : (seg === 'torso' ? 'hips' : 'torso');
        const segVec = lastVecFromHistory(segmentData[seg].velocityHistory);
        const refHist = segmentData[refSegName]?.velocityHistory;
        const refVec  = lastVecFromHistory(refHist);
        const refSpeed = (refHist && refHist.length > 0)
          ? refHist[refHist.length - 1].speed
          : 0;

        const regime = coreDisplacementRegime(seg, segVec, refVec, speed, refSpeed);
        const baseW  = segmentWeights[effortLvl]?.[seg] ?? 1.0;
        const mult   = CORE_REGIME_WEIGHT_MULT[effortLvl]?.[regime] ?? 1.0;

        // ── MODULADOR DINÂMICO POR DESLOCAMENTO CORPORAL GLOBAL ─────────────
        // Consome a razão relSpeed/speed presente no último entry do segmento.
        // Semântica:
        //   • ratio ≈ 1 → movimento próprio integral (pés parados) → dragMult = 1.00
        //   • ratio ≈ 0 → arrasto total (locomoção sem movimento próprio) → dragMult = 0.60
        //   • linear entre os extremos com curva 0.60 + 0.40*ratio
        //
        // COMPÕE multiplicativamente com o modulador de regime — não substitui.
        // Head não passa aqui: sua relativização já ocorre pré-Kalman, então
        // relSpeed === speed sempre, e dragMult = 1.00 (neutro). Guard opcional
        // por defesa em profundidade.
        //
        // Piso de speed: se o segmento está quase parado (< 0.01 absoluto), a razão
        // relSpeed/speed é ruidosa — dragMult é neutralizado para 1.00.
        let dragMult = 1.0;
        if ((seg === 'torso' || seg === 'hips') && speed >= 0.01) {
          const lastEntry = segmentData[seg].velocityHistory[segmentData[seg].velocityHistory.length - 1];
          const relSp = lastEntry?.relSpeed ?? speed;
          const ratio = Math.max(0, Math.min(1, relSp / speed));
          dragMult = 0.60 + 0.40 * ratio;
        }

        segmentData[seg]._regimeDefaultAccum[effortLvl]   += baseW;
        segmentData[seg]._regimeEffectiveAccum[effortLvl] += baseW * mult * dragMult;
      }

      // ── ACUMULAÇÃO POR REGIME DE ACOPLAMENTO DE MEMBRO ─────────────────────
      // Aplicado APENAS a arms_left/right e legs_left/right, e APENAS em
      // Fluidos/Leves/Pesado, e APENAS quando o core está em regime ondulatório
      // ou circular ativo neste frame (coreIsWaveActive).
      //
      // Não altera effortCounts nem effortLvl — apenas prepara reconciliação
      // final análoga à do regime cinemático do core.
      if (effortLvl
          && LIMB_COUPLING_LEVELS.has(effortLvl)
          && LIMB_COUPLING_SEGS.has(seg)
          && coreIsWaveActive) {

        const coreRefName = (seg === 'arms_left' || seg === 'arms_right')
          ? 'torso'
          : 'hips';

        const limbVec  = lastVecFromHistory(segmentData[seg].velocityHistory);
        const coreHist = segmentData[coreRefName]?.velocityHistory;
        const coreVec  = lastVecFromHistory(coreHist);
        const coreSpeed = (coreHist && coreHist.length > 0)
          ? coreHist[coreHist.length - 1].speed
          : 0;

        const coupling = limbCouplingRegime(
          seg, limbVec, coreVec, speed, coreSpeed, coreIsWaveActive
        );
        const baseWL   = segmentWeights[effortLvl]?.[seg] ?? 1.0;
        const multL    = LIMB_COUPLING_WEIGHT_MULT[effortLvl]?.[coupling] ?? 1.0;

        segmentData[seg]._couplingDefaultAccum[effortLvl]   += baseWL;
        segmentData[seg]._couplingEffectiveAccum[effortLvl] += baseWL * multL;
      }

      // DEPOIS — bloco completo substituído:
      // ── PIPELINE MULTI-LABEL (paralelo — não substitui o find() acima) ──────────
      // find() continua sendo a fonte canônica de effortLvl para toda a subtipagem.
      // Este bloco alimenta APENAS: effortFracCounts, effortFrameCount, effortCoMatrix,
      // overlapRaw. Nenhum campo lido pelos gráficos existentes é tocado aqui.
      {
        // ── PASSO 1: avaliar todos os labels com o mesmo jerkForEval do find() ──
        /*const matchedLevelsML = EFFORT_LEVELS.filter(l => {
          const jerkForEval = (l.name === 'Fluidos' || l.name === 'Rápido')
            ? jerkNorm
            : jerkNormDamped;
          return l.conditions(
            jerkForEval, speed, accelDamped, prevJerk, seg, vHist,
            absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed
          );
        });*/

        // DEPOIS — avaliar mérito cinemático de cada tipo SEM os guards de exclusão mútua:
        const matchedLevelsML = (() => {
          const matched = [];

          // Explosivo: avaliar pelo conditions canônico (já não tem guard de exclusão interno)
          const explCond = EFFORT_LEVELS.find(l => l.name === 'Explosivo');
          if (explCond?.conditions(jerkNorm, speed, accelDamped, prevJerk, seg, vHist,
              absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed))
            matched.push(explCond);

          // Rápido: avaliar SEM o guard `Math.abs(jerkNorm) > 1.0 * fpsFactor`
          // que existe apenas para o find() primário — no contexto de overlap,
          // Rápido pode coexistir com Explosivo.
          const rapidCond = EFFORT_LEVELS.find(l => l.name === 'Rápido');
          if (rapidCond) {
            const rapidMerit = Math.abs(jerkNorm) > 0.5 * fpsFactor
              && speed > 0.18
              && Math.abs(accelDamped) > 0.15
              && isRapidFlow(speed, accelDamped, jerkNorm, fpsFactor, vHist, {
                   sustainWindow: gestureWindows.rapid
                 });
            if (rapidMerit) matched.push(rapidCond);
          }

          // Pesado: avaliar SEM o guard de exclusão de isPull explosivo
          const heavyCond = EFFORT_LEVELS.find(l => l.name === 'Pesado');
          if (heavyCond) {
            const heavyMerit = isHeavyMotion(speed, accelDamped, jerkNorm, fpsFactor,
              vHist, seg, currentFrameHipSpeed,
              segmentData['torso'].velocityHistory.slice(-1)[0]?.speed ?? 0,
              gestureWindows.pull);
            if (heavyMerit) matched.push(heavyCond);
          }

          // Fluidos, Leves, Minimalista: usar conditions canônico (sem guards de exclusão mútua)
          ['Fluidos', 'Leves', 'Minimalista'].forEach(name => {
            const lvl = EFFORT_LEVELS.find(l => l.name === name);
            if (!lvl) return;
            const jerkForEval = name === 'Fluidos' ? jerkNorm : jerkNormDamped;
            if (lvl.conditions(jerkForEval, speed, accelDamped, prevJerk, seg, vHist,
                absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed))
              matched.push(lvl);
          });

          return matched;
        })();

        const activeLabels = resolveCompatibility(matchedLevelsML.map(l => l.name));
        // ── ESCALAS DE COEXISTÊNCIA para pesos simultâneos ────────────────────
        // compatScales: Map<label, scale> onde scale = compatibilidade mínima com o conjunto.
        // O label de referência (maior prioridade no find()) tem scale = 1.0.
        // Labels coexistentes parcialmente têm scale < 1.0 conforme EFFORT_COMPAT.
        // Usado APENAS em effortFracCounts — effortCounts e effortFrameCount não são tocados.
        //const compatScales = resolveCompatibilityScales(matchedLevelsML.map(l => l.name));
        // DEPOIS
        const compatScales = resolveCompatibilityScales(activeLabels); // ← usar lista já filtrada
        // ── SOBREPOSIÇÃO: avaliação de mérito sem guards excludentes ─────────────
        // overlapLabels: labels cujo domínio cinemático básico é satisfeito neste frame,
        // avaliados sem as guards de ZCR/colinearidade que protegem effortCounts mas
        // impedem detecção de co-ocorrência genuína entre labels de domínios adjacentes.
        // Pode ter >= 2 elementos mesmo quando activeLabels tem 1 (ex.: Fluidos + Leves
        // num frame onde ZCR = 0 impede Fluidos em conditions() mas o movimento é fluido).
        // Compatibilidade via resolveCompatibility garante que pares semanticamente
        // incompatíveis (ex.: Explosivo + Minimalista com compat 0.20 < 0.10? não — 0.20 >= 0.10)
        // ainda sejam filtrados pela matriz EFFORT_COMPAT (agora com typo corrigido).
        const overlapCandidatesList = EFFORT_LABEL_NAMES.filter(name =>
          overlapMeritFor(name, speed, jerkNorm, accelDamped)
        );
        const overlapLabels = resolveCompatibility(overlapCandidatesList);

        if (activeLabels.length > 0) {
          // ── PASSO 2: grau de pertencimento por dimensão motora ───────────────
          // Cada label lê as dimensões de motorDim que são semanticamente relevantes.
          // Score = f(motorDim) × compatScale — exprime quão centralmente o frame
          // satisfaz o label E quão compatível ele é com os demais labels ativos.
          // Fundamentação do desacoplamento:
          //   Explosivo lê impacto+dinâmica  (não fluidez)
          //   Rápido lê energia+fluidez      (não resistência)
          //   Pesado lê resistência+dinâmica (não energia alta)
          //   Fluidos lê fluidez+energia     (não resistência)
          //   Leve lê fluidez+(1-resistência)+energia moderada
          //   Minimalista lê (1-energia)+dinâmica controlada
          const membershipScore = (lbl) => {
            const scale = compatScales.get(lbl) ?? 1.0;
            let base;
            switch (lbl) {
              case 'Explosivo':
                // Impacto é o sinal primário; dinâmica confirma a abruptura do evento
                base = motorDim.impacto * 0.60 + motorDim.dinamica * 0.40;
                break;
              case 'Rápido':
                // Energia (velocidade) sustentada + fluidez (fluxo contínuo)
                base = motorDim.energia * 0.55 + motorDim.fluidez * 0.45;
                break;
              case 'Pesado':
                // Resistência como sinal primário; dinâmica confirma tensão ativa
                base = motorDim.resistencia * 0.65 + motorDim.dinamica * 0.35;
                break;
              case 'Fluidos':
                // Fluidez primária; energia moderada confirma que não é estático
                base = motorDim.fluidez * 0.70 + motorDim.energia * 0.30;
                break;
              case 'Leves':
                // Fluidez + ausência de resistência + energia baixa-moderada
                base = motorDim.fluidez * 0.45
                     + (1 - motorDim.resistencia) * 0.35
                     + motorDim.energia * 0.20;
                break;
              case 'Minimalista':
                // Ausência de energia (baixa amplitude) + dinâmica controlada
                base = (1 - motorDim.energia) * 0.60 + motorDim.dinamica * 0.40;
                break;
              default:
                base = 1.0;
            }
            return Math.min(1, Math.max(0, base)) * scale;
          };

          const scores = {};
          activeLabels.forEach(lbl => { scores[lbl] = membershipScore(lbl); });

          // ── PASSO 3: PESOS SIMULTÂNEOS INDEPENDENTES ──────────────────────────
          // MUDANÇA PRINCIPAL em relação à versão anterior:
          // Remove a normalização por totalLabelWeight (que criava competição artificial
          // entre labels co-ativos, dividindo o frame entre eles).
          //
          // Novo comportamento: cada label acumula seu peso INTEGRAL e INDEPENDENTE:
          //   peso_final = segmentWeight × compatibilityScale × membershipScore
          //
          // Fundamento: em classificação multi-label de dança, dois labels simultâneos
          // NÃO dividem o frame — ambos estão integralmente presentes com suas
          // intensidades próprias. Explosivo+Fluido no mesmo frame significa que
          // ambas as qualidades coexistem, não que cada uma vale "metade".
          //
          // effortFracCounts acumula peso absoluto (pode somar > 1 por frame).
          // effortFrameCount permanece inteiro (presença binária por label).
          activeLabels.forEach(lbl => {
            const segW      = segmentWeights[lbl]?.[seg] ?? 1.0;
            const compatSc  = compatScales.get(lbl) ?? 1.0;
            const memberSc  = scores[lbl]            ?? 1.0;

            // Peso simultâneo: contribuição independente — não dividida pelos outros labels
            const simWeight = segW * compatSc * memberSc;

            segmentData[seg].effortFracCounts[lbl] =
              (segmentData[seg].effortFracCounts[lbl] ?? 0) + simWeight;

            segmentData[seg].effortFrameCount[lbl] =
              (segmentData[seg].effortFrameCount[lbl] ?? 0) + 1;

            // ── MATRIZ DE COEXISTÊNCIA: pares de labels co-ativos no mesmo frame ──
            // pairKey ordenado alfabeticamente — simetria garantida.
            // Registra frequência bruta de co-ativação por par de labels.
            if (activeLabels.length > 1) {
              activeLabels.forEach(other => {
                if (other === lbl) return;
                const key = [lbl, other].sort().join('|');
                segmentData[seg].effortCoMatrix[key] =
                  (segmentData[seg].effortCoMatrix[key] ?? 0) + 1;
              });
            }
          });

        } else if (overlapLabels.length === 1) {
          // Label único em overlapLabels: reseta sustentação dos pares envolvendo-o
          const solo = overlapLabels[0];
          Object.keys(segmentData[seg].overlapSustain).forEach(pairKey => {
            if (pairKey.split('|').includes(solo))
              segmentData[seg].overlapSustain[pairKey] = 0;
          });
        }
        
        // ── PASSO 4: sobreposição semântica via mérito cinemático ─────────────────────
        // Desacoplado de activeLabels (conditions canônicas) para detectar co-ocorrência
        // entre labels cujos domínios cinemáticos se sobrepõem mas cujos guards de
        // classificação exclusiva (ZCR, colinearidade, isolamento) raramente coexistem.
        //
        // Relação com os demais pipelines:
        //   effortCounts      ← find() exclusivo — 1 label por frame (inalterado)
        //   effortFracCounts  ← activeLabels com conditions() completas (inalterado)
        //   overlapRaw        ← overlapLabels com mérito de domínio (ESTE BLOCO)
        //
        // Score uniforme 0.5: o que importa aqui é QUAIS labels coexistem, não
        // a intensidade (que já é capturada por effortFracCounts via motorDim).
        // pairScore = 0.5 × 0.5 = 0.25 — sempre acima do limiar de 0.01.
        if (overlapLabels.length >= 2) {
          const sustainMin = segmentData[seg]._overlapSustainMin;

          for (let a = 0; a < overlapLabels.length; a++) {
            for (let b = a + 1; b < overlapLabels.length; b++) {
              const pairKey = [overlapLabels[a], overlapLabels[b]].sort().join('|');
              const pairScore = 0.25; // score uniforme: 0.5 × 0.5

              // Atualizar sustentação
              segmentData[seg].overlapSustain[pairKey] =
                (segmentData[seg].overlapSustain[pairKey] ?? 0) + 1;

              // Só registra após sustentação mínima
              if (segmentData[seg].overlapSustain[pairKey] < sustainMin) continue;

              // Agregação temporal por janela de 0.25s
              if (!segmentData[seg].overlapWindow[pairKey]) {
                segmentData[seg].overlapWindow[pairKey] = {
                  frameCount: 0, scoreAccum: 0, windowStart: curr.time
                };
              }
              const win = segmentData[seg].overlapWindow[pairKey];
              win.frameCount++;
              win.scoreAccum += pairScore;

              if (curr.time - win.windowStart >= 0.25) {
                const avgScore = win.frameCount > 0 ? win.scoreAccum / win.frameCount : 0;
                segmentData[seg].overlapRaw[pairKey] =
                  (segmentData[seg].overlapRaw[pairKey] ?? 0) + avgScore;
                win.frameCount  = 0;
                win.scoreAccum  = 0;
                win.windowStart = curr.time;
              }
            }
          }
        } 

        // Contadores de fluxo (inalterados)
        /*if (activeLabels.includes('Rápido'))     rapidFlowCount++;
        if (activeLabels.includes('Fluidos'))     fluidFlowCount++;
        if (activeLabels.includes('Leves'))       lightArticulationCount++;
        if (activeLabels.includes('Minimalista')) minimalistControlCount++;*/
        if      (effortLvl === 'Rápido')      rapidFlowCount++;
        else if (effortLvl === 'Fluidos')      fluidFlowCount++;
        else if (effortLvl === 'Leves')        lightArticulationCount++;
        else if (effortLvl === 'Minimalista')  minimalistControlCount++;
        else if (effortLvl === 'Explosivo')    explosiveImpactCount++;   // ← FALTAVA
        else if (effortLvl === 'Pesado')       heavyDensityCount++;      // ← FALTAVA
      }
      //}
      // ── FIM DO PIPELINE MULTI-LABEL ───────────────────────────────────────────
      // A partir daqui: bloco if (effortLvl) original — COMPLETAMENTE INALTERADO ──
      
      //const effortLvl = matchedLevel?.name;

      if (effortLvl) {
        segmentData[seg].effortCounts[effortLvl]++;
        // ── FORMA/ESPAÇO: sinuoso — detectado dentro de Fluidos e Leves ───────────
        // Avaliado apenas quando o esforço já é fluido ou leve: garante que o
        // perfil cinemático de baixo jerk da detectSinuous não entre em conflito
        // com frames de Explosivo em decaimento (que também podem ter ZCR alto).
        // velocityHistory é usado em vez de detectBuffer: sinuoso é qualidade
        // sustentada e beneficia do histórico completo para ZCR mais estável.
        if (effortLvl === 'Fluidos' || effortLvl === 'Leves') {
          const isSinuoso = detectSinuous(vHistArr, secToFrames(gestureWindows.sinuous), seg);
          if (isSinuoso) {
            segmentData[seg].motionShapeCounts.sinuoso++;
            if (effortLvl === 'Fluidos') {
              segmentData[seg].fluidCounts.sinuoso++;
            } else {
              // effortLvl === 'Leves' — piggyback garantido pelo if externo
              segmentData[seg].lightShapeCounts.sinuoso++;
            }
          }

          if (!isSinuoso) {
            if (effortLvl === 'Fluidos') {
              // Janela por tempo (sub-frame precisa em fps float e VFR)
              // em vez de `slice(-N)` quantizado por frame.
              const arcSlice = sliceByWindow(vHistArr, gestureWindows.arc / fps, curr.time);
              const isFluidArc = detectFluidCircular(arcSlice, arcSlice.length, seg);
              if (isFluidArc) {
                // motionShapeCounts.sinuoso absorve toda curvatura fluida (preservado).
                segmentData[seg].motionShapeCounts.sinuoso++;

                // Discriminação: arco testado em 400ms; circular testado em 700ms (laço completo).
                // Cada janela avalia o perfil cinemático apropriado ao gesto-alvo.
                const arcoMatch = classifyArcVsCircular(
                  vHistArr, gestureWindows.arc, {
                    axisRatioCircularMin: 0.60,
                    axisRatioArcMax:      0.78,
                    decayThreshold:       0.58,
                    sustainThreshold:     0.55,
                  }
                );
                const circMatch = classifyArcVsCircular(
                  vHistArr, secToFrames(0.700), {
                    axisRatioCircularMin: 0.62,
                    axisRatioArcMax:      0.78,
                    decayThreshold:       0.58,
                    sustainThreshold:     0.55,
                  }
                );

                // Resolução: prioriza classificação não-ambígua na janela apropriada.
                // Se arco e circular se confirmam em suas janelas, o circular (gesto mais
                // longo e geometricamente mais completo) prevalece.
                if (circMatch === 'circular')   segmentData[seg].fluidCounts.circular++;
                else if (arcoMatch === 'arco')  segmentData[seg].fluidCounts.arco++;
                // Ambíguo: motionShapeCounts.sinuoso já capturou o frame; sem dupla contagem.
              }
            }

            // Ambíguo: motionShapeCounts.sinuoso já capturou o frame; sem dupla contagem.
              //}
            } else if (effortLvl === 'Leves' && speed >= SINUOUS_SPEED_MIN) {
              // detectFluidCircular como gate (mesma calibração);
              // classifyArcVsCircular com tolerância relaxada — gestos leves têm amplitude
              // menor, axisRatio menos confiável e duração mais curta que Fluidos.
              const LIGHT_ARC_ACCEL_CEILING = 0.20;
              const isLightArc = detectFluidCircular(
                vHistArr, gestureWindows.arc, seg, LIGHT_ARC_ACCEL_CEILING
              );
              if (isLightArc) {
                // motionShapeCounts.circular: campo consolidado de não-Explosivos (preservado).
                segmentData[seg].motionShapeCounts.circular++;

                // Calibração Leves: janela circular menor (600ms vs 700ms de Fluidos) —
                // gestos leves são naturalmente mais curtos; decay DESABILITADO
                // (decayThreshold/sustainThreshold = null) porque speed leve oscila pouco
                // dentro de uma banda estreita (0.10–0.22), tornando o critério ruidoso.
                // Classificação por ZCR + axisRatio apenas (2 critérios, minMatched = 2 → unânime).
                const arcoMatch = classifyArcVsCircular(
                  vHistArr, gestureWindows.arc, {
                    axisRatioCircularMin: 0.55,
                    axisRatioArcMax:      0.80,
                    decayThreshold:       null,
                    sustainThreshold:     null,
                    minCriteriaMatched:   2,
                  }
                );
                const circMatch = classifyArcVsCircular(
                  vHistArr, secToFrames(0.600), {
                    axisRatioCircularMin: 0.58,
                    axisRatioArcMax:      0.80,
                    decayThreshold:       null,
                    sustainThreshold:     null,
                    minCriteriaMatched:   2,
                  }
                );

                if (circMatch === 'circular')   segmentData[seg].lightShapeCounts.circular++;
                else if (arcoMatch === 'arco')  segmentData[seg].lightShapeCounts.arco++;
                // Ambíguo: motionShapeCounts.circular já capturou; sem dupla contagem.
              }
            }
          }
        //}
        
        

        // ── SUBTIPAGEM DE FORMA/TRAJETÓRIA EM RÁPIDO ─────────────────────────────
        // Detecta arco e circular dentro de frames classificados como Rápido.
        // Sinuoso (ZCR ≥ 2) não é avaliado: na faixa de alta velocidade de Rápido,
        // dois cruzamentos de zero em 500ms correspondem a vibração percussiva —
        // padrão de Explosivo, não de fluxo curvilíneo contínuo.
        //
        // Usa detectFluidCircular em vez de detectArc porque:
        //   detectArc exige jerkNorm > 1.5 × fpsFactor (zone Explosivo — Rápido ≤ 1.0)
        //   detectFluidCircular confirma curvatura por ZCR = 1 sem exigir jerk explosivo.
        //
        // Parâmetros calibrados para Rápido:
        //   RAPID_ARC_ACCEL_CEILING: espelha isRapidFlow.accelMax (0.42)
        //   speedMax 0.70: espelha isRapidFlow.speedMax (0.70) — teto de Rápido
        //   gestureWindows.arc (400ms): mesma janela usada para arcos de Pesado e Leves
        //
        // vHistArr (velocityHistory completo) preferido sobre vHist (detectBuffer):
        //   curvatura contínua é qualidade sustentada e beneficia de janela histórica
        //   mais longa para ZCR estável — mesmo critério adotado em Fluidos e Pesado.
        if (effortLvl === 'Rápido' && speed >= SINUOUS_SPEED_MIN) {
          const RAPID_ARC_ACCEL_CEILING = 0.42; // espelha isRapidFlow.accelMax
          const isRapidArc = detectFluidCircular(
            vHistArr, gestureWindows.arc, seg,
            RAPID_ARC_ACCEL_CEILING,
            0.70  // speedMax: estende o teto padrão (0.55) ao range de Rápido
          );
          if (isRapidArc) {
            // motionShapeCounts.circular: campo consolidado sempre incrementado
            // (uma vez por frame curvilíneo), independentemente de arco/circular.
            segmentData[seg].motionShapeCounts.circular++;

            // Discriminação XOR arco vs circular — mesmo padrão de Leves (linhas 3460-3481).
            // Janela de arco: 400ms (gestureWindows.arc); janela circular: 600ms
            // (gestureWindows.circularLight já disponível). Rápido tem duração de
            // gesto entre Leves e Fluidos, e circularLight (600ms) captura giros
            // rápidos sem exigir o laço completo de 700ms de Fluidos.
            //
            // Calibração de axisRatio ligeiramente relaxada em relação a Leves:
            // gestos rápidos têm componente Z maior (arm swings 3D), então
            // axisRatio observado é mais alto.
            const arcoMatch = classifyArcVsCircular(
              vHistArr, gestureWindows.arc, {
                axisRatioCircularMin: 0.55,
                axisRatioArcMax:      0.80,
                decayThreshold:       null,
                sustainThreshold:     null,
                minCriteriaMatched:   2,
              }
            );
            const circMatch = classifyArcVsCircular(
              vHistArr, secToFrames(gestureWindows.circularLight), {
                axisRatioCircularMin: 0.58,
                axisRatioArcMax:      0.80,
                decayThreshold:       null,
                sustainThreshold:     null,
                minCriteriaMatched:   2,
              }
            );

            if (circMatch === 'circular')   segmentData[seg].rapidShapeCounts.circular++;
            else if (arcoMatch === 'arco')  segmentData[seg].rapidShapeCounts.arco++;
            // Ambíguo: motionShapeCounts.circular já capturou; sem dupla contagem
            // nem alocação incorreta em subtipo específico.
          }
        }

        // ── SUB-TIPAGEM DE FORMA LINEAR/CASCATA/COLINEAR EM RÁPIDO ────────────────
        // Reutiliza detectLinear, detectWhip e detectThrust do escopo de Explosivo,
        // porém SEM o gate externo de jerk (jerkNorm > 1.4/1.5 × fpsFactor).
        // A separação de níveis é preservada porque:
        //   (a) effortLvl === 'Rápido' já implica |jerkNorm| ≤ 1.0 × fpsFactor
        //       (envelope de Rápido é disjunto do envelope de Explosivo por design);
        //   (b) as três funções internas não fazem checagem de jerk; testam apenas
        //       geometria (axisRatio, sign consistency) e razões cinemáticas.
        //
        // Escopo: apenas arms_left/right e legs_left/right — os três gestos são
        // biomecanicamente de membro. Cabeça, torso e hips não entram (mesma
        // restrição estilística aplicada em Explosivo, linhas 3646-3681).
        //
        // Mutex de prioridade: whip > linear > thrust — mesma ordem hierárquica
        // usada em Explosivo (`isSlash = !isWhip && ...`, `isThrust = !isSlash && ...`).
        // Um gesto composto (whip cuja trajetória residual é linear) conta uma vez.
        if (effortLvl === 'Rápido') {
          const isArmSegR = seg === 'arms_left' || seg === 'arms_right';
          const isLegSegR = seg === 'legs_left' || seg === 'legs_right';
          const isCoreSegR = seg === 'torso' || seg === 'hips';

          // ═══ RAMO 1: MEMBROS LATERAIS ═════════════════════════════════════
          if (isArmSegR || isLegSegR) {
            segmentData[seg].rapidShapeCounts._framesEnteredRapid++;

            const chainKeyR = isArmSegR ? 'arms' : 'legs';
            const proxHistArrR = isArmSegR
              ? segmentData['torso'].velocityHistory
              : segmentData['hips'].velocityHistory;

            let consumed = false;

            // (1) WHIP RÁPIDO — prioridade máxima (ratio ≥ 1.8)
            if (vHistArr && vHistArr.length >= 2 && proxHistArrR && proxHistArrR.length >= 2) {
              segmentData[seg].rapidShapeCounts._framesEligibleBuffer++;
              const isRapidWhip = detectWhip(proxHistArrR, vHistArr, vHistArr.length - 1);
              if (isRapidWhip) {
                segmentData[seg].rapidShapeCounts._detectWhipTrue++;
                const dtWhip = curr.time - lastRapidWhipTime[chainKeyR];
                if (dtWhip >= RAPID_WHIP_COOLDOWN_S) {
                  segmentData[seg].rapidShapeCounts.whip++;
                  lastRapidWhipTime[chainKeyR] = curr.time;
                  consumed = true;
                } else {
                  segmentData[seg].rapidShapeCounts._whipCooldownDropped++;
                }
              }
            }

            // (2) CHAINWAVE — cascata sub-whip (ratio 1.0–1.8)
            if (!consumed && vHistArr && vHistArr.length >= 2
                && proxHistArrR && proxHistArrR.length >= 2) {
              const isChainWave = detectChainWave(proxHistArrR, vHistArr);
              if (isChainWave) {
                segmentData[seg].rapidShapeCounts._detectChainWaveTrue++;
                const dtCW = curr.time - lastRapidChainWaveTime[chainKeyR];
                if (dtCW >= RAPID_CHAINWAVE_COOLDOWN_S) {
                  segmentData[seg].rapidShapeCounts.chainWave++;
                  lastRapidChainWaveTime[chainKeyR] = curr.time;
                  consumed = true;
                } else {
                  segmentData[seg].rapidShapeCounts._chainWaveCooldownDropped++;
                }
              }
            }

            // (3) PULL RÁPIDO — assinatura cinemática (desaceleração sustentada)
            if (!consumed) {
              const isPullR = detectPullRapid(prevJerk, jerkNorm, speed);
              if (isPullR) {
                segmentData[seg].rapidShapeCounts._detectPullTrue++;
                const dtP = curr.time - lastRapidPullTime[chainKeyR];
                if (dtP >= RAPID_PULL_COOLDOWN_S) {
                  segmentData[seg].rapidShapeCounts.pull++;
                  lastRapidPullTime[chainKeyR] = curr.time;
                  consumed = true;
                } else {
                  segmentData[seg].rapidShapeCounts._pullCooldownDropped++;
                }
              }
            }

            // (4) LINEAR RÁPIDO — trajetória linear sustentada
            if (!consumed && vHistArr && vHistArr.length >= 3) {
              const RAPID_LINEAR_SPEED_MIN  = 0.22;
              const RAPID_THRUST_SPEED_MIN  = 0.22;
              const RAPID_THRUST_AXIS_MAX   = 0.50;

              const isRapidLinear = detectLinear(vHistArr, { speedMin: RAPID_LINEAR_SPEED_MIN });
              if (isRapidLinear) {
                segmentData[seg].rapidShapeCounts._detectLinearTrue++;
                const dtLin = curr.time - lastRapidLinearTime[chainKeyR];
                if (dtLin >= RAPID_LINEAR_COOLDOWN_S) {
                  segmentData[seg].rapidShapeCounts.linear++;
                  lastRapidLinearTime[chainKeyR] = curr.time;
                  consumed = true;
                }
              }

              // (5) THRUST RÁPIDO — extensão colinear
              if (!consumed && proxHistArrR && proxHistArrR.length >= 2) {
                const isRapidThrust = detectThrust(vHistArr, proxHistArrR, {
                  speedMin:     RAPID_THRUST_SPEED_MIN,
                  axisRatioMax: RAPID_THRUST_AXIS_MAX
                });
                if (isRapidThrust) {
                  segmentData[seg].rapidShapeCounts._detectThrustTrue++;
                  const dtThr = curr.time - lastRapidThrustTime[chainKeyR];
                  if (dtThr >= RAPID_THRUST_COOLDOWN_S) {
                    segmentData[seg].rapidShapeCounts.thrust++;
                    lastRapidThrustTime[chainKeyR] = curr.time;
                    consumed = true;
                  }
                }
              }
            }

            // (6) ZIGZAG — geometria angular residual
            if (!consumed && vHistArr && vHistArr.length >= 3) {
              const isZig = detectZigzag(vHistArr);
              if (isZig) {
                segmentData[seg].rapidShapeCounts._detectZigzagTrue++;
                const dtZ = curr.time - lastRapidZigzagTime[chainKeyR];
                if (dtZ >= RAPID_ZIGZAG_COOLDOWN_S) {
                  segmentData[seg].rapidShapeCounts.zigzag++;
                  lastRapidZigzagTime[chainKeyR] = curr.time;
                  consumed = true;             // ← ADICIONADO: evita cascata para os novos
                } else {
                  segmentData[seg].rapidShapeCounts._zigzagCooldownDropped++;
                }
              }
            }

            // ═══ NOVOS SUBTIPOS FRAME-A-FRAME (sem cooldown) ═════════════════
            // Executados apenas se nenhum detector de evento consumiu o frame.
            // A ordem preserva especificidade: swingAlternating (mais estrutural)
            // antes de translationRapid (menos), antes de sustainedFlow (residual).

            // (7) SWING ALTERNADO — oscilação direcional (ZCR ≥ 1)
            if (!consumed && detectSwingAlternating(vHistArr)) {
              segmentData[seg].rapidShapeCounts._detectSwingAltTrue++;
              segmentData[seg].rapidShapeCounts.swingAlternating++;
              consumed = true;
            }

            // (8) TRANSLATION RÁPIDA — locomoção coordenada com hips
            if (!consumed) {
              const hipHistTr = segmentData['hips'].velocityHistory;
              if (detectTranslationRapid(vHistArr, hipHistTr, speed)) {
                segmentData[seg].rapidShapeCounts._detectTranslationTrue++;
                segmentData[seg].rapidShapeCounts.translationRapid++;
                consumed = true;
              }
            }

            // (9) SUSTAINED FLOW — rede de segurança semântica
            if (!consumed && detectSustainedFlow(vHistArr, speed)) {
              segmentData[seg].rapidShapeCounts._detectSustainedTrue++;
              segmentData[seg].rapidShapeCounts.sustainedFlow++;
              // consumed não precisa ser marcado — este é o último ramo
            }
          }

          // ═══ RAMO 2: CORE (torso, hips) ═══════════════════════════════════
          // Levanta a restrição biomecânica anterior para admitir isolamentos
          // expressivos de core no envelope de Rápido. isExpressiveCoreIsolation
          // já discrimina isolamento de translação por dois critérios que operam
          // dentro do envelope de Rápido (criterio 1: hips parado; critério 2:
          // divergência direcional). O critério 3 (percussivo) tem gate de jerk
          // > 1.2 × fpsFactor e não dispara aqui — envelope de Rápido tem teto
          // de 1.0 × fpsFactor, então esse ramo permanece exclusivo de Explosivo.
          if (isCoreSegR) {
            segmentData[seg].rapidShapeCounts._framesEnteredRapid++;

            const segVec  = lastVecFromHistory(segmentData[seg].velocityHistory);
            const hipVec  = lastVecFromHistory(segmentData['hips'].velocityHistory);
            const hipHist = segmentData['hips'].velocityHistory;
            const lastHipSpd = hipHist.length > 0 ? hipHist[hipHist.length - 1].speed : 0;

            const isCoreIso = isExpressiveCoreIsolation(
              seg, speed, jerkNorm, lastHipSpd, segVec, hipVec, fpsFactor
            );

            if (isCoreIso) {
              segmentData[seg].rapidShapeCounts._detectCoreIsoTrue++;
              const dtCI = curr.time - lastRapidCoreIsoTime[seg];
              if (dtCI >= RAPID_CORE_ISO_COOLDOWN_S) {
                if (seg === 'torso') segmentData[seg].rapidShapeCounts.chestPopRapid++;
                else                 segmentData[seg].rapidShapeCounts.hipIsolationRapid++;
                lastRapidCoreIsoTime[seg] = curr.time;
              } else {
                segmentData[seg].rapidShapeCounts._coreIsoCooldownDropped++;
              }
            }
          }
        }

        // ── SUBTIPAGEM DE PESADO ──────────────────────────────────────────────────
        // Classifica o frame Pesado em altaResistencia ou pesadoDenso para:
        //   (a) alimentar densityCounts (dados de análise exportados)
        //   (b) acumular contadores de subtipo para ponderação diferencial na fase final
        // Usa classifyHeavySubtype (com verificação temporal via vHist) — mesma função
        // chamada por isHeavyMotion, garantindo consistência entre guard e classificação.
        if (effortLvl === 'Pesado') {
          const heavySubtype = classifyHeavySubtype(speed, accel, jerkNorm, fpsFactor, vHist);

          // Cadeia cinética para cooldown de arco pesado.
          // forearm e forelegs são sub-segmentos de braço/perna — mesma cadeia do membro pai.
          const heavyArcChain =
            (seg === 'arms'       || seg === 'arms_left'    || seg === 'arms_right'   ||
            seg === 'forearm_left' || seg === 'forearm_right')
            ? 'arms' : 'legs';
            
          // ── RAMO 1: segmentos principais — density + shape geral ──────────────
          // arms/legs globais e sub-segmentos são excluídos de densityCounts:
          //   arms/legs globais: cobertos por arms_left/right, legs_left/right
          //   sub-segmentos:     rastreamento lateral — acumuladores próprios abaixo
          if (!DENSITY_EXCLUDE_SEGS.has(seg)) {
            if (heavySubtype === 'altaResistencia') {
              segmentData[seg].densityCounts.heavyIsometric++;
              segmentData[seg]._heavyIsometricCount++;
            } else if (heavySubtype === 'pesadoDenso') {
              segmentData[seg].densityCounts.heavyDynamic++;
              segmentData[seg]._heavyDynamicCount++;
            }
            if (accel < -0.12 && speed > 0.11) {
              segmentData[seg].densityCounts.heavyPull++;
            }
            if (accel > 0.12 && speed > 0.06 && speed <= 0.30) {
              segmentData[seg].densityCounts.heavyPush++;
            }

            // ── SUBTIPO DE ONDA PROPAGANTE (body wave / segment wave) ──────────
            // Avaliado ANTES e FORA do gate de speed instantâneo: detectBodyWave-
            // Propagation já exige amplitude vy mínima por segmento na janela
            // (WAVE_MIN_AMPLITUDE), então não dispara em segmentos estáticos — o
            // gate de speed do frame corrente é redundante e descartaria frames
            // legítimos de onda com velocidade instantânea baixa (ex.: torso no
            // ventre da onda). detectBodyWavePropagation é CHAIN-GLOBAL: retorno
            // depende só da cadeia. A contagem 1×/evento vem do cooldown POR
            // CADEIA (lastHeavyWaveTime), que absorve os elos no mesmo frame.
            const segChain =
              (seg === 'head' || seg === 'torso' || seg === 'hips')   ? 'spine'    :
              (seg === 'arms_left')                                   ? 'armLeft'  :
              (seg === 'arms_right')                                  ? 'armRight' :
              (seg === 'legs_left')                                   ? 'legLeft'  :
              (seg === 'legs_right')                                  ? 'legRight' : null;
            const propagating = segChain ? detectBodyWavePropagation(segChain) : false;

            if (propagating) {
              const sinceHeavyWave = curr.time - lastHeavyWaveTime[segChain];
              if (sinceHeavyWave >= HEAVY_WAVE_COOLDOWN_S) {
                if (segChain === 'spine') {
                  segmentData[seg].heavyShapeCounts.bodyWave++;
                } else {
                  segmentData[seg].heavyShapeCounts.segmentWave++;
                }
                lastHeavyWaveTime[segChain] = curr.time;
              }
            }

            // Shape geral LOCAL: sinuoso/arco/circular — SUPRIMIDO quando há onda
            // propagante nesta cadeia neste frame. Partição mutuamente exclusiva:
            // frame Pesado é onda propagante OU forma local, nunca ambos (elimina
            // a dupla contagem do antigo `isSinuosoHeavy || propagating`).
            if (!propagating && speed >= SINUOUS_SPEED_MIN) {
              const heavyAccelCeiling = heavySubtype === 'altaResistencia' ? 0.28 : 0.50;
              const isSinuosoHeavy = detectSinuous(
                vHistArr, secToFrames(gestureWindows.sinuous), seg, heavyAccelCeiling
              );
              if (isSinuosoHeavy) {
                segmentData[seg].heavyShapeCounts.sinuoso++;
                segmentData[seg].motionShapeCounts.sinuoso++;
              } else {
                const isArcoHeavy = detectFluidCircular(
                  vHistArr, gestureWindows.arc, seg, heavyAccelCeiling
                );
                if (isArcoHeavy) {
                  // circular: acumulador de frames — sempre incrementa (mede duração da trajetória)
                  segmentData[seg].heavyShapeCounts.circular++;
                  segmentData[seg].motionShapeCounts.circular++;

                  // arco: evento discreto — cooldown por cadeia, análogo a isElbow/isKick em Explosivo
                  const timeSinceLastHeavyArco = curr.time - lastHeavyArcoTime[heavyArcChain];
                  if (timeSinceLastHeavyArco >= HEAVY_ARC_COOLDOWN_S) {
                    segmentData[seg].heavyShapeCounts.arco++;
                    lastHeavyArcoTime[heavyArcChain] = curr.time;
                  }
                }
              }
            }
          }

          // ── RAMO 1B: TORÇÃO AXIAL torso ↔ hips ───────────────────────────────
          // Avalia apenas uma vez por frame, no segmento 'torso' (evita dupla
          // contagem quando hips também classifica como Pesado no mesmo frame).
          // Requer keypoints 11,12 (ombros) e 23,24 (quadris) com visibilidade.
          if (seg === 'torso') {
            const k11 = curr.stabilized?.[11];
            const k12 = curr.stabilized?.[12];
            const k23 = curr.stabilized?.[23];
            const k24 = curr.stabilized?.[24];

            const visOk =
              k11?.visibility > 0.5 && k12?.visibility > 0.5 &&
              k23?.visibility > 0.5 && k24?.visibility > 0.5;

            if (visOk) {
              // Ângulo da linha de ombros e linha de quadris no plano XY (graus).
              // Em projeção 2D, rotação axial do corpo aparece como variação do
              // ângulo desta linha (encurtamento/inclinação aparente).
              const shoulderLineAngle = Math.atan2(k12.y - k11.y, k12.x - k11.x) * (180 / Math.PI);
              const hipLineAngle      = Math.atan2(k24.y - k23.y, k24.x - k23.x) * (180 / Math.PI);

              if (lastShoulderLineAngle !== null && lastHipLineAngle !== null) {
                let dShoulder = shoulderLineAngle - lastShoulderLineAngle;
                let dHip      = hipLineAngle      - lastHipLineAngle;
                // Normalização para [-180, 180]
                if (dShoulder >  180) dShoulder -= 360;
                if (dShoulder < -180) dShoulder += 360;
                if (dHip      >  180) dHip      -= 360;
                if (dHip      < -180) dHip      += 360;

                let absS = Math.abs(dShoulder);
                let absH = Math.abs(dHip);
                // Deadband anti-jitter (por-frame) ANTES de converter em taxa: sem isto,
                // o ruído por-frame (~constante em °) vira velocidade maior em fps alto.
                if (absS < TWIST_NOISE_DEADBAND_DEG) absS = 0;
                if (absH < TWIST_NOISE_DEADBAND_DEG) absH = 0;
                // dt real entre amostras deste canal — robusto a frames ocluídos (se houve
                // gap, o intervalo é maior e a taxa não é superestimada).
                const dtTwist = (lastTwistLineTime !== null)
                  ? Math.max(curr.time - lastTwistLineTime, 1e-6)
                  : (dt || frameDuration);
                const rateS   = absS / dtTwist;   // °/s
                const rateH   = absH / dtTwist;   // °/s
                const minRate = TWIST_RATE_MIN_DEG_S;

                const timeSinceTwist = curr.time - lastHeavyTwistTime;
                const cooldownOk     = timeSinceTwist >= TWIST_COOLDOWN_S;

                // Counter-rotation: ambas as taxas acima do limiar E sinais opostos.
                const isCounter =
                  rateS >= minRate && rateH >= minRate &&
                  Math.sign(dShoulder) !== Math.sign(dHip);

                // Isolada: um eixo gira (taxa ≥ limiar) enquanto o outro está estático.
                // A razão é adimensional: dtTwist cancela, então rateS/rateH ≡ absS/absH.
                const isIsolated = !isCounter && (
                  (rateS >= minRate && rateS >= rateH * TWIST_ISOLATION_RATIO) ||
                  (rateH >= minRate && rateH >= rateS * TWIST_ISOLATION_RATIO)
                );

                if (cooldownOk && (isCounter || isIsolated)) {
                  // Acumula no segmento 'torso' (referencial primário do evento).
                  // hips é parte intrínseca do evento — não se conta separadamente
                  // para evitar inflar duas vezes a mesma torção física.
                  if (isCounter) {
                    segmentData['torso'].heavyShapeCounts.twistCounter++;
                  } else {
                    segmentData['torso'].heavyShapeCounts.twistIsolated++;
                  }
                  lastHeavyTwistTime = curr.time;
                }
              }
              lastShoulderLineAngle = shoulderLineAngle;
              lastHipLineAngle      = hipLineAngle;
              lastTwistLineTime     = curr.time;
            }
          }

          // ── RAMO 2: isolamento de ombro ───────────────────────────────────────
          // Detecta quando um ombro move com esforço Pesado enquanto o contralateral
          // permanece relativamente estático. Usa velocidade estabilizada de ambos os
          // shoulder_* segments e compara via ratio.
          // Threshold HEAVY_ISOLATION_RATIO = 3.0: valor teórico para ombro em
          // auto-referência parcial na âncora (ombro contribui 1/4 da âncora →
          // velocidade estabilizada efetiva = 0.75× real, coupling = 0.25× → ratio 3:1).
          if (seg === 'shoulder_left' || seg === 'shoulder_right') {
            if (speed >= HEAVY_ISOLATION_SPD_MIN) {
              const otherSeg = seg === 'shoulder_left' ? 'shoulder_right' : 'shoulder_left';
              const otherHist  = segmentData[otherSeg]?.velocityHistory ?? [];
              const otherSlice = otherHist.slice(-HEAVY_ISOLATION_WIN);
              const otherAvgSpd = otherSlice.length > 0
                ? otherSlice.reduce((s, f) => s + (f.speed ?? 0), 0) / otherSlice.length
                : 0;
              // otherAvgSpd usa frames anteriores — 1-frame lag aceitável em janela de ~8 frames
              if (otherAvgSpd < speed / HEAVY_ISOLATION_RATIO) {
                segmentData[seg].heavyShapeCounts.isolation++;
              }
            }
          }

          // ── RAMO 3: arco/circular de antebraço e tíbia ───────────────────────
          // detectFluidCircular recebe o velocityHistory do próprio sub-segmento,
          // acumulado frame a frame pelo loop principal desde que o segmento existe em SEGMENTS.
          // accelCeiling e speedMax seguem os mesmos critérios do bloco geral de Pesado.
          // motionShapeCounts.circular: injetado para consolidação em motionShapeSummary.
          if (HEAVY_LIMB_SEGS.has(seg) && speed >= SINUOUS_SPEED_MIN) {
            const heavyAccelCeiling = heavySubtype === 'altaResistencia' ? 0.28 : 0.50;
            const isLimbArc = detectFluidCircular(
              vHistArr, secToFrames(gestureWindows.arc), seg, heavyAccelCeiling
            );
            if (isLimbArc) {
              // circular: frame counter — sem cooldown
              segmentData[seg].heavyShapeCounts.circular++;
              segmentData[seg].motionShapeCounts.circular++;

              // arco: evento discreto — compartilha cadeia com Ramo 1 (bloqueia forearm quando arm já contou)
              const timeSinceLastHeavyArco = curr.time - lastHeavyArcoTime[heavyArcChain];
              if (timeSinceLastHeavyArco >= HEAVY_ARC_COOLDOWN_S) {
                segmentData[seg].heavyShapeCounts.arco++;
                lastHeavyArcoTime[heavyArcChain] = curr.time;
              }
            }
          }
        }

        // ── SUBTIPAGEM DE ALTO IMPACTO ────────────────────────────
        // [F1 CORRIGIDO] Usa jerkNorm e legHipRatio do escopo do forEach (sem variáveis *2)
        if (effortLvl === 'Explosivo') {
          const proxHist = seg === 'arms'
                         ? (segmentData['torso'].detectBuffer || segmentData['torso'].velocityHistory)
                         : (segmentData['hips'].detectBuffer  || segmentData['hips'].velocityHistory);

          const isArmSeg = seg === 'arms' || seg === 'arms_left' || seg === 'arms_right';

          // Recalcula isPunch com as três variantes — espelho exato da conditions(),
          // necessário para que isElbow use !isPunch consistente (P2 corrigido).
          const isPunchH = isArmSeg
                        && xySpeed > 0.42
                        && absVx > absVy * 0.4
                        && Math.abs(accel) > 0.4
                        && jerkNorm > 1.8 * fpsFactor;

          const isPunchUp = isArmSeg
                        && absVy > absVx * 0.9
                        && absVy > 0.30
                        && Math.abs(accel) > 0.35
                        && jerkNorm > 1.8 * fpsFactor;

          // PATCH (mesma lógica aplicada nos dois blocos):
          const isPunchZ = isArmSeg
              && isZDominant(absVz, absVx, absVy, { absMin: 0.25, xyRatio: 0.80 })
              && jerkNorm > 1.8 * fpsFactor
              // Guard adicional: soco real gera jerk XY de setup/retorno.
              // Ruído Z puro não gera jerk XY — filtra ~80% dos falsos positivos.
              && Math.hypot(absVx, absVy) > 0.08;

          // isPunch unificado — todas as variantes, idêntico à conditions()
          const isPunch = isPunchH || isPunchUp || isPunchZ;

          // Cotovelada: Z ou X dominante, amplitude curta, jerk alto.
          // !isPunch usa o isPunch unificado acima (P2 corrigido).
          // Cotovelada: cotovelo projetado com componente Z ou lateral dominante,
          // amplitude de xySpeed moderada (gesto mais curto que soco direto),
          // e jerk alto (movimento abrupto de alavanca do antebraço).
          // Detectada APENAS em arms_left/arms_right — não em arms global,
          // para não duplicar com isPunch do segmento agregado.
          const isElbow = (seg === 'arms_left' || seg === 'arms_right')
                      && !isPunch
                      //&& (absVz > Math.max(absVx, absVy) * 0.6   // Z dominante (cotovelo p/ trás/frente)
                      //   || absVx > absVy * 1.8)                  // ou horizontal puro (cotovelo lateral)
                      && (
                          // Ramo Z: cotovelada frontal — Z elevado com threshold corrigido
                          isZDominant(absVz, absVx, absVy, { absMin: 0.20, xyRatio: 0.60 })
                          // Ramo XY: cotovelada lateral — inalterado, não usa Z
                          || absVx > absVy * 1.8
                        )
                      && xySpeed > 0.25 && xySpeed <= 0.55        // amplitude curta — não é soco longo
                      && Math.abs(accel) > 0.30
                      && jerkNorm > 1.5 * fpsFactor;

          const isLiftPhase = absVy > absVx * 1.2;
          // legs_left/legs_right herdam os mesmos critérios cinemáticos de legs.
          // O campo impactCounts.kick registra o total; kickLeft/kickRight registram o lado.
          const isLegSeg = seg === 'legs' || seg === 'legs_left' || seg === 'legs_right';

          /*const isKick  = isLegSeg
                       && speed > 0.4
                       && jerkNorm > 1.6 * fpsFactor
                       && legHipRatio > 2.5
                       && (isLiftPhase || xySpeed > 0.3);*/

          // Espelha os DOIS ramos de conditions() (l. 1498-1507):
          //   Ramo alto:   chute frontal alto  (speed > 0.4, jerkNorm > 1.6, legHipRatio > 2.5)
          //   Ramo baixo:  rasteira / chute traseiro (speed > 0.35, jerkNorm > 1.4,
          //                legHipRatio > 1.8, isLowPhase || isBackKick)
          // Antes, o bloco de subtipagem só tinha o ramo alto — frames aprovados pelo ramo
          // baixo em conditions() caíam no warning [L4-SEM-SUBTIPO] por não terem subtipo aqui.
          //
          // Requisitos: isLowPhase e isBackKick devem estar declarados aqui (o bloco atual só
          // tinha isLiftPhase). Declarar imediatamente antes desta constante.
          const isLowPhase   = absVy < 0.15 && xySpeed > 0.32;
          const isBackKick   = isZDominant(absVz, absVx, absVy, { absMin: 0.28, xyRatio: 0.85 })
                            && legHipRatio > 2.2
                            && (() => {
                                 const hh = segmentData['hips'].velocityHistory;
                                 if (hh.length < 2) return true;
                                 const lastHip = hh[hh.length - 1];
                                 const hipVzAtt = Math.abs(attenuatedVz(lastHip.vz ?? 0));
                                 return hipVzAtt < absVz * 0.50;
                               })();

          const isKick  = ( isLegSeg
                          && speed > 0.4
                          && jerkNorm > 1.6 * fpsFactor
                          && legHipRatio > 2.5
                          && (isLiftPhase || xySpeed > 0.3) )
                       || ( isLegSeg
                          && speed > 0.35
                          && jerkNorm > 1.4 * fpsFactor
                          && legHipRatio > 1.8
                          && (isLowPhase || isBackKick) );

          /*const isWhip  = !isPunch && !isElbow && !isKick
                       && (isArmSeg || isLegSeg)
                       && jerkNorm > 1.5 * fpsFactor
                       && detectWhip(proxHist, vHist, vHist.length - 1);

          const isSlash = !isPunch && !isElbow && !isKick && !isWhip
                       && (isArmSeg || isLegSeg )
                       && jerkNorm > 1.4 * fpsFactor
                       && detectLinear(vHist);
                       if (detectLinear(vHist)) {
                          segmentData[seg].motionShapeCounts.linear++;
                        }*/
          const isWhip  = !isPunch && !isElbow && !isKick
                       && (isArmSeg || isLegSeg)
                       && jerkNorm > 1.5 * fpsFactor
                       && detectWhip(proxHist, vHist, vHist.length - 1);

          // Chamada única — evita custo dobrado e garante consistência entre o
          // valor usado em isSlash e o incremento de motionShapeCounts.linear.
          const isLinearFrame = detectLinear(vHist);
          if (isLinearFrame) segmentData[seg].motionShapeCounts.linear++;

          const isSlash = !isPunch && !isElbow && !isKick && !isWhip
                       && (isArmSeg || isLegSeg)
                       && jerkNorm > 1.4 * fpsFactor
                       && isLinearFrame;

          const isArc   = !isPunch && !isElbow && !isKick && !isWhip && !isSlash
                       && (isArmSeg || isLegSeg)
                       && jerkNorm > 1.5 * fpsFactor
                       //&& detectArc(vHist);
                       //DEPOIS
                       && detectArc(vHist, gestureWindows.arc); // ← passa janela calibrada

          // [F5 CORRIGIDO] isPull agora é alcançável: conditions já retornou true para ele
          const isPull  = !isPunch && !isElbow && !isKick && !isWhip && !isSlash
                       && (isArmSeg || isLegSeg)
                       && prevJerk > 0.8 * fpsFactor
                       && jerkNorm < -1.2 * fpsFactor
                       && speed > 0.25;

          // ← INSERIR AQUI:
          const proxHistThrust = isArmSeg
                              ? (segmentData['torso'].detectBuffer || segmentData['torso'].velocityHistory)
                              : (segmentData['hips'].detectBuffer  || segmentData['hips'].velocityHistory);

          const isThrust = !isPunch && !isElbow && !isKick && !isWhip && !isSlash && !isPull
                        && (isArmSeg || isLegSeg)
                        && jerkNorm > 1.5 * fpsFactor
                        && detectThrust(vHist, proxHistThrust);

          // ── HIT: restrito a head, torso e arms ─────────────────────────────
          // [CORREÇÃO A] Exclui hips e legs — hit detecta contração percussiva
          // apenas no segmento superior do corpo.
          //const HIT_ELIGIBLE_SEGS = ['head', 'torso', 'arms', 'arms_left', 'arms_right'];
          /*const HIT_ELIGIBLE_SEGS = [ 'torso', 'arms', 'arms_left', 'arms_right'];
          const hitSegEligible = HIT_ELIGIBLE_SEGS.includes(seg);*/

          // ── HIT: elegibilidade via lista compartilhada (l. ~1413) ──────────
          // Fonte única de verdade — evita drift entre conditions() e subtipagem.
          const hitSegEligible = HIT_ELIGIBLE_SEGS_SHARED.includes(seg);

          // [CORREÇÃO C] Para head: usa speed relativa aos ombros (headRelSpeed),
          // não speed absoluta. Limiar reduzido de 0.05 → 0.02 (coordenadas relativas
          // têm amplitude menor pois subtrai translação global).
          // Endurecido: a checagem do piso de relSpeed é agora complementada por um
          // guard direcional (cosAngle head↔torso < 0.90) via isHeadKineticallyExpressive.
          // Sem este guard, deslocamento global colinear passa livremente pelo piso 0.02
          // e contamina detectHit.
          /*const headEligible = seg !== 'head'
            ? true
            : isHeadKineticallyExpressive(vHist, curr.time);*/

          // [CORREÇÃO D] Para torso: velocidade de torso deve exceder a de hips
          // por fator mínimo — exclui translações globais do corpo.
          const HIT_TORSO_RATIO = 1.6; // torso ao menos 60% mais rápido que hips
          const torsoEligible = seg !== 'torso'
            ? true
            : (() => {
                const hipHist  = segmentData['hips'].velocityHistory;
                const lastHipSpd = hipHist.length > 0
                  ? hipHist[hipHist.length - 1].speed
                  : 0;
                return lastHipSpd < 0.01 || (speed / (lastHipSpd + 1e-9)) >= HIT_TORSO_RATIO;
              })();

          const isHit = !isPunch && !isKick && !isWhip && !isSlash && !isPull && !isThrust
                    && hitSegEligible   // [CORREÇÃO A]
                    //&& headEligible     // [CORREÇÃO C]
                    && torsoEligible    // [CORREÇÃO D]
                    && detectHit(vHist, jerkNorm, fpsFactor);

           // DEPOIS:
          if (isPunch) {
            const timeSinceLastPunch = curr.time - lastPunchTime['arms'];

            if (timeSinceLastPunch >= PUNCH_COOLDOWN_S) {
              // Apenas registra QUE segmento disparou neste frame. A classificação
              // (esq/dir/duplo) e o crédito ocorrem após o loop de segmentos, quando
              // se sabe se ambos os punhos foram ativados (soco duplo).
              if (seg === 'arms_left')  punchFrame.left = true;
              else if (seg === 'arms_right') punchFrame.right = true;
              else punchFrame.global = true; // seg === 'arms'
            }
           } else if (isElbow) {
            // Apenas registra QUE lado disparou neste frame. A classificação
            // (esq/dir/duplo) e o crédito ocorrem após o loop de segmentos, quando
            // se sabe se ambos os cotovelos foram ativados (cotovelada dupla).
            // arms global não é elegível para elbow — só laterais chegam aqui.
            if (seg === 'arms_left')  elbowFrame.left = true;
            else if (seg === 'arms_right') elbowFrame.right = true;
          } else if (isKick) {
            
            // Restaura variante baixa/traseira ausente no bloco de subtipagem
            /*const isKickFull = isLegSeg
              && speed > 0.4
              && jerkNorm > 1.6 * fpsFactor
              && legHipRatio > 2.5
              && (isLiftPhase || xySpeed > 0.3)
              || (isLegSeg
              && speed > 0.35
              && jerkNorm > 1.4 * fpsFactor
              && legHipRatio > 1.8
              && (isLowPhase || isBackKick));

            if (isKickFull) {
              // Apenas registra QUE segmento disparou neste frame (e passou isKickFull).
              // A classificação (esq/dir/duplo) e o crédito ocorrem após o loop de
              // segmentos, quando se sabe se ambas as pernas foram ativadas (chute duplo).
              if (seg === 'legs_left')  kickFrame.left = true;
              else if (seg === 'legs_right') kickFrame.right = true;
              else kickFrame.global = true; // seg === 'legs'
            }*/

            // isKick agora já cobre ambos os ramos (alto e baixo/traseiro), simetricamente
            // ao conditions() do Explosivo. O isKickFull anterior era código morto —
            // só era avaliado quando isKick (versão degenerada com só o ramo alto) já era true.
            if (seg === 'legs_left')  kickFrame.left = true;
            else if (seg === 'legs_right') kickFrame.right = true;
            else kickFrame.global = true;

          }
          //else if (isWhip)  segmentData[seg].impactCounts.whip++;
          // DEPOIS:
          else if (isWhip) {
            const whipChain = isArmSeg ? 'arms' : 'legs';
            const timeSinceLastWhip = curr.time - lastWhipTime[whipChain];

            if (timeSinceLastWhip >= WHIP_COOLDOWN_S) {
              // Apenas registra QUE segmento da cadeia disparou neste frame. A
              // classificação (esq/dir/duplo) e o crédito ocorrem após o loop de
              // segmentos, quando se sabe se ambos os lados foram ativados.
              if (seg === 'arms_left'  || seg === 'legs_left')  whipFrame[whipChain].left = true;
              else if (seg === 'arms_right' || seg === 'legs_right') whipFrame[whipChain].right = true;
              else whipFrame[whipChain].global = true; // seg === 'arms' ou 'legs'
            }
          }
          //else if (isSlash) segmentData[seg].impactCounts.slash++;
          // DEPOIS:
          else if (isSlash) {
            const slashChain = isArmSeg ? 'arms' : 'legs';
                            
            const timeSinceLastSlash = curr.time - lastSlashTime[slashChain];

            if (timeSinceLastSlash >= SLASH_COOLDOWN_S) {
              // Apenas registra QUE segmento disparou neste frame. A classificação
              // (esq/dir/duplo para membros) e o crédito ocorrem
              // após o loop de segmentos, quando se sabe se ambos os lados foram ativados.
              if (seg === 'arms_left'  || seg === 'legs_left')  {
                slashFrame[slashChain].left = true;
              } else if (seg === 'arms_right' || seg === 'legs_right') {
                slashFrame[slashChain].right = true;
              } else {
                slashFrame[slashChain].global = true; // seg === 'arms' ou 'legs'
              }
            }
          }

          //else if (isPull)  segmentData[seg].impactCounts.pull++;
          // DEPOIS:
          else if (isPull) {
            const pullChain = isArmSeg ? 'arms' : 'legs';
            const timeSinceLastPull = curr.time - lastPullTime[pullChain];

            if (timeSinceLastPull >= PULL_COOLDOWN_S) {
              // Apenas registra QUE segmento da cadeia disparou neste frame. A
              // classificação (esq/dir/duplo) e o crédito ocorrem após o loop de
              // segmentos, quando se sabe se ambos os lados foram ativados.
              if (seg === 'arms_left'  || seg === 'legs_left')  pullFrame[pullChain].left = true;
              else if (seg === 'arms_right' || seg === 'legs_right') pullFrame[pullChain].right = true;
              else pullFrame[pullChain].global = true; // seg === 'arms' ou 'legs'
            }
          }

          // DEPOIS:
          else if (isThrust) {
            const thrustChain = isArmSeg ? 'arms' : 'legs';
            const timeSinceLastThrust = curr.time - lastThrustTime[thrustChain];

            if (timeSinceLastThrust >= THRUST_COOLDOWN_S) {
              // Apenas registra QUE segmento da cadeia disparou neste frame. A
              // classificação (esq/dir/duplo) e o crédito ocorrem após o loop de
              // segmentos, quando se sabe se ambos os lados foram ativados.
              if (seg === 'arms_left'  || seg === 'legs_left')  thrustFrame[thrustChain].left = true;
              else if (seg === 'arms_right' || seg === 'legs_right') thrustFrame[thrustChain].right = true;
              else thrustFrame[thrustChain].global = true; // seg === 'arms' ou 'legs'
            }
          }
          else if (isArc)  {
            // motionShapeCounts.circular: frame counter para motionShapeSummary.
            // Sem cooldown — mede duração da trajetória circular, não frequência.
            // Passa a ser a única fonte de Explosivo em motionShapeSummary.circular
            // (substituindo totalImpactCounts.circular, que agora conta eventos).
            segmentData[seg].motionShapeCounts.circular++;

            const arcChain = isArmSeg ? 'arms' : 'legs';
            const timeSinceLastArc = curr.time - lastArcTime[arcChain];
            if (timeSinceLastArc >= ARC_COOLDOWN_S) {
              segmentData[seg].impactCounts.arc++;

              if (seg === 'arms_left'  || seg === 'legs_left')  segmentData[seg].impactCounts.arcLeft++;
              if (seg === 'arms_right' || seg === 'legs_right') segmentData[seg].impactCounts.arcRight++;

              lastArcTime[arcChain] = curr.time;
            }

            // impactCounts.circular: registra QUE segmento disparou neste frame.
            // A classificação (esq/dir/duplo) e o crédito ocorrem após o loop de
            // segmentos, quando se sabe se ambos os lados da cadeia formaram círculo.
            // circularDouble = molinete/windmill bilateral coordenado.
            const circularChain = isArmSeg ? 'arms' : 'legs';
            if (seg === 'arms_left'  || seg === 'legs_left')  circularFrame[circularChain].left = true;
            else if (seg === 'arms_right' || seg === 'legs_right') circularFrame[circularChain].right = true;
            else circularFrame[circularChain].global = true; // seg === 'arms' ou 'legs'
          }

          // DEPOIS:
          else if (isHit) {
            const timeSinceLastGlobalHit = curr.time - lastGlobalHitTime;
            if (timeSinceLastGlobalHit >= HIT_GLOBAL_COOLDOWN_S) {
              // Registra candidato em vez de contar imediatamente. O hit será atribuído
              // ao segmento de MAIOR jerk (origem física da contração), não ao primeiro
              // na ordem de iteração. Resolve atribuição arbitrária sem alterar o total:
              // o cooldown global continua garantindo 1 evento por contração.
              if (!hitCandidate || Math.abs(jerkNorm) > Math.abs(hitCandidate.jerk)) {
                hitCandidate = { seg, jerk: jerkNorm };
              }
            }
          }
          // Classificação explícita de gesto de profundidade (problema 7)
          // Só avalia segmentos distais onde gesto frontal é semanticamente relevante
          const depthEligible = ['arms', 'arms_left', 'arms_right', 'legs', 'legs_left', 'legs_right'];
          if (depthEligible.includes(seg)) {
            const recentVHist = vHist.slice(-Math.round(fps * 0.3));
            if (recentVHist.length >= 3) {
              const avgVz    = recentVHist.reduce((s, f) => s + (f.vz ?? 0), 0) / recentVHist.length;
              const avgVzAtt = avgVz * VZ_SPEED_WEIGHT;
              const avgVx    = recentVHist.reduce((s, f) => s + Math.abs(f.vx), 0) / recentVHist.length;
              const avgVy    = recentVHist.reduce((s, f) => s + Math.abs(f.vy), 0) / recentVHist.length;

              // Consistência do sinal Z (ZCR baixo = movimento sustentado, não ruído)
              const zSigns   = recentVHist.map(f => Math.sign(f.vz ?? 0)).filter(s => s !== 0);
              const zZCR     = zSigns.length > 1
                ? zSigns.slice(1).filter((s, i) => s !== zSigns[i]).length / zSigns.length
                : 1;

              const zDominant   = Math.abs(avgVzAtt) > Math.max(avgVx, avgVy) * 0.8
                              && Math.abs(avgVzAtt) > 0.06
                              && zZCR < 0.3; // Z consistente — não ruído

              if (zDominant) {
                const depthClass = avgVz < -0.05 ? 'frontal_projection' :
                                  avgVz >  0.05 ? 'frontal_retraction'  : null;
                if (depthClass) {
                  if (!segmentData[seg].depthEvents) segmentData[seg].depthEvents = {};
                  segmentData[seg].depthEvents[depthClass] =
                    (segmentData[seg].depthEvents[depthClass] || 0) + 1;
                }
              }
            }
          }
          // INSERIR após o último else if (isHit) — ainda dentro do if (effortLvl==='Rápido/Explosivo')
          // POSIÇÃO: após linha 1319

          const _algumSubtipo = isPunch || isElbow || isKick || isWhip
                              || isSlash || isPull || isArc || isThrust || isHit;
          if (!_algumSubtipo) {
            // Reavalia conditions() do Explosivo por subtipo, isoladamente,
            // para reportar QUAL subtipo aprovou o frame em conditions() e o
            // subtipagem falhou em espelhar. Chave para diagnosticar divergências
            // entre os dois blocos (ex.: isKick ramo baixo — vide C1).
            const _condSubtipo = {
              isPunch, isElbow, isKick, isWhip,
              isSlash, isPull, isArc, isThrust, isHit
            };
            console.warn('[L4-SEM-SUBTIPO] frame explosivo não classificado', {
              seg, effortLvl, jerkNorm, speed, absVx, absVy, absVz, xySpeed, accel,
              legHipRatio, isArmSeg, isLegSeg,
              // Snapshot dos subtipos AQUI no bloco de subtipagem (todos false por hipótese):
              subtipos_no_bloco: _condSubtipo,
              // Guarda referência para inspecionar via debugger se o subtipo aprovado
              // em conditions() não bate com o daqui — sinal de divergência de espelhamento.
              nota: 'conditions() retornou true mas nenhum subtipo capturou. ' +
                    'Se seg=head/torso/hips: verificar se HIT_ELIGIBLE_SEGS_COND (l.1555) ' +
                    'e HIT_ELIGIBLE_SEGS (l.4452) estão sincronizados. Verificar também ' +
                    'se o build em produção tem esta mesma versão do arquivo.'
            });
          }

          // ── JOELHADA: subgesto de legs_left / legs_right ──────────────────────
          // Critério diferenciado do chute: velocidade frontal moderada com componente
          // vertical ascendente forte — joelho sobe, não se projeta lateralmente.
          // absVy > absVx * 1.5: movimento predominantemente vertical.
          // speed entre 0.25 e 0.7: joelhada é mais curta que chute alto.
          // legHipRatio > 1.8: perna independente do quadril (evita simples caminhada).
          // Detectado APENAS em legs_left e legs_right (não em legs global) para
          // não duplicar com o isKick do segmento agregado.
          const isKnee = isLegSeg
                      && seg !== 'legs'                  // só laterais
                      && speed > 0.25 && speed <= 0.7
                      && absVy > absVx * 1.5             // sobe mais do que avança
                      && absVy > 0.18
                      && jerkNorm > 1.2 * fpsFactor
                      && legHipRatio > 1.8
                      && !isKick;                        // não duplica com chute alto

          if (isKnee) {
           
            const timeSinceLastKnee = curr.time - lastKneeTime['legs'];

            if (timeSinceLastKnee >= KNEE_COOLDOWN_S) {
              segmentData[seg].impactCounts.knee++;
              if (seg === 'legs_left')  segmentData[seg].impactCounts.kneeLeft++;
              if (seg === 'legs_right') segmentData[seg].impactCounts.kneeRight++;

              // effortKickWeighted dentro do cooldown — evita acúmulo por frame
              segmentData[seg].effortKickWeighted =
                (segmentData[seg].effortKickWeighted || 0) + 0.9;

              lastKneeTime['legs'] = curr.time;
            }
          }

            // DEPOIS:
            // [P4] Acumula peso expressivo do core para aplicação na fase final
            // NÃO opera em totalEffort aqui — a acumulação final acontece após o loop
            // DEPOIS:
            // [P4] Acumula peso expressivo do core para aplicação na fase final
            // NÃO opera em totalEffort aqui — a acumulação final acontece após o loop
            if (seg === 'torso' || seg === 'hips') {
              const segVec = lastVecFromHistory(segmentData[seg].velocityHistory);
              const hipVec = lastVecFromHistory(segmentData['hips'].velocityHistory);
              const isIsolation = isExpressiveCoreIsolation(
                seg, speed, jerkNorm, lastHipSpeed, segVec, hipVec, fpsFactor
              );
              const effectiveWeight = explosiveCoreWeight(
                seg, isIsolation, segmentWeights['Explosivo']
              );

              // ── DRAG-MULT PARA EXPLOSIVO × {torso, hips} ────────────────────────
              // Compõe multiplicativamente com explosiveCoreWeight (não substitui).
              // Semântica idêntica ao dragMult aplicado a Rápido/Pesado/Fluidos:
              //   • ratio = relSpeed/speed ≈ 1 → movimento próprio (pés parados) → 1.00
              //   • ratio ≈ 0 → arrasto total por locomoção → 0.60
              // Fecha a lacuna atual em que jerk percussivo de contato de calcanhar
              // (corrida, transição de peso) satisfaz isExpressiveCoreIsolation
              // critério 3 mesmo sem gesto próprio de core.
              // Piso de speed 0.01 (ruído Kalman) — abaixo disso ratio é neutralizado.
              let dragMultExpl = 1.0;
              if (speed >= 0.01) {
                const lastEntry = segmentData[seg].velocityHistory[
                  segmentData[seg].velocityHistory.length - 1
                ];
                const relSp = lastEntry?.relSpeed ?? speed;
                const ratio = Math.max(0, Math.min(1, relSp / speed));
                dragMultExpl = 0.60 + 0.40 * ratio;
              }

              // Registra peso efetivo e default para reconciliação na fase final
              const defaultWeight = segmentWeights['Explosivo']?.[seg] ?? 1.0;
              segmentData[seg].explosiveCoreWeightAccum += effectiveWeight * dragMultExpl;
              segmentData[seg].explosiveCoreCountAccum  += 1;
              // Sinaliza quantas vezes o peso padrão teria sido somado (para subtração precisa)
              if (!segmentData[seg]._explosiveCoreDefaultAccum) segmentData[seg]._explosiveCoreDefaultAccum = 0;
              segmentData[seg]._explosiveCoreDefaultAccum += defaultWeight;
            }

          // Isolamento percussivo de torso — subtipo exclusivo do core na dança
          // Detecta: popping de peito, boogaloo, isolamento de ombro com jerk alto
          if (
            (seg === 'torso' || seg === 'arms_left' || seg === 'arms_right')
            && !isPunch && !isElbow && !isWhip && !isSlash && !isHit  // ← !isElbow adicionado
            && Math.abs(jerkNorm) > 1.2 * fpsFactor
            && speed > 0.06 && speed <= 0.35          // amplitude moderada — não é macromovimento
            && Math.abs(accel) > 0.25                  // aceleração relevante
          ) {
            segmentData[seg].impactCounts.isolation = (segmentData[seg].impactCounts.isolation || 0) + 1;
          }

          // ── FORMA/ESPAÇO: estacado — jerk alto + impulso de curta duração ────────
          // Critério: jerk alto (zona Explosivo já confirmada) E speed que decai
          // dentro de 3 frames — o gesto para abruptamente após o pico.
          // HIT_DECAY_FRAMES já calcula esse padrão em detectHit; aqui aplica-se
          // diretamente via vHist sem depender do subtipo de impacto detectado.
          if (effortLvl === 'Explosivo') {
            const recentSpeeds = vHist.slice(-(gestureWindows.hitDecay + 1)).map(f => f.speed);
            if (recentSpeeds.length >= 2) {
              const peakIdx = recentSpeeds.indexOf(Math.max(...recentSpeeds));
              const isShortImpulse = peakIdx >= recentSpeeds.length - gestureWindows.hitDecay
                && recentSpeeds[recentSpeeds.length - 1] < recentSpeeds[peakIdx] * 0.70;
              if (isShortImpulse) segmentData[seg].motionShapeCounts.estacado++;
            }
          }
        }
      }

      // Acumula velocidade para cálculo de média por segmento
      segmentData[seg].sumSpeed += speed;
      segmentData[seg].speedCount++;
    });

    // Detector de fundamentos consome o snapshot montado durante o forEach
    // acima. Uma chamada por frame — mesma semântica de "transação por frame"
    // esperada pelo detector. Não altera nenhum acumulador de esforço.
    fundamentalsDetector.processFrame(_fundamentalsFrameSnapshot);

    // ─── ATRIBUIÇÃO DE HIT À ORIGEM DA CONTRAÇÃO ────────────────────────────────
    // Após avaliar todos os segmentos, credita o hit ao de maior jerk (origem física
    // da contração percussiva). O cooldown global já foi reservado no bloco isHit;
    // aqui apenas materializa a contagem no segmento correto e avança o timestamp.
    if (hitCandidate) {
      segmentData[hitCandidate.seg].impactCounts.hit++;
      lastGlobalHitTime = curr.time;
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO PULL (unilateral vs bilateral) ───────────────
    // Garante invariante estrito: pull === pullLeft + pullRight + pullDouble.
    //  - ambos os laterais ativos  → pullDouble (gesto bilateral coordenado)
    //  - apenas um lateral ativo   → pullLeft / pullRight
    //  - apenas o global ativo     → pullDouble (centróide combinado = bilateral)
    //  - global + um lateral       → o lateral define o lado; global é redundância
    for (const chain of ['arms', 'legs']) {
      const f = pullFrame[chain];
      if (!f.left && !f.right && !f.global) continue;

      if (f.left && f.right) {
        segmentData[chain].impactCounts.pull++;
        segmentData[chain].impactCounts.pullDouble++;
      } else if (f.left) {
        const seg = `${chain}_left`;
        segmentData[seg].impactCounts.pull++;
        segmentData[seg].impactCounts.pullLeft++;
      } else if (f.right) {
        const seg = `${chain}_right`;
        segmentData[seg].impactCounts.pull++;
        segmentData[seg].impactCounts.pullRight++;
      } else { // só global
        segmentData[chain].impactCounts.pull++;
        segmentData[chain].impactCounts.pullDouble++;
      }

      lastPullTime[chain] = curr.time;
    }

// ─── CLASSIFICAÇÃO E CRÉDITO DO WHIP (unilateral vs bilateral) ───────────────
    // Mesma lógica do pull. whipDouble = chicote bilateral coordenado (ambos os
    // braços/pernas em cascata simultânea, ou centróide global detectando whip simétrico).
    // Garante invariante: whip === whipLeft + whipRight + whipDouble.
    for (const chain of ['arms', 'legs']) {
      const f = whipFrame[chain];
      if (!f.left && !f.right && !f.global) continue;

      if (f.left && f.right) {
        segmentData[chain].impactCounts.whip++;
        segmentData[chain].impactCounts.whipDouble++;
      } else if (f.left) {
        const seg = `${chain}_left`;
        segmentData[seg].impactCounts.whip++;
        segmentData[seg].impactCounts.whipLeft++;
      } else if (f.right) {
        const seg = `${chain}_right`;
        segmentData[seg].impactCounts.whip++;
        segmentData[seg].impactCounts.whipRight++;
      } else { // só global
        segmentData[chain].impactCounts.whip++;
        segmentData[chain].impactCounts.whipDouble++;
      }

      lastWhipTime[chain] = curr.time;
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO SLASH (unilateral / bilateral / central) ─────
    // Membros (arms, legs): esq/dir/duplo como pull e whip.
    // head NÃO é elegível para slash em Explosivo — o único subtipo elegível para
    // head é isHit (creditado via hitCandidate, l. ~4291).
    // Invariante: slash === slashLeft + slashRight + slashDouble.
    for (const chain of ['arms', 'legs']) {
      const f = slashFrame[chain];
      if (!f.left && !f.right && !f.global) continue;

      if (f.left && f.right) {
        segmentData[chain].impactCounts.slash++;
        segmentData[chain].impactCounts.slashDouble++;
      } else if (f.left) {
        const seg = `${chain}_left`;
        segmentData[seg].impactCounts.slash++;
        segmentData[seg].impactCounts.slashLeft++;
      } else if (f.right) {
        const seg = `${chain}_right`;
        segmentData[seg].impactCounts.slash++;
        segmentData[seg].impactCounts.slashRight++;
      } else { // só global
        segmentData[chain].impactCounts.slash++;
        segmentData[chain].impactCounts.slashDouble++;
      }

      lastSlashTime[chain] = curr.time;
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO THRUST (unilateral vs bilateral) ─────────────
    // Mesma lógica do pull (duas cadeias, sem head). thrustDouble = furada bilateral
    // coordenada (ambos os braços/pernas avançando em linha reta simultaneamente).
    // Garante invariante: thrust === thrustLeft + thrustRight + thrustDouble.
    for (const chain of ['arms', 'legs']) {
      const f = thrustFrame[chain];
      if (!f.left && !f.right && !f.global) continue;

      if (f.left && f.right) {
        segmentData[chain].impactCounts.thrust++;
        segmentData[chain].impactCounts.thrustDouble++;
      } else if (f.left) {
        const seg = `${chain}_left`;
        segmentData[seg].impactCounts.thrust++;
        segmentData[seg].impactCounts.thrustLeft++;
      } else if (f.right) {
        const seg = `${chain}_right`;
        segmentData[seg].impactCounts.thrust++;
        segmentData[seg].impactCounts.thrustRight++;
      } else { // só global
        segmentData[chain].impactCounts.thrust++;
        segmentData[chain].impactCounts.thrustDouble++;
      }

      lastThrustTime[chain] = curr.time;
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO PUNCH (unilateral vs duplo) ──────────────────
    // Cadeia ÚNICA (arms): socos são exclusivamente de braço, sem cadeia de perna.
    // punchDouble = soco duplo simultâneo (ambos os punhos avançando juntos).
    // Preserva effortPunchWeighted (peso 1.3) para créditos laterais e duplo.
    // Garante invariante: punch === punchLeft + punchRight + punchDouble.
    {
      const f = punchFrame;
      if (f.left || f.right || f.global) {
        if (f.left && f.right) {
          segmentData.arms.impactCounts.punch++;
          segmentData.arms.impactCounts.punchDouble++;
          segmentData.arms.effortPunchWeighted = (segmentData.arms.effortPunchWeighted || 0) + 1.3;
        } else if (f.left) {
          segmentData.arms_left.impactCounts.punch++;
          segmentData.arms_left.impactCounts.punchLeft++;
          segmentData.arms_left.effortPunchWeighted = (segmentData.arms_left.effortPunchWeighted || 0) + 1.3;
        } else if (f.right) {
          segmentData.arms_right.impactCounts.punch++;
          segmentData.arms_right.impactCounts.punchRight++;
          segmentData.arms_right.effortPunchWeighted = (segmentData.arms_right.effortPunchWeighted || 0) + 1.3;
        } else { // só global
          segmentData.arms.impactCounts.punch++;
          segmentData.arms.impactCounts.punchDouble++;
          segmentData.arms.effortPunchWeighted = (segmentData.arms.effortPunchWeighted || 0) + 1.3;
        }
        lastPunchTime['arms'] = curr.time;
      }
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO ELBOW (unilateral vs duplo) ──────────────────
    // Apenas laterais são elegíveis (arms global não dispara elbow), então NÃO há
    // ramo "só global". elbowDouble = cotovelada dupla real (ambos os cotovelos no
    // mesmo frame). Preserva effortPunchWeighted (peso 1.0, menor que soco).
    // Garante invariante: elbow === elbowLeft + elbowRight + elbowDouble.
    {
      const f = elbowFrame;
      if (f.left || f.right) {
        const timeSinceLastElbow = curr.time - lastElbowTime['arms'];
        if (timeSinceLastElbow >= ELBOW_COOLDOWN_S) {
          if (f.left && f.right) {
            segmentData.arms.impactCounts.elbow++;
            segmentData.arms.impactCounts.elbowDouble++;
            segmentData.arms.effortPunchWeighted = (segmentData.arms.effortPunchWeighted || 0) + 1.0;
          } else if (f.left) {
            segmentData.arms_left.impactCounts.elbow++;
            segmentData.arms_left.impactCounts.elbowLeft++;
            segmentData.arms_left.effortPunchWeighted = (segmentData.arms_left.effortPunchWeighted || 0) + 1.0;
          } else { // f.right
            segmentData.arms_right.impactCounts.elbow++;
            segmentData.arms_right.impactCounts.elbowRight++;
            segmentData.arms_right.effortPunchWeighted = (segmentData.arms_right.effortPunchWeighted || 0) + 1.0;
          }
          lastElbowTime['arms'] = curr.time;
        }
      }
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO KICK (unilateral vs duplo) ───────────────────
    // Cadeia ÚNICA (legs), análogo ao punch. kickDouble = chute duplo simultâneo
    // (ambas as pernas, como salto com chute duplo ou tesoura). Preserva
    // effortKickWeighted (peso 1.3). Garante invariante:
    // kick === kickLeft + kickRight + kickDouble.
    {
      const f = kickFrame;
      if (f.left || f.right || f.global) {
        const timeSinceLastKick = curr.time - lastKickTime['legs'];
        if (timeSinceLastKick >= KICK_COOLDOWN_S) {
          if (f.left && f.right) {
            segmentData.legs.impactCounts.kick++;
            segmentData.legs.impactCounts.kickDouble++;
            segmentData.legs.effortKickWeighted = (segmentData.legs.effortKickWeighted || 0) + 1.3;
          } else if (f.left) {
            segmentData.legs_left.impactCounts.kick++;
            segmentData.legs_left.impactCounts.kickLeft++;
            segmentData.legs_left.effortKickWeighted = (segmentData.legs_left.effortKickWeighted || 0) + 1.3;
          } else if (f.right) {
            segmentData.legs_right.impactCounts.kick++;
            segmentData.legs_right.impactCounts.kickRight++;
            segmentData.legs_right.effortKickWeighted = (segmentData.legs_right.effortKickWeighted || 0) + 1.3;
          } else { // só global
            segmentData.legs.impactCounts.kick++;
            segmentData.legs.impactCounts.kickDouble++;
            segmentData.legs.effortKickWeighted = (segmentData.legs.effortKickWeighted || 0) + 1.3;
          }
          lastKickTime['legs'] = curr.time;
        }
      }
    }

    // ─── CLASSIFICAÇÃO E CRÉDITO DO CIRCULAR EXPLOSIVO (unilateral vs duplo) ─────
    // Duas cadeias (arms, legs). circularDouble = círculo bilateral coordenado
    // (molinete duplo, windmill). Compartilha cooldown (ARC_COOLDOWN_S) e gatilho
    // (isArc) com arc, mas a contagem de eventos é independente.
    // Garante invariante: circular === circularLeft + circularRight + circularDouble.
    for (const chain of ['arms', 'legs']) {
      const f = circularFrame[chain];
      if (!f.left && !f.right && !f.global) continue;

      const timeSinceLastCircular = curr.time - lastCircularTime[chain];
      if (timeSinceLastCircular < ARC_COOLDOWN_S) continue;

      if (f.left && f.right) {
        segmentData[chain].impactCounts.circular++;
        segmentData[chain].impactCounts.circularDouble++;
      } else if (f.left) {
        const seg = `${chain}_left`;
        segmentData[seg].impactCounts.circular++;
        segmentData[seg].impactCounts.circularLeft++;
      } else if (f.right) {
        const seg = `${chain}_right`;
        segmentData[seg].impactCounts.circular++;
        segmentData[seg].impactCounts.circularRight++;
      } else { // só global
        segmentData[chain].impactCounts.circular++;
        segmentData[chain].impactCounts.circularDouble++;
      }

      lastCircularTime[chain] = curr.time;
    }

    // ─── DETECÇÃO DE BODY WAVE (pós-loop de segmentos) ──────────────────────────
    // Executada UMA vez por frame, após todos os velocityHistory deste timestamp
    // terem sido atualizados. Avalia a cadeia spine; cooldown impede recontagem
    // da mesma onda em frames consecutivos.
    {
      const timeSinceLastWave = curr.time - lastBodyWaveTime;
      if (timeSinceLastWave >= BODY_WAVE_COOLDOWN_S) {
        // OR lógico entre todas as cadeias: body wave é UM evento do corpo,
        // independente de quantas cadeias propagam. Cooldown global único impede
        // que uma onda que viaja por spine + membros conte múltiplas vezes.
        // Short-circuit: para na primeira cadeia que detecta (eficiência).
        const waveChain = ['spine', 'armLeft', 'armRight', 'legLeft', 'legRight']
          .find(c => detectBodyWavePropagation(c));
        if (waveChain) {
          bodyWaveCount++;
          lastBodyWaveTime = curr.time;
          // Registra qual cadeia disparou — alimenta breakdown no retorno (passo 3).
          bodyWaveByChain[waveChain] = (bodyWaveByChain[waveChain] ?? 0) + 1;
        }
      }
    }

    // =============================================
    // DETECÇÃO DE POSTURA – 4 NÍVEIS CALIBRADOS
    // =============================================
    const hipsIdx = [23, 24];
    let hipX = 0, hipY = 0, hipCount = 0;
    let shoulderX = 0, shoulderY = 0, shoulderCount = 0;

    hipsIdx.forEach(idx => {
      const p = curr.stabilized[idx];
      if (p && p.visibility > 0.5) { hipX += p.x; hipY += p.y; hipCount++; }
    });

    [11, 12].forEach(idx => {
      const p = curr.stabilized[idx];
      if (p && p.visibility > 0.5) { shoulderX += p.x; shoulderY += p.y; shoulderCount++; }
    });

    if (hipCount > 0 && shoulderCount > 0) {
      const avgHipY      = hipY / hipCount;
      const avgShoulderY = shoulderY / shoulderCount;
      const deltaY       = avgShoulderY - avgHipY;
      const hipHeight    = avgHipY;
      const torsoCompressed = Math.abs(deltaY) < 0.05;

      let posture = 'standing';
      if (hipHeight >= 0.85 || torsoCompressed) {
        posture = 'ground';
      } else if (hipHeight >= 0.72 || deltaY >= -0.08) {
        posture = 'crouched';
      } else if (hipHeight >= 0.58 || deltaY >= -0.10) {
        posture = 'inclined';
      } else {
        posture = 'standing';
      }

      //postureAnalysis.history.push({ time: curr.time, posture });

      // Suavização temporal de postura
      if (!postureAnalysis._smooth) {
        postureAnalysis._smooth = { lastPosture: posture, counter: 0 };
      }
      const smooth = postureAnalysis._smooth;
      if (posture !== smooth.lastPosture) {
        smooth.counter++;
        if (smooth.counter < smoothFrames) {
          posture = smooth.lastPosture;
        } else {
          smooth.lastPosture = posture;
          smooth.counter = 0;
        }
      } else {
        smooth.counter = 0;
      }

      //postureAnalysis.currentPosture = posture;
      currentPosture = posture;
      postureAnalysis.timeDistribution[posture] += dt;
      // substituir o push que estava antes por:
      //postureAnalysis.history.push({ time: curr.time, posture });   // postura já suavizada
      postureAnalysis.history.push({ time: curr.time - analysisStartTime, posture });   // postura já suavizada
      // Rodada 8 (aditivo) — mesmo gate de visibilidade da postura (hipCount > 0
      // e shoulderCount > 0). facing: +1 de frente (ombro esq. à direita da tela),
      // −1 de costas, 0 quando um dos ombros não está visível.
      {
        const sL = curr.stabilized[11], sR = curr.stabilized[12];
        const facing = (sL && sR && sL.visibility > 0.5 && sR.visibility > 0.5) ? Math.sign(sL.x - sR.x) : 0;
        // Rodada 11 (aditivo): distância de punhos e tornozelos ao centro do tronco
        // (ponto médio entre ombros e quadris), em unidades da ALTURA da imagem —
        // x corrigido pela proporção do vídeo (config.videoAspect, de fpsCalculate).
        // null quando o ponto não está visível. torsoLen2: comprimento do tronco
        // na mesma unidade, para o consumidor normalizar.
        const ax  = (Number.isFinite(config.videoAspect) && config.videoAspect > 0) ? config.videoAspect : 1;
        const hcx = hipX / hipCount,           hcy = hipY / hipCount;
        const scx = shoulderX / shoulderCount, scy = shoulderY / shoulderCount;
        const tcx = (hcx + scx) / 2,           tcy = (hcy + scy) / 2;
        const limbDist = (idx) => {
          const q = curr.stabilized[idx];
          return (q && q.visibility > 0.5) ? Math.hypot((q.x - tcx) * ax, q.y - tcy) : null;
        };
        postureAnalysis.trajectory.push({
          time:      curr.time - analysisStartTime,
          hipX:      hipX / hipCount,
          bodyScale: curr.bodyScale ?? null,
          torsoLen:  Math.abs(deltaY),   // altura do tronco (ombros→quadris) — não muda com o giro do tronco
          facing,
          // Rodada 11 (aditivo)
          timeAbs:   curr.time,          // mesma base de tempo do velocityHistory
          torsoLen2: Math.hypot((scx - hcx) * ax, scy - hcy),
          limbs:     { wl: limbDist(15), wr: limbDist(16), al: limbDist(27), ar: limbDist(28) }
        });
      }

      // Detecção de salto
      // Detecção de salto
      // Thresholds em unidades normalizadas por segundo (Y ∈ [0,1] do MediaPipe).
      // Calibrados para amplitudes típicas de dança (5-15% da altura enquadrada) —
      // os valores anteriores (-0.8/-0.3/0.6) exigiam salto atlético de 15-20cm
      // sobre corpo inteiro enquadrado; saltinhos em dança nunca atingiam.
      // Adicionalmente, o Kalman externo aplicado em `stabilized` atenua velocidades,
      // reforçando a necessidade de limiares menores em posições estabilizadas.
      const hipVelocityY = lastHipY !== null ? (avgHipY - lastHipY) / dt : 0;
      const jumpCooldownOk =
        (lastJumpTime === undefined) || (curr.time - lastJumpTime) > JUMP_COOLDOWN_S;
      if (hipVelocityY < -0.4 && lastHipVelocityY > -0.2
          && Math.abs(hipVelocityY) > 0.4 && jumpCooldownOk) {
        // height: fórmula preservada; a nova escala (0.15 + v×-0.2) continua
        // produzindo alturas ~15-30cm em u.n. — coerente com a amplitude captada.
        const height = Math.max(0, 0.15 + (hipVelocityY * -0.2));
        postureAnalysis.events.jumps.push({
          time: curr.time - analysisStartTime,
          height: parseFloat(height.toFixed(3)),
          posture: currentPosture
        });
        lastJumpTime = curr.time;
      }
      lastHipVelocityY = hipVelocityY;
      lastHipY         = avgHipY;

      // Detecção de giro
      const hipCenterX      = hipX / hipCount;
      const shoulderCenterX = shoulderX / shoulderCount;
      const currentAngle    = Math.atan2(avgShoulderY - avgHipY, shoulderCenterX - hipCenterX) * (180 / Math.PI);

      if (lastShoulderAngle !== null) {
        let deltaAngle = currentAngle - lastShoulderAngle;
        if (deltaAngle >  180) deltaAngle -= 360;
        if (deltaAngle < -180) deltaAngle += 360;

        // Deadband: só integra deltas acima do ruído → Σ|Δθ| não incha em fps alto.
        if (Math.abs(deltaAngle) > SPIN_NOISE_DEADBAND_DEG) {
          const sign = Math.sign(deltaAngle);
          if (lastSpinSign !== 0 && sign !== lastSpinSign) spinReversals++;
          lastSpinSign = sign;

          spinAccum    += Math.abs(deltaAngle);
          spinNetAccum += deltaAngle;                 // (Ins. 5c) integral ASSINADA
          lastSpinContribTime = curr.time;

          if (spinReversals >= SPIN_MAX_REVERSALS) {
            spinAccum          = 0;
            spinNetAccum       = 0;                   // (Ins. 5c) housekeeping
            spinReversals      = 0;
            lastSpinSign       = 0;
            lastSpinContribTime = null;
          }
        } else if (lastSpinContribTime !== null
                   && (curr.time - lastSpinContribTime) > SPIN_MEMORY_S) {
          spinAccum      = 0;
          spinNetAccum   = 0;                         // (Ins. 5c)
          spinReversals  = 0;
          lastSpinSign   = 0;
        }
        // (Ins. 5c) Disparo por |Σ Δθ| — dominância líquida de direção.
        // Oscilação: componentes se cancelam, |netAccum| não cresce → não dispara.
        // Giro real (mesmo com pequenas correções): domina uma direção → dispara.
        if ((Math.abs(deltaAngle) / dt) > SPIN_INSTANT_MIN_DEG_S
            && Math.abs(spinNetAccum) > SPIN_ACCUM_MIN_DEG) {
          postureAnalysis.events.spins.push({
            time: curr.time - analysisStartTime,
            rotations: parseFloat((spinAccum / 360).toFixed(1)),  // caminho angular acumulado da linha do tronco no plano XY
            posture: currentPosture,
            // 'trunkTilt': variação rápida do ângulo hipCenter→shoulderCenter no
            // plano XY da câmera. Captura tumbles, quedas em rotação e spins
            // acrobáticos horizontais — NÃO piruetas verticais (essas vão em 'axial').
            axis: 'trunkTilt'
            //axis: 'frontal'
          });
          spinAccum          = 0;
          spinNetAccum       = 0;                     // (Ins. 5c)
          spinReversals      = 0;
          lastSpinSign       = 0;
          lastSpinContribTime = null;
        }
      }

      // ═══════════════════════════════════════════════════════════════════
      // CAMADA DE LATERALIDADE (canal binário confirmatório para giros axiais)
      // ═══════════════════════════════════════════════════════════════════
      // Rodada ANTES do canal SAG para que os timestamps de inversão estejam
      // disponíveis quando o SAG anexar `confidence` no evento emitido.
      // Reaproveita os landmarks já validados pelo gate hipCount/shoulderCount.
      {
        const shL_ = curr.stabilized[11], shR_ = curr.stabilized[12];
        const hpL_ = curr.stabilized[23], hpR_ = curr.stabilized[24];

        // Ombros
        if (shL_?.visibility > 0.5 && shR_?.visibility > 0.5) {
          const dSh = shR_.x - shL_.x;
          const aSh = Math.abs(dSh);
          if (aSh > latShMaxAbs) latShMaxAbs = aSh;
          // Deadband híbrido: relativo (>40% do máximo observado) + piso absoluto
          // (>5% da imagem) — este último impede que vídeos em perfil oscilante
          // populem latShMaxAbs com ruído e gerem falsas inversões.
          if (latShMaxAbs > SIDE_MIN_MAXABS
              && aSh / latShMaxAbs > SIDE_DEADBAND_FRAC) {
            const s = Math.sign(dSh);
            if (latLastShSign !== 0 && s !== latLastShSign) {
              latShReversals++;
              latShRevAccumForEmit++;
              latLastShReversalTime = curr.time;
              // Emissão autônoma: cada par de inversões (2 = uma volta completa)
              // — deduplicado contra emissões SAG recentes.
              if (latShRevAccumForEmit >= 2
                  && (curr.time - lastSagEmitTime) > SIDE_MATCH_WINDOW_S) {
                postureAnalysis.events.spins.push({
                  time: curr.time - analysisStartTime,
                  rotations: 1.0,
                  posture: currentPosture,
                  axis: 'axial',
                  source: 'laterality-shoulder',
                  confidence: 'high'
                });
                lastLateralityEmitTime = curr.time;
                latShRevAccumForEmit = 0;
              } else if (latShRevAccumForEmit >= 2) {
                // Reset mesmo quando dedup impede emissão — evita acumulação indefinida.
                latShRevAccumForEmit = 0;
              }
            }
            latLastShSign = s;
          }
        }

        // Hips — mesma lógica; emissão autônoma exige SINCRONIA com ombros
        // (evita torção parcial do tronco disparar sem giro real).
        if (hpL_?.visibility > 0.5 && hpR_?.visibility > 0.5) {
          const dHp = hpR_.x - hpL_.x;
          const aHp = Math.abs(dHp);
          if (aHp > latHpMaxAbs) latHpMaxAbs = aHp;
          if (latHpMaxAbs > SIDE_MIN_MAXABS
              && aHp / latHpMaxAbs > SIDE_DEADBAND_FRAC) {
            const s = Math.sign(dHp);
            if (latLastHpSign !== 0 && s !== latLastHpSign) {
              latHpReversals++;
              latHpRevAccumForEmit++;
              latLastHpReversalTime = curr.time;
              if (latHpRevAccumForEmit >= 2) {
                const shSync = Math.abs(curr.time - latLastShReversalTime) < SIDE_MATCH_WINDOW_S;
                if (shSync
                    && (curr.time - lastSagEmitTime) > SIDE_MATCH_WINDOW_S
                    && (curr.time - lastLateralityEmitTime) > SIDE_MATCH_WINDOW_S) {
                  postureAnalysis.events.spins.push({
                    time: curr.time - analysisStartTime,
                    rotations: 1.0,
                    posture: currentPosture,
                    axis: 'axial',
                    source: 'laterality-hip',
                    confidence: 'high'
                  });
                  lastLateralityEmitTime = curr.time;
                }
                latHpRevAccumForEmit = 0;
              }
            }
            latLastHpSign = s;
          }
        }
      }

      // DETECÇÃO COMPLEMENTAR: giro sagital (pirueta frontal) via variação de largura de ombros
      const sh11 = curr.stabilized[11];
      const sh12 = curr.stabilized[12];
      if (sh11?.visibility > 0.5 && sh12?.visibility > 0.5) {
        const shoulderWidth = Math.hypot(sh12.x - sh11.x, sh12.y - sh11.y);
        // Largura máxima observada = corpo de frente para a câmera = 0° de rotação sagital.
        // Atualizada antes do cálculo para que rCurr seja sempre <= 1 no frame de novo máximo.
        if (postureAnalysis._maxShoulderWidth === undefined
            || shoulderWidth > postureAnalysis._maxShoulderWidth) {
          postureAnalysis._maxShoulderWidth = shoulderWidth;
        }

        if (postureAnalysis._lastShoulderWidth !== undefined
            && postureAnalysis._maxShoulderWidth > 0.01) {
          const widthDelta = Math.abs(shoulderWidth - postureAnalysis._lastShoulderWidth);
          const refWidth   = postureAnalysis._maxShoulderWidth;   // ← declarado ANTES de relRate

          // dt REAL do canal SAG — robusto a gaps de visibilidade dos ombros:
          // se houve oclusão, o intervalo cresce e a taxa não é superestimada.
          const dtSag = (postureAnalysis._lastShoulderTime !== undefined)
            ? Math.max(curr.time - postureAnalysis._lastShoulderTime, 1e-6)
            : (dt || frameDuration);

          // Taxa RELATIVA: fração da largura máxima observada, por segundo.
          // Invariante a fps (÷dt) e a bodyScale (÷refWidth), preservando o significado físico.
          const relRate = (widthDelta / refWidth) / dtSag;

          if (relRate > SAG_WIDTH_REL_RATE_MIN_PER_S) {
            // acos(w / refWidth) retorna o ângulo de rotação axial implícito pela largura.
            // Clamp duplo em [0, 1] protege contra NaN por ruído numérico de ponto flutuante
            // quando shoulderWidth ≈ refWidth (resultado levemente > 1 é possível).
            const rPrev     = Math.min(1, Math.max(0, postureAnalysis._lastShoulderWidth / refWidth));
            const rCurr     = Math.min(1, Math.max(0, shoulderWidth / refWidth));
            const thetaPrev = Math.acos(rPrev) * (180 / Math.PI);
            const thetaCurr = Math.acos(rCurr) * (180 / Math.PI);

            // ── ASSINATURA DE ROTAÇÃO EM BLOCO vs TORÇÃO ────────────────────
            // shoulderWidth encurta em DOIS cenários fisicamente distintos:
            //   (a) giro genuíno de corpo inteiro em torno do eixo vertical
            //       → cíngulo escapular E cíngulo pélvico rotam juntos
            //       → rot_mag_sh ≈ rot_mag_hp, twist_asymmetry ≈ 0
            //   (b) torção/isolação (samba shoulders, isolação de quadril)
            //       → apenas um cíngulo rota
            //       → um rot_mag alto, outro baixo, |twist_asymmetry| grande
            // A camada espacial (spatialProxyLayer) já expõe as duas medidas
            // sincronizadas ao frame corrente (lastProxies atualizado em l. 2666,
            // ANTES desta detecção). Usamos min() dos rot_mag e |twist_asymmetry|
            // para classificar a natureza da rotação neste frame.
            //
            // Limiares:
            //   BLOCK_ROT_MIN = 0.05  → ambos os cíngulos com ≥5% de encurtamento
            //                          (calibrado pelo mesmo ordem de grandeza do
            //                          gate asym≥0.05 em l. 5588, com sinal invertido)
            //   BLOCK_ASYM_MAX = 0.08 → |twist_asymmetry| pequena o suficiente para
            //                          admitir bloco (rotações reais têm pequenos
            //                          delays entre cíngulos por leve elasticidade
            //                          da coluna; 0.08 tolera esse desalinhamento)
            const BLOCK_ROT_MIN  = 0.05;
            const BLOCK_ASYM_MAX = 0.08;
            const proxyOk =
              lastProxies && lastProxies.conf_twist > 0.4;
            const isBlockRotation = proxyOk &&
              Math.min(lastProxies.rot_mag_sh, lastProxies.rot_mag_hp) >= BLOCK_ROT_MIN &&
              Math.abs(lastProxies.twist_asymmetry) < BLOCK_ASYM_MAX;
            const isRotationalIsolation = proxyOk &&
              Math.abs(lastProxies.twist_asymmetry) >= BLOCK_ASYM_MAX &&
              Math.max(lastProxies.rot_mag_sh, lastProxies.rot_mag_hp) >= BLOCK_ROT_MIN;
            // Modo NEUTRO (proxy indisponível OU nenhuma das duas assinaturas
            // caracterizada): fallback conservador — mantém comportamento anterior
            // de acumular em sagThetaAccum, para não regredir em vídeos onde a
            // camada espacial fica degradada (baixa visibilidade dos cíngulos).
            const isNeutralFrame = !isBlockRotation && !isRotationalIsolation;

            // Canal PRÓPRIO — não contamina o acumulador frontal (lean ≠ giro axial).
            // Delta ASSINADO: direção da mudança da largura (afastando/retornando à câmera).
            // dTheta absoluto é o incremento contribuído; signedDTheta é para reversões e net.
            const signedDTheta = thetaCurr - thetaPrev;
            const dTheta       = Math.abs(signedDTheta);

            // Ramo isolado: contabiliza em bucket paralelo, NÃO em spins.
            // Uso: eventos discretos de torção/isolação preservados como dado
            // complementar (não vão ao renderPostureEventChart).
            if (isRotationalIsolation && dTheta > SPIN_NOISE_DEADBAND_DEG) {
              postureAnalysis._isolationThetaAccum =
                (postureAnalysis._isolationThetaAccum || 0) + dTheta;
              postureAnalysis._lastIsolationContribTime = curr.time;
              // Disparo simétrico ao ramo de bloco (mesmo caminho angular mínimo).
              if (postureAnalysis._isolationThetaAccum > SAG_ACCUM_MIN_DEG) {
                postureAnalysis.events.rotationalIsolations.push({
                  time: curr.time - analysisStartTime,
                  rotations: parseFloat((postureAnalysis._isolationThetaAccum / 360).toFixed(1)),
                  posture: currentPosture,
                  // 'shoulder': samba shoulders (rot_mag_sh > rot_mag_hp).
                  // 'hip':     isolação de quadril (rot_mag_hp > rot_mag_sh).
                  side: lastProxies.twist_asymmetry > 0 ? 'shoulder' : 'hip',
                  peakAsymmetry: parseFloat(Math.abs(lastProxies.twist_asymmetry).toFixed(3)),
                });
                postureAnalysis._isolationThetaAccum = 0;
                postureAnalysis._lastIsolationContribTime = null;
              }
            } else if (postureAnalysis._lastIsolationContribTime !== null
                       && postureAnalysis._lastIsolationContribTime !== undefined
                       && (curr.time - postureAnalysis._lastIsolationContribTime) > SPIN_MEMORY_S) {
              // Timeout do acumulador de isolação — simétrico ao SPIN_MEMORY_S do canal principal.
              postureAnalysis._isolationThetaAccum = 0;
              postureAnalysis._lastIsolationContribTime = null;
            }

            // Ramo de bloco OU neutro: alimenta sagThetaAccum como antes.
            if ((isBlockRotation || isNeutralFrame) && dTheta > SPIN_NOISE_DEADBAND_DEG) {
              const sign = Math.sign(signedDTheta);
              if (lastSagSign !== 0 && sign !== lastSagSign) sagReversals++;
              lastSagSign = sign;

              sagThetaAccum    += dTheta;
              sagNetThetaAccum += signedDTheta;   // (Ins. 5c) integral ASSINADA
              lastSagContribTime = curr.time;

              if (sagReversals >= SAG_MAX_REVERSALS) {
                sagThetaAccum    = 0;
                sagNetThetaAccum = 0;             // (Ins. 5c)
                sagReversals     = 0;
                lastSagSign      = 0;
                lastSagContribTime = null;
              }
            } else if (lastSagContribTime !== null
                       && (curr.time - lastSagContribTime) > SPIN_MEMORY_S) {
              sagThetaAccum    = 0;
              sagNetThetaAccum = 0;               // (Ins. 5c)
              sagReversals     = 0;
              lastSagSign      = 0;
            }
            // Disparo por Σ|dTheta| (bruto). A alternativa |Σ signedDTheta|
            // (Ins. 5c original) foi projetada para filtrar oscilação, mas no
            // canal SAG o próprio giro real produz signedDTheta alternando de
            // sinal (θ = acos(w/refWidth) sobe até 90° e desce até 0 duas vezes
            // por rotação) — |Σ signedDTheta| voltava a zero periodicamente e
            // NUNCA cruzava SAG_ACCUM_MIN_DEG. O filtro de oscilação parasita
            // é assegurado por: (a) o timeout SPIN_MEMORY_S entre contribuições,
            // (b) SAG_MAX_REVERSALS = 8 acima. sagNetThetaAccum permanece
            // acumulando para diagnóstico downstream, mas não decide o disparo.
            // Disparo por Σ|dTheta| (bruto). [comentário completo da Correção B]
            if (sagThetaAccum > SAG_ACCUM_MIN_DEG) {
              // Dedup: se a camada de lateralidade emitiu recentemente para esta
              // mesma rotação, o SAG suprime — o evento binário já cobriu.
              if ((curr.time - lastLateralityEmitTime) > SIDE_MATCH_WINDOW_S) {
                // Confidence:
                //   'high'   → houve inversão de lateralidade nos últimos 600ms
                //              (giro EFETIVAMENTE completou ≥180° axiais);
                //   'medium' → SAG acumulou 180° brutos mas nenhuma inversão binária
                //              observada — giro parcial ou variação de largura por
                //              outra causa (ex. deslocamento em Z, oclusão).
                const sideConfirmed =
                  Math.abs(curr.time - latLastShReversalTime) < 0.6 ||
                  Math.abs(curr.time - latLastHpReversalTime) < 0.6;
                postureAnalysis.events.spins.push({
                  time: curr.time - analysisStartTime,
                  rotations: parseFloat((sagThetaAccum / 360).toFixed(1)),
                  posture: currentPosture,
                  axis: 'axial',
                  source: 'sag',
                  confidence: sideConfirmed ? 'high' : 'medium'
                });
                lastSagEmitTime = curr.time;
              }
              sagThetaAccum      = 0;
              sagNetThetaAccum   = 0;
              sagReversals       = 0;
              lastSagSign        = 0;
              lastSagContribTime = null;
            }
          }
        }
        postureAnalysis._lastShoulderWidth = shoulderWidth;
        postureAnalysis._lastShoulderTime  = curr.time;   // dt próprio do canal SAG
      }
      // ── ACUMULAÇÃO DA CAMADA ESPACIAL ─────────────────────────────────
      // Complementa a detecção via shoulderWidth: usa proxies normalizados
      // por bodyScale (não sensíveis a distância à câmera) e o canal
      // twist_asymmetry, que shoulderWidth sozinho não captura.
      if (lastProxies && lastProxies.conf_twist > 0.4) {
        const asym = Math.abs(lastProxies.twist_asymmetry);
        // Peak captura o maior sinal, independentemente de gate de magnitude.
        postureAnalysis._twistAsymPeak = Math.max(
          postureAnalysis._twistAsymPeak || 0,
          asym
        );
        // Avg mede "quão intenso é o twist QUANDO há twist" — descarta frames de
        // rotação em bloco (asym ≈ 0), que satisfazem conf_twist mas diluem o avg.
        if (asym >= 0.05) {  // 5% de magnitude — descarta ruído e bloco puro
          postureAnalysis._twistAsymSum   = (postureAnalysis._twistAsymSum   || 0) + asym;
          postureAnalysis._twistAsymCount = (postureAnalysis._twistAsymCount || 0) + 1;
        }
      }
      if (lastProxies && lastProxies.conf_z_ht > 0.4) {
        postureAnalysis._sagittalDevSum   = (postureAnalysis._sagittalDevSum   || 0)
                                          + lastProxies.z_dev_ht;
        postureAnalysis._sagittalDevCount = (postureAnalysis._sagittalDevCount || 0) + 1;
        postureAnalysis._sagittalDevPeak  = Math.max(
          postureAnalysis._sagittalDevPeak || 0,
          lastProxies.z_dev_ht
        );
      }
      lastShoulderAngle = currentAngle;
    }

    // ── SÉRIE ESPACIAL INSTANTÂNEA — resolução de frame para sobreposição no chart ──────
    // Computa bounding box do frame atual sem janela deslizante.
    // Produz `spatialSeriesInstant` (campo novo) — não substitui nem altera `spatialHistory`,
    // que permanece amostrado a cada 5 frames para as métricas de expansionRate e
    // spatialQuality que dependem de janela temporal. Os dois campos são complementares:
    //   spatialHistory       → qualidade e tendência (baixa frequência, amostrado)
    //   spatialSeriesInstant → volume frame a frame para alinhamento com eventos discretos
    {
      const instantPoints = curr.stabilized.filter(p => p?.visibility > 0.5);
      if (instantPoints.length >= 4) {
        const xVals         = instantPoints.map(p => p.x);
        const yVals         = instantPoints.map(p => p.y);
        const xRange        = Math.max(...xVals) - Math.min(...xVals);
        const yRange        = Math.max(...yVals) - Math.min(...yVals);
        const volumeInstant = Math.min(xRange * yRange * 4, 1.0);

        if (!postureAnalysis.spatialSeriesInstant) postureAnalysis.spatialSeriesInstant = [];
        postureAnalysis.spatialSeriesInstant.push({
          time:   parseFloat((curr.time - analysisStartTime).toFixed(3)),  // relativo — alinhado com intensitySeries
          volume: parseFloat(volumeInstant.toFixed(3))
        });
      }
    }
    // Análise de ocupação espacial (kinesfera) — janela deslizante de 30 frames
    if (i % 5 === 0) { // avalia a cada 5 frames para eficiência
      const spatialWindow = processedFrames.slice(Math.max(0, i - 30), i + 1);
      if (spatialWindow.length >= 5) {
        const allPoints = spatialWindow.flatMap(f =>
          f.stabilized.filter(p => p?.visibility > 0.5)
        );
        if (allPoints.length >= 10) {
          const xVals = allPoints.map(p => p.x);
          const yVals = allPoints.map(p => p.y);
          const xRange = Math.max(...xVals) - Math.min(...xVals);
          const yRange = Math.max(...yVals) - Math.min(...yVals);

          // Volume de kinesfera normalizado (0=corpo fechado, 1=totalmente expandido)
          const kinesphereVolume = Math.min(xRange * yRange * 4, 1.0);

          // Expansão: compara primeira e segunda metade da janela
          const half    = Math.floor(spatialWindow.length / 2);
          const early   = spatialWindow.slice(0, half).flatMap(f =>
            f.stabilized.filter(p => p?.visibility > 0.5));
          const late    = spatialWindow.slice(half).flatMap(f =>
            f.stabilized.filter(p => p?.visibility > 0.5));
          const earlySpan = early.length > 2
            ? Math.max(...early.map(p=>p.x)) - Math.min(...early.map(p=>p.x)) : 0;
          const lateSpan  = late.length  > 2
            ? Math.max(...late.map(p=>p.x))  - Math.min(...late.map(p=>p.x))  : 0;
          const expansionRate = earlySpan > 0
            ? (lateSpan - earlySpan) / earlySpan : 0;

          // Armazena no postureAnalysis para exportação com os demais dados
          if (!postureAnalysis.spatialHistory) postureAnalysis.spatialHistory = [];
          postureAnalysis.spatialHistory.push({
            time:           curr.time,
            volume:         parseFloat(kinesphereVolume.toFixed(3)),
            expansionRate:  parseFloat(expansionRate.toFixed(3)),
            spatialQuality: expansionRate >  0.15 ? 'expanding'  :
                            expansionRate < -0.15 ? 'condensing' :
                            kinesphereVolume > 0.4 ? 'peripheral' : 'central'
          });
        }
      }
    }
  } // ← FIM do loop for

  // Rodada 27: daqui em diante (densidade global, duração total, séries de
  // intensidade, sobreposições) só os quadros do TRECHO — os de aquecimento
  // já cumpriram o papel (filtros e janelas aquecidos) e não entram em
  // denominadores nem em séries. Sem aquecimento por tempo, nada muda.
  if (PLAN_WARM_END > 0) processedFrames = processedFrames.slice(PLAN_WARM_END);

  // Normaliza distribuição de postura para porcentagem.
  // totalTime = soma dos `dt` de frames onde hipCount>0 && shoulderCount>0.
  // Frames com landmarks-chave invisíveis foram descartados pelo gate da
  // linha 5340 — o timeDistribution só descreve o subconjunto "postura reconhecida".
  const totalTime = Object.values(postureAnalysis.timeDistribution).reduce((a, b) => a + b, 0) || 1;
  // Largest-remainder para garantir Σ % === 100.0 após arredondamento em décimos.
  // Sem isso, distribuições como {1/6,1/6,1/6,1/2} produzem [16.7,16.7,16.7,50.0]
  // (soma=100.1) e o tooltip do doughnut expõe a inconsistência.
  {
    const keys = Object.keys(postureAnalysis.timeDistribution);
    const floors = {};
    const remainders = [];
    keys.forEach(k => {
      const scaled = (postureAnalysis.timeDistribution[k] / totalTime) * 1000; // décimos de %
      floors[k] = Math.floor(scaled);
      remainders.push({ k, r: scaled - Math.floor(scaled) });
    });
    let deficit = 1000 - keys.reduce((s, k) => s + floors[k], 0);
    remainders.sort((a, b) => b.r - a.r);
    for (let i = 0; i < deficit && i < remainders.length; i++) floors[remainders[i].k]++;
    keys.forEach(k => {
      postureAnalysis.timeDistribution[k] = (floors[k] / 10).toFixed(1);
    });
  }

  // Diagnóstico de cobertura: fração do videoDuration com postura reconhecida.
  // Se < 1, o doughnut mostra 100% de uma janela reduzida — o restante é gap silencioso.
  postureAnalysis.metrics.coverageRate =
    parseFloat((totalTime / (postureAnalysis.videoDuration || 1)).toFixed(3));

  // Métricas de saltos e giros.
  // Denominador = totalTime (janela com postura reconhecida) — mesmo suporte
  // temporal em que os eventos podem ser detectados (o gate da linha 5340
  // também bloqueia o `push` de jumps/spins nesses frames descartados). Assim,
  // timeDistribution e frequências vivem sobre o mesmo intervalo — sem
  // desnormalização assimétrica. Em vídeos com landmarks íntegros, totalTime ≈
  // videoDuration e o resultado equivale ao anterior; em vídeos com oclusões
  // frequentes, as frequências deixam de ser subestimadas.
  const durationMinutes                        = totalTime / 60 || 1;
  postureAnalysis.metrics.totalJumps           = postureAnalysis.events.jumps.length;
  postureAnalysis.metrics.totalSpins           = postureAnalysis.events.spins.length;
  postureAnalysis.metrics.jumpFrequencyPerMin  = (postureAnalysis.metrics.totalJumps / durationMinutes).toFixed(1);
  postureAnalysis.metrics.spinFrequencyPerMin  = (postureAnalysis.metrics.totalSpins / durationMinutes).toFixed(1);
  postureAnalysis.metrics.jumpPercentage       = ((postureAnalysis.metrics.totalJumps / postureAnalysis.totalFrames) * 100).toFixed(1);
  postureAnalysis.metrics.spinPercentage       = ((postureAnalysis.metrics.totalSpins / postureAnalysis.totalFrames) * 100).toFixed(1);
  postureAnalysis.metrics.totalJumps           = postureAnalysis.events.jumps.length;
  postureAnalysis.metrics.totalSpins           = postureAnalysis.events.spins.length;

  postureAnalysis.metrics.jumpFrequencyPerMin  = (postureAnalysis.metrics.totalJumps / durationMinutes).toFixed(1);
  postureAnalysis.metrics.spinFrequencyPerMin  = (postureAnalysis.metrics.totalSpins / durationMinutes).toFixed(1);
  postureAnalysis.metrics.jumpPercentage       = ((postureAnalysis.metrics.totalJumps / postureAnalysis.totalFrames) * 100).toFixed(1);
  postureAnalysis.metrics.spinPercentage       = ((postureAnalysis.metrics.totalSpins / postureAnalysis.totalFrames) * 100).toFixed(1);

  // =============================
  // CLASSIFICAÇÃO DOS PICOS + CÁLCULOS FINAIS POR SEGMENTO
  // =============================
  Object.values(segmentData).forEach(seg => {
    seg.peaks.forEach(p => {
      const lvl = LEVELS.find(l => p >= l.min)?.name || 'Em Pausa';
      seg.counts[lvl]++;
    });

    seg.segmentDensity = seg.frames > 0 ? seg.peaks.length / seg.frames : 0;

    seg.avgSpeed = (seg.speedCount > 0 && seg.sumSpeed > 0)
          ? (seg.sumSpeed / seg.speedCount).toFixed(4)
          : '0.0000';

    const avgSpeedNum = parseFloat(seg.avgSpeed);

    // scaleAdj por segmento: média de bodyScale apenas nos frames em que este
    // segmento foi efetivamente processado (frames com entrada em velocityHistory).
    // Usa o campo `time` de cada entrada para localizar o frame correspondente
    // em processedFrames, evitando assumir alinhamento de índice.
    // Clamp em [0.3, 2.0] espelha os limites do loop temporal (scaleAdj interno).
    const frameTimeIndex = new Map(processedFrames.map(f => [f.time, f.bodyScale || 1]));
    const segScaleValues = seg.velocityHistory.map(entry => frameTimeIndex.get(entry.time) ?? 1);
    const scaleRef = segScaleValues.length > 0
      ? segScaleValues.reduce((s, v) => s + v, 0) / segScaleValues.length
      : 1;
    const scaleAdj = Math.min(Math.max(scaleRef, 0.3), 2.0);

    if (avgSpeedNum > 0.70 / scaleAdj)      seg.choreoIntensity = 'Alta';
    else if (avgSpeedNum > 0.35 / scaleAdj) seg.choreoIntensity = 'Moderada';
    else                                     seg.choreoIntensity = 'Baixa';

    if (seg.verySlowTime > 0.1 * (seg.frames * frameDuration)) {
      seg.choreoIntensity += ' com Lentidão';
    }
  });

  // ── NORMALIZAÇÃO DOS PERFIS DE INTENÇÃO MOTORA ────────────────────────────
  // Transforma os acumuladores de cada segmento em médias normalizadas [0,1].
  // Separado do bloco anterior para não interferir em choreoIntensity e avgSpeed.
  Object.values(segmentData).forEach(seg => {
    const n = seg.motorIntentProfile.frames || 1;
    ['dinamica', 'energia', 'fluidez', 'resistencia', 'impacto'].forEach(dim => {
      seg.motorIntentProfile[dim] =
        parseFloat((seg.motorIntentProfile[dim] / n).toFixed(3));
    });
  });

  //const segmentWeights = SEGMENT_WEIGHTS_REVISED;

  // =============================
  // MÉTRICAS GLOBAIS
  // =============================
  let totalPeaks = 0;
  let fastPeaks  = 0;
  let lowPeaks   = 0;
  let midPeaks   = 0;

  const MIN_SEG_DENSITY_FOR_RATIO = 0.015;
  // SEGMENTOS EXCLUÍDOS DA CONTAGEM GLOBAL DE LEVELS
  // arms e legs globais são excluídos porque seus keypoints
  // são subconjuntos exatos de arms_left + arms_right e legs_left + legs_right.
  // Os laterais capturam a assimetria com mais precisão; o global seria tripla contagem.
  //const LEVELS_GLOBAL_EXCLUDE = new Set(['arms', 'legs']);
  //DEPOIS
  // Exclui globais e todos os sub-segmentos de Pesado de cálculos de picos de speed tier.
  // Sub-segmentos compartilham keypoints com seus parents — incluí-los causaria contagem múltipla.
  const LEVELS_GLOBAL_EXCLUDE = new Set([
    'arms', 'legs',
    'shoulder_left', 'shoulder_right',
    'forearm_left',  'forearm_right',
    //'tibia_left',    'tibia_right',
    'forelegs_left', 'forelegs_right',
  ]);

  Object.entries(segmentData).forEach(([segKey, seg]) => {
    if (LEVELS_GLOBAL_EXCLUDE.has(segKey)) return;  // ← única mudança
    if (seg.segmentDensity >= MIN_SEG_DENSITY_FOR_RATIO) {
      totalPeaks += seg.peaks.length;
      const w = segmentWeights['Rápido']?.[segKey] ?? 1.0;
      fastPeaks  += seg.counts['Muito Rápido'] + seg.counts['Rápido'] * w;
      lowPeaks   += seg.counts['Suave']        + seg.counts['Lento'] * w;
      midPeaks   += seg.counts['Moderado']      + seg.counts['Rápido'] * w;
    }
  });

  const density   = totalPeaks / processedFrames.length;
  const ratioFast = totalPeaks ? fastPeaks / totalPeaks : 0;

  let level = 'Baixa';
  if (density > 0.05 && ratioFast > 0.4)                                    level = 'Alta';
  else if (density > 0.02 || (totalPeaks > 0 && midPeaks / totalPeaks > 0.4)) level = 'Média';

  // Velocidade média global (simples)
  let globalAvgSpeedSum = 0;
  let validSegments     = 0;
  Object.values(segmentData).forEach(seg => {
    const s = parseFloat(seg.avgSpeed);
    if (!isNaN(s)) { globalAvgSpeedSum += s; validSegments++; }
  });
  const globalAvgSpeed = validSegments > 0
    ? (globalAvgSpeedSum / validSegments).toFixed(2)
    : '0.00';

  // Velocidade média global ponderada por frames válidos
  let weightedSpeedSum  = 0;
  let weightedFrameCount = 0;
  Object.values(segmentData).forEach(seg => {
    const s = parseFloat(seg.avgSpeed || '0');
    if (!isNaN(s) && seg.frames > 0) {
      weightedSpeedSum   += s * seg.frames;
      weightedFrameCount += seg.frames;
    }
  });
  const globalWeightedAvgSpeed = weightedFrameCount > 0
    ? (weightedSpeedSum / weightedFrameCount).toFixed(3)
    : '0.000';

  // Complexidade por entropia
  let maxPeaks = 0;
  let maxSpeed = 0;
  Object.values(segmentData).forEach(seg => {
    maxPeaks = Math.max(maxPeaks, seg.peaks.length);
    maxSpeed = Math.max(maxSpeed, parseFloat(seg.avgSpeed));
  });

  Object.values(segmentData).forEach(seg => {
    const activeCounts = Object.entries(seg.counts)
      .filter(([k]) => k !== 'Em Pausa' && k !== 'Muito Lento')
      .map(([, v]) => v);
    const total = activeCounts.reduce((a, b) => a + b, 0);

    if (total === 0) {
      seg.complexity = 0;
    } else {
      let entropy = 0;
      activeCounts.forEach(v => {
        if (v > 0) { const p = v / total; entropy -= p * Math.log2(p); }
      });
      seg.complexity = entropy / Math.log2(activeCounts.length);
    }
  });

  const totalImpactCounts = {
    punch: 0, punchLeft: 0, punchRight: 0, punchDouble: 0,
    elbow: 0, elbowLeft: 0, elbowRight: 0, elbowDouble: 0,
    kick: 0,  kickLeft: 0,  kickRight: 0, kickDouble: 0,
    knee: 0,  kneeLeft: 0,  kneeRight: 0, kneeDouble: 0,
    whip: 0,  whipLeft: 0, whipRight: 0, whipDouble: 0,
    slash: 0, slashLeft: 0, slashRight: 0, slashDouble: 0,
    pull: 0, pullLeft: 0, pullRight: 0, pullDouble: 0,
    thrust: 0, thrustLeft: 0, thrustRight: 0, thrustDouble: 0,
    hit: 0,
    arc: 0, arcLeft: 0, arcRight: 0, arcDouble: 0,
    circular: 0, circularLeft: 0, circularRight: 0, circularDouble: 0,   
    isolation: 0,
    pauseMicro: 0, pauseMid: 0, pauseLong: 0
  };
  //const totalPauseCounts = { pauseMicro: 0, pauseMid: 0, pauseLong: 0   /* ← novos subtipos de pausa*/ };

  // ── NOVO: constantes de espelhamento (inserir logo antes do forEach, ~l. 5576) ──
  // Fonte de verdade do CHART = laterais (preserva assimetria).
  // Fonte de verdade do TOTAL  = global  (centróide, comportamento legado preservado).
  const LATERAL_MIRROR_SEGS   = new Set(['arms_left', 'arms_right', 'legs_left', 'legs_right']);
  const LATERAL_MIRROR_LEVELS = new Set(['Explosivo', 'Rápido']);

  Object.keys(segmentData).forEach(seg => {
    // Sub-segmentos de Pesado não contribuem para totalEffort:
    // seus keypoints são subconjuntos de segmentos existentes (torso, arms_*, legs_*).
    // Incluí-los causaria múltipla contagem do mesmo frame.
    if (HEAVY_SUBSEG_SEGS.has(seg)) return;

    const weight = segmentWeights[seg] || 1.0;
    Object.entries(segmentData[seg].effortCounts).forEach(([lvl, count]) => {
      if (totalEffort[lvl] !== undefined) {
        const w = (segmentWeights[lvl]?.[seg]) ?? 1.0;

        // ── SUBSTITUI os dois blocos `return` anteriores ─────────────────────
        // Em Explosivo/Rápido os laterais NÃO somam em totalEffort (o global já
        // cobre os mesmos frames via centróide). Mas o espelhamento em
        // effortWeighted DEVE ocorrer: a agregação lateral→global (l. ~6018)
        // reconstrói arms/legs a partir de left+right — se zerarmos aqui, o
        // chart recebe 0 (bug de arms/legs sem Rápido/Explosivo).
        // Σ_seg effortWeighted == totalEffort: como arms/legs são reconstruídos e
        // exibidos como laterais, o TOTAL deve somar os LATERAIS (todos os níveis)
        // e EXCLUIR os globais arms/legs — senão o total diverge da soma do chart.
        const skipTotal = (seg === 'arms' || seg === 'legs');

        let increment;
        if (lvl === 'Pausas' && (seg === 'torso' || seg === 'hips')) {
          increment = segmentData[seg].effortPauseWeighted * w;
        } else {
          increment = count * w;
        }

        if (!skipTotal) totalEffort[lvl] += increment;          // ← guard agora só no total
        if (segmentData[seg].effortWeighted?.[lvl] !== undefined) {
          segmentData[seg].effortWeighted[lvl] += increment;    // ← espelhamento SEMPRE
        }
      }
    });

                  
    // DEPOIS:
    // Peso expressivo DIFERENCIAL de socos/cotoveladas.
    // effortPunchWeighted acumula o multiplicador por evento (1.3 soco, 1.0 cotovelada).
    // effortCounts já somou 1 por frame via correção 3 (arms_left/arms_right incluídos).
    // Aqui soma apenas o excedente: (multiplicadorEvento - 1) * segWeight.
    // Isso preserva o peso expressivo extra sem duplicar a contagem base.

    // Espelhamento completo em três canais: totalEffort, effortWeighted do seg,
      // e effortWeightedExtra (para preservar a contribuição do global após a
      // reconstrução arms = left + right + extra em l. 6182-6193).
      //
      // O guard `skipLimbGlobal` antigo excluía arms/legs global do excedente
      // porque, antes do punchFrame, o global e os laterais coexistiam em duplicata.
      // Com o punchFrame atual (l. 5158-5180), cada evento é creditado em UM
      // segmento apenas — arms.effortPunchWeighted representa exclusivamente
      // eventos double / só global, e precisa ser preservado.
    const isLimbGlobal = (seg === 'arms' || seg === 'legs');

    if (segmentData[seg].effortPunchWeighted > 0) {
      const punchSegW = segmentWeights['Explosivo']?.[seg] ?? 1.0;
      const punchBase = segmentData[seg].effortCounts['Explosivo'] ?? 0;
      // effortPunchWeighted soma N eventos; punchBase soma N frames (≥ N eventos por cooldown).
      // Excedente = diferença entre o multiplicador acumulado e o count base já somado.
      const punchExcess = Math.max(0, segmentData[seg].effortPunchWeighted - punchBase);
      const punchDelta  = punchExcess * punchSegW;

      totalEffort['Explosivo'] += punchDelta;
      // Espelhamento no próprio seg (padrão de 5823-5827, 5851-5854, 5872-5875).
      if (segmentData[seg].effortWeighted?.['Explosivo'] !== undefined) {
        segmentData[seg].effortWeighted['Explosivo'] += punchDelta;
      }
      // Marca contribuição PRÓPRIA do global para a reconstrução preservar.
      if (isLimbGlobal && segmentData[seg].effortWeightedExtra?.['Explosivo'] !== undefined) {
        segmentData[seg].effortWeightedExtra['Explosivo'] += punchDelta;
      }
    }

    // Adiciona peso expressivo de chutes e joelhadas identificados por lado.
    // effortKickWeighted acumula durante o loop temporal (1.3 por chute, 0.9 por joelhada).
    // Mesmo tratamento do bloco de punchWeighted acima: espelhamento em três canais
    // (totalEffort, effortWeighted, effortWeightedExtra) para preservar o excedente
    // expressivo de eventos kickDouble creditados em legs global.
    if (segmentData[seg].effortKickWeighted > 0) {
      const kickSegW   = segmentWeights['Explosivo']?.[seg] ?? 1.0;
      const kickBase   = segmentData[seg].effortCounts['Explosivo'] ?? 0;
      const kickExcess = Math.max(0, segmentData[seg].effortKickWeighted - kickBase);
      const kickDelta  = kickExcess * kickSegW;

      totalEffort['Explosivo'] += kickDelta;
      if (segmentData[seg].effortWeighted?.['Explosivo'] !== undefined) {
        segmentData[seg].effortWeighted['Explosivo'] += kickDelta;
      }
      if (isLimbGlobal && segmentData[seg].effortWeightedExtra?.['Explosivo'] !== undefined) {
        segmentData[seg].effortWeightedExtra['Explosivo'] += kickDelta;
      }
    }

    // DEPOIS — inserir após o bloco de effortKickWeighted:
    // Reconciliação do peso expressivo do core em Explosivo (P4 corrigido)
    // Substitui os N somas de defaultWeight que foram feitas via effortCounts * w
    // pelo peso efetivo acumulado frame a frame durante o loop temporal.
    if ((seg === 'torso' || seg === 'hips') && segmentData[seg].explosiveCoreCountAccum > 0) {
      const defaultAccum = segmentData[seg]._explosiveCoreDefaultAccum ?? 0;
      const effectiveAccum = segmentData[seg].explosiveCoreWeightAccum;
      // Substitui: remove o que foi somado via count * w e adiciona o calibrado
      totalEffort['Explosivo'] -= defaultAccum;
      totalEffort['Explosivo'] += effectiveAccum;
      // Espelhamento por segmento — mantém invariante Σ effortWeighted = totalEffort
      if (segmentData[seg].effortWeighted?.['Explosivo'] !== undefined) {
        segmentData[seg].effortWeighted['Explosivo'] -= defaultAccum;
        segmentData[seg].effortWeighted['Explosivo'] += effectiveAccum;
      }
    }

    // ── RECONCILIAÇÃO DE REGIME CINEMÁTICO (torso/hips/head) ─────────────────
    // Substitui, para cada nível modulado, a soma default (count * w) que já foi
    // creditada em totalEffort no bloco de acumulação canônica (l. 4525-4545)
    // pela versão calibrada por regime acumulada no loop temporal.
    //
    // Só se aplica se seg ∈ REGIME_MODULATED_SEGS. Segmentos fora disso têm
    // acumuladores zerados — a subtração/adição resulta em zero, sem efeito.
    if (REGIME_MODULATED_SEGS.has(seg)) {
      for (const lvl of REGIME_MODULATED_LEVELS) {
        // Explosivo × {torso,hips} já foi reconciliado acima — pular para evitar dupla ação.
        if (lvl === 'Explosivo' && (seg === 'torso' || seg === 'hips')) continue;

        const defAcc = segmentData[seg]._regimeDefaultAccum?.[lvl]   ?? 0;
        const effAcc = segmentData[seg]._regimeEffectiveAccum?.[lvl] ?? 0;
        if (defAcc === 0 && effAcc === 0) continue; // segmento não contribuiu neste nível

        if (totalEffort[lvl] !== undefined) {
          totalEffort[lvl] -= defAcc;
          totalEffort[lvl] += effAcc;
        }
        // Espelhamento por segmento
        if (segmentData[seg].effortWeighted?.[lvl] !== undefined) {
          segmentData[seg].effortWeighted[lvl] -= defAcc;
          segmentData[seg].effortWeighted[lvl] += effAcc;
        }
      }
    }

    // ── RECONCILIAÇÃO DE ACOPLAMENTO DE MEMBRO À ONDA DO CORE ───────────────
    // Simétrico ao bloco acima, para arms/legs LR × Fluidos/Leves/Pesado.
    // Substitui a soma default (count × baseW) — já creditada na acumulação
    // canônica — pela versão calibrada pelo regime de acoplamento.
    if (LIMB_COUPLING_SEGS.has(seg)) {
      for (const lvl of LIMB_COUPLING_LEVELS) {
        const defAcc = segmentData[seg]._couplingDefaultAccum?.[lvl]   ?? 0;
        const effAcc = segmentData[seg]._couplingEffectiveAccum?.[lvl] ?? 0;
        if (defAcc === 0 && effAcc === 0) continue;

        if (totalEffort[lvl] !== undefined) {
          totalEffort[lvl] -= defAcc;
          totalEffort[lvl] += effAcc;
        }
        if (segmentData[seg].effortWeighted?.[lvl] !== undefined) {
          segmentData[seg].effortWeighted[lvl] -= defAcc;
          segmentData[seg].effortWeighted[lvl] += effAcc;
        }
      }
    }
    
    // DEPOIS — para punch: usa apenas arms_left + arms_right (laterais identificados)
    // e ignora arms global para evitar dupla contagem
    // Inserir guard antes da linha de acumulação:
    Object.entries(segmentData[seg].impactCounts).forEach(([type, count]) => {
      // punch no segmento global 'arms' já está coberto por arms_left + arms_right
      // quando gestos laterais são identificados — não soma para evitar duplicação
      if (type === 'punchLeft'  && seg !== 'arms_left')  return;
      if (type === 'punchRight' && seg !== 'arms_right') return;
      if (type === 'punchDouble' && seg !== 'arms') return;
      // Guard defensivo: elbow só é creditado em arms (double) e nos laterais
      // arms_left/arms_right. Barra contaminação silenciosa se um refactor
      // futuro incrementar impactCounts.elbow em head/torso/hips/legs.
      if (type === 'elbow' && seg !== 'arms' && seg !== 'arms_left' && seg !== 'arms_right') return;
      if (type === 'elbowLeft'  && seg !== 'arms_left')  return;
      if (type === 'elbowRight' && seg !== 'arms_right') return;
      if (type === 'elbowDouble' && seg !== 'arms') return;
      if (type === 'kickLeft'  && seg !== 'legs_left')  return;   // ← NOVO
      if (type === 'kickRight' && seg !== 'legs_right') return;   // ← NOVO
      if (type === 'kickDouble' && seg !== 'legs') return;
      // Guard defensivo: knee só é creditado em legs_left / legs_right
      // (isKnee explicitamente exclui seg === 'legs' — l. 4911-4912).
      // Barra contaminação silenciosa se um refactor futuro incrementar
      // impactCounts.knee fora dos laterais.
      if (type === 'knee' && seg !== 'legs_left' && seg !== 'legs_right') return;
      if (type === 'kneeLeft'  && seg !== 'legs_left')  return; // ← NOVO
      if (type === 'kneeRight' && seg !== 'legs_right') return; // ← NOVO
      if (type === 'kneeDouble' && seg !== 'legs') return;
      if (type === 'arcLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'arcRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'arcDouble' && seg !== 'arms' && seg !== 'legs') return;
      if (type === 'circularLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'circularRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'circularDouble' && seg !== 'arms' && seg !== 'legs') return;
      if (type === 'whipLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'whipRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'whipDouble' && seg !== 'arms' && seg !== 'legs') return;
      if (type === 'slashLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'slashRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'slashDouble' && seg !== 'arms' && seg !== 'legs') return;
      if (type === 'pullLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'pullRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'pullDouble' && seg !== 'arms' && seg !== 'legs') return;
      if (type === 'thrustLeft'  && seg !== 'arms_left'  && seg !== 'legs_left')  return;
      if (type === 'thrustRight' && seg !== 'arms_right' && seg !== 'legs_right') return;
      if (type === 'thrustDouble' && seg !== 'arms' && seg !== 'legs') return;

      totalImpactCounts[type] += count;
    });
  });

  const totalEffortSum = Object.values(totalEffort).reduce((sum, v) => sum + v, 0);
  const effortPercentages = {};
  Object.keys(totalEffort).forEach(key => {
    effortPercentages[key] = totalEffortSum > 0
      ? ((totalEffort[key] / totalEffortSum) * 100).toFixed(1)
      : '0.0';
  });

  // ── MÉTRICAS MULTI-LABEL — derivadas dos novos campos paralelos ───────────────
  // effortPresenceRate: % de frames em que cada label esteve ativo.
  // Calculado sobre a média de frames válidos por segmento — exclui segmentos
  // totalmente ocluídos que distorceriam o denominador.
  // Nota: pode somar > 100% por design — é taxa de presença, não distribuição.
  const validSegFrames = Object.values(segmentData).filter(s => s.frames > 0);
  const totalFramesRef = validSegFrames.length > 0
    ? validSegFrames.reduce((sum, s) => sum + s.frames, 0) / validSegFrames.length
    : processedFrames.length;

  const effortPresenceRate = {};
  Object.keys(totalEffort).forEach(key => {
    const framesWithLabel = Object.values(segmentData)
      .reduce((sum, s) => sum + (s.effortFrameCount?.[key] ?? 0), 0);
    effortPresenceRate[key] = totalFramesRef > 0
      ? parseFloat(((framesWithLabel / totalFramesRef) * 100).toFixed(1))
      : 0;
  });

  

  // DEPOIS — manter effortCoMatrix intacto e adicionar bloco de sobreposição semântica:
  // effortCoMatrix global: agrega co-ocorrências de todos os segmentos (inalterado)
  const effortCoMatrix = {};
  Object.values(segmentData).forEach(s => {
    Object.entries(s.effortCoMatrix ?? {}).forEach(([key, count]) => {
      effortCoMatrix[key] = (effortCoMatrix[key] ?? 0) + count;
    });
  });

  // ─────────────────────────────────────────────────────────────
  // DEPOIS — sem bloco anônimo, const no escopo da função
  // ─────────────────────────────────────────────────────────────
  // ── SOBREPOSIÇÃO SEMÂNTICA GLOBAL ─────────────────────────────────────────
  // Agrega overlapRaw de todos os segmentos e produz métricas normalizadas.
  // Completamente separado de effortCoMatrix — fenômeno distinto.
  // effortCoMatrix = co-ocorrência entre SEGMENTOS diferentes no mesmo frame.
  // overlapSemantic = convergência de QUALIDADES dentro do mesmo segmento.

  // Fechar janelas abertas de todos os segmentos antes de agregar
  // (janelas que não completaram 0.25s ficam abertas no final do loop)
  Object.keys(segmentData).forEach(seg => {
    Object.entries(segmentData[seg].overlapWindow ?? {}).forEach(([pairKey, win]) => {
      if (win.frameCount > 0) {
        const avgScore = win.scoreAccum / win.frameCount;
        segmentData[seg].overlapRaw[pairKey] =
          (segmentData[seg].overlapRaw[pairKey] ?? 0) + avgScore;
      }
    });
  });

  // Agregar overlapRaw de todos os segmentos
  const overlapRawGlobal = {};
  Object.values(segmentData).forEach(s => {
    Object.entries(s.overlapRaw ?? {}).forEach(([key, score]) => {
      overlapRawGlobal[key] = (overlapRawGlobal[key] ?? 0) + score;
    });
  });

  const totalDuration = processedFrames.length > 1
    ? processedFrames[processedFrames.length - 1].time - processedFrames[0].time
    : 1;
  const totalWindows = Math.max(1, totalDuration / 0.25);

  // overlapRate: fração de janelas temporais em que o par esteve co-ativo
  // Fórmula: score / totalWindows — soma multi-segmento, sem divisão adicional por segCount
  // toFixed(4) preserva valores pequenos que toFixed(3) arredondava para zero.
  const overlapRate = {};
  Object.entries(overlapRawGlobal).forEach(([key, score]) => {
    overlapRate[key] = parseFloat(Math.min(1, score / totalWindows).toFixed(4));
  });

  const OVERLAP_STRUCTURAL_BASELINE = {
    'Leves|Minimalista': 0.10, // reduzido de 0.35 — baseline alto filtrava toda co-ocorrência real
    'Explosivo|Rápido':  0.10, // Explosivo como culminação de Rápido
    'Fluidos|Leves':        0,
    'Fluidos|Pesado':       0,
    'Explosivo|Pesado':     0,
    'Pesado|Rápido':        0
  };

  // overlapSemantic: desconta baseline estrutural para isolar convergência genuína
  const overlapSemantic = {};
  Object.entries(overlapRate).forEach(([key, rate]) => {
    const baseline = OVERLAP_STRUCTURAL_BASELINE[key] ?? 0;
    const semantic = parseFloat(Math.max(0, rate - baseline).toFixed(4));
    if (isRelevantOverlap(semantic)) overlapSemantic[key] = semantic;
  });

  // Validação de sanidade
  const effortSum = Object.values(effortPercentages)
    .reduce((s, v) => s + parseFloat(v || 0), 0);
  if (effortSum > 115) {
    console.warn('[overlapSemantic] effortPercentages soma > 115% — verificar vazamento de acumuladores.', effortSum);
  }

  // =============================================
  // NORMALIZAÇÃO DE TEMPO RELATIVO À ANÁLISE
  // =============================================
  //const analysisStartTime = processedFrames.length > 0 ? processedFrames[0].time : 0;

  // === INTENSITY SERIES ===
  const intensitySeries = {
    timestamp: [],
    global: [],
    arms: [],
    legs: [],
    core: [],
    globalJerk: [],
    smoothedGlobal: []
  };

  let lastGlobalSpeed = 0;
  let lastGlobalAccel = 0;

  // Pré-indexa velocityHistory por timestamp — O(1) por lookup na série
  const historyByTime = {};
  Object.keys(SEGMENTS).forEach(seg => {
    historyByTime[seg] = new Map(
      segmentData[seg].velocityHistory.map(e => [e.time, e])
    );
  });

  processedFrames.forEach((frame, i) => {
    const relativeTime = frame.time - analysisStartTime;

    let globalSpeed = 0, armSpeed = 0, legSpeed = 0, coreSpeed = 0, count = 0;
    
    // O loop temporal parte de i=1: velocityHistory[k] corresponde a
    // processedFrames[k+1]. Para o frame de índice i, a entrada é [i-1].
    // frame i=0 não possui entrada — todos os speeds ficam 0 (correto: frame inicial).
    Object.keys(SEGMENTS).forEach(seg => {
      // Alternativa robusta para segmentos com oclusão frequente:
      const entry = i > 0
        ? segmentData[seg].velocityHistory.find(e => e.time === frame.time) ?? null
        : null;
      if (entry) {
        const speed = entry.speed || 0;
        globalSpeed += speed;
        count++;

        // Usa apenas laterais para evitar tripla contagem (global = arms_left ∪ arms_right)
        if (seg === 'arms_left' || seg === 'arms_right') armSpeed += speed;
        if (seg === 'legs_left' || seg === 'legs_right') legSpeed += speed;
        if (seg === 'torso' || seg === 'hips') coreSpeed += speed;
      }
    });

    const avgGlobal = count > 0 ? globalSpeed / count : 0;
    const accel = avgGlobal - lastGlobalSpeed;
    const jerk = Math.abs(accel - lastGlobalAccel);

    const smoothed = i > 0 
      ? (intensitySeries.smoothedGlobal[i-1] * 0.65 + avgGlobal * 0.35) 
      : avgGlobal;

    intensitySeries.timestamp.push(relativeTime);
    intensitySeries.global.push(avgGlobal);
    intensitySeries.arms.push(armSpeed);
    intensitySeries.legs.push(legSpeed);
    intensitySeries.core.push(coreSpeed);
    intensitySeries.globalJerk.push(jerk);
    intensitySeries.smoothedGlobal.push(smoothed);

    lastGlobalSpeed = avgGlobal;
    lastGlobalAccel = accel;
  });

 
  // === OSCILLATION DATA (Tempo Relativo Correto) ===
  // Usa velocityHistory completo (não truncado) para cobrir todo o período de análise.
  const oscillationData = {};

  Object.keys(SEGMENTS).forEach(seg => {
    const history = segmentData[seg].velocityHistory;
    if (history.length < 4) {
      oscillationData[seg] = { oscillationSeries: [] };
      return;
    }

    const series = [];
    // Janela de frase coreográfica: ~500ms captura um tempo musical a 120bpm.
    // Usa fps real (resolvido na linha 232) para converter tempo em frames.
    const phraseWindow = Math.max(8, Math.round(fps * 0.5));

    for (let i = 1; i < history.length; i++) {
      const curr = history[i];
      const prev = history[i-1];
      const relativeTime = (curr.time || 0) - analysisStartTime;

      // ── 1. IMPULSO: pico de velocidade local dentro da janela de frase ──────
      // Detecta o momento de "ataque" — o ponto de maior energia cinética
      // dentro da frase. Normalizado pelo máximo local para ser relativo.
      const windowStart = Math.max(0, i - phraseWindow);
      const windowSlice = history.slice(windowStart, i + 1);
      const localMax = Math.max(...windowSlice.map(e => e.speed), 0.0001);
      const impulse = curr.speed / localMax; // 0..1: quão perto do pico local está

      // ── 2. DECAIMENTO: queda sustentada após o pico ──────────────────────────
      // Uma frase de dança tem forma de arco: impulso → sustain → decaimento.
      // Mede se há tendência de queda após o ponto atual.
      const halfWindow = Math.max(3, Math.round(phraseWindow / 2));
      const futureSlice = history.slice(i, Math.min(history.length, i + halfWindow));
      const futureAvg = futureSlice.length > 1
        ? futureSlice.reduce((s, e) => s + e.speed, 0) / futureSlice.length
        : curr.speed;
      const decay = Math.max(0, curr.speed - futureAvg); // queda média à frente

      // ── 3. ARTICULAÇÃO DIRECIONAL: mudança de direção intencional ─────────────
      // Conta reversões de direção dentro da janela de frase (não de 6 frames fixos).
      // Threshold mínimo de velocidade (5% do máximo local) para ignorar ruído estático.
      const speedFloor = localMax * 0.05;
      let reversals = 0;
      for (let j = windowStart + 1; j <= i; j++) {
        const hj  = history[j];
        const hj1 = history[j - 1];
        if (hj.speed < speedFloor || hj1.speed < speedFloor) continue; // ignora ruído
        const vxReversal = (hj1.vx ?? 0) * (hj.vx ?? 0) < 0;
        const vyReversal = (hj1.vy ?? 0) * (hj.vy ?? 0) < 0;
        if (vxReversal || vyReversal) reversals++;
      }
      // Normaliza reversões pelo tamanho da janela para não penalizar janelas maiores
      const articulationScore = reversals / phraseWindow;

      // ── 4. SCORE DE FRASE COREOGRÁFICA ───────────────────────────────────────
      // impulse:          peso 0.45 — o "ataque" é o elemento mais característico
      //                   de movimentos de dança (acento, explosão, chegada)
      // decay:            peso 0.30 — o "fim de frase" diferencia dança de agitação
      //                   contínua; movimentos com decaimento têm forma narrativa
      // articulationScore: peso 0.25 — mudanças de direção intencionais dentro
      //                   da frase (não ruído), captura ondulações e sinuosidades
      const phraseScore = (impulse * 0.45) + (decay * 0.30) + (articulationScore * 0.25);

      series.push({
        time:         parseFloat(relativeTime.toFixed(3)),
        oscillationScore: parseFloat(phraseScore.toFixed(4)),
        impulse:      parseFloat(impulse.toFixed(4)),
        decay:        parseFloat(decay.toFixed(4)),
        articulation: parseFloat(articulationScore.toFixed(4)),
        speed:        parseFloat((curr.speed || 0).toFixed(4))
      });
    }

    oscillationData[seg] = { oscillationSeries: series };
  });

  // ── AGREGAÇÃO LATERAL → GLOBAL (arms, legs) ──────────────────────────────
  // arms/legs foram excluídos do loop de effort para evitar tripla contagem.
  // Aqui reconstruímos effortWeighted / effortCounts / effortFrameCount para
  // esses dois segmentos como a SOMA dos laterais — que é a leitura
  // semanticamente correta (preserva assimetria em vez de cancelar por centróide).
  //
  // effortWeighted recebe também a contribuição PRÓPRIA do global (effortWeightedExtra)
  // — peso expressivo dos eventos double / só global que foram creditados em
  // arms/legs pelo bloco de excedente (l. 5792-5811). Sem esse termo, a
  // reconstrução apagaria o excedente e Σ effortWeighted ≠ totalEffort.
  //
  // effortCounts / effortFrameCount / effortFracCounts continuam sendo pura
  // soma dos laterais — o excedente é EXPRESSIVO, não contagem de frames.
  ['arms', 'legs'].forEach(agg => {
    const left  = segmentData[`${agg}_left`];
    const right = segmentData[`${agg}_right`];
    if (!left || !right || !segmentData[agg]) return;

    ['effortWeighted', 'effortCounts', 'effortFrameCount', 'effortFracCounts'].forEach(field => {
      Object.keys(segmentData[agg][field] || {}).forEach(lvl => {
        const extra = (field === 'effortWeighted')
          ? (segmentData[agg].effortWeightedExtra?.[lvl] || 0)
          : 0;
        segmentData[agg][field][lvl] =
          (left[field]?.[lvl] || 0) + (right[field]?.[lvl] || 0) + extra;
      });
    });
  });

  return {
    segments: segmentData,
    global: {
      totalPeaks,
      density:              density.toFixed(3),
      ratioFast:            ratioFast.toFixed(2),
      level,
      avgSpeed:             globalAvgSpeed,
      weightedAvgSpeed:     globalWeightedAvgSpeed,
      // SUBSTITUIR POR:
      totalPauseTime:          Object.values(segmentData).reduce((sum, seg) => sum + seg.totalPauseTime, 0),
      totalVerySlowTime:       Object.values(segmentData).reduce((sum, seg) => sum + seg.verySlowTime, 0),
      totalInhabitedPauseTime: Object.values(segmentData).reduce((sum, seg) => sum + seg.inhabitedPauseTime, 0),
      totalInhabitedPauseCount:Object.values(segmentData).reduce((sum, seg) => sum + seg.inhabitedPauseCount, 0),
      effortSummary:        totalEffort,
      // ── SINAIS DA CAMADA ESPACIAL (proxies geométricos) ─────────────────
      // Métricas complementares derivadas de proporções head/torso/hips e
      // largura de ombros/quadris. NÃO são categorias de effort — são
      // caracterizações posturais/cinemáticas úteis para dashboards e
      // para consumidores downstream que analisam torções e ondas sagitais.
      spatialProxy: {
        twistAsymmetryAvg:  postureAnalysis._twistAsymCount > 0
          ? postureAnalysis._twistAsymSum / postureAnalysis._twistAsymCount : 0,
        twistAsymmetryPeak: postureAnalysis._twistAsymPeak  || 0,
        sagittalDevAvg:     postureAnalysis._sagittalDevCount > 0
          ? postureAnalysis._sagittalDevSum / postureAnalysis._sagittalDevCount : 0,
        sagittalDevPeak:    postureAnalysis._sagittalDevPeak || 0,
      },
      effortFracSummary: (() => {                              // ← agregado global de effortFracCounts
        const result = {};
        Object.keys(totalEffort).forEach(k => { result[k] = 0; });
        Object.values(segmentData).forEach(seg => {
          Object.entries(seg.effortFracCounts ?? {}).forEach(([k, v]) => {
            if (result[k] !== undefined) result[k] += v;
          });
        });
        return result;
      })(),

      impactCounts:         totalImpactCounts,
      // === NOVOS CONTADORES PARA SUBTIPOS NO TOOLTIP ===
      densityCounts: {
        heavyPush:      Object.values(segmentData).reduce((sum, s) => sum + (s.densityCounts?.heavyPush || 0), 0),
        heavyPull:      Object.values(segmentData).reduce((sum, s) => sum + (s.densityCounts?.heavyPull || 0), 0),
        heavyIsometric: Object.values(segmentData).reduce((sum, s) => sum + (s.densityCounts?.heavyIsometric || 0), 0),
        heavyDynamic:   Object.values(segmentData).reduce((sum, s) => sum + (s.densityCounts?.heavyDynamic || 0), 0),
      },
      fluidCounts: {
        sinuoso:  Object.values(segmentData).reduce((sum, s) => sum + (s.fluidCounts?.sinuoso  || 0), 0),
        circular: Object.values(segmentData).reduce((sum, s) => sum + (s.fluidCounts?.circular || 0), 0),
        arco:     Object.values(segmentData).reduce((sum, s) => sum + (s.fluidCounts?.arco     || 0), 0),
      },
      heavyShapeSummary: (() => {
        // Segmentos principais: excluem globais (arms/legs) e todos os sub-segmentos.
        // Sub-segmentos têm campos próprios abaixo — incluí-los no reduce geral causaria
        // sobreposição com arms_left/right (forearm compartilha kps 13,15) e legs_left/right (tibia: 25,27).
        const MAIN_SEGS = new Set(['head', 'torso', 'hips', 'arms_left', 'arms_right', 'legs_left', 'legs_right']);
        const main = Object.entries(segmentData)
          .filter(([k]) => MAIN_SEGS.has(k))
          .map(([, s]) => s);
        return {
          // Campos gerais: segmentos principais apenas
          sinuoso:  main.reduce((sum, s) => sum + (s.heavyShapeCounts?.sinuoso  || 0), 0),
          arco:     main.reduce((sum, s) => sum + (s.heavyShapeCounts?.arco     || 0), 0),
          circular: main.reduce((sum, s) => sum + (s.heavyShapeCounts?.circular || 0), 0),
          // ── Ondas propagantes em Pesado (eventos discretos) ─────────────────────
          // Cada evento é contado 1× (cooldown por cadeia) → reduce não infla.
          bodyWave:    main.reduce((sum, s) => sum + (s.heavyShapeCounts?.bodyWave    || 0), 0),
          segmentWave: main.reduce((sum, s) => sum + (s.heavyShapeCounts?.segmentWave || 0), 0),
          segmentWave_armLeft:  segmentData['arms_left']?.heavyShapeCounts?.segmentWave  ?? 0,
          segmentWave_armRight: segmentData['arms_right']?.heavyShapeCounts?.segmentWave ?? 0,
          segmentWave_legLeft:  segmentData['legs_left']?.heavyShapeCounts?.segmentWave  ?? 0,
          segmentWave_legRight: segmentData['legs_right']?.heavyShapeCounts?.segmentWave ?? 0,
          // ── Isolamentos de ombro ───────────────────────────────────────────────
          shoulder_left_isolation:  segmentData['shoulder_left']?.heavyShapeCounts?.isolation  ?? 0,
          shoulder_right_isolation: segmentData['shoulder_right']?.heavyShapeCounts?.isolation ?? 0,
          // ── Arcos de antebraço (acumuladores lateralizados, sem mediana) ───────
          forearm_left_arco:      segmentData['forearm_left']?.heavyShapeCounts?.arco     ?? 0,
          forearm_left_circular:  segmentData['forearm_left']?.heavyShapeCounts?.circular ?? 0,
          forearm_right_arco:     segmentData['forearm_right']?.heavyShapeCounts?.arco    ?? 0,
          forearm_right_circular: segmentData['forearm_right']?.heavyShapeCounts?.circular?? 0,
          // ── Arcos de tíbia (acumuladores lateralizados, sem mediana) ─────────
          forelegs_left_arco:      segmentData['forelegs_left']?.heavyShapeCounts?.arco      ?? 0,
          forelegs_left_circular:  segmentData['forelegs_left']?.heavyShapeCounts?.circular  ?? 0,
          forelegs_right_arco:     segmentData['forelegs_right']?.heavyShapeCounts?.arco     ?? 0,
          forelegs_right_circular: segmentData['forelegs_right']?.heavyShapeCounts?.circular ?? 0,
          // ── Torção axial (acumulada apenas em 'torso' por construção) ──
          torso_twistCounter:  segmentData['torso']?.heavyShapeCounts?.twistCounter  ?? 0,
          torso_twistIsolated: segmentData['torso']?.heavyShapeCounts?.twistIsolated ?? 0,
        };
      })(),
      // ← lightShapeSummary: pendente da última sessão — o tooltip de Leves já referencia
      // este campo mas ele não estava sendo exportado, causando undefined silencioso.
      lightShapeSummary: {
        sinuoso:  Object.values(segmentData).reduce((sum, s) => sum + (s.lightShapeCounts?.sinuoso  || 0), 0),
        arco:     Object.values(segmentData).reduce((sum, s) => sum + (s.lightShapeCounts?.arco     || 0), 0),
        circular: Object.values(segmentData).reduce((sum, s) => sum + (s.lightShapeCounts?.circular || 0), 0),
      },
      rapidShapeSummary: (() => {
        const eligible = Object.entries(segmentData)
          .filter(([k]) => !HEAVY_SUBSEG_SEGS.has(k))
          .map(([, s]) => s);
        return {
          arco:              eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.arco              || 0), 0),
          circular:          eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.circular          || 0), 0),
          linear:            eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.linear            || 0), 0),
          whip:              eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.whip              || 0), 0),
          thrust:            eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.thrust            || 0), 0),
          // ── NOVOS SUBTIPOS ────────────────────────────────────────────────
          pull:              eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.pull              || 0), 0),
          chainWave:         eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.chainWave         || 0), 0),
          zigzag:            eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.zigzag            || 0), 0),
          chestPopRapid:     eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.chestPopRapid     || 0), 0),
          hipIsolationRapid: eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.hipIsolationRapid || 0), 0),
          // ── NOVOS SUBTIPOS SUSTENTADOS (frame-a-frame) ──
          swingAlternating:  eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.swingAlternating  || 0), 0),
          translationRapid:  eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.translationRapid  || 0), 0),
          sustainedFlow:     eligible.reduce((sum, s) => sum + (s.rapidShapeCounts?.sustainedFlow     || 0), 0),
        };
      })(),
      pauseEvents: {
        micro: Object.values(segmentData).reduce((sum, s) => sum + (s.pauseEvents?.micro || 0), 0),
        mid:   Object.values(segmentData).reduce((sum, s) => sum + (s.pauseEvents?.mid || 0), 0),
        long:  Object.values(segmentData).reduce((sum, s) => sum + (s.pauseEvents?.long || 0), 0),
      },
      // Contadores específicos para tooltip
      rapidFlowCount,
      fluidFlowCount,
      lightArticulationCount,
      minimalistControlCount,
      explosiveImpactCount,
      heavyDensityCount,
      effortPercentages,        // ← existente: distribuição normalizada (soma = 100%)
      effortPresenceRate,       // ← novo: taxa de presença por label (pode somar > 100%)
      effortCoMatrix,            // ← novo: pares de labels co-ativos (frequência absoluta)
      // ── PERFIL DE INTENÇÃO MOTORA GLOBAL ───────────────────────────────────
      // Média ponderada dos 5 sinais ortogonais por todos os segmentos.
      // Pesos de role: braços e pernas têm expressividade maior que core.
      // Permite leitura direta da qualidade dominante sem depender dos labels:
      //   ex.: { dinamica: 0.72, fluidez: 0.58 } → movimento abruptocom alguma continuidade
      motorIntentSummary: (() => {
        const roleWeights = {
          head: 0.8, torso: 0.6, hips: 0.6,
          arms: 1.2, arms_left: 1.2, arms_right: 1.2,
          legs: 1.1, legs_left: 1.15, legs_right: 1.15
        };
        const dims   = ['dinamica', 'energia', 'fluidez', 'resistencia', 'impacto'];
        const result = Object.fromEntries(dims.map(d => [d, 0]));
        let totalW   = 0;
        Object.entries(segmentData).forEach(([segKey, seg]) => {
          if (LEVELS_GLOBAL_EXCLUDE.has(segKey)) return; // evita tripla contagem
          const rw = roleWeights[segKey] ?? 1.0;
          dims.forEach(d => { result[d] += (seg.motorIntentProfile[d] || 0) * rw; });
          totalW += rw;
        });
        if (totalW > 0) dims.forEach(d => {
          result[d] = parseFloat((result[d] / totalW).toFixed(3));
        });
        return result;
      })(),
      overlapRate,       // ← variável local calculada em escopo — taxa normalizada por par [0,1]
      overlapSemantic,   // ← convergência genuína descontado baseline estrutural
      
      // Categorias de forma/espaço para renderOverlapChart v2
      motionShapeSummary: (() => {
        const videoDuration = postureAnalysis.videoDuration || 1;
        const result = {};

        // Denominador compartilhado: total de frames processados por todos os segmentos
        const totalFrames = Object.values(segmentData)
          .reduce((sum, s) => sum + (s.frames ?? 0), 0) || 1;

        // sinuoso: absorve wave (detectSinuous) + circular + arco (detectFluidCircular) em Fluidos
        {
          const count = Object.values(segmentData)
            .reduce((sum, s) => sum + (s.motionShapeCounts?.sinuoso ?? 0), 0);
          result['sinuoso'] = parseFloat(((count / totalFrames) * videoDuration).toFixed(1));
        }

        {
          // motionShapeCounts.circular agora inclui frames de Explosivo (injetados acima).
          // totalImpactCounts.circular passou a contar eventos discretos — incompatível
          // com a fórmula de duração; não é mais usado aqui.
          const allCircularFrames = Object.values(segmentData)
            .reduce((sum, s) => sum + (s.motionShapeCounts?.circular ?? 0), 0);
          result['circular'] = parseFloat(
            ((allCircularFrames / totalFrames) * videoDuration).toFixed(1)
          );
        }

        // bodyWave: contagem de ocorrências de onda corporal propagante (não duração).
        // Diferente de sinuoso/circular (que são durações em segundos), bodyWave é
        // um contador de eventos discretos — propagações coordenadas detectadas.
        result['bodyWave'] = bodyWaveCount;
        // Breakdown por região: spine (vertebral), braços e pernas.
        // Soma de bodyWaveByChain === bodyWave (cada evento conta uma cadeia).
        result['bodyWaveByChain'] = { ...bodyWaveByChain };

        // estacado e linear: lidos de motionShapeCounts (inalterados)
        ['estacado', 'linear'].forEach(k => {
          const count = Object.values(segmentData)
            .reduce((sum, s) => sum + (s.motionShapeCounts?.[k] ?? 0), 0);
          result[k] = parseFloat(((count / totalFrames) * videoDuration).toFixed(1));
        });

        // ── Espaciais: spatialHistory frame count → segundos ─────────────────────
        const spatialFrames = postureAnalysis.spatialHistory?.length || 1;
        const expanding = (postureAnalysis.spatialHistory ?? [])
          .filter(e => e.spatialQuality === 'expanding' || e.spatialQuality === 'peripheral').length;
        const condensing = (postureAnalysis.spatialHistory ?? [])
          .filter(e => e.spatialQuality === 'condensing' || e.spatialQuality === 'central').length;
        result['expansivo']  = parseFloat(((expanding  / spatialFrames) * videoDuration).toFixed(1));
        result['comprimido'] = parseFloat(((condensing / spatialFrames) * videoDuration).toFixed(1));

        // ── Esforço: totalEffort frame counts → segundos ─────────────────────────
        const totalEffortSum = Object.values(totalEffort).reduce((a, b) => a + b, 0) || 1;
        result['suave'] = parseFloat((
          ((totalEffort['Leves'] ?? 0) + (totalEffort['Fluidos'] ?? 0))
          / totalEffortSum * videoDuration
        ).toFixed(1));
        result['forte'] = parseFloat((
          ((totalEffort['Explosivo'] ?? 0) + (totalEffort['Pesado'] ?? 0))
          / totalEffortSum * videoDuration
        ).toFixed(1));
        result['denso'] = parseFloat(
          ((totalEffort['Pesado'] ?? 0) / totalEffortSum * videoDuration).toFixed(1)
        );

        // ── Multinível: timeDistribution já normalizado em % → segundos ──────────
        // Soma os percentuais de postura não-vertical e converte para segundos.
        result['multiNivel'] = parseFloat((
          (parseFloat(postureAnalysis.timeDistribution?.inclined ?? 0) +
           parseFloat(postureAnalysis.timeDistribution?.crouched ?? 0) +
           parseFloat(postureAnalysis.timeDistribution?.ground   ?? 0))
          / 100 * videoDuration
        ).toFixed(1));

        return result;
      })(),
      // ── FUNDAMENTOS DE MOVIMENTO (pipeline paralelo, ver fundamentalsDetector.js) ──
      // Duas exposições complementares:
      //  - fundamentalsReport   : snapshot equivalente a getReport() sobre a
      //                           JANELA SELECIONADA pelo usuário (marcadores
      //                           inicial/final da timeline principal, pós-snap
      //                           à grade de frames). Formato:
      //                           { meta, byFundamental, fundamentals[], presenceBands[] }
      //  - fundamentalsDetector : a instância viva, para o consumidor pedir
      //                           relatórios de sub-ranges via
      //                           getReport({ startSec, endSec }) sem reprocessar.
      // Consumido por renderFundamentalsChart(explosionData, 'fundamentalsChart').
      //
      // FONTE DE VERDADE = MARCADORES DO USUÁRIO (config.analysisOffsetTime /
      // config.analysisRangeEndTime), propagados por fpsCalculate.js após o
      // snap à grade nativa de frames. Alternativas descartadas e o motivo:
      //   • getReport() sem argumentos → cai em tl[0].t / tl[last].t, que
      //     começam em WARMUP_FRAMES+1 (loop L2704) — desloca startSec em
      //     ~0,53 s a 30 fps contra os indicadores.
      //   • processedFrames[0].time / processedFrames[last].time → divergem
      //     dos marcadores quando frames-borda não têm pose (fpsCalculate
      //     L772-773 pula com `continue`).
      // A janela do usuário reflete o intervalo semanticamente selecionado;
      // durationSec (janela wall-clock) e effectiveDurationSec (nFramesUsed
      // / fps) coexistem no report.meta.range e permitem ao consumidor
      // diagnosticar cobertura efetiva quando warm-up ou drops reduzem a
      // amostragem.
      // Fallback (apenas quando analysisRangeEndTime é undefined —
      // retrocompatibilidade com callers que não propagam o endTime):
      // processedFrames[0].time / processedFrames[last].time.
      fundamentalsReport: (() => {
        const hasUserRange =
          Number.isFinite(config.analysisRangeEndTime)
          && Number.isFinite(analysisOffsetTime);
        if (hasUserRange) {
          return fundamentalsDetector.getReport({
            startSec: analysisOffsetTime,
            endSec:   config.analysisRangeEndTime
          });
        }
        return fundamentalsDetector.getReport(
          processedFrames.length > 0
            ? {
                startSec: processedFrames[0].time,
                endSec:   processedFrames[processedFrames.length - 1].time
              }
            : {}
        );
      })(),
      fundamentalsDetector: fundamentalsDetector
    },
    postureAnalysis,
    intensitySeries, 
    oscillationData,
    analysisOffsetTime   // ← permite ao gráfico exibir tempo absoluto no tooltip
  };
}