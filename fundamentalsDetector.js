// ============================================================================
// fundamentalsDetector.js — SISTEMA AUTÔNOMO DE DETECÇÃO DE FUNDAMENTOS
// ============================================================================
// Pipeline INDEPENDENTE do sistema de esforços (explosionCalculator.js,
// effortFeedback.js, overlapSeries.js). Consome apenas samples cinemáticos
// frame-a-frame (vx, vy, vz, speed opcional, timestamp) e produz, dentro de um
// range temporal [startSec, endSec] definido pelo usuário, a detecção e a
// CLASSIFICAÇÃO POR DENSIDADE TEMPORAL de seis fundamentos:
//
//   • pulsos      — BOUNCE HIP-HOP: acento vertical coerente do eixo axial
//                    (cabeça+tronco+quadril em fase, transmissão de peso
//                    pela cadeia inteira). Peak-picking de |ay| sobre o
//                    SINAL COMPOSTO vyAxial = mean(head.vy, torso.vy, hips.vy)
//                    alinhado por frameIdx. Piso adaptativo MAD + prominence
//                    relativa. Classificação por sinal de ay no pico —
//                    aterrado (down-bounce) / suspenso (up-bounce). Rodada B1
//                    (redirecionamento semântico ballet→hip-hop).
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
  // Rodada 8 (D.3(a)) — isol_axial renomeado para isol_escapular e semanticamente
  // RELAXADO: deixa de exigir "cabeça+tronco em fase, quadril parado" e passa a
  // exigir apenas "tronco move, quadril parado" (par tronco/quadril, análogo ao
  // par cabeça/tronco de isol_cefalica). Ver detectIsolationAxial.
  isolacoes:  Object.freeze(['isol_escapular', 'isol_pelvica', 'isol_cefalica']),
  ondulacoes: Object.freeze(['wave_temporal', 'wave_propagante']),
  // Rodada B4 — pulsos como BOUNCES DE DANÇAS URBANAS: máquina de estado
  // postural transicional. Dois sinais primários (Y do baricentro do tronco
  // e ângulo médio dos joelhos), classificados adaptativamente por P10/P90
  // rolling do buffer (janela pulseWindowSec). Cada TRANSIÇÃO de estado
  // dispara um evento; retorno ao 'neutro' não conta. Tie-breaker por
  // distância tronco↔joelhos quando os dois sinais divergem.
  //   pulso_aterrado — baricentro do tronco consistentemente próximo do
  //                    chão (torsoMidY ≥ P90) e/ou joelhos consistentemente
  //                    flexionados (kneeAngle ≤ P10). Peso desce.
  //   pulso_suspenso — baricentro do tronco consistentemente elevado
  //                    (torsoMidY ≤ P10) e/ou joelhos consistentemente
  //                    estendidos (kneeAngle ≥ P90). Peso sobe.
  //   Ver PosturalPulseTracker e bloco "PULSOS (transicional postural)"
  //   em processFrame.
  pulsos:     Object.freeze(['pulso_aterrado', 'pulso_suspenso']),
  // Rodada 5 — caminhadas: partição ternária de hipMean sobre [walkMin, walkMax].
  // Fronteiras vivem em DEFAULTS.walkSpeedSlowMax / walkSpeedFastMin.
  caminhadas: Object.freeze(['walk_lenta', 'walk_moderada', 'walk_rapida']),
  // Rodada 5.2/8 — torções axiais transversais, alimentadas pelo SpatialProxyLayer.
  //   torc_escapular      — rot_mag_sh dominante; segmento reportado: 'torso'
  //   torc_pelvica        — rot_mag_hp dominante; segmento reportado: 'hips'
  //   torc_cervical       — D.5(b): rot_mag_ce ≥ piso E ombros+quadris ABAIXO do piso
  //                          (isolamento estrito); segmento reportado: 'head'
  //   torc_bloco          — ombros+quadris giram juntos (|twist_asymmetry| pequeno);
  //                          segmento reportado: 'torso' E 'hips'
  //   torc_bloco_cefalico — D.6(b): cabeça+ombros giram juntos, quadril parado;
  //                          segmento reportado: 'head' E 'torso'
  //   torc_bloco_axial    — D.6(c): cabeça+ombros+quadris giram juntos;
  //                          segmento reportado: 'head' E 'torso' E 'hips'
  //   Rótulo "bloco" reafirma ambiguidade projetiva monocular (bloco vs.
  //   contrarotação pura são indistinguíveis quando o twist correspondente ≈ 0).
  torcoes:    Object.freeze([
    'torc_escapular', 'torc_pelvica', 'torc_cervical',
    'torc_bloco', 'torc_bloco_cefalico', 'torc_bloco_axial'
  ])
});

// Rótulos legíveis dos subtipos e do novo fundamento — usados por tooltips (Rodada 5).
export const SUBTYPE_LABELS = Object.freeze({
  // Rodada 8 (D.3(a)) — isol_axial renomeado para isol_escapular (par tronco/quadril,
  // sem exigência de fase cabeça↔tronco).
  isol_escapular:      'isolação escapular (tronco / quadril parado)',
  isol_pelvica:        'isolação pélvica (quadril / tronco parado)',
  isol_cefalica:       'isolação cefálica (cabeça / tronco parado)',
  wave_temporal:       'ondulação temporal (intra-segmento)',
  wave_propagante:     'ondulação propagante (body wave sagital)',
  linear:              'movimentos lineares',
  // Rodada B1 — rótulos alinhados com vocabulário de bounce hip-hop.
  // Mantém pt-BR (rótulo visível ao dançarino) + parêntese técnico.
  pulso_aterrado:      'pulso aterrado (down-bounce, peso cai no acento)',
  pulso_suspenso:      'pulso suspenso (up-bounce, peso sobe no acento)',
  walk_lenta:          'caminhada lenta',
  walk_moderada:       'caminhada moderada',
  walk_rapida:         'caminhada rápida',
  // Rodada 5.2/8 — torções
  torc_escapular:      'torção escapular (ombros giram, quadris parados)',
  torc_pelvica:        'torção pélvica (quadris giram, ombros parados)',
  torc_cervical:       'torção cervical (cabeça gira, ombros+quadris parados)',
  torc_bloco:          'torção sincronizada (ombros+quadris — bloco ou contrarotação)',
  torc_bloco_cefalico: 'torção sincronizada cefálica (cabeça+ombros, quadris parados)',
  torc_bloco_axial:    'torção sincronizada axial (cabeça+ombros+quadris)'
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
  hand_right:     'arms_right',
  // Rodada 7 — segmento global agregado, pai anatômico 'arms' (coerente com
  // hand_left/right cujos pais são arms_left/right). Consumido pelo fundamento
  // 'linear' no novo escopo de 5 grupos anatômicos globais (hands, arms, torso,
  // hips, legs). Buffer populado por processFrame se o produtor enviar segments.hands.
  hands:          'arms'
});

const SEGMENTS = Object.freeze(Object.keys(PARENT_MAP));

// ── SEGMENTOS DE PULSOS ──────────────────────────────────────────────────────
// Rodada B4: PULSE_SEGMENTS foi removido. O novo detector postural transicional
// opera sobre torsoMidY (sinal escalar único derivado do baricentro do tronco
// via 4 landmarks: shoulders + hips) e kneeAngle (2 sinais escalares). Nenhum
// dos três sinais é per-segment do vocabulário do detector — dispensam a
// partição. Eventos são atribuídos ao segmento 'hips' (âncora anatômica do
// bounce urbano, preservada da Rodada B1 para consumidores downstream).
// Ver bloco "PULSOS (transicional postural)" em processFrame.
//
// LEGADO REMOVIDO (Rodada B4): PULSE_SEGMENTS = ['head', 'torso', 'hips'] —
// era o conjunto de composição do sinal vy axial. Deprecado com findPulseAccents
// e classifyPulseAccentR3 (também removidos). Ver DEFAULTS.pulseWindowSec.

// ── BLOCO DEPRECADO REMOVIDO (referência histórica) ──────────────────────────
// (Bloco de PULSE_SEGMENTS removido — ver comentário acima.)

// ── PARTIÇÃO DE SEGMENTOS POR FUNDAMENTO (Rodada 3) ──────────────────────────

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

// Movimentos lineares (Rodada 7): 5 grupos anatômicos GLOBAIS, sem lateralidade.
// Substitui o escopo lateral (arms_left/right, legs_left/right) pela agregação
// anatômica pedida (mãos, braços, tronco, quadril, pernas). Cabeça permanece
// FORA por decisão de escopo — head continua excluído do fundamento 'linear'.
// Requisito no produtor: segments.hands, segments.arms e segments.legs devem
// ser injetados no snapshot passado a processFrame; caso contrário o buffer
// correspondente fica vazio e o segmento nunca produz detecção linear.
const SEGS_LINEAR = Object.freeze([
  'hands', 'arms', 'torso', 'hips', 'legs'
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

// Rodada 7 — Exclusão de density agora é CONDICIONAL POR FUNDAMENTO.
// Rationale: 'linear' passou a operar sobre os globais hands/arms/legs
// (5 grupos anatômicos). Um veto global desses segmentos, como no esquema
// anterior (SEGS_EXCLUDE_FROM_DENSITY = {arms, legs}), impediria linear de
// ser reportado. Os demais fundamentos (circulares/ondulacoes/balancos/etc.)
// mantêm o veto — nunca operaram nesses globais e não devem regredir.
//
// Semântica: EXCLUDE_BY_FUND[f] é o set de segmentos vetados AO REPORTAR
// (não à detecção). O loop de classifyShape passa a chamar o classificador
// para todos os segmentos; a filtragem ocorre em getReport, e o veto agora
// depende do fundamento retornado (mutex interno de classifyShape resolve
// qual ramo dispara — arms/hands/legs só disparam ramo linear).
const EXCLUDE_BY_FUND = Object.freeze({
  balancos:   new Set(['arms', 'legs', 'hands']),
  circulares: new Set(['arms', 'legs', 'hands']),
  ondulacoes: new Set(['arms', 'legs', 'hands']),
  pulsos:     new Set(['arms', 'legs', 'hands']),
  isolacoes:  new Set(['arms', 'legs', 'hands']),
  caminhadas: new Set(['arms', 'legs', 'hands']),
  torcoes:    new Set(['arms', 'legs', 'hands']),
  linear:     new Set()   // ← linear ADMITE arms/legs/hands (novo escopo global)
});

// Alias retrocompat: mantém o Set legado exportado para consumidores externos
// (harnesses, testes) que possam ter capturado a referência antiga. Representa
// o "veto default" — válido para todos os fundamentos exceto linear.
const SEGS_EXCLUDE_FROM_DENSITY = Object.freeze(new Set(['arms', 'legs', 'hands']));

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de
// velocidade normalizada por bodyScale, cosseno). fps converte para frames em
// runtime via secToFrames.
const DEFAULTS = Object.freeze({
  bufferSec:       2.5,   // horizonte máximo de retenção — cobre janela do pulso

  // ── pulsos — DETECTOR POSTURAL TRANSICIONAL (Rodada B4) ──────────────────
  // Substitui integralmente o esquema kinemático anterior (Rodada B1: acentos
  // de |ay| sobre composto axial vy, classificação por sinal de ay no pico).
  //
  // NOVA SEMÂNTICA — dois sinais posturais alimentam um classificador de
  // TRANSIÇÃO DE ESTADO (decisão #1.b):
  //
  //   Sinal PRIMÁRIO — torsoMidY (Y do baricentro do tronco):
  //     Rolling buffer de pulseWindowSec segundos. Percentis P10/P90 do buffer
  //     definem os limiares adaptativos (decisão #3.c) — a distribuição da
  //     própria dança calibra as fronteiras, dispensando limiar fixo por altura
  //     do dançarino ou por span ombro↔tornozelo. Convenção MediaPipe (Y cresce
  //     para BAIXO):
  //       torsoMidY ≥ P90 − pulseEpsilon  →  estado 'aterrado' (baricentro
  //                                          consistentemente próximo do chão)
  //       torsoMidY ≤ P10 + pulseEpsilon  →  estado 'suspenso' (baricentro
  //                                          consistentemente elevado)
  //       caso contrário                  →  estado 'neutro'
  //
  //   Sinal SECUNDÁRIO — kneeAngle (média dos dois joelhos em graus):
  //     Rolling buffer da mesma janela. Percentis P10/P90 definem transição
  //     entre flexão e extensão adaptativamente (decisão #4.a: "independente-
  //     mente do grau da flexão"):
  //       kneeAngleMean ≤ P10 + pulseEpsilon  →  estado 'flexao'
  //       kneeAngleMean ≥ P90 − pulseEpsilon  →  estado 'extensao'
  //       caso contrário                      →  estado 'neutro'
  //     Mapeamento para subtipo de pulso: flexao ⇒ pulso_aterrado (peso desce
  //     ao flexionar joelhos), extensao ⇒ pulso_suspenso (peso sobe ao estender).
  //
  //   EVENTO — emitido em cada TRANSIÇÃO relevante (decisão #1.b):
  //     neutro→aterrado, neutro→suspenso, aterrado↔suspenso  →  emit
  //     aterrado→neutro, suspenso→neutro                     →  no-op
  //     Ambos os sinais são avaliados; se AMBOS transicionam, dedupe. Se
  //     DIVERGEM (torso diz aterrado, joelho diz suspenso ou vice-versa), o
  //     tie-breaker por torsoToKneeDist (decisão #5) decide:
  //       dist atual < mediana rolling do buffer  →  aterrado vence
  //       dist atual > mediana rolling do buffer  →  suspenso vence
  //
  //   FALLBACK sob oclusão (decisão #7 ≡ #5):
  //     kneeAngle indisponível (perna(s) ocluída(s))  →  torso decide sozinho
  //     torsoMidY indisponível (ombros/quadris)       →  joelho decide sozinho
  //     torsoToKneeDist indisponível                  →  em empate, evento é
  //                                                      descartado (sem tie-
  //                                                      breaker viável)
  //     Ambos primários indisponíveis                 →  frame ignorado
  //
  //   VETO DE SALTO (decisão #6.a): preservado do esquema anterior. Após
  //   detectar um evento de transição, aplica _isJumpAroundPeak em torno do
  //   frameIdx do evento. Se path length dos pés > jumpFootPathMin na janela
  //   ±jumpGuardBandSec, o evento é vetado (é salto, não pulso).
  //
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. pulseEpsilon controla a sensibilidade da
  // fronteira aterrado/suspenso vs. neutro — valores altos aumentam recall de
  // 'neutro' (menos eventos, mais conservador); valores baixos aumentam recall
  // de aterrado/suspenso (mais eventos, mais sensível a ruído postural). Rodar
  // harness_calibrate_pulse_postural sobre clipes de bounce urbano rotulados
  // antes de produção.

  pulseWindowSec:      1.5,   /* Decisão #2.c — janela de "consistência"        */
  pulsePercentileLo:   10,    /* Decisão #3.c — P10 (fronteira suspenso/flexão) */
  pulsePercentileHi:   90,    /* Decisão #3.c — P90 (fronteira aterrado/extens) */
  pulseEpsilon:        0.002, /* CALIBRAR-B4: grade [0.001, 0.002, 0.005, 0.01] */
                              /* Unidade: fração da altura de imagem (torsoMidY  */
                              /* em MediaPipe normalizado) e graus (kneeAngle).  */
                              /* Mesmo epsilon aplicado a ambos os sinais na    */
                              /* atual iteração; caso a calibração indique     */
                              /* sensibilidades distintas, split em             */
                              /* pulseEpsilonTorso / pulseEpsilonKnee.          */
  pulseRefractorySec:  0.12,  /* CALIBRAR-B4: grade [0.08, 0.12, 0.15, 0.20]    */
                              /* Refratário entre eventos de pulso. Preservado  */
                              /* do esquema anterior (mesmo default numérico).  */
  pulseMinWindowFrames: 5,    /* Amostras mínimas no buffer antes do detector   */
                              /* operar. Impede eventos espúrios em buffer      */
                              /* subpopulado (percentis instáveis).             */

  // ── GUARD DE SPREAD (Rodada B4) ────────────────────────────────────────────
  // Quando P90 − P10 do buffer é menor que estes limiares, a distribuição é
  // considerada DEGENERADA (essencialmente constante — piso estável, dançarino
  // parado ou período de calibração inicial). O classificador retorna 'neutro'
  // para EVITAR o modo patológico em que P10 ≈ P90 e o gate "≥ P90 − eps E
  // ≤ P10 + eps" fica simultaneamente verdadeiro para todo valor, degenerando
  // toda a série na primeira classe checada (aterrado/flexão).
  //
  // Unidades distintas exigem constantes distintas:
  //   pulseMinSpreadTorso — fração de altura de imagem (torsoMidY em MediaPipe
  //                         normalizado [0, 1]). Bounce urbano típico deposita
  //                         ~5–10% de span no baricentro do tronco; 2% é o
  //                         piso seguro que rejeita jitter Kalman estacionário.
  //   pulseMinSpreadKnee  — graus. Bounce urbano típico deposita ~20–40° de
  //                         amplitude no ângulo articular; 5° é o piso que
  //                         rejeita jitter de landmark em pose estática.
  //   pulseMinSpreadDist  — fração de altura de imagem (mesma unidade de
  //                         torsoToKneeDist). Usada pelo tie-breaker.
  pulseMinSpreadTorso: 0.02, /* CALIBRAR-B4: grade [0.01, 0.015, 0.02, 0.03]   */
  pulseMinSpreadKnee:  5.0,  /* CALIBRAR-B4: grade [3, 5, 8, 12] (graus)       */
  pulseMinSpreadDist:  0.01, /* CALIBRAR-B4: grade [0.005, 0.01, 0.015, 0.02]  */

  // ── VETO DE SALTO PARA PULSOS (Rodada J1 / P3, revalidado B1) ─────────────
  // Discrimina bounce hip-hop genuíno (peso desce/sobe pela cadeia axial COM
  // pés plantados — footPathLen residual ≈ 0) de saltos (takeoff/apex/landing
  // produzem picos de |ay| axial indistinguíveis do bounce quando lidos só no
  // trio head/torso/hips, mesmo após composição). Semântica compatível com
  // hip-hop por construção: bounces têm pés grounded; hops/jumps têm excursão
  // vertical dos pés > jumpFootPathMin.
  //
  // Reforma P3 (rodada de correção pós-diagnóstico): o discriminador anterior
  // (cosseno axialVy × footVy) foi substituído por PATH LENGTH DOS PÉS na
  // janela. Rationale: (F1) janela é one-sided no tempo real, (F2) body.vy é
  // filtrado pelo Kalman enquanto foot.vy é raw — defasagem de fase quebra o
  // cosseno, (F3) média de tornozelos em aterrissagens sequenciais cancela
  // transientes que reduzem o RMS abaixo do piso. Path length é imune aos três.
  //
  // Mecanismo: para cada pico candidato, computa Σ|footVy(i)|/fps na janela
  // ±jumpGuardBandSec. Se a excursão vertical acumulada dos pés > jumpFootPathMin,
  // classifica como salto → veta o pico. Path length em unidades de "fração de
  // altura de imagem" (footRef.y é MediaPipe normalizado [0,1]).
  //
  // Fallback (D4a mantido): ausência total de footVel na janela → aceitar como
  // pulso (permissivo, retrocompat com pipeline sem ankle visibility).
  jumpGuardEnabled:        true,
  jumpGuardBandSec:        0.15, /* CALIBRAR-J1: grade [0.10, 0.15, 0.20]             */
  jumpFootPathMin:         0.03, /* CALIBRAR-J2: ~5cm de excursão vertical dos pés    */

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
// Rodada 4: escala de amplitude para sinais signed (usada em detectPulseRelative,
// substituindo o antigo "mean speed" que exigia sinal não-negativo).
function rms(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (const v of arr) s += v * v;
  return Math.sqrt(s / arr.length);
}

// ── ESTATÍSTICA ROBUSTA (para detector de pulsos por acentos) ────────────────
// Mediana e MAD são fundo de escala do gate adaptativo de findPulseAccents.
// Ambos O(n log n) por sort — aceitável para janelas ≤ ~30 amostras.
function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 ? s[(n - 1) >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}
function mad(arr) {
  if (arr.length === 0) return 0;
  const m = median(arr);
  return median(arr.map(v => Math.abs(v - m)));
}

// ── PERCENTIL EMPÍRICO (helper para o novo detector postural transicional) ──
// Rodada B4: computa o p-ésimo percentil de um array pelo método linear
// (interpolação entre índices vizinhos). Consumido por PosturalPulseTracker
// para P10/P90 rolling de torsoMidY e kneeAngle, e por mediana(P50) em
// torsoToKneeDist (tie-breaker). Complexidade O(n log n) por sort — aceitável
// para janelas ≤ ~50 amostras (1.5s @ 30fps).
function percentile(arr, p) {
  if (!arr || arr.length === 0) return 0;
  if (arr.length === 1) return arr[0];
  const s = [...arr].sort((a, b) => a - b);
  const rank = (p / 100) * (s.length - 1);
  const lo = Math.floor(rank), hi = Math.ceil(rank);
  if (lo === hi) return s[lo];
  return s[lo] + (rank - lo) * (s[hi] - s[lo]);
}

// ── DETECTOR POSTURAL TRANSICIONAL DE PULSOS (Rodada B4) ────────────────────
// Substitui findPulseAccents + classifyPulseAccentR3 (kinemática de aceleração).
// Encapsula os buffers rolling e a máquina de estado transicional descritos
// no header de DEFAULTS (bloco "pulsos — DETECTOR POSTURAL TRANSICIONAL").
//
// Instanciado uma vez por FundamentalsDetector; alimentado por processFrame
// com o payload postural do snapshot (torsoMidY, kneeAngleL/R, torsoToKneeDist,
// visibility). Retorna 0 ou 1 evento por frame ({subtipo, verdicts, metricas})
// que o loop de pulsos em processFrame passa ao veto de salto e emite via
// _markSub. Refratário aplicado internamente (dedupe entre transições rápidas).
class PosturalPulseTracker {
  // params vêm de this.params do FundamentalsDetector — reusa mesma referência
  // congelada, garantindo que overrides em construtor (params: {...}) propaguem
  // ao tracker sem passo de sincronização.
  constructor(fps, params) {
    if (!(fps > 0)) throw new Error('PosturalPulseTracker: fps deve ser > 0');
    this.fps = fps;
    this.params = params;
    this.windowFrames = secToFrames(params.pulseWindowSec, fps);
    this.refractoryFrames = secToFrames(params.pulseRefractorySec, fps);

    // Buffers rolling. Entradas são {v, frameIdx} para permitir alinhamento
    // temporal com footVelHistory no veto de salto (que consulta por frameIdx).
    this._bufTorso = [];
    this._bufKnee  = [];
    this._bufDist  = [];

    // Estado atual e anterior de cada sinal — decidem transições.
    // Valores possíveis:
    //   torsoState: 'aterrado' | 'suspenso' | 'neutro' | null
    //   kneeState:  'flexao'   | 'extensao' | 'neutro' | null
    //   null é o estado "não-inicializado" (buffer subpopulado ou sinal ausente).
    // Regra crítica: quando um sinal fica indisponível (postural.torsoMidY===null
    // ou postural.kneeAngleL/R===null), seu estado NÃO é resetado para null —
    // preserva o último estado conhecido, evitando emissão espúria de "transição"
    // ao retornar da oclusão. Buffer daquele sinal também não recebe push.
    this.torsoState = null;
    this.kneeState  = null;

    // Último frameIdx em que emitimos evento (refratário).
    this.lastFireFrameIdx = -Infinity;
  }

  reset() {
    this._bufTorso.length = 0;
    this._bufKnee.length  = 0;
    this._bufDist.length  = 0;
    this.torsoState = null;
    this.kneeState  = null;
    this.lastFireFrameIdx = -Infinity;
  }

  // Rolling push com trimming por windowFrames. Cada buffer é independente
  // (podem ter comprimentos distintos sob oclusão parcial).
  _push(buf, v, frameIdx) {
    buf.push({ v, frameIdx });
    if (buf.length > this.windowFrames) buf.splice(0, buf.length - this.windowFrames);
  }

  // Classifica o valor atual de torsoMidY em {aterrado, suspenso, neutro}
  // via P10/P90 do buffer. Retorna null se buffer subpopulado.
  //
  // Guard de spread (Rodada B4): quando P90 − P10 < pulseMinSpreadTorso, a
  // distribuição do buffer é degenerada (essencialmente constante) e a
  // classificação por percentil não é semanticamente confiável — retorna
  // 'neutro'. Impede o modo patológico em que valores constantes disparam
  // aterrado/suspenso espúrios via gate simultâneo (P10 ≈ P90).
  _classifyTorso(currentY) {
    if (this._bufTorso.length < this.params.pulseMinWindowFrames) return null;
    const values = this._bufTorso.map(e => e.v);
    const p90 = percentile(values, this.params.pulsePercentileHi);
    const p10 = percentile(values, this.params.pulsePercentileLo);
    const spread = p90 - p10;
    if (spread < this.params.pulseMinSpreadTorso) return 'neutro';
    const eps = this.params.pulseEpsilon;
    if (currentY >= p90 - eps) return 'aterrado';
    if (currentY <= p10 + eps) return 'suspenso';
    return 'neutro';
  }

  // Classifica kneeAngleMean atual em {flexao, extensao, neutro} via P10/P90.
  // Mesma lógica de guard de spread (unidade: graus, threshold: pulseMinSpreadKnee).
  _classifyKnee(currentAngle) {
    if (this._bufKnee.length < this.params.pulseMinWindowFrames) return null;
    const values = this._bufKnee.map(e => e.v);
    const p90 = percentile(values, this.params.pulsePercentileHi);
    const p10 = percentile(values, this.params.pulsePercentileLo);
    const spread = p90 - p10;
    if (spread < this.params.pulseMinSpreadKnee) return 'neutro';
    const eps = this.params.pulseEpsilon;
    if (currentAngle <= p10 + eps) return 'flexao';
    if (currentAngle >= p90 - eps) return 'extensao';
    return 'neutro';
  }

  // Tie-breaker (#5) via distância tronco↔joelhos. Compara valor atual com
  // mediana rolling. Retorna 'aterrado' | 'suspenso' | null (indisponível).
  //   dist < mediana → tronco AFUNDOU em direção aos joelhos → aterrado
  //   dist > mediana → tronco AFASTOU dos joelhos (subiu) → suspenso
  // Empate exato (dist === mediana) retorna null → evento descartado.
  //
  // Guard de spread também aplicado: se a distribuição de torsoToKneeDist é
  // essencialmente constante (P90 − P10 < pulseMinSpreadDist), o tie-breaker
  // não é confiável — retorna null para descartar o evento divergente ao
  // invés de escolher aleatoriamente.
  _tieBreak(currentDist) {
    if (currentDist === null || currentDist === undefined) return null;
    if (this._bufDist.length < this.params.pulseMinWindowFrames) return null;
    const values = this._bufDist.map(e => e.v);
    const p90 = percentile(values, this.params.pulsePercentileHi);
    const p10 = percentile(values, this.params.pulsePercentileLo);
    if (p90 - p10 < this.params.pulseMinSpreadDist) return null;
    const med = percentile(values, 50);
    if (currentDist < med) return 'aterrado';
    if (currentDist > med) return 'suspenso';
    return null;
  }

  // Mapeia estado de sinal para subtipo de pulso. Retorna null se sinal está
  // em estado 'neutro' ou não-inicializado (não gera evento).
  static _torsoStateToSubtipo(state) {
    if (state === 'aterrado') return 'pulso_aterrado';
    if (state === 'suspenso') return 'pulso_suspenso';
    return null;
  }
  static _kneeStateToSubtipo(state) {
    if (state === 'flexao')   return 'pulso_aterrado';
    if (state === 'extensao') return 'pulso_suspenso';
    return null;
  }

  // Verifica se uma transição de estado configura EVENTO (decisão #1.b):
  //   • qualquer transição saindo de 'neutro' PARA aterrado/suspenso (flexão/ext)
  //   • qualquer transição entre aterrado ↔ suspenso (flexão ↔ extensão)
  // Retorna false para:
  //   • sem transição (estado inalterado)
  //   • transição PARA 'neutro' (retorno ao neutro não conta)
  //   • qualquer transição envolvendo null (buffer subpopulado ou sinal ausente)
  static _isEventTransition(prev, curr) {
    if (prev === null || curr === null) return false;
    if (prev === curr) return false;
    if (curr === 'neutro') return false;
    return true;
  }

  /**
   * Consome um frame postural e retorna 0 ou 1 evento de pulso.
   *
   * @param {Object} postural   Payload do snapshot:
   *   {
   *     torsoMidY: number|null,
   *     kneeAngleL: number|null,
   *     kneeAngleR: number|null,
   *     torsoToKneeDist: number|null,
   *     visibility: {shoulders, hips, kneeL, kneeR, ankleL, ankleR}
   *   }
   * @param {number} frameIdx   frameIdx corrente do detector (para refratário
   *                            e para o veto de salto downstream).
   * @returns {Object|null}     null (nenhum evento) OU
   *   {
   *     subtipo: 'pulso_aterrado' | 'pulso_suspenso',
   *     metricas: {
   *       torsoMidY, kneeAngleMean, torsoToKneeDist,
   *       torsoState, kneeState,
   *       torsoVerdict, kneeVerdict, composedVerdict,
   *       tieBreakerApplied, tieBreakerVerdict,
   *       stateDurationSec  (tempo desde a última transição neste sinal)
   *     }
   *   }
   */
  ingest(postural, frameIdx) {
    if (!postural || typeof postural !== 'object') return null;

    const { torsoMidY, kneeAngleL, kneeAngleR, torsoToKneeDist } = postural;

    // Ângulo médio dos joelhos: usa média dos dois quando ambos disponíveis;
    // usa o único disponível caso contrário (fallback unilateral, decisão #7).
    let kneeAngleMean = null;
    if (kneeAngleL !== null && kneeAngleR !== null) {
      kneeAngleMean = (kneeAngleL + kneeAngleR) / 2;
    } else if (kneeAngleL !== null) {
      kneeAngleMean = kneeAngleL;
    } else if (kneeAngleR !== null) {
      kneeAngleMean = kneeAngleR;
    }

    // Push nos buffers — SÓ para sinais disponíveis neste frame. Ausência
    // preserva último estado; retorno da oclusão não gera transição espúria.
    if (torsoMidY !== null && Number.isFinite(torsoMidY)) {
      this._push(this._bufTorso, torsoMidY, frameIdx);
    }
    if (kneeAngleMean !== null && Number.isFinite(kneeAngleMean)) {
      this._push(this._bufKnee, kneeAngleMean, frameIdx);
    }
    if (torsoToKneeDist !== null && Number.isFinite(torsoToKneeDist)) {
      this._push(this._bufDist, torsoToKneeDist, frameIdx);
    }

    // Classifica estados atuais (null se sinal ausente ou buffer subpopulado).
    const currTorsoState = (torsoMidY !== null && Number.isFinite(torsoMidY))
      ? this._classifyTorso(torsoMidY) : null;
    const currKneeState  = (kneeAngleMean !== null && Number.isFinite(kneeAngleMean))
      ? this._classifyKnee(kneeAngleMean) : null;

    // Avalia transições (comparando prev vs curr para cada sinal).
    const torsoIsEvent = PosturalPulseTracker._isEventTransition(this.torsoState, currTorsoState);
    const kneeIsEvent  = PosturalPulseTracker._isEventTransition(this.kneeState,  currKneeState);

    // Atualiza estados retidos ANTES de decidir emissão. Sinais AUSENTES neste
    // frame (currState=null por dado indisponível) preservam o estado anterior.
    // Sinais PRESENTES atualizam para o classificado (incl. 'neutro').
    if (currTorsoState !== null) this.torsoState = currTorsoState;
    if (currKneeState  !== null) this.kneeState  = currKneeState;

    // Nenhuma transição relevante → sem evento.
    if (!torsoIsEvent && !kneeIsEvent) return null;

    // Refratário: bloqueia emissão dentro de refractoryFrames do último fire.
    if (frameIdx - this.lastFireFrameIdx < this.refractoryFrames) return null;

    // Composição dos verdicts.
    const torsoVerdict = torsoIsEvent
      ? PosturalPulseTracker._torsoStateToSubtipo(currTorsoState) : null;
    const kneeVerdict  = kneeIsEvent
      ? PosturalPulseTracker._kneeStateToSubtipo(currKneeState) : null;

    let composedVerdict = null;
    let tieBreakerApplied = false;
    let tieBreakerVerdict = null;

    if (torsoVerdict && kneeVerdict) {
      if (torsoVerdict === kneeVerdict) {
        composedVerdict = torsoVerdict; // concordância
      } else {
        // Divergência → tie-breaker por distância tronco↔joelhos (#5).
        tieBreakerApplied = true;
        const tb = this._tieBreak(torsoToKneeDist);
        if (tb === 'aterrado')  { tieBreakerVerdict = 'pulso_aterrado'; composedVerdict = 'pulso_aterrado'; }
        else if (tb === 'suspenso') { tieBreakerVerdict = 'pulso_suspenso'; composedVerdict = 'pulso_suspenso'; }
        else {
          // Tie-breaker indisponível (dist=null ou empate exato) — descarta.
          return null;
        }
      }
    } else if (torsoVerdict) {
      composedVerdict = torsoVerdict; // só torso transicionou (joelho neutro ou ocluso)
    } else if (kneeVerdict) {
      composedVerdict = kneeVerdict;  // só joelho transicionou (torso neutro ou ocluso)
    } else {
      return null; // impossível chegar aqui dado o guard acima; belt-and-suspenders.
    }

    // Marca fire (para refratário na próxima chamada).
    this.lastFireFrameIdx = frameIdx;

    return {
      subtipo: composedVerdict,
      metricas: {
        torsoMidY:         torsoMidY,
        kneeAngleMean:     kneeAngleMean,
        torsoToKneeDist:   torsoToKneeDist,
        torsoState:        currTorsoState,
        kneeState:         currKneeState,
        torsoVerdict:      torsoVerdict,
        kneeVerdict:       kneeVerdict,
        composedVerdict:   composedVerdict,
        tieBreakerApplied: tieBreakerApplied,
        tieBreakerVerdict: tieBreakerVerdict
      }
    };
  }
}

// ── BLOCOS DELETADOS NA RODADA B4 ────────────────────────────────────────────
// findPulseAccents(vy, fps, p)         — detector kinemático de acentos
// classifyPulseAccentR3(peak)          — classificação por sinal de ay
// detectPulseRelative(...)             — legado ACF de vy_relativa (nunca chamado)
// detectPulseLegacy(...)               — legado ACF de speed (nunca chamado)
// (classifyPulseSign era referenciada por detectPulseRelative mas nunca
//  existiu como definição neste arquivo — dead reference eliminada junto.)
//
// Substituídos por PosturalPulseTracker + percentile() acima. Consumidores no
// _internals foram atualizados. Nenhuma retrocompatibilidade preservada — o
// esquema kinemático inteiro sai da árvore de execução e da árvore de exports.
// ─────────────────────────────────────────────────────────────────────────────

// Stub scope-holder para preservar o skeleton sintático do arquivo original.
// Removido no próximo cleanup; presente aqui apenas para tornar o diff mais
// legível durante code review.
// (Bloco kinemático de pulsos removido — ver comentário acima.)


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

  // Rodada 7 — dois ifs INDEPENDENTES (não mais else-if):
  // torso/hips agora pertencem a SEGS_BALANCOS ∩ SEGS_LINEAR. Se balSeg falha
  // por dominance ≥ linearDominance (fora da fronteira [swing, linear)), o ramo
  // linear DEVE ser tentado; sob else-if, linear era perdido silenciosamente
  // para axiais em translação retilínea pura.
  //
  // Precedência: balanços ANTES de linear (mesma ordem semântica anterior —
  // a fronteira de dominance já garante mutex geométrico entre os dois ramos).
    if (isBalSeg) {
    const speeds = sB.map(speedOf);
    const meanSp = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (meanSp >= p.swingMinSpeed) {
      const curvFlips = countCurvatureSignFlips(sB, p.waveCurvGateFrac);
      if (curvFlips < p.waveCurvFlipMin) {
        const zx = zcr(sB.map(f => n(f.vx)));
        const zy = zcr(sB.map(f => n(f.vy)));
        const absVx = sB.reduce((s, f) => s + Math.abs(n(f.vx)), 0);
        const absVy = sB.reduce((s, f) => s + Math.abs(n(f.vy)), 0);
        const dominance = Math.max(absVx, absVy) / (absVx + absVy + 1e-9);
        if (dominance >= p.swingDominance && dominance < p.linearDominance) {
          return { tipo: 'balancos', subtipo: null,
            metricas: { zx, zy, curvFlips, dominance, meanSpeed: meanSp } };
        }
      }
    }
  }
  if (isLinSeg) {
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
// Rodada 4/8: detecção de isolações axiais com 3 subtipos.
//   isol_escapular (Rodada 8, D.3(a)) — tronco ativo, quadril parado.
//     Semântica RELAXADA: não exige mais cos(vHead, vTorso) ≥ isolAxialCosMin.
//     O critério passa a ser exclusivamente estrutural — tronco move sozinho
//     sobre quadril imóvel; o comportamento da cabeça é irrelevante para
//     caracterizar o gesto escapular. isolAxialCosMin permanece nos DEFAULTS
//     apenas por retrocompat (não é mais consumido por este detector).
//   isol_pelvica   — quadril ativo, tronco parado.
//   isol_cefalica  — cabeça ativa, tronco parado.
// Coexistências:
//   escapular × pelvica  — MUTEX (torso ativo × hips ativo com o outro parado
//     são condições geometricamente exclusivas).
//   escapular × cefalica — MUTEX (torso ativo × torso parado).
//   pelvica  × cefalica  — podem coexistir (tronco parado + hips e cabeça ativos).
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
  // cosHT preservado como MÉTRICA de tooltip/diagnóstico mesmo não sendo mais
  // critério de gate — permite auditar em quais frames escapular ocorreu com
  // cabeça acompanhando vs. contrariando o tronco (útil para calibração futura).
  const cosHT = cosBetween(avgVel(sH), avgVel(sT));

  // Caso escapular (D.3(a)) — tronco ativo, quadril parado.
  if (torsoSpd >= p.isoMinSpeed && hipsSpd < p.isolSpeedFloor) {
    subtypes.add('isol_escapular');
  }

  // Caso pélvico — quadril ativo, tronco parado.
  if (hipsSpd >= p.isoMinSpeed && torsoSpd < p.isolSpeedFloor) {
    subtypes.add('isol_pelvica');
  }

  // Caso cefálico — cabeça ativa, tronco parado.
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

// Rodada 5.2/8 — detectTorcao estendido com canal cervical (rot_mag_ce,
// conf_rot_ce) e três novos subtipos:
//   torc_cervical       (D.5(b)) — rot_mag_ce ≥ piso E ombros+quadris ABAIXO do
//                         piso (isolamento estrito). Confiança via conf_rot_ce.
//   torc_bloco_cefalico (D.6(b)) — cabeça+ombros acima do piso, quadris abaixo,
//                         com |rot_mag_ce - rot_mag_sh| < torcBlocoTwistMax.
//   torc_bloco_axial    (D.6(c)) — cabeça+ombros+quadris todos acima do piso,
//                         com AMBAS assimetrias (sh↔hp e ce↔sh) < torcBlocoTwistMax.
//
// Precedência de emissão (mais específico → mais genérico), MUTEX entre ramos:
//   1. torc_bloco_axial     — se os três cíngulos em bloco.
//   2. torc_bloco_cefalico  — se ce+sh em bloco E hp abaixo do piso.
//   3. torc_bloco           — se sh+hp em bloco (semântica original).
//   4. torc_escapular/torc_pelvica + torc_cervical — sem bloco (ramo else).
//        Cervical entra apenas se D.5(b) satisfeito (sh E hp inativos).
// Cervical NÃO participa de twist_asymmetry (permanece rot_mag_sh - rot_mag_hp);
// a assimetria ce↔sh é computada localmente (twistCeShAbsMax) só para os blocos
// envolvendo a cabeça.
function detectTorcao(proxyHist, fps, p) {
  const win = secToFrames(p.torcWinSec, fps);
  if (!proxyHist || proxyHist.length < win) return null;
  const slice = sliceByWindow(proxyHist, win);

  for (const pr of slice) {
    if (pr.posture_vertical === false) return null;
  }

  let magShMax = 0, magHpMax = 0, magCeMax = 0;
  let twistAbsMax = 0, twistSignedAtMax = 0;
  let twistCeShAbsMax = 0;
  let confSum = 0, confCeSum = 0;
  for (const pr of slice) {
    const ms = n(pr.rot_mag_sh);
    const mh = n(pr.rot_mag_hp);
    const mc = n(pr.rot_mag_ce);
    const tw = n(pr.twist_asymmetry);
    const twCeSh = mc - ms;   // assimetria cervical↔escapular
    if (ms > magShMax) magShMax = ms;
    if (mh > magHpMax) magHpMax = mh;
    if (mc > magCeMax) magCeMax = mc;
    const twAbs = Math.abs(tw);
    if (twAbs > twistAbsMax) { twistAbsMax = twAbs; twistSignedAtMax = tw; }
    const twCeShAbs = Math.abs(twCeSh);
    if (twCeShAbs > twistCeShAbsMax) twistCeShAbsMax = twCeShAbs;
    confSum   += n(pr.conf_twist);
    confCeSum += n(pr.conf_rot_ce);
  }
  const confMean   = confSum   / slice.length;
  const confCeMean = confCeSum / slice.length;

  // Gate de entrada — algum dos três cíngulos deve estar acima do piso.
  if (Math.max(magShMax, magHpMax, magCeMax) < p.torcMagMin) return null;

  const shActive = magShMax >= p.torcMagMin;
  const hpActive = magHpMax >= p.torcMagMin;
  const ceActive = magCeMax >= p.torcMagMin;

  // Confiança CONDICIONAL — conf_twist para ombros/quadris; conf_rot_ce para
  // cervical. Rejeita frame se o canal correspondente ao(s) cíngulo(s) ativo(s)
  // não passa. Caso misto (sh/hp + ce ativos): exige ambas confianças.
  const shHpActive = shActive || hpActive;
  if (shHpActive && confMean   < p.torcConfMin) return null;
  if (ceActive   && confCeMean < p.torcConfMin) return null;

  const twistSmall     = twistAbsMax     < p.torcBlocoTwistMax; // sh↔hp
  const twistCeShSmall = twistCeShAbsMax < p.torcBlocoTwistMax; // ce↔sh

  const subtypes = new Set();

  // 1. Bloco axial completo — cabeça+ombros+quadris juntos, ambas assimetrias pequenas.
  if (ceActive && shActive && hpActive && twistSmall && twistCeShSmall) {
    subtypes.add('torc_bloco_axial');
  }
  // 2. Bloco cefálico — cabeça+ombros juntos, quadris parados.
  else if (ceActive && shActive && !hpActive && twistCeShSmall) {
    subtypes.add('torc_bloco_cefalico');
  }
  // 3. Bloco escapular↔pélvico (torc_bloco original) — inalterado.
  else if (shActive && hpActive && twistSmall) {
    subtypes.add('torc_bloco');
  }
  // 4. Ramo else — contrarotação/isolamento por cíngulo (sem bloco).
  else {
    if (shActive && hpActive) {
      // Contrarotação assimétrica ombros↔quadris (herança da lógica anterior).
      subtypes.add('torc_escapular');
      subtypes.add('torc_pelvica');
    } else {
      if (shActive) subtypes.add('torc_escapular');
      if (hpActive) subtypes.add('torc_pelvica');
    }
    // D.5(b) — cervical isolada exige ombros E quadris ambos abaixo do piso.
    if (ceActive && !shActive && !hpActive) {
      subtypes.add('torc_cervical');
    }
  }

  if (subtypes.size === 0) return null;

  return {
    subtypes,
    metricas: {
      magShMax, magHpMax, magCeMax,
      twistAbsMax, twistSignedAtMax, twistCeShAbsMax,
      confMean, confCeMean,
      windowFrames: win
    }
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

    // ── Rodada J1: histórico de footVel para veto de salto no detector de pulsos.
    // Cada entry: { frameIdx: number, vy: number|null }. Cresce UMA vez por
    // processFrame call (incondicional — mesmo em frames sem segmentos válidos),
    // capado em bufferFrames para acompanhar a janela dos buffers cinemáticos.
    // Alinhamento com segBuf feito via frameIdx (stamp no push, ambos os lados).
    // Preservado na Rodada B4 (decisão #6.a: veto de salto mantido no novo esquema).
    this.footVelHistory = [];

    // ── Rodada B4: tracker postural transicional (novo detector de pulsos) ───
    // Encapsula buffers rolling de torsoMidY, kneeAngleMean e torsoToKneeDist,
    // e a máquina de estado transicional descrita em DEFAULTS. Instanciado uma
    // vez; alimentado a cada processFrame com snapshot.postural. O legado
    // (findPulseAccents + classifyPulseAccentR3 + composto axial de vy) foi
    // removido inteiramente da árvore de execução.
    this.pulseTracker = new PosturalPulseTracker(fps, this.params);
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
      speed: n(sample.speed) || Math.hypot(n(sample.vx), n(sample.vy), n(sample.vz)),
      // Rodada J1: frameIdx é a chave de alinhamento com footVelHistory quando
      // o veto de salto correlaciona axialVy vs footVy numa janela ao redor de
      // um pico. Segmentos ocasionalmente ausentes (guard `if (segments[seg])`
      // no processFrame) causam buffers de comprimentos distintos — alinhamento
      // por índice de array não é confiável, mas alinhamento por frameIdx sim.
      frameIdx: this.frameIndex
    });
    if (buf.length > this.bufferFrames) buf.splice(0, buf.length - this.bufferFrames);
  }

  _speedSeries(seg) {
    return this.buffers[seg].map(f => f.speed);
  }

    // ── Rodada J1 / P3: veto de salto por PATH LENGTH DOS PÉS ─────────────────
  // Reforma pós-diagnóstico: substitui o cosseno anterior (axialVy × footVy)
  // pela excursão vertical acumulada dos pés na janela ±jumpGuardBandSec.
  // Rationale detalhado no header de DEFAULTS.jumpGuardEnabled (P3.1).
  //
  // Semântica: footPathLen = Σ |footVy(i)| / fps  para todo i com frameIdx na
  // janela. Unidade: "fração de altura de imagem" (footRef.y é MediaPipe
  // normalizado [0, 1]). Threshold jumpFootPathMin = 0.03 ≈ 5 cm de excursão
  // vertical num dançarino de altura padrão — bem acima da vibração residual
  // esperada em pulsações (plié bounce mantém pés plantados, path ≈ 0).
  //
  // JANELA (decisão semântica #2c): calculada como simétrica [peak - halfBand,
  // peak + halfBand], mas truncada naturalmente à direita para picos recentes
  // (o buffer só contém frames passados). Comportamento aceito como estrutural
  // do detector frame-a-frame — para pico de aterrissagem, a fase aérea PRÉ-
  // aterrissagem já está no buffer; para pico de takeoff, a fase aérea PÓS-
  // takeoff ainda não existe (limitação intrínseca do streaming).
  //
  // RETORNO: objeto { veto: boolean, diag: object } — diag sempre presente
  // (decisão #4a) para materialização no metricas do pico aceito. Fallbacks
  // preservam veto=false (aceitar como pulso).
  //
  // @param {number}   peakFrameIdx  Valor de frameIdx do pico
  // @param {Array}    _segBuf       Reservado (não usado — mantido na assinatura
  //                                  para compatibilidade e futura extensão)
  // @returns {{veto:boolean, diag:object|null}}
  _isJumpAroundPeak(peakFrameIdx, _segBuf) {
    if (this.params.jumpGuardEnabled !== true) {
      return { veto: false, diag: null };
    }

    const halfBand = secToFrames(this.params.jumpGuardBandSec, this.fps);
    const loIdx = peakFrameIdx - halfBand;
    const hiIdx = peakFrameIdx + halfBand;

    // Coleta footVy não-null na janela.
    let sumAbsFootVy = 0;
    let pairedFrames = 0;
    let hasAnyFootVy = false;

    for (const fvEntry of this.footVelHistory) {
      if (fvEntry.frameIdx < loIdx || fvEntry.frameIdx > hiIdx) continue;
      if (fvEntry.vy === null) continue;
      hasAnyFootVy = true;
      sumAbsFootVy += Math.abs(fvEntry.vy);
      pairedFrames++;
    }

    // Diagnóstico sempre inicializado (decisão #4a).
    const diag = {
      jumpFootPathLen:      0,
      jumpPairedFrames:     pairedFrames,
      jumpWindowFrameSpan:  { lo: loIdx, hi: hiIdx, actual: pairedFrames }
    };

    // Fallback D4a: ausência total de footVel na janela → aceitar como pulso.
    if (!hasAnyFootVy) return { veto: false, diag };

    // Sinal insuficiente — path length sobre <3 amostras é ruído.
    if (pairedFrames < 3) return { veto: false, diag };

    // Path length = Σ |footVy| * dt, com dt = 1/fps (baseline uniforme).
    // Unidade: fração de altura de imagem (integral de velocidade normalizada).
    const footPathLen = sumAbsFootVy / this.fps;
    diag.jumpFootPathLen = footPathLen;

    // Excursão vertical dos pés acima do limiar → salto → veto.
    return {
      veto: footPathLen > this.params.jumpFootPathMin,
      diag
    };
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

  processFrame({ timestamp, segments, proxies, footVel, postural }) {
    if (!segments || typeof segments !== 'object') return;

    // Buffers cinemáticos sempre populados (mesmo em frames skipped, para que
    // a série temporal permaneça contínua e detectores tenham janela válida
    // no primeiro frame após um período horizontal).
    for (const seg of SEGMENTS) {
      if (segments[seg]) this._pushBuffer(seg, segments[seg]);
    }

    // ── Rodada J1: push INCONDICIONAL do footVel do frame ────────────────────
    // Cresce um entry por processFrame call, mesmo quando footVel é null
    // (tornozelos ocluídos). Esse null é semântico — o helper _isJumpAroundPeak
    // trata janelas com null total como fallback D4a (aceitar pico como pulso).
    // Stamp com this.frameIndex (pré-incremento) para alinhamento com segBuf.
    this.footVelHistory.push({
      frameIdx: this.frameIndex,
      vy: (footVel && Number.isFinite(footVel.vy)) ? Number(footVel.vy) : null
    });
    if (this.footVelHistory.length > this.bufferFrames) {
      this.footVelHistory.splice(0, this.footVelHistory.length - this.bufferFrames);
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
      // Ordem de marcação: apenas o PRIMEIRO segmento marcado no frame passa
      // pelo cooldown '__body' e entra em fired — os demais entram apenas em
      // active/activeSub (herança de torc_bloco original). Para blocos com 3
      // segmentos (torc_bloco_axial), a ordem canônica é head → torso → hips.
      for (const sub of torc.subtypes) {
        if (sub === 'torc_escapular') {
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
        } else if (sub === 'torc_pelvica') {
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        } else if (sub === 'torc_cervical') {
          // D.5(b) — cervical estritamente isolada; segmento reportado 'head'.
          this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
        } else if (sub === 'torc_bloco') {
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        } else if (sub === 'torc_bloco_cefalico') {
          // D.6(b) — cabeça+ombros em bloco; ordem head → torso.
          this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
        } else if (sub === 'torc_bloco_axial') {
          // D.6(c) — cabeça+ombros+quadris em bloco; ordem head → torso → hips.
          this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        }
      }
    }

    // ── FORMA (mutex: circulares × ondulacoes_temporal × (balancos | linear)) ─
    // Rodada 7 — Loop reescrito para acomodar 'linear' operando em globais
    // hands/arms/legs. O skip antigo por SEGS_EXCLUDE_FROM_DENSITY foi removido:
    // classifyShape agora é invocado para TODOS os segmentos processáveis, e o
    // filtro de exclusão é aplicado a posteriori usando EXCLUDE_BY_FUND[shape.tipo].
    // Assim, para arms/legs/hands: o ramo linear dispara normalmente; se por
    // ventura circulares/ondulacoes (não-particionados por SEGS_BALANCOS/LINEAR)
    // dispararem nesses segmentos, o mark é suprimido — preservando a invariante
    // de que esses fundamentos nunca acumulam nos globais.
    // Rodada 5.2 — vetoBalancos passa adiante (null se torcoes não disparou).
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const shape = classifyShape(this.buffers[seg], seg, this.fps, this.params, vetoBalancos);
      if (!shape) continue;
      // Filtro por fundamento retornado: se o segmento está vetado para ESTE
      // fundamento, o mark é suprimido (mantém timeline coerente com relatório).
      const vetoSet = EXCLUDE_BY_FUND[shape.tipo];
      if (vetoSet && vetoSet.has(seg)) continue;
      if (shape.subtipo) {
        this._markSub(entry, shape.tipo, shape.subtipo, seg, '__body', shape.metricas);
      } else {
        this._mark(entry, shape.tipo, seg, seg, shape.metricas);
      }
    }

    // ── PULSOS (transicional postural — Rodada B4) ─────────────────────────
    // Substitui o esquema kinemático (findPulseAccents + composto axial vy).
    // O novo detector consome dois sinais posturais do snapshot (torsoMidY,
    // kneeAngleL/R, torsoToKneeDist), classifica cada um em {aterrado|neutro|
    // suspenso} / {flexao|neutro|extensao} por P10/P90 rolling do buffer, e
    // emite evento a cada TRANSIÇÃO relevante (decisão #1.b). Ver
    // PosturalPulseTracker e header em DEFAULTS. Refratário aplicado
    // internamente ao tracker.
    //
    // FALLBACK sob snapshot sem postural (retrocompat): o loop é neutralizado
    // — nenhum evento é gerado. Consumidor deve garantir que explosionCalculator
    // anexe _fundamentalsFrameSnapshot.postural em cada frame após Rodada B4.
    if (postural && typeof postural === 'object') {
      const pulseEvent = this.pulseTracker.ingest(postural, this.frameIndex);
      if (pulseEvent) {
        // Veto de salto (decisão #6.a preservada): consulta footVelHistory
        // ao redor do frameIdx corrente. Mesma semântica do esquema anterior.
        const guardResult = this._isJumpAroundPeak(this.frameIndex, this.buffers.hips);
        const jumpDiag = guardResult.diag;
        if (guardResult.veto) {
          console.log('[fundamentalsDetector B4] evento postural vetado como salto', {
            seg: 'hips',
            frameIdx: this.frameIndex,
            timestamp: t,
            subtipo: pulseEvent.subtipo,
            ...guardResult.diag
          });
        } else {
          const metricas = {
            // Métricas do novo esquema (decisão #9.a):
            ...pulseEvent.metricas,
            // Diagnóstico do guard de salto — sempre presente.
            jumpFootPathLen:      jumpDiag?.jumpFootPathLen      ?? 0,
            jumpPairedFrames:     jumpDiag?.jumpPairedFrames     ?? 0,
            jumpWindowFrameSpan:  jumpDiag?.jumpWindowFrameSpan  ?? null,
            // Diagnóstico de proveniência do sinal (Rodada B4).
            source: 'postural_transicional (torsoMidY + kneeAngle)',
            windowSec: this.params.pulseWindowSec
          };
          // Segmento reportado FIXO em 'hips' — âncora anatômica do bounce
          // preservada da Rodada B1 para consumidores downstream (explosionChart,
          // effortFeedback). Cooldown '__body' agregado permanece: um único
          // evento por janela de cooldown corporal, independente de subtipo.
          this._markSub(entry, 'pulsos', pulseEvent.subtipo, 'hips', '__body', metricas);
        }
      }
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
        const vetoSet = EXCLUDE_BY_FUND[f];   // Rodada 7 — veto condicional por fundamento
        for (const s of e.active[f]) {
          if (vetoSet && vetoSet.has(s)) continue;
          if (activeFrames[f].bySegment[s] !== undefined) activeFrames[f].bySegment[s]++;
        }
        for (const s of e.fired[f]) {
          // Rodada 5.1 — total incrementa APÓS o filtro de exclusão, para que
          // events[f].total === Σ eventsBySegment[s].
          // Rodada 7 — veto agora vem de EXCLUDE_BY_FUND[f]; para 'linear' o
          // set é vazio, admitindo hands/arms/legs no total e no bySegment.
          if (vetoSet && vetoSet.has(s)) continue;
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
        // Rodada 7 — expõe a política de exclusão condicional por fundamento.
        // excludedFromDensity mantido para retrocompat (agregado default);
        // excludedFromDensityByFundamental é a fonte-de-verdade nova.
        excludedFromDensity: [...SEGS_EXCLUDE_FROM_DENSITY],
        excludedFromDensityByFundamental: Object.freeze(
          Object.fromEntries(
            Object.entries(EXCLUDE_BY_FUND).map(([f, set]) => [f, [...set]])
          )
        ),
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
    // Rodada J1: histórico de footVel (veto de salto).
    this.footVelHistory = [];
    // Rodada B4: reset dos buffers rolling do tracker postural transicional.
    if (this.pulseTracker) this.pulseTracker.reset();
  }
}

export const _internals = Object.freeze({
  // Detectores e utilitários vivos
  classifyShape, detectIsolation, detectWalk,
  autocorrelation, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS, PRESENCE_BANDS, classifyPresence,
  SEGS_BALANCOS, SEGS_LINEAR, SEGS_ISOLACOES_AXIAL,
  SEGS_EXCLUDE_FROM_DENSITY, FUNDAMENTAL_SUBTYPES, SUBTYPE_LABELS,
  detectIsolationAxial, detectWavePropagante, rms,
  // Rodada 5.2: torções transversais
  detectTorcao, SEGS_TORCAO_VETO_BALANCOS,
  // Rodada 7: exclusão condicional por fundamento (nova fonte-de-verdade)
  EXCLUDE_BY_FUND,
  // Rodada B4: novo detector postural transicional de pulsos e helper
  // estatístico compartilhado. Substitui exports removidos:
  //   detectPulse / detectPulseLegacy / detectPulseRelative /
  //   PULSE_SEGMENTS (era o conjunto de composição do sinal vy axial).
  PosturalPulseTracker, percentile
});