// liveMotionGuards.js — cópia integral de /js/motionGuards.js (rodada 19), usada só pela captura ao vivo.
// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// motionGuards.js
// ─────────────────────────────────────────────────────────────────────────────
// Funções auxiliares e guards para classificação de qualidade de movimento.
// Resolve os problemas de supervalorização / subvalorização de torso e hips
// identificados na análise do explosionCalculator.js.
//
// PROBLEMAS RESOLVIDOS:
//   [P1] Guard direcional ausente — ratio speed/hipSpeed não detecta colinearidade
//   [P2] isCoreCooccurrence assimétrico — torso continua a disparar Pausas mesmo
//        quando hips também está inativo (corpo inteiro parado)
//   [P3] isRhythmicSway permissivo — caminhada suave passa o guard de Fluidos
//   [P4] Explosivo subvalorizado em dança — drops, quebradas, chest pops ignorados
//   [P5] Alta Resistência fundida em Pesado/Denso sem separação semântica
// ─────────────────────────────────────────────────────────────────────────────


// =============================================================================
// [P1] GUARD DIRECIONAL — produto escalar normalizado entre torso e hips
// =============================================================================

/**
 * Calcula o cosseno do ângulo entre dois vetores de velocidade 2D (XY).
 * Usado para distinguir translação global (ambos se movem na mesma direção)
 * de isolamento expressivo (torso/hips se movem em direção diferente).
 *
 * @param {{vx:number, vy:number}} vecA - Vetor de velocidade do segmento A
 * @param {{vx:number, vy:number}} vecB - Vetor de velocidade do segmento B
 * @returns {number} cosAngle ∈ [-1, 1]. Próximo de 1 = mesma direção (translação global).
 */
export function cosAngleBetween(vecA, vecB) {
  const dot  = vecA.vx * vecB.vx + vecA.vy * vecB.vy;
  const magA = Math.hypot(vecA.vx, vecA.vy);
  const magB = Math.hypot(vecB.vx, vecB.vy);
  if (magA < 1e-6 || magB < 1e-6) return 0; // um dos vetores é nulo → sem colinearidade
  return dot / (magA * magB);
}

/**
 * Verifica se o torso está se movendo de forma independente do quadril,
 * usando TANTO a razão de magnitude quanto a direção dos vetores.
 *
 * Substitui o guard atual (apenas ratio ≥ 1.5) que falha a baixas velocidades
 * quando torso e hips se movem na mesma direção com magnitudes próximas.
 *
 * Regras:
 *   - Se hipSpeed < speedFloor → assume independência (hips praticamente parado)
 *   - Se ratio ≥ ratioMin E cosAngle < cosMax → independência confirmada
 *   - Se ratio ≥ ratioMin E cosAngle ≥ cosMax → colinear, provavelmente translação global
 *
 * @param {number} torsoSpeed       - Velocidade escalar do torso no frame atual
 * @param {number} hipSpeed         - Velocidade escalar do hips no frame atual
 * @param {{vx:number,vy:number}} torsoVec - Vetor de velocidade do torso
 * @param {{vx:number,vy:number}} hipVec   - Vetor de velocidade do hips
 * @param {object} [opts]
 * @param {number} [opts.ratioMin=1.5]    - Razão mínima torsoSpeed/hipSpeed
 * @param {number} [opts.cosMax=0.85]     - Cosseno máximo para considerar colinear
 * @param {number} [opts.speedFloor=0.01] - hipSpeed abaixo disso → independência direta
 * @returns {boolean}
 */
export function isTorsoIndependent(
  torsoSpeed,
  hipSpeed,
  torsoVec,
  hipVec,
  { ratioMin = 1.5, cosMax = 0.85, speedFloor = 0.01 } = {}
) {
  if (hipSpeed < speedFloor) return true;                         // hips quase parado
  const ratio = torsoSpeed / (hipSpeed + 1e-9);
  if (ratio < ratioMin)      return false;                        // torso muito próximo de hips
  const cos = cosAngleBetween(torsoVec, hipVec);
  return cos < cosMax;                                            // direções divergentes = independente
}

/**
 * Versão para hips: verifica se o quadril se move de forma isolada
 * (não carregado passivamente pelo deslocamento do corpo inteiro).
 *
 * Contexto: usado em Fluidos e Rápido para confirmar que o hips não é
 * apenas arrastado por uma translação cênica.
 *
 * @param {number} hipSpeed         - Velocidade escalar do hips
 * @param {number} shoulderSpeed    - Velocidade escalar média dos ombros (proxy do torso)
 * @param {{vx:number,vy:number}} hipVec      - Vetor de velocidade do hips
 * @param {{vx:number,vy:number}} shoulderVec - Vetor de velocidade dos ombros
 * @param {object} [opts]
 * @param {number} [opts.cosMax=0.88]
 * @param {number} [opts.speedFloor=0.008]
 * @returns {boolean}
 */
export function isHipIsolated(
  hipSpeed,
  shoulderSpeed,
  hipVec,
  shoulderVec,
  { cosMax = 0.88, speedFloor = 0.008 } = {}
) {
  if (shoulderSpeed < speedFloor) return true;  // ombros parados → hips claramente isolado
  const cos = cosAngleBetween(hipVec, shoulderVec);
  return cos < cosMax;                           // divergência direcional confirma isolamento
}


// =============================================================================
// [P2] CORE CO-OCCURRENCE SIMÉTRICO — Pausas
// =============================================================================

/**
 * Guard de co-ocorrência para Pausas — versão simétrica.
 *
 * Comportamento atual (assimétrico):
 *   - Bloqueia hips quando torso já pausou ✓
 *   - Não reduz torso quando hips também pausa ✗ → torso=0.9 dispara com peso cheio
 *
 * Novo comportamento:
 *   - hips: bloqueado quando torso pausou (comportamento original mantido)
 *   - torso: retorna multiplicador 0.5 quando hips também pausou
 *     (não bloqueia totalmente — freeze de tronco com quadril estático existe
 *     em dança contemporânea e breaking; mas o peso é reduzido)
 *
 * @param {string} seg                    - Segmento atual ('torso' | 'hips' | outros)
 * @param {object} segmentData            - Mapa de dados por segmento
 * @returns {{ block: boolean, weightMultiplier: number }}
 *   block: true → não incrementa effortCounts
 *   weightMultiplier: fator a aplicar no peso de segmentWeights (default 1.0)
 */
export function coreCooccurrenceGuard(seg, segmentData) {
  if (seg === 'hips') {
    const torsoInactive = segmentData['torso']?._pauseFiredMicro === true;
    return { block: torsoInactive, weightMultiplier: 1.0 };
  }

  if (seg === 'torso') {
    const hipsInactive = segmentData['hips']?._pauseFiredMicro === true;
    if (hipsInactive) {
      // Reduz para 50% — não bloqueia, pois freeze expressivo de tronco é válido
      return { block: false, weightMultiplier: 0.5 };
    }
  }

  return { block: false, weightMultiplier: 1.0 };
}

/**
 * Calcula o multiplicador de peso de subtipo de pausa com co-ocorrência aplicada.
 * Substitui o bloco inline de effortPauseWeighted no loop temporal.
 *
 * @param {string} seg
 * @param {object} segmentData
 * @param {object} segmentWeightsPausas  - segmentWeights['Pausas']
 * @param {number} inactiveTimeSeg       - inactiveTime[seg] acumulado
 * @param {number} PAUSE_MICRO_LIMIT
 * @param {number} PAUSE_MID_LIMIT
 * @param {number} PAUSE_LONG_LIMIT
 * @returns {number} Incremento a somar em effortPauseWeighted (0 se bloqueado)
 */
export function calcPauseWeightedIncrement(
  seg,
  segmentData,
  segmentWeightsPausas,
  inactiveTimeSeg,
  PAUSE_MICRO_LIMIT,
  PAUSE_MID_LIMIT,
  PAUSE_LONG_LIMIT
) {
  if (seg !== 'torso' && seg !== 'hips') return 0; // outros segmentos usam peso fixo da tabela

  const { block, weightMultiplier } = coreCooccurrenceGuard(seg, segmentData);
  if (block) return 0;

  const subtypeMultiplier =
    inactiveTimeSeg >= PAUSE_LONG_LIMIT  ? 1.0 :
    inactiveTimeSeg >= PAUSE_MID_LIMIT   ? 0.7 : 0.4;

  const baseWeight = segmentWeightsPausas?.[seg] ?? 1.0;
  return subtypeMultiplier * baseWeight * weightMultiplier;
}


// =============================================================================
// [P3] GUARD DE SWING RÍTMICO — Fluidos hips via ZCR (Zero Crossing Rate)
// =============================================================================

/**
 * Verifica se o quadril está em oscilação rítmica real (swing expressivo)
 * e não em translação lateral contínua (caminhada, deslocamento cênico).
 *
 * Método: Zero Crossing Rate do vx e vy na janela de tempo recente.
 * Um swing genuíno inverte direção pelo menos uma vez em ~0.5s.
 * Uma caminhada lateral suave mantém sinal consistente → ZCR = 0.
 *
 * Tolerância a oclusão:
 *   - Se a janela tiver sinais insuficientes (< MIN_VALID_SIGNS) após filtrar zeros,
 *     o ZCR não pode ser calculado de forma confiável.
 *   - Nesse caso, retorna `true` com confiança reduzida (oclusionFallback),
 *     desde que o caller (isFluidHip) já tenha verificado speed e accel.
 *     A decisão de usar ou não o fallback é controlada pelo parâmetro `allowOcclusionFallback`.
 *
 * @param {Array<{vx:number, vy:number, time:number}>} vHistArr
 * @param {number} fps
 * @param {number} [windowSec=0.5]
 * @param {number} [minZCR=1]
 * @param {boolean} [allowOcclusionFallback=false] - Se true, aprova quando dados insuficientes
 * @returns {{ result: boolean, occluded: boolean }}
 *   result:   decisão final
 *   occluded: true quando a decisão veio do fallback (dados insuficientes), false quando veio do ZCR real
 */
export function isHipRhythmicSwing(
  vHistArr,
  fps,
  windowSec = 0.5,
  minZCR = 1,
  allowOcclusionFallback = false
) {
  const MIN_VALID_SIGNS = 3;

  // ── PISOS DE AMPLITUDE POR EIXO (novo) ──────────────────────────────────
  // Descarta inversões de sinal que ocorrem sobre ruído puro do Kalman.
  // Sem estes pisos, uma translação linear em Z (caminhada frontal) com ruído
  // XY residual gera zcrX/zcrY > 0 e falsamente aprova como sinuosidade.
  //
  // XY: 0.005 alinhado ao XY_CONFIDENCE_FLOOR de coreDisplacementRegime.
  // Z:  0.005 sobre vzAtt (que já é vz × 0.4). Corresponde a vz bruto ≈ 0.0125 —
  //     acima do ruído residual típico do Kalman anisotrópico (zNoiseFactor=6).
  const MIN_AMPLITUDE_XY = 0.005;
  const MIN_AMPLITUDE_Z  = 0.005;

  if (!vHistArr || vHistArr.length < 2) {
    return { result: false, occluded: true };
  }

  const windowFrames = Math.round(windowSec * fps);
  const slice = vHistArr.slice(-Math.max(windowFrames, 3));

  // ── EXTRAÇÃO DE SINAIS COM PISO DE AMPLITUDE ────────────────────────────
  // Um sinal só é contabilizado se a amplitude do eixo naquele frame está
  // acima do piso — evita amplificar ruído em contagem de inversões.
  //
  // Eixo Z (novo): usa vzAtt (atenuado pelo VZ_SPEED_WEIGHT no calc).
  // Fallback retrocompat: se frame não tem vzAtt, tenta vz × 0.4; se não tem
  // vz, cai para 0 (não contabiliza — comportamento pré-ajuste).
  const vxSigns = slice
    .filter(f => Math.abs(f.vx) >= MIN_AMPLITUDE_XY)
    .map(f => Math.sign(f.vx));
  const vySigns = slice
    .filter(f => Math.abs(f.vy) >= MIN_AMPLITUDE_XY)
    .map(f => Math.sign(f.vy));
  const vzSigns = slice
    .map(f => f.vzAtt ?? (f.vz != null ? f.vz * 0.4 : 0))
    .filter(v => Math.abs(v) >= MIN_AMPLITUDE_Z)
    .map(v => Math.sign(v));

  // ── DETECÇÃO DE OCLUSÃO (atualizada para 3 eixos) ───────────────────────
  // Agora oclusão só é confirmada se TODOS os eixos têm dados insuficientes.
  // Semanticamente: se qualquer plano cinemático tem sinal válido, o gesto
  // pode ser detectado nele.
  const xInsufficient = vxSigns.length < MIN_VALID_SIGNS;
  const yInsufficient = vySigns.length < MIN_VALID_SIGNS;
  const zInsufficient = vzSigns.length < MIN_VALID_SIGNS;
  const isOccluded    = xInsufficient && yInsufficient && zInsufficient;

  if (isOccluded) {
    return { result: allowOcclusionFallback, occluded: true };
  }

  const countZCR = signs =>
    signs.slice(1).filter((s, i) => s !== signs[i]).length;

  // ZCR por eixo — considera apenas eixos com dados suficientes.
  const zcrX = xInsufficient ? 0 : countZCR(vxSigns);
  const zcrY = yInsufficient ? 0 : countZCR(vySigns);
  const zcrZ = zInsufficient ? 0 : countZCR(vzSigns);

  return {
    result: zcrX >= minZCR || zcrY >= minZCR || zcrZ >= minZCR,
    occluded: false
  };
}

/**
 * Guard completo para hips em Fluidos — combina ZCR + range de speed + accel.
 * Substitui o isRhythmicSway inline no explosionCalculator.
 *
 * Tolerância a oclusão:
 *   Quando isHipRhythmicSwing detecta janela com dados insuficientes (occluded: true),
 *   isFluidHip aprova o frame desde que os critérios cinemáticos (speed + accel + dominância)
 *   sejam satisfeitos E o histórico recente contenha ao menos um frame com inversão
 *   registrada antes da oclusão (recentSwingConfirmed).
 *   Isso evita que uma translação linear que entra em oclusão seja aprovada falsamente:
 *   uma caminhada não terá swingConfirmed porque nunca inverteu direção.
 *
 * @param {number} speed
 * @param {number} accel
 * @param {number} lastHipSpd
 * @param {Array}  vHistArr
 * @param {number} fps
 * @returns {boolean}
 */
//export function isFluidHip(speed, accel, lastHipSpd, vHistArr, fps) {
// DEPOIS — adicionar opts com defaults de retrocompatibilidade:
export function isFluidHip(speed, accel, lastHipSpd, hipVelHist, fps, {
  windowSec          = 0.500,
  occlusionWindowSec = 0.750
} = {}) {
  // ── CRITÉRIOS CINEMÁTICOS (avaliados antes do ZCR) ──────────────────────
  // Range de speed: exclui micro-movimentos e locomoção rápida
  if (speed <= 0.10 || speed > 0.38) return false;
  // Aceleração contida: exclui acelerações bruscas
  if (Math.abs(accel) >= 0.10) return false;
  // Desaceleração do frame anterior indica movimento contido, não locomoção.
  // Não é auto-referência problemática: compara frame atual com frame imediatamente anterior.
  //if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) return false;
  // DEPOIS:
  if (hipVelHist.length >= 2 && hipVelHist[hipVelHist.length - 2].speed >= speed * 1.15) return false;

  // ── ZCR COM TOLERÂNCIA A OCLUSÃO ────────────────────────────────────────
  // Janela estendida para busca de swing anterior: 1.5× a janela padrão.
  // Justificativa: se houve oclusão de 0.5s, o último swing confirmado pode estar
  // até 1.0–1.5s atrás; uma janela de 0.75s captura esse histórico sem regredir
  // para um período longo demais (onde o contexto de movimento já mudou).
  const OCCLUSION_WINDOW_SEC   = 0.75;
  const OCCLUSION_MIN_ZCR      = 1;

  /*const { result, occluded } = isHipRhythmicSwing(
    vHistArr, fps,
    0.5, 1,
    /*allowOcclusionFallback= false   // fallback controlado manualmente abaixo
  );*/
  const { result, occluded } = isHipRhythmicSwing(hipVelHist, fps, windowSec, 1, false);
 

  if (!occluded) {
    // Dados suficientes: confia inteiramente no ZCR
    return result;
  }

  // ── FALLBACK DE OCLUSÃO ──────────────────────────────────────────────────
  // Dados insuficientes na janela atual. Verifica se houve swing confirmado
  // em uma janela mais ampla (antes da oclusão começar).
  // Critério: ao menos 1 inversão de sinal em qualquer eixo na janela estendida.
  /*const { result: recentSwingConfirmed } = isHipRhythmicSwing(
    vHistArr, fps,
    OCCLUSION_WINDOW_SEC, OCCLUSION_MIN_ZCR,
    /*allowOcclusionFallback= false   // não encadeia fallbacks
  );*/
  const { result: recentSwingConfirmed } = isHipRhythmicSwing(
    hipVelHist, fps, occluded ? occlusionWindowSec : windowSec, 1, false
  );

  // Aprova apenas se houver evidência de oscilação anterior à oclusão.
  // Uma caminhada nunca terá recentSwingConfirmed = true porque nunca inverteu direção.
  return recentSwingConfirmed;
}

// =============================================================================
// GUARD DE FLUIDOS PARA BRAÇOS — sinuosidade + isolamento
// =============================================================================
 
/**
 * Guard para arms/arms_left/arms_right em Fluidos.
 * Equivalente a isFluidHip para o segmento de braços.
 *
 * Verifica que o gesto de braço é:
 *   (a) Sinuoso — inverte direção ao menos uma vez em 0.5s (ZCR ≥ 1)
 *   (b) Isolado — não colinear ao torso (não é translação global arrastando o braço)
 *   (c) Contínuo — sem queda brusca de speed no frame imediatamente anterior
 *
 * Sem estes critérios, braços balançando durante caminhada são classificados
 * como Fluidos porque satisfazem apenas accel < 0.2, speed ∈ (0.12,0.55], jerk < 0.04.
 *
 * @param {number} speed              - Speed escalar do braço (normalizado por scaleAdj)
 * @param {number} accel              - Aceleração escalar do braço
 * @param {Array}  vHistArr           - velocityHistory do braço (histórico completo)
 * @param {number} fps                - FPS atual
 * @param {{vx:number,vy:number}} armVec   - Vetor velocidade do braço (último frame)
 * @param {{vx:number,vy:number}} torsoVec - Vetor velocidade do torso (último frame do histórico)
 * @param {number} torsoSpeed         - Speed escalar do torso no frame atual
 * @returns {boolean}
 */
//export function isFluidArm(speed, accel, vHistArr, fps, armVec, torsoVec, torsoSpeed) {
// DEPOIS:
export function isFluidArm(speed, accel, vHistArr, fps, armVec, torsoVec, torsoSpeed, {
  windowSec          = 0.500,
  occlusionWindowSec = 0.750
} = {}) {
 
  // ── CRITÉRIO 1: continuidade — sem queda brusca no frame anterior ──────────
  // Movimento fluido real não tem interrupção de velocidade abrupta.
  // Idêntico ao critério homônimo de isFluidHip para consistência semântica.
  //if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) {
  //DEPOIS
  if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) {
    return false;
  }
 
  // ── CRITÉRIO 2: isolamento — braço independente do torso ──────────────────
  // Guard de translação global: se o braço se move colinear ao torso,
  // é muito provável que seja apenas o balanço passivo de uma caminhada.
  //
  // Tolerância: se torso quase parado (< speedFloor), o braço é claramente
  // expressivo — qualquer movimento é isolado por definição.
  //
  // cosMax = 0.88 (mesmo valor de isHipIsolated) — ângulo ~28°.
  // Abaixo desse limiar o braço diverge suficientemente do torso para
  // ser considerado gesto intencional, não balanço passivo.
  const TORSO_SPEED_FLOOR = 0.008;
  const COS_MAX_ARM       = 0.88;
 
  const torsoIsActive = torsoSpeed >= TORSO_SPEED_FLOOR;
  if (torsoIsActive) {
    const cos = cosAngleBetween(armVec, torsoVec);
    if (cos >= COS_MAX_ARM) return false; // colinear ao torso → translação global
  }
 
  // ── CRITÉRIO 3: sinuosidade — ZCR ≥ 1 em janela de 0.5s ──────────────────
  // Um gesto fluido real (port de bras, wave, figura-8, ondulação de braço)
  // inverte direção ao menos uma vez em ~0.5s.
  // Caminhada: braço bate para frente e mantém sinal → ZCR = 0 → excluído.
  //
  // Usa isHipRhythmicSwing (já exportada) pois o mecanismo de ZCR é idêntico
  // entre quadril e braço. O fallback de oclusão segue a mesma lógica de isFluidHip:
  // janela ampliada de 0.75s para buscar swing anterior à oclusão.
  const { result, occluded } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.5,   // windowSec
    windowSec,
    1,     // minZCR: ao menos 1 inversão em 0.5s
    false  // allowOcclusionFallback: controlado manualmente abaixo
  );
 
  if (!occluded) {
    return result; // dados suficientes: confia no ZCR
  }
 
  // Fallback de oclusão: verifica swing em janela ampliada (antes da oclusão)
  const { result: recentArmSwingConfirmed } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.75,  // janela ampliada
    //1,
    occluded ? occlusionWindowSec : windowSec,
    1,
    false  // não encadeia fallbacks
  );
  return recentArmSwingConfirmed;
}


// =============================================================================
// GUARD DE FLUIDOS PARA PERNAS — sinuosidade + isolamento do quadril
// =============================================================================

/**
 * Guard para legs/legs_left/legs_right em Fluidos.
 * Paralelo a isFluidArm e isFluidHip para o segmento de pernas.
 *
 * Uma perna fluida genuína (arabesque sustentado, desenvolvimento lento,
 * tendu deslizante, espiral de perna em contemporâneo) distingue-se de
 * locomoção cênica pelo mesmo critério de ZCR e isolamento usado nos braços:
 *
 *   (a) Sinuosa — inverte direção ao menos uma vez em 0.5s (ZCR ≥ 1),
 *       OU executa gesto vertical sustentado ascendente/descendente com
 *       ZCR confirmado em janela estendida (arabesque de subida).
 *   (b) Isolada — não colinear ao quadril (não é passo de caminhada arrastando
 *       a perna na mesma direção do centro de massa).
 *   (c) Contínua — sem queda brusca de speed no frame imediatamente anterior
 *       (locomoção alterna aceleração/desaceleração bruscas entre passos).
 *
 * Diferença semântica de isFluidHip:
 *   - isFluidHip: verifica se o quadril oscila expressivamente (não é translação)
 *   - isFluidLeg: verifica se a perna se move de forma expressiva e isolada
 *     em relação ao quadril (não é step passivo arrastado pelo deslocamento global)
 *
 * @param {number} speed              — speed escalar da perna
 * @param {number} accel              — aceleração escalar da perna
 * @param {Array}  vHistArr           — velocityHistory da perna (histórico completo)
 * @param {number} fps
 * @param {{vx:number,vy:number}} legVec  — vetor velocidade da perna (último frame)
 * @param {{vx:number,vy:number}} hipVec  — vetor velocidade do hips (último frame)
 * @param {number} hipSpeed           — speed escalar do hips no frame atual
 * @returns {boolean}
 */
//export function isFluidLeg(speed, accel, vHistArr, fps, legVec, hipVec, hipSpeed) {
export function isFluidLeg(speed, accel, vHistArr, fps, legVec, hipVec, hipSpeed, {
  windowSec          = 0.500,
  occlusionWindowSec = 0.750
} = {}) {

  // ── CRITÉRIO 1: continuidade — sem queda brusca no frame anterior ──────────
  // Locomoção tem aceleração/desaceleração entre passos: o frame anterior à fase
  // de apoio tem speed muito mais alto que o frame atual (ou vice-versa).
  // Fluido real: velocidade varia suavemente — o frame anterior é no máximo 15% mais rápido.
  if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) {
    return false;
  }

  // ── CRITÉRIO 2: isolamento — perna diverge do quadril ──────────────────────
  // Guard de translação global: se a perna se move colinear ao quadril,
  // é step passivo arrastado pelo deslocamento do corpo.
  //
  // Se quadril quase parado (hipSpeed < 0.008), a perna é claramente expressiva
  // (tendu, desenvolvimento, arabesque estático) — sem necessidade de checar colinearidade.
  //
  // cosMax = 0.86: limiar ligeiramente mais permissivo que braços (0.88) porque
  // gestos de perna têm componente vertical maior — a projeção XY pode ser mais
  // colinear ao quadril mesmo em gestos claramente expressivos (arabesque lateral).
  const HIP_SPEED_FLOOR  = 0.008;
  const COS_MAX_LEG      = 0.86;

  if (hipSpeed >= HIP_SPEED_FLOOR) {
    const cos = cosAngleBetween(legVec, hipVec);
    if (cos >= COS_MAX_LEG) return false; // colinear ao quadril → step passivo
  }

  // ── CRITÉRIO 3: sinuosidade — ZCR ≥ 1 em janela de 0.5s ──────────────────
  // Gestos fluidos de perna (espirais, ronds de jambe, desenvolvimentos lentos)
  // invertem direção ao menos uma vez em ~0.5s.
  // Locomoção lateral suave: perna mantém sinal consistente na direção de caminhada.
  //
  // Exceção — arabesque vertical (desenvolvimento ascendente sustentado):
  // pode não inverter o eixo Y dentro de 0.5s se o gesto for lento e contínuo.
  // Nesse caso, o ZCR real virá positivo no eixo X (balanço de equilíbrio),
  // ou o fallback de oclusão com janela 0.75s capturará a inversão anterior.
  const { result, occluded } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.5,   // windowSec
    windowSec,
    1,     // minZCR
    false  // allowOcclusionFallback: controlado manualmente abaixo
  );

  if (!occluded) {
    return result;
  }

  // Fallback de oclusão: verifica swing em janela ampliada (antes da oclusão).
  // Lógica idêntica a isFluidArm — sem encadeamento de fallbacks.
  const { result: recentLegSwingConfirmed } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.75,
    occluded ? occlusionWindowSec : windowSec,
    1,
    false
  );
  return recentLegSwingConfirmed;
}


// =============================================================================
// GUARD DE FLUIDOS PARA TORSO — ondulação vertebral (spine wave / body roll)
// =============================================================================

/**
 * Guard para torso em Fluidos.
 * Substitui o guard inline de ratio de speed que não distingue ondulação
 * vertebral de deslocamento cênico suave.
 *
 * Uma ondulação de torso genuína (body roll, spine wave, isolamento vertebral
 * em contemporâneo e jazz) caracteriza-se por:
 *
 *   (a) Inversão de direção vertical — o torso sobe e desce sequencialmente
 *       na cadeia vertebral: ZCR ≥ 1 no eixo Y em ~0.5s.
 *   (b) OU inversão lateral — tilt expressivo com retorno: ZCR ≥ 1 no eixo X.
 *   (c) Independência de hips — torso se move em direção diferente do quadril
 *       (colinearidade alta = translação global, não ondulação expressiva).
 *   (d) Aceleração contida — ondulação real não tem pico de accel alto
 *       (diferente de um snap ou chest pop que pertencem a Explosivo).
 *
 * Sem este guard, qualquer translação de torso para frente/lateral suave com
 * jerk < 0.04 e speed > 0.12 classifica como Fluido — o caso mais frequente
 * de falso positivo de torso identificado na análise.
 *
 * @param {number} speed
 * @param {number} accel
 * @param {Array}  vHistArr          — velocityHistory do torso (histórico completo)
 * @param {number} fps
 * @param {{vx:number,vy:number}} torsoVec — vetor velocidade do torso
 * @param {{vx:number,vy:number}} hipVec   — vetor velocidade do hips
 * @param {number} currentFrameHipSpeed    — speed bruto de hips no frame atual (P2)
 * @returns {boolean}
 */
//export function isFluidTorso(speed, accel, vHistArr, fps, torsoVec, hipVec, currentFrameHipSpeed) {
//DEPOIS
export function isFluidTorso(speed, accel, vHistArr, fps, torsoVec, hipVec, currentFrameHipSpeed, {
  windowSec          = 0.500,
  occlusionWindowSec = 0.750
} = {}) {
  // ── CRITÉRIO 1: independência de hips por ratio de speed ─────────────────
  // Heurística herdada do guard original — mantida como primeira barreira
  // porque é O(1) e elimina a maioria dos casos de translação global antes
  // de entrar nos critérios mais custosos (ZCR e cosAngle).
  // Ondulação de tronco: torso deve exceder quadril em pelo menos 35%.
  const torsoIndependent = currentFrameHipSpeed < 0.008
    || (speed / (currentFrameHipSpeed + 1e-9)) >= 1.35;
  if (!torsoIndependent) return false;

  // ── CRITÉRIO 2: independência de hips por direção (colinearidade) ─────────
  // Complementa o ratio: mesmo quando torso é 35% mais rápido que hips,
  // se ambos se movem na mesma direção é translação com offset de aceleração,
  // não ondulação expressiva. COS_MAX = 0.85 (limiar de isTorsoIndependent).
  if (currentFrameHipSpeed >= 0.008) {
    const cos = cosAngleBetween(torsoVec, hipVec);
    // Tolerância: cosAngle entre 0.85 e 0.92 é zona cinzenta —
    // pode ser ondulação com ligeira colinearidade inicial.
    // Usa 0.90 (mais permissivo que isTorsoIndependent=0.85) para não
    // bloquear ondulações que começam na mesma direção e depois divergem.
    if (cos >= 0.90) return false;
  }

  // ── CRITÉRIO 3: continuidade — sem queda brusca no frame anterior ─────────
  // Idêntico ao critério de isFluidArm e isFluidLeg — consistência semântica.
  if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) {
    return false;
  }

  // ── CRITÉRIO 4: ZCR — ondulação detecta inversão de direção ──────────────
  // Body roll e spine wave invertem direção vertical (vy) pelo menos uma vez.
  // Lateral tilt expressivo inverte direção horizontal (vx).
  // Translação para frente/lateral suave: mantém sinal → ZCR = 0 → excluída.
  //
  // Usa isHipRhythmicSwing com fallback de oclusão — mesma mecânica de
  // isFluidHip e isFluidArm para comportamento consistente em condições adversas.
  const { result, occluded } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.5,
    windowSec,
    1,
    false
  );

  if (!occluded) {
    return result;
  }

  // Fallback de oclusão: janela ampliada de 0.75s
  const { result: recentTorsoSwingConfirmed } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.75,
    occluded ? occlusionWindowSec : windowSec,
    1,
    false
  );
  return recentTorsoSwingConfirmed;
}


// =============================================================================
// GUARD DE FLUIDOS PARA CABEÇA — micro-oscilação cervical expressiva
// =============================================================================

/**
 * Guard para head em Fluidos.
 * Sem este guard, qualquer deslocamento suave de cabeça (seguir o corpo durante
 * locomoção, oscilação postural passiva, tremor de câmera) classifica como Fluido.
 *
 * Uma oscilação de cabeça fluida genuína (head roll, nod expressivo, tracing
 * de trajetória curvilínea em dança contemporânea) distingue-se pela mesma
 * lógica de ZCR — o gesto inverte direção ao menos uma vez em ~0.5s.
 *
 * Diferença de torso/braços/pernas: a cabeça tem amplitude menor e é mais
 * suscetível a ruído Kalman. O COS_MAX é levemente mais permissivo (0.92) para
 * não bloquear micro-nods expressivos com vetor quase colinear ao torso,
 * e o speedMin é reduzido de 0.12 para 0.08 para capturar gestos cervicais
 * de baixa amplitude que ainda são expressivamente fluidos.
 *
 * @param {number} speed
 * @param {number} accel
 * @param {Array}  vHistArr          — velocityHistory da cabeça
 * @param {number} fps
 * @param {{vx:number,vy:number}} headVec  — vetor velocidade da cabeça
 * @param {{vx:number,vy:number}} torsoVec — vetor velocidade do torso
 * @param {number} torsoSpeed              — speed do torso (último frame)
 * @returns {boolean}
 */
//export function isFluidHead(speed, accel, vHistArr, fps, headVec, torsoVec, torsoSpeed) {
//DEPOIS
export function isFluidHead(speed, accel, vHistArr, fps, headVec, torsoVec, torsoSpeed, {
  windowSec          = 0.500,
  occlusionWindowSec = 0.750
} = {}) {

  // ── CRITÉRIO 1: faixa de speed específica para cabeça ─────────────────────
  // speedMin reduzido de 0.12 para 0.08 — micro-oscilações cervicais têm
  // amplitude menor mas são igualmente expressivas em dança.
  // O teto de 0.55 é mantido (idêntico ao critério base de Fluidos).
  if (speed < 0.08 || speed > 0.55) return false;

  // ── CRITÉRIO 2: aceleração contida ────────────────────────────────────────
  // Idêntico ao critério base — accel < 0.2.
  // Mantido explícito para clareza semântica: snap de cabeça (accel alto)
  // pertence a Explosivo, não a Fluidos.
  if (Math.abs(accel) >= 0.20) return false;

  // ── CRITÉRIO 3: isolamento — cabeça não colinear ao torso ────────────────
  // Se cabeça se move colinear ao torso, é provavelmente arrastada passivamente
  // pelo deslocamento global (o torso puxa a cabeça na locomoção).
  // COS_MAX = 0.92: mais permissivo que braços (0.88) — gesto de cabeça pode
  // ter componente colinear inicial (head leading no caminhar expressivo).
  // Se torso quase parado, a cabeça é claramente isolada.
  const TORSO_SPEED_FLOOR = 0.008;
  const COS_MAX_HEAD      = 0.92;

  if (torsoSpeed >= TORSO_SPEED_FLOOR) {
    const cos = cosAngleBetween(headVec, torsoVec);
    if (cos >= COS_MAX_HEAD) return false;
  }

  // ── CRITÉRIO 4: continuidade ───────────────────────────────────────────────
  if (vHistArr.length >= 2 && vHistArr[vHistArr.length - 2].speed >= speed * 1.15) {
    return false;
  }

  // ── CRITÉRIO 5: ZCR — oscilação detecta inversão ──────────────────────────
  // Head roll, nod, head figure-8 invertem direção ao menos uma vez em ~0.5s.
  // Deslocamento global passivo mantém sinal → ZCR = 0 → excluído.
  const { result, occluded } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.5,
    windowSec,
    1,
    false
  );

  if (!occluded) {
    return result;
  }

  const { result: recentHeadSwingConfirmed } = isHipRhythmicSwing(
    vHistArr, fps,
    //0.75,
    occluded ? occlusionWindowSec : windowSec,
    1,
    false
  );
  return recentHeadSwingConfirmed;
}


// =============================================================================
// GUARD DE LEVEZA — suave sem peso (separado de Minimalista)
// =============================================================================

/**
 * Detecta se um segmento está executando movimento LEVE — suave, sem peso —
 * em oposição a movimento minimalista (baixa amplitude sem qualidade de peso).
 *
 * Critérios base (inalterados):
 *   1. Speed em faixa [0.06, 0.22]
 *   2. |jerkNorm| < 0.04 × fpsFactor
 *   3. |accel| ≤ 0.18
 *   4. dirConsec ≥ 2 (direção consistente — exclui ruído Kalman)
 *
 * Guards por segmento (expandidos):
 *
 *   torso — independência de hips por ratio + colinearidade vetorial.
 *     Ratio-only (versão anterior) aprovava translação global lenta quando
 *     torso acelerava 40% mais que hips na mesma direção.
 *     Agora exige também cosAngle < 0.88 — mesma lógica de isTorsoIndependent.
 *
 *   hips — faixa conservadora mantida + guard de amplitude mínima relativa.
 *     Micro-balanço de quadril que acompanha locomoção lenta tem speed baixo
 *     mas é completamente passivo — colinear ao torso. Guard de cosAngle < 0.88
 *     exclui este caso.
 *
 *   arms/arms_left/arms_right — isolamento de torso + dirConsec mínimo próprio.
 *     Braço balançando passivamente durante locomoção lenta tem dirConsec alto
 *     (sinal consistente na direção de caminhada) mas é colinear ao torso.
 *     Guard de cosAngle < 0.90 exclui o balanço passivo enquanto permite
 *     gestos expressivos leves com componente colinear inicial (port de bras
 *     que acompanha levemente o deslocamento do corpo).
 *
 *   legs/legs_left/legs_right — isolamento de hips + dirConsec mínimo elevado.
 *     Step suave de perna tem dirConsec alto e speed baixo mas é colinear ao hips.
 *     Guard de cosAngle < 0.86 exclui steps passivos. dirConsec mínimo elevado
 *     para legs (3 frames) filtra micro-passos esporádicos que satisfazem
 *     cineticamente Leves mas são locomoção, não gesto expressivo.
 *
 *   head — isolamento de torso com cosAngle mais permissivo (0.92) por causa
 *     da amplitude naturalmente menor de micro-gestos cervicais.
 *
 * @param {number} speed
 * @param {number} accel
 * @param {number} jerkNorm          — pré-damping para core
 * @param {number} fpsFactor
 * @param {number} dirConsec         — frames consecutivos com sinal consistente
 * @param {number} currentFrameHipSpeed
 * @param {string} seg
 * @param {{vx:number,vy:number}} segVec    — vetor velocidade do segmento atual
 * @param {{vx:number,vy:number}} torsoVec  — vetor velocidade do torso
 * @param {{vx:number,vy:number}} hipVec    — vetor velocidade do hips
 * @param {number} torsoSpeed               — speed escalar do torso
 * @returns {boolean}
 */
export function isLightweightMotion(
  speed,
  accel,
  jerkNorm,
  fpsFactor,
  dirConsec,
  currentFrameHipSpeed,
  seg,
  segVec    = { vx: 0, vy: 0 },  // ← novo parâmetro; default seguro para retrocompatibilidade
  torsoVec  = { vx: 0, vy: 0 },  // ← novo parâmetro
  hipVec    = { vx: 0, vy: 0 },  // ← novo parâmetro
  torsoSpeed = 0                  // ← novo parâmetro
) {
  const LIGHT_SPEED_MIN      = 0.06;
  const LIGHT_SPEED_MAX      = 0.22;
  const LIGHT_JERK_MAX       = 0.04;
  const LIGHT_ACCEL_MAX      = 0.18;
  const LIGHT_DIR_CONSEC_MIN = 1;

  // ── CRITÉRIOS BASE ─────────────────────────────────────────────────────────
  if (speed < LIGHT_SPEED_MIN || speed > LIGHT_SPEED_MAX) return false;
  if (Math.abs(jerkNorm) >= LIGHT_JERK_MAX * fpsFactor)   return false;
  if (Math.abs(accel) > LIGHT_ACCEL_MAX)                  return false;

  if (Math.abs(accel) < 0.005 && dirConsec < LIGHT_DIR_CONSEC_MIN) return false;
  if (dirConsec < LIGHT_DIR_CONSEC_MIN)                             return false;

  // ── GUARD TORSO ─────────────────────────────────────────────────────────────
  // Versão anterior: apenas ratio speed/hipSpeed >= 1.4.
  // Agora: ratio + colinearidade vetorial.
  // Fundamento: torso 40% mais rápido que hips na mesma direção = translação acelerada,
  // não micro-gesto leve expressivo. O cosAngle distingue os dois casos.
  if (seg === 'torso') {
    const isIndependent = currentFrameHipSpeed < 0.01
      || (speed / (currentFrameHipSpeed + 1e-9)) >= 1.4;
    if (!isIndependent) return false;

    // Guard de colinearidade vetorial: torso não pode se mover na mesma direção do hips.
    // cosMax = 0.88: mesmo threshold de isTorsoIndependent/isHipIsolated.
    if (currentFrameHipSpeed >= 0.008) {
      const cos = cosAngleBetween(segVec, hipVec);
      if (cos >= 0.88) return false;
    }
  }

  // ── GUARD HIPS ──────────────────────────────────────────────────────────────
  // Faixa conservadora mantida (speed ≤ 0.12, accel ≤ 0.06).
  // Adicionado guard de colinearidade: hips acompanhando torso passivamente
  // (balanço de quadril em caminhada lenta) tem cosAngle alto em relação ao torso.
  if (seg === 'hips') {
    if (speed > 0.12 || Math.abs(accel) > 0.06) return false;

    // Guard de colinearidade com torso: exclui balanço passivo.
    // cosMax = 0.88: mesmo threshold das outras funções de isolamento.
    if (torsoSpeed >= 0.008) {
      const cos = cosAngleBetween(segVec, torsoVec);
      if (cos >= 0.88) return false;
    }
  }

  // ── GUARD ARMS ──────────────────────────────────────────────────────────────
  // Braço em Leves: deve ter alguma independência direcional do torso.
  // Balanço de braço em locomoção lenta: colinear ao torso, dirConsec alto.
  // Gesto leve expressivo (port de bras, flick suave): diverge do torso.
  //
  // cosMax = 0.90 (mais permissivo que 0.88 de Fluidos): Leves admite gestos de
  // braço com leve co-direção — um degage de braço que acompanha levemente o torso
  // é ainda expressivo, diferente de um soco ou balanceo de caminhada.
  const isArmSegLight = seg === 'arms' || seg === 'arms_left' || seg === 'arms_right';
  if (isArmSegLight) {
    if (torsoSpeed >= 0.008) {
      const cos = cosAngleBetween(segVec, torsoVec);
      if (cos >= 0.90) return false;
    }
  }

  // ── GUARD LEGS ──────────────────────────────────────────────────────────────
  // Perna em Leves: deve divergir do hips (não é step passivo).
  // dirConsec mínimo elevado para legs: step suave tem dirConsec alto
  // por manter a mesma direção por vários frames (caminhada suave).
  // Exigir dirConsec ≥ 3 não elimina gestos leves de perna (que também
  // são sustentados) mas exclui steps esporádicos de 2 frames.
  //
  // cosMax = 0.86: mesmo threshold de isFluidLeg — consistência entre categorias.
  const isLegSegLight = seg === 'legs' || seg === 'legs_left' || seg === 'legs_right';
  if (isLegSegLight) {
    // Guard de dirConsec mais alto para legs — normalizado por tempo (~100ms).
    // O literal 3 = 100ms só a 30fps; a 24fps exigia 125ms, mais estrito que o
    // pré-gate dirConsecMin.legs (=2) do calculator. Math.max(1, round(3*fpsFactor))
    // ≡ secToFrames(0.100): alinha exatamente ao pré-gate em qualquer taxa e mantém
    // a auto-suficiência da função (mesmo idioma de classifyHeavySubtype/isRapidFlow).
    if (dirConsec < Math.max(1, Math.round(3 * fpsFactor))) return false;

    // Guard de colinearidade com hips
    if (currentFrameHipSpeed >= 0.008) {
      const cos = cosAngleBetween(segVec, hipVec);
      if (cos >= 0.86) return false;
    }
  }

  // ── GUARD HEAD ──────────────────────────────────────────────────────────────
  // Cabeça em Leves: deve ter independência do torso.
  // cosMax = 0.92: mais permissivo — micro-gestos cervicais podem ter componente
  // colinear ao torso (head leading) e ainda serem expressivos.
  if (seg === 'head') {
    if (torsoSpeed >= 0.008) {
      const cos = cosAngleBetween(segVec, torsoVec);
      if (cos >= 0.92) return false;
    }
  }

  return true;
}

// =============================================================================
// GUARD DE FLUXO CONTÍNUO — Rápido (velocidade alta sustentada)
// =============================================================================

/**
 * Detecta se um segmento está executando movimento RÁPIDO contínuo —
 * alta velocidade sustentada com desaceleração não-abrupta —
 * em oposição a um pico isolado que pertence a Rápido/Explosivo.
 *
 * Diferença semântica central:
 *   - Rápido/Explosivo: jerk alto, curta duração, alta desaceleração
 *   - Rápido: velocidade sustentada, jerk moderado, fluxo sem interrupção abrupta
 *
 * Critérios cumulativos:
 *   1. speed em faixa [speedMin, speedMax] — velocidade genuinamente alta mas não explosiva
 *   2. velocidade sustentada: ao menos RAPID_SUSTAIN_MIN frames na janela recente
 *      com speed >= speedMin * RAPID_SUSTAIN_RATIO (acima do piso de fluxo)
 *   3. sem queda brusca: speed atual >= mediana da janela * RAPID_DECAY_FLOOR
 *      (o fluxo ainda está ativo, não é o frame de decaimento pós-pico)
 *   4. |accel| <= accelMax — desaceleração não-abrupta (critério "menor desaceleração abrupta")
 *
 * @param {number} speed               - Speed escalar do segmento no frame atual
 * @param {number} accel               - Aceleração escalar do segmento
 * @param {number} jerkNorm            - Jerk normalizado (valor pré-damping)
 * @param {number} fpsFactor           - fps / 30
 * @param {Array<{speed:number}>} vHistArr - velocityHistory ou detectBuffer do segmento
 * @param {object} [opts]
 * @param {number} [opts.speedMin=0.18]      - Piso de velocidade para fluxo rápido
 * @param {number} [opts.speedMax=0.70]      - Teto de velocidade (acima = Explosivo)
 * @param {number} [opts.accelMax=0.42]      - Desaceleração máxima permitida
 * @param {number} [opts.jerkFloor=0.05]     - Jerk mínimo: fluxo real tem alguma variação
 * @param {number} [opts.sustainWindow=5]    - Frames de janela para checar sustentação
 * @param {number} [opts.sustainMin=3]       - Frames mínimos acima do piso na janela
 * @param {number} [opts.sustainRatio=0.65]  - Piso de sustentação = speedMin * ratio
 * @param {number} [opts.decayFloor=0.55]    - Speed atual deve ser >= mediana * decayFloor
 * @returns {boolean}
 */
export function isRapidFlow(
  speed,
  accel,
  jerkNorm,
  fpsFactor,
  vHistArr,
  {
    speedMin     = 0.18,
    speedMax     = 0.70,
    accelMax     = 0.42,
    jerkFloor    = 0.05,
    // sustainWindow: se não fornecido, derivar de fpsFactor para preservar
    // a semântica temporal de 167ms (5 frames a 30fps). Todos os call sites
    // atuais em explosionCalculator.js sobrescrevem via gestureWindows.rapid;
    // o default derivado protege consumidores futuros da dependência oculta
    // de fps que o valor hardcoded introduziria.
    sustainWindow = Math.max(1, Math.round(5 * fpsFactor)),
    sustainMin   = 3,
    sustainRatio = 0.65,
    decayFloor   = 0.55
  } = {}
) {
  // ── CRITÉRIO 1: faixa de velocidade ─────────────────────────────────────────
  // speedMin = 0.18 garante que fluxo rápido não começa abaixo do limiar de Fluidos
  // speedMax = 0.70 deixa picos de explosão (>0.70) exclusivamente em Rápido/Explosivo
  if (speed < speedMin || speed > speedMax) return false;

  // ── CRITÉRIO 2: jerk mínimo ──────────────────────────────────────────────────
  // Fluxo contínuo real tem alguma variação de jerk — não é zero (estático).
  // Evita aprovar translações de câmera ou deslocamentos cênicos sem dinâmica interna.
  // Teto de jerk é controlado pela condition de Rápido em explosionCalculator.js
  // (Math.abs(jerkNorm) <= 1.0 * fpsFactor).
  if (Math.abs(jerkNorm) < jerkFloor * fpsFactor) return false;

  // ── CRITÉRIO 3: desaceleração não-abrupta ────────────────────────────────────
  // accelMax = 0.42 é deliberadamente mais permissivo que Fluidos (0.20):
  // Rápido admite aceleração/desaceleração mais pronunciada — o diferenciador
  // de Explosivo é o JERK (derivada da aceleração), não a aceleração em si.
  if (Math.abs(accel) > accelMax) return false;

  // ── CRITÉRIO 4: velocidade sustentada na janela recente ─────────────────────
  // Examina os últimos N frames para confirmar que a velocidade alta não é pontual.
  // Frames insuficientes no histórico → critério relaxado (aceita janela parcial).
  if (!vHistArr || vHistArr.length < 2) return true; // histórico vazio: approva pelos critérios cinemáticos

  const slice      = vHistArr.slice(-sustainWindow);
  const speedFloor = speedMin * sustainRatio;         // piso de sustentação
  const aboveFloor = slice.filter(f => (f.speed ?? 0) >= speedFloor).length;

  // Exige ao menos sustainMin frames acima do piso, mas tolera janelas curtas:
  // se a janela disponível é menor que sustainWindow, reduz o mínimo proporcionalmente.
  const adjustedMin = Math.max(1, Math.round(sustainMin * (slice.length / sustainWindow)));
  if (aboveFloor < adjustedMin) return false;

  // ── CRITÉRIO 5: sem queda brusca (frame atual ainda em fluxo) ───────────────
  // Se speed caiu muito em relação à mediana da janela, este é o frame de decaimento
  // após o pico — pertence ao rabo de Explosivo, não ao fluxo de Rápido.
  const sorted  = [...slice].map(f => f.speed ?? 0).sort((a, b) => a - b);
  const median  = sorted[Math.floor(sorted.length / 2)];
  if (median > speedMin && speed < median * decayFloor) return false;

  return true;
}

// =============================================================================
// [P4] GUARD DE ISOLAMENTO EXPRESSIVO — Rápido/Explosivo core
// =============================================================================

/**
 * Detecta se o torso ou hips está executando um isolamento expressivo
 * (chest pop, drop, quebrada, pancada de quadril) em vez de simples translação.
 *
 * Critérios de isolamento:
 *   1. Direção divergente do quadril (cosAngle < 0.7) — torso ≠ hips
 *   2. OU hips quase parado enquanto torso explode (hipSpeed < 0.015)
 *   3. OU jerkNorm alto com amplitude de speed moderada (marca de percussão de core)
 *
 * @param {string} seg
 * @param {number} speed
 * @param {number} jerkNorm
 * @param {number} hipSpeed
 * @param {{vx:number,vy:number}} segVec  - Vetor do segmento atual
 * @param {{vx:number,vy:number}} hipVec  - Vetor do hips
 * @param {number} fpsFactor
 * @returns {boolean}
 */
export function isExpressiveCoreIsolation(
  seg,
  speed,
  jerkNorm,
  hipSpeed,
  segVec,
  hipVec,
  fpsFactor
) {
  if (seg !== 'torso' && seg !== 'hips') return false;

  // Critério 1: hips quase parado → torso/hips claramente isolado
  if (hipSpeed < 0.015 && speed > 0.06) return true;

  // Critério 2: direção divergente (isolamento real)
  const cos = cosAngleBetween(segVec, hipVec);
  if (cos < 0.70 && speed > 0.06) return true;

  // Critério 3: jerk percussivo em amplitude moderada (chest pop, quadril solto)
  // — amplitude moderada (0.06–0.35) exclui macromovimentos e micro-ruídos
  const isPercussive = Math.abs(jerkNorm) > 1.2 * fpsFactor
                    && speed > 0.06
                    && speed <= 0.35
                    && hipSpeed < speed * 1.4; // core não totalmente arrastado

  return isPercussive;
}

/**
 * Peso efetivo de torso/hips em Explosivo considerando isolamento expressivo.
 * Retorna o peso calibrado para uso na acumulação de totalEffort.
 *
 * Quando há isolamento confirmado → usa peso expressivo (mais alto).
 * Quando não há isolamento → usa peso base conservador (translação global não conta).
 *
 * @param {string} seg
 * @param {boolean} isIsolation        - Resultado de isExpressiveCoreIsolation
 * @param {object} segmentWeightsExpl  - segmentWeights['Rápido/Explosivo']
 * @returns {number}
 */
export function explosiveCoreWeight(seg, isIsolation, segmentWeightsExpl) {
  const baseWeight = segmentWeightsExpl?.[seg] ?? 1.0;
  if (!isIsolation) {
    // Sem isolamento confirmado: reduz 40% — pode ser macromovimento global
    return baseWeight * 0.60;
  }
  return baseWeight; // isolamento confirmado: usa peso cheio
}

// =============================================================================
// REGIME CINEMÁTICO DE SEGMENTOS CORE (torso/hips/head)
// =============================================================================
/**
 * Classifica o regime cinemático de um segmento core em um frame:
 *   - 'isolated'  → movimento próprio (isometria/isolamento expressivo)
 *   - 'ambiguous' → zona intermediária (não é claramente arrasto nem isolamento)
 *   - 'coherent'  → movimento arrastado por deslocamento global (colinear+magnitude)
 *
 * Para torso: refVec/refSpeed = hips.
 * Para hips:  refVec/refSpeed = torso.
 * Para head:  refVec/refSpeed = torso (limiares mais permissivos — amplitude cervical menor).
 *
 * Se a referência está quase parada (refSpeed < piso), o segmento é isolado por definição.
 *
 * Retrocompatível: se segVec ou refVec forem null, retorna 'ambiguous' (peso neutro).
 *
 * @param {'torso'|'hips'|'head'} seg
 * @param {{vx:number,vy:number}|null} segVec
 * @param {{vx:number,vy:number}|null} refVec
 * @param {number} segSpeed
 * @param {number} refSpeed
 * @returns {'isolated'|'ambiguous'|'coherent'}
 */
export function coreDisplacementRegime(seg, segVec, refVec, segSpeed, refSpeed) {
  if (!segVec || !refVec) return 'ambiguous';

  const refFloor = (seg === 'head') ? 0.008 : 0.01;
  if (refSpeed < refFloor) return 'isolated';

  // ── GUARD DE CONFIANÇA 2D — anisotropia Kalman ─────────────────────────────
  // cosAngleBetween opera em (vx, vy). Quando o movimento é predominantemente
  // em Z (avanço/recuo frontal, cambré, nod cervical em caminhada frontal),
  // o vx/vy que resta no output do Kalman é essencialmente ruído — porque
  // Kalman6D trata Z com zNoiseFactor=6 (kalman6D.js linha 8), o que preserva
  // o sinal Z mas deixa XY dominado por ruído residual do filtro.
  //
  // Um cosAngle 2D calculado sobre vetores XY minúsculos amplifica esse ruído
  // e pode produzir 'isolated' ou 'coherent' aleatórios (ver testes de gap D
  // e E2 — falso isolamento em caminhada frontal por cos antipolar espúrio).
  //
  // Fallback seguro: retornar 'ambiguous' (modulador × 0.80-0.85) quando a
  // informação angular não é confiável — evita conceder bônus × 1.10
  // (Pesado isolated) ou penalidade × 0.60 (Explosivo coherent) baseados
  // em ruído do filtro.
  //
  // Piso XY = 0.005: separação empírica entre XY-real (mag ≥ 0.008 típico
  // em movimentos com componente XY genuína) e XY-ruído (mag ≤ 0.002 típico
  // em movimentos Z-puros).
  const XY_CONFIDENCE_FLOOR = 0.005;
  const magSeg2D = Math.hypot(segVec.vx, segVec.vy);
  const magRef2D = Math.hypot(refVec.vx, refVec.vy);
  if (magSeg2D < XY_CONFIDENCE_FLOOR || magRef2D < XY_CONFIDENCE_FLOOR) {
    return 'ambiguous';
  }

  // ───────────────────────────────────────────────────────────────────────────

  const cos = cosAngleBetween(segVec, refVec);
  const ratio = segSpeed / (refSpeed + 1e-9);

  if (seg === 'head') {
    if (cos < 0.75) return 'isolated';
    if (cos >= 0.92) return 'coherent';
    return 'ambiguous';
  }

  if (cos < 0.60) return 'isolated';
  if (ratio >= 1.80) return 'isolated';
  if (cos >= 0.85 && ratio < 1.30) return 'coherent';
  return 'ambiguous';
}

// =============================================================================
// REGIME DE ACOPLAMENTO DE MEMBRO À ONDA DO CORE (arms/legs vs torso/hips)
// =============================================================================
/**
 * Classifica o regime de acoplamento de um membro à onda do core em um frame.
 * Contrapartida simétrica de coreDisplacementRegime, um elo acima na cadeia:
 *   - coreDisplacementRegime: torso/hips vs deslocamento global (footVel)
 *   - limbCouplingRegime:     arms/legs vs onda expressiva do core
 *
 * Retornos:
 *   - 'autonomous' → membro oscila com fase/direção próprias (gesto independente)
 *   - 'ambiguous'  → zona intermediária
 *   - 'driven'     → membro é conduzido pela onda do core (dupla contagem em risco)
 *
 * Só faz sentido chamar esta função quando o core está em regime sinuoso/circular
 * ou propagante — o parâmetro `coreIsWaveActive` sinaliza isso. Se false, a função
 * devolve 'autonomous' (peso pleno) — semântica: sem onda, não há acoplamento.
 *
 * @param {'arms_left'|'arms_right'|'legs_left'|'legs_right'|'arms'|'legs'} seg
 * @param {{vx:number,vy:number}|null} limbVec
 * @param {{vx:number,vy:number}|null} coreVec           - torso (arms) ou hips (legs)
 * @param {number} limbSpeed
 * @param {number} coreSpeed
 * @param {boolean} coreIsWaveActive                    - true se torso/hips em onda
 * @returns {'autonomous'|'ambiguous'|'driven'}
 */
export function limbCouplingRegime(
  seg, limbVec, coreVec, limbSpeed, coreSpeed, coreIsWaveActive
) {
  if (!coreIsWaveActive) return 'autonomous';   // sem onda no core → sem acoplamento
  if (!limbVec || !coreVec) return 'ambiguous';

  const CORE_FLOOR = 0.010;
  if (coreSpeed < CORE_FLOOR) return 'autonomous'; // core parado → membro é fonte

  // Guard de confiança 2D — mesma semântica do XY_CONFIDENCE_FLOOR em
  // coreDisplacementRegime: evita decisão baseada em ruído residual do Kalman
  // quando o movimento é predominantemente Z (ondulação sagital).
  const XY_CONFIDENCE_FLOOR = 0.005;
  const magLimb2D = Math.hypot(limbVec.vx, limbVec.vy);
  const magCore2D = Math.hypot(coreVec.vx, coreVec.vy);
  if (magLimb2D < XY_CONFIDENCE_FLOOR || magCore2D < XY_CONFIDENCE_FLOOR) {
    return 'ambiguous';
  }

  const cos   = cosAngleBetween(limbVec, coreVec);
  const ratio = limbSpeed / (coreSpeed + 1e-9);

  // Membros costumam ter velocidade escalar MAIOR que o core mesmo quando
  // conduzidos (braço na ponta da onda tem vy maior por raio de rotação).
  // Portanto a decisão é dominada pela colinearidade angular, não pelo ratio.
  // Ratio muito alto (>= 2.0) resgata autonomia: o membro está claramente
  // executando amplitude que a onda passiva não explicaria.

  if (ratio >= 2.0) return 'autonomous';
  if (cos < 0.55)   return 'autonomous';   // divergência angular clara
  if (cos >= 0.88 && ratio < 1.60) return 'driven';
  return 'ambiguous';
}

// =============================================================================
// [P5] SEPARAÇÃO SEMÂNTICA — Alta Resistência vs Pesado/Denso
// =============================================================================

/**
 * Classifica se um frame de torso ou hips corresponde a Alta Resistência
 * (contração isométrica sustentada contra carga percebida) em vez de
 * Pesado/Denso (desaceleração dinâmica com massa).
 *
 * Diferença chave:
 *   - Pesado/Denso: movimento existe, desacelera lentamente (resistência ao movimento)
 *   - Alta Resistência: pouco ou nenhum deslocamento, mas aceleração/jerk relevante
 *     indica tensão muscular ativa (plié profundo, contração de core, port de bras lento)
 *
 * Para torso e hips, Alta Resistência é mais semântica em:
 *   - Plié sustentado (hips desce com speed muito baixo mas accel negativo contínuo)
 *   - Contração de core sem deslocamento (torso com jerk baixo e speed muito baixo)
 *   - Resistência de braço contra gravidade (mas esse check fica em arms)
 *
 * @param {number} speed
 * @param {number} accel
 * @param {number} jerkNorm
 * @param {number} fpsFactor
 * @returns {'altaResistencia' | 'pesadoDenso' | null}
 */
export function classifyHeavySubtype(speed, accel, jerkNorm, fpsFactor, vHistArr = null,
                                     sHeavyDyn = 0.18 /* = EFFORT_BANDS.S_HEAVY_DYN */) {
  // A banda de Pesado (jerk sustentado + carga) já foi verificada pela partição.
  // Aqui resta apenas repartir Pesado pelo eixo de AMPLITUDE — partição total,
  // sem buracos: todo frame Pesado recebe exatamente um subtipo.
  //   baixa amplitude  → resistência sem deslocamento  → altaResistencia
  //   amplitude plena  → massa em deslocamento         → pesadoDenso
  // As faixas antigas de accel/jerk eram uma SEGUNDA definição de Pesado,
  // divergente da de isHeavyMotion — deixavam 55% dos frames sem subtipo.
  const isIsometric = speed <  sHeavyDyn;
  const isDynamic   = speed >= sHeavyDyn;

  // ── VERIFICAÇÃO TEMPORAL: exige sustentação mínima quando vHistArr disponível ─
  // Pesado é categoria de duração — um frame solto com perfil isométrico/dinâmico
  // pode ser apenas transição. Exige que o piso de speed do subtipo tenha sido
  // alcançado em ≥ 60% dos frames da janela recente (até 5 frames).
  // Sem vHistArr: mantém comportamento antigo (caller decide).
  const sustained = (floor) => {
    if (!vHistArr || vHistArr.length < 2) return true;
    // Janela derivada de fpsFactor (~167ms) em vez do literal slice(-5): a 60fps
    // media 83ms (metade da intenção), a 24fps ~208ms. 5*fpsFactor ≡ secToFrames(1/6),
    // idêntico ao precedente de isRapidFlow.sustainWindow — e a 30fps resolve 5 (regressão zero).
    const win      = Math.max(1, Math.round(5 * fpsFactor));
    const slice    = vHistArr.slice(-win);
    const minFrames = Math.max(1, Math.ceil(0.6 * slice.length));
    const above    = slice.filter(f => (f.speed ?? 0) >= floor).length;
    return above >= minFrames;
  };

  if (isIsometric && sustained(0.04 * 0.70)) return 'altaResistencia';
  if (isDynamic   && sustained(0.11 * 0.70)) return 'pesadoDenso';

  return null;
}

// =============================================================================
// GUARD PRINCIPAL DE PESADO — isHeavyMotion
// =============================================================================

/**
 * Guard unificado para a categoria 'Pesado/Denso-Alta Resistência'.
 *
 * Concentra todos os critérios de pesado em uma função testável e reutilizável,
 * análoga a isRapidFlow (Rápido) e isLightweightMotion (Leves).
 *
 * Três caminhos de aprovação, todos mutuamente exclusivos entre si:
 *
 *   1. isIsometricHeavy — resistência sustentada a baixa velocidade
 *      (plié, port de bras com carga, contração isométrica de core)
 *
 *   2. isDynamicHeavy — desaceleração dinâmica com massa aparente
 *      (movimento que desacelera gradualmente, como carregar peso)
 *
 *   3. isHeavyPullSeg — puxada resistida em braços e pernas laterais
 *      (pull com desaceleração contínua, distinto do isPull de Explosivo)
 *
 * Guards partilhados:
 *   - Teto de jerk (< 1.0 * fpsFactor): se jerk for alto, pertence a Explosivo
 *   - Verificação temporal via vHistArr (quando disponível): sustentação obrigatória
 *   - Guard direcional de hips: não aprova arrastar passivo de caminhada
 *
 * @param {number} speed
 * @param {number} accel
 * @param {number} jerkNorm            — pré-damping (valor físico real)
 * @param {number} fpsFactor
 * @param {Array<{speed:number}>} vHistArr — detectBuffer do segmento
 * @param {string} seg                 — nome do segmento
 * @param {number} currentFrameHipSpeed — speed bruto de hips no frame atual
 * @param {number} lastTorsoSpeed       — speed do torso no último frame registrado
 * @returns {boolean}
 */
/*export function isHeavyMotion(
  speed,
  accel,
  jerkNorm,
  fpsFactor,
  vHistArr,
  seg,
  currentFrameHipSpeed,
  lastTorsoSpeed
) {*/
  export function isHeavyMotion(
  speed,
  accel,
  jerkNorm,
  fpsFactor,
  vHistArr,
  seg,
  currentFrameHipSpeed,
  lastTorsoSpeed,
  pullWindow = Math.max(1, Math.round(5 * fpsFactor)),  // ~167ms (era literal 5 @30fps; espelha isRapidFlow)
  hipsVec = null,    // ← NOVO: vetor de velocidade do quadril no frame atual
  torsoVec = null,    // ← NOVO: vetor de velocidade do torso no frame atual
  headVec = null,     // ← NOVO: vetor de velocidade da cabeça no frame atual
  bandChecked = false   // ← NOVO, último parâmetro
) {
  // Quando a banda já foi decidida por classifyEffortCell (EFFORT_BANDS),
  // os três ORs abaixo são redundantes E divergentes — pular.
  if (!bandChecked) {
    if (Math.abs(jerkNorm) >= 1.0 * fpsFactor) return false;
  }

  //if (Math.abs(jerkNorm) >= 1.0 * fpsFactor) return false;

  if (seg === 'torso') {
    const torsoIndependent = currentFrameHipSpeed < 0.01
      || (speed / (currentFrameHipSpeed + 1e-9)) >= 1.5;
    if (!torsoIndependent) return false;

    // ── NOVO DISCRIMINADOR ORTOPÉDICO PARA TORSO ─────────────────────────
    // Simétrico ao discriminador já existente do bloco hips (l. 1174-1197):
    // se torso e hips se movem colineares (cos ≥ 0.6) com magnitudes próximas
    // (ratio speed/hip < 1.8), é corpo viajando pelo espaço com carga
    // percebida — NÃO é contração isométrica de tronco.
    // O frame só é admitido em Pesado se cair no subtipo isométrico
    // (isIsometricHeavy, avaliado logo abaixo) — mesma lógica já aplicada a hips.
    if (torsoVec && hipsVec && currentFrameHipSpeed >= 0.06) {
      const cosTH      = cosAngleBetween(torsoVec, hipsVec);
      const speedRatio = speed / (currentFrameHipSpeed + 1e-9);
      const coherentDisplacement = cosTH >= 0.6 && speedRatio < 1.8;
      if (coherentDisplacement) {
        const isIsoCandidate =
          speed > 0.04 && speed <= 0.22
          && Math.abs(accel) > 0.04 && Math.abs(accel) <= 0.22;
        if (!isIsoCandidate) return false;

        /*const baseHeavy = bandChecked
          ? true                                            // banda já verificada a montante
          : (isDynamicHeavy || isIsometricHeavy || isHeavyPullSeg);
        if (!baseHeavy) return false;*/
      }
    }
  }

  if (seg === 'hips') {
    const hipsExpressive = lastTorsoSpeed < 0.01
      || (speed / (lastTorsoSpeed + 1e-9)) >= 0.70;
    if (!hipsExpressive) return false;
    if (speed < 0.06) return false;

    // ── DISCRIMINADOR ORTOPÉDICO: deslocamento vs isolamento isométrico ────────
    // Quando torso e hips se movem juntos (corpo viajando pelo espaço), os vetores
    // são aproximadamente colineares (cos ≥ 0.6 ≈ ângulo ≤ 53°) E a magnitude do
    // hips fica próxima da do torso (ratio < 1.8 — sem pulso isolado).
    // Quando hip pulsa isoladamente (drop, thrust, isolation), o torso quase não
    // se move e/ou os vetores divergem: nesse caso o frame é admitido como Pesado
    // apenas se o subtipo for isométrico (`isIsometricHeavy` mais adiante) —
    // o que descarta o uso indevido do rótulo dinâmico para acentuações no lugar.
    if (hipsVec && torsoVec && lastTorsoSpeed >= 0.06) {
      const cosHT      = cosAngleBetween(hipsVec, torsoVec);
      const speedRatio = speed / (lastTorsoSpeed + 1e-9);
      const coherentDisplacement = cosHT >= 0.6 && speedRatio < 1.8;
      const accentedIsolation    = !coherentDisplacement;
      // Marca o frame como "isolation candidate" — usado abaixo para forçar subtipo.
      // Não retorna false aqui: a decisão final depende de qual subtipo se aplica.
      if (accentedIsolation) {
        // Aceito apenas se o subtipo for isométrico — pulso de hip puro com baixa
        // velocidade e accel contido é a leitura ortopédica correta.
        const isIsoCandidate =
          speed > 0.04 && speed <= 0.22
          && Math.abs(accel) > 0.04 && Math.abs(accel) <= 0.22;
        if (!isIsoCandidate) return false;
      }
    }
  }

  // ── DISCRIMINADOR ANTI-DESLOCAMENTO GLOBAL PARA HEAD ─────────────────────────
  // Head "pesada" genuína (queda controlada de cabeça, resistência cervical
  // isométrica, spot com cabeça em contra-tensão ao tronco) tem baixíssima
  // colinearidade com o torso. Head arrastada por caminhada lenta/pesada ou
  // câmera em pan dinâmico apresenta colinearidade alta — sai de Pesado.
  //
  // cosMax = 0.90 — alinhado ao isHeadKineticallyExpressive usado em Explosivo/HIT
  // no calculator: hierarquia consistente com mais rigor que Fluidos (0.92) porque
  // Pesado admite maior variedade cinemática e o falso positivo é mais custoso.
  //
  // Degradação segura: quando headVec ou torsoVec são null (callers antigos),
  // ou quando torso está quase parado, o branch é ignorado — head permanece
  // classificável por Pesado apenas via critério cinemático dos subtipos.
  if (seg === 'head' && headVec && torsoVec) {
    const torsoSpdRef = Math.hypot(torsoVec.vx, torsoVec.vy);
    if (torsoSpdRef >= 0.008) {
      const cosHT = cosAngleBetween(headVec, torsoVec);
      if (cosHT >= 0.90) return false;
    }
  }

  // ── SUBTIPO 1: Isométrico / Alta Resistência ─────────────────────────────────
  // Baixa velocidade + desaceleração contínua + jerk contido.
  // Representa tensão muscular contra resistência percebida sem grandes deslocamentos.
  const isIsometricHeavy =
    speed > 0.04 && speed <= 0.22
    && Math.abs(accel) > 0.04 && Math.abs(accel) <= 0.22
    && Math.abs(jerkNorm) >= 0.02 * fpsFactor
    && Math.abs(jerkNorm) < 0.35 * fpsFactor;

  // ── SUBTIPO 2: Dinâmico / Pesado/Denso ────────────────────────────────────────
  // Velocidade moderada + desaceleração mais pronunciada + jerk contido.
  // O corpo desacelera como se carregasse peso — sem o pico de jerk de Explosivo.
  const isDynamicHeavy =
    speed > 0.11 && speed <= 0.55
    && Math.abs(accel) > 0.18 && Math.abs(accel) <= 0.55
    && Math.abs(jerkNorm) >= 0.04 * fpsFactor
    && Math.abs(jerkNorm) < 0.70 * fpsFactor;

  // ── SUBTIPO 3: Puxada resistida (braços e pernas laterais) ───────────────────
  // Desaceleração negativa sustentada em membros — puxar contra carga ou gravidade.
  // Expandido para incluir segmentos laterais (arms_left/right, legs_left/right)
  // que o código anterior excluía (era restrito a 'arms' e 'legs' globais).
  // Guard de exclusão: não é isPull de Explosivo (que exige prevJerk alto + jerkNorm muito negativo).
  const isArmOrLegSeg = seg === 'arms'       || seg === 'arms_left'    || seg === 'arms_right'
                     || seg === 'forearm_left'|| seg === 'forearm_right'          // ← antebraços
                     || seg === 'legs'        || seg === 'legs_left'    || seg === 'legs_right'
                     || seg === 'forelegs_left'  || seg === 'forelegs_right';            // ← tíbias
  const isHeavyPullSeg = isArmOrLegSeg
    && accel < -0.12
    && speed > 0.11 && speed < 0.50
    && Math.abs(jerkNorm) >= 0.04 * fpsFactor
    && Math.abs(jerkNorm) < 0.70 * fpsFactor;

    // ── GATE DE BANDA ─────────────────────────────────────────────────────────
    // Quando a partição (classifyEffortCell / EFFORT_BANDS) já decidiu a faixa,
    // estas três disjunções são redundantes E divergentes — pular.
    // bandChecked = false preserva o comportamento antigo para chamadores legados.
    const baseHeavy = bandChecked
      ? true
      : (isDynamicHeavy || isIsometricHeavy || isHeavyPullSeg);
    if (!baseHeavy) return false;

  /*const baseHeavy = isDynamicHeavy || isIsometricHeavy || isHeavyPullSeg;
  if (!baseHeavy) return false;*/

  // ── VERIFICAÇÃO TEMPORAL: sustentação na janela recente ───────────────────────
  // Delega para classifyHeavySubtype que já implementa a lógica temporal.
  // Se classifyHeavySubtype retorna null, o frame não tem sustentação suficiente
  // — pode ser frame de transição ou decaimento pós-Explosivo.
  // Para isHeavyPullSeg: não passa pela lógica de classifyHeavySubtype
  // (que exige accel negativo para isométrico — puxada dinâmica pode ser positiva).
  // A sustentação de pull é verificada diretamente via contagem de frames acima do piso.
  if (isHeavyPullSeg && !isDynamicHeavy && !isIsometricHeavy) {
    // Pull puro: verifica sustentação de speed (≥ 3 de 5 frames acima do piso)
    if (vHistArr.length >= 2) {
      //const slice      = vHistArr.slice(-5);
      //const minFrames  = Math.max(1, Math.round(3 * (slice.length / 5)));

      // Onde era slice(-5):
      const slice = vHistArr.slice(-pullWindow);
      // 60% da fatia REAL — independente de pullWindow. O literal 3 só rendia 60%
      // quando pullWindow=5; com pullWindow=10 (60fps via gestureWindows.pull) caía
      // para 30%. Alinha com a convenção 0.6*slice.length de classifyHeavySubtype.
      const minFrames = Math.max(1, Math.round(0.6 * slice.length));
      const speedFloor = 0.11 * 0.70;
      const aboveFloor = slice.filter(f => (f.speed ?? 0) >= speedFloor).length;
      
      if (aboveFloor < minFrames) return false;
    }
    return true;
  }

  // Para isométrico e dinâmico: delega verificação temporal a classifyHeavySubtype.
  const subtype = classifyHeavySubtype(speed, accel, jerkNorm, fpsFactor, vHistArr);
  return subtype !== null;
}


// =============================================================================
// PESOS PROPOSTOS — substitui segmentWeights em explosionCalculator.js
// =============================================================================

/**
 * Pesos de segmento revisados para cada categoria de esforço.
 *
 * Mudanças em relação ao original:
 *
 * Rápido/Explosivo:
 *   torso: 0.50 → 0.65  (drops e chest pops em dança)
 *   hips:  0.35 → 0.55  (quebradas, drops de quadril, afrobeats)
 *
 * Pesado/Denso:
 *   torso: 0.80 → 0.65  (guard direcional compensa parte da redução)
 *   hips:  0.70 → 0.55  (idem)
 *
 * Alta Resistência (novo):
 *   torso: — → 0.80  (isométrico de tronco é muito expressivo)
 *   hips:  — → 0.65  (plié, contração de quadril contra gravidade)
 *
 * Pausas:
 *   torso: 0.90 → 0.60  (co-ocorrência simétrica compensa; redução base necessária)
 *   hips:  0.50 → 0.30  (hips bloqueado por guard; peso base irrelevante, reduzido)
 *
 * Fluidos:
 *   torso: 0.80 → 0.70  (guard de ondulação já filtra; pequena redução de segurança)
 *   hips:  0.75 → 0.50  (ZCR guard novo filtra caminhada; precisa de redução de base)
 *
 * Leves:
 *   torso: 0.60 → 0.55
 *   hips:  0.50 → 0.40
 */
export const SEGMENT_WEIGHTS_REVISED = {
  'Explosivo': {
    head: 0.4,
    torso: 0.65,   // ↑ de 0.50 — drops e chest pops
    hips: 0.55,    // ↑ de 0.35 — quebradas, drops de quadril
    arms: 2.5, arms_left: 2.5, arms_right: 2.5,
    legs: 1.9, legs_left: 1.9, legs_right: 1.9
  },
  'Rápido': {
    head: 1.0, 
    torso: 0.20, 
    hips: 0.10,
    arms: 2.5, arms_left: 2.5, arms_right: 2.5, 
    legs: 1.9, legs_left: 1.9, legs_right: 1.9
  },
  'Pesado': {
    /*head: 0.5,
    torso: 0.65,   // ↓ de 0.80 — guard direcional compensa
    hips: 0.55,    // ↓ de 0.70 — idem
    arms: 2.0, arms_left: 2.0, arms_right: 2.0, 
    legs: 2.0, legs_left: 2.0, legs_right: 2.0*/

    // Torso e hips elevados em relação à versão anterior: absorvem a expressividade
    // isométrica que antes era separada em 'Alta Resistência'.
    // torso 0.72: plié de tronco, contração isométrica de core são muito expressivos.
    // hips  0.60: quadril em pressão de chão, contração pélvica — relevante em contemporâneo.
    // Ambos mantidos abaixo de Rápido/Explosivo (0.65/0.55) para preservar hierarquia.
    // arms_left/right e legs_left/right: peso pleno — puxadas e resistência de membros
    // são gestos altamente expressivos nessa qualidade de movimento.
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
  // ── NOVA CATEGORIA ────────────────────────────────────────────────────────
  'Leves': {
    // Leveza expressiva: braços têm peso mais alto — gestos etéreos de braço
    // são a expressão mais forte desta category em dança contemporânea e ballet.
    head:  0.85,  // inclinação suave de cabeça: expressiva mas não dominante
    torso: 0.50,  // ondulação leve de tronco: possível mas menos frequente que Fluidos
    hips:  0.35,  // balanço leve de quadril: peso conservador (risco de Fluidos)
    arms:  2.2, arms_left: 2.2, arms_right: 2.2,  // ↑ de 2.5→2.2 (abaixo de Explosivo)
    legs:  1.6, legs_left: 1.6, legs_right: 1.6   // passo suave sem peso
  },
 
  // ── CATEGORY HERDADA (antiga "Leves") ─────────────────────────────────────
  'Minimalista': {
    // Micro-movimentos intencionais: cabeça recebe peso maior — inclinação
    // discreta, micro-olhar são muito expressivos em contexto minimalista.
    head:  1.2,   // ↑ de 1.0 — micro-movimento de cabeça é o gesto mais expressivo aqui
    torso: 0.55,
    hips:  0.40,
    arms:  1.8, arms_left: 1.8, arms_right: 1.8,  // ↓ de 2.5 — amplitude pequena
    legs:  1.5, legs_left: 1.5, legs_right: 1.5   // ↓ de 1.9 — micro-passo
  }
};


// =============================================================================
// HELPER: extrai vetor de velocidade do estado Kalman atual
// =============================================================================

/**
 * Extrai {vx, vy} do estado Kalman para uso nos guards direcionais.
 * Centraliza o padrão de acesso para evitar repetição no loop.
 *
 * @param {object} kalmanState - Retorno de kalman.apply()
 * @returns {{vx:number, vy:number}}
 */
export function kalmanVec(kalmanState) {
  return { vx: kalmanState.vx, vy: kalmanState.vy };
}

/**
 * Obtém o vetor de velocidade mais recente do histórico de um segmento.
 * Retorno seguro: {vx:0, vy:0} se histórico vazio.
 *
 * @param {Array<{vx:number,vy:number}>} vHistArr
 * @returns {{vx:number, vy:number}}
 */
export function lastVecFromHistory(vHistArr) {
  if (!vHistArr || vHistArr.length === 0) return { vx: 0, vy: 0 };
  const last = vHistArr[vHistArr.length - 1];
  return { vx: last.vx ?? 0, vy: last.vy ?? 0 };
}

// =============================================================================
// CAMADA DE INTENÇÃO MOTORA — exportável
// =============================================================================

/**
 * Computa os 5 sinais ortogonais de intenção motora a partir de estado cinemático.
 * Cada dimensão é independente das demais e dos labels de esforço.
 *
 * @param {number} speed      - Velocidade escalar normalizada (u/s)
 * @param {number} accel      - Aceleração (u/s²)
 * @param {number} jerkNorm   - Jerk normalizado (pré-damping)
 * @param {number} [refTime]  - Timestamp de referência (curr.time). Se omitido,
 *                              usa o timestamp da última entrada do histórico.
 *                              A janela efetiva é sempre 200 ms (fps-invariante).
 * @param {Array}  vHistArr   - Buffer recente de { speed } (últimos ~6 frames)
 * @returns {{ dinamica, energia, fluidez, resistencia, impacto }}  — todos ∈ [0, 1]
 */
export function computeMotorDimensions(speed, accel, jerkNorm, fpsFactor, vHistArr = [], refTime) {
  // Janela em TEMPO (200 ms) em vez de contagem literal — invariante a fps.
  // `slice(-6)` cobria 100 ms a 60 fps e 250 ms a 24 fps, dependendo do fps do
  // vídeo, não do movimento. A rota viva em explosionCalculator.js já usa este
  // padrão (bloco `motorDim` no loop principal); esta versão fica consistente.
  const rt = (refTime !== undefined)
    ? refTime
    : (vHistArr.length ? vHistArr[vHistArr.length - 1]?.time ?? 0 : 0);
  const cutoff = rt - 0.200;
  let startIdx = vHistArr.length;
  for (let i = vHistArr.length - 1; i >= 0; i--) {
    if ((vHistArr[i]?.time ?? -Infinity) < cutoff) break;
    startIdx = i;
  }
  const vArr = vHistArr.slice(startIdx);

  const avgSpeedLocal = vArr.length > 1
    ? vArr.reduce((s, f) => s + f.speed, 0) / vArr.length
    : speed;

  const dinamica   = Math.min(1, Math.abs(jerkNorm) / (3.0 * fpsFactor));
  const energia    = Math.min(1, speed / 1.5);

  const speedVariance = vArr.length > 2
    ? vArr.reduce((s, f) => s + Math.abs(f.speed - avgSpeedLocal), 0) / vArr.length
    : Math.abs(speed - avgSpeedLocal);
  const fluidez    = Math.max(0, 1 - speedVariance / (avgSpeedLocal + 0.05));

  const resistencia = (speed > 0.02 && speed <= 0.55)
    ? Math.min(1, Math.abs(accel) / (speed + 0.05))
    : 0;

  const jerkExcess = Math.max(0, Math.abs(jerkNorm) - 1.0 * fpsFactor);
  const speedGate  = speed > 0.15 ? 1.0 : speed / 0.15;
  const impacto    = Math.min(1, (jerkExcess / (2.0 * fpsFactor)) * speedGate);

  return { dinamica, energia, fluidez, resistencia, impacto };
}