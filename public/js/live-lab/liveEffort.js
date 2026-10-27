// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// liveEffort.js — CLASSIFICAÇÃO DE ESFORÇO POR QUADRO (CAPTURA AO VIVO)
// ============================================================================
// Base da leitura "Intensidade" do sorteio. Independente: importa só
// liveMotionGuards.js (cópia de motionGuards.js). Os blocos [cópia] são o
// texto do motor do vídeo gravado (explosionCalculator.js, rodada 19):
// janelas de gesto, detectores de gesto (chicote, linear, hit, estocada,
// arco), isZDominant e a lista EFFORT_LEVELS com as condições de cada nível
// (Explosivo → Rápido → Pesado → Fluidos → Leves → Minimalista; vence o
// primeiro que passar). O fechamento do motor (segmentData, fps, config…) é
// recebido por createEffortLevels(ctx).
//
// Fora desta cópia (não portado): os ajustes que o motor faz DEPOIS do laço
// sobre o total de cada nível (modulação por regime do core, acoplamento de
// membros, peso de soco/chute e peso explosivo do core). A soma por nível
// aqui é a base do motor: contagem do nível × peso do segmento.
// ============================================================================

import {
  cosAngleBetween, isHipIsolated, isFluidHip, isFluidArm, isFluidLeg, isFluidTorso, isFluidHead,
  isLightweightMotion, isRapidFlow, isHeavyMotion, lastVecFromHistory
} from './liveMotionGuards.js';

export function createEffortLevels(ctx) {
  const { segmentData, fps, fpsFactor, config, verySlowThreshold } = ctx;
  const secToFrames = (sec) => Math.max(1, Math.round(sec * fps));
  const sliceByWindow = (histArr, windowSec, refTime) => {
    if (!histArr?.length || windowSec <= 0) return [];
    const cutoff = refTime - windowSec;
    let startIdx = histArr.length;
    while (startIdx > 0 && histArr[startIdx - 1].time >= cutoff) startIdx--;
    return histArr.slice(startIdx);
  };
  // [espelho fiel] No motor do vídeo gravado esta variável é declarada com 0
  // e não é reatribuída no laço (explosionCalculator.js L100) — detectHit
  // usa refTime = 0, o que faz a janela de 100 ms abranger todo o
  // detectBuffer. Mantido igual para a captura ao vivo dar o mesmo resultado.
  const currentFrameTime = 0;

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

  const dirConsecMin = {
    default: secToFrames(0.067), // era: 2 frames fixos  (~67ms @ 30fps)
    legs:    secToFrames(0.100), // era: 3 frames fixos  (~100ms @ 30fps)
  };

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

  const HIT_ELIGIBLE_SEGS_SHARED = Object.freeze(
    ['torso', 'arms', 'arms_left', 'arms_right']
  );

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

  return { EFFORT_LEVELS, gestureWindows, dirConsecMin, WHIP_WINDOW, speedXYZ, VZ_SPEED_WEIGHT };
}
