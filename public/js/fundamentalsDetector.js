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
//     wave_temporal              — ZCR ≥ 2 no eixo dominante do próprio segmento (intra-segmento)
//     wave_propagante_sagital    — z_dev_ht + z_dev_th cruzam limiar na mesma janela (via SpatialProxyLayer)
//     wave_propagante_coronal    — z_dev_lat_ht + z_dev_lat_th cruzam limiar na mesma janela (Rodada B12)
export const FUNDAMENTAL_SUBTYPES = Object.freeze({
  // Rodada 8 (D.3(a)) — isol_axial renomeado para isol_escapular e semanticamente
  // RELAXADO: deixa de exigir "cabeça+tronco em fase, quadril parado" e passa a
  // exigir apenas "tronco move, quadril parado" (par tronco/quadril, análogo ao
  // par cabeça/tronco de isol_cefalica). Ver detectIsolationAxial.
    // Rodada B6 — expandido com 8 subtipos de isolação de MEMBROS (guarda por região
  // anatômica, D3.b). Os 3 axiais legados (isol_escapular/pelvica/cefalica) seguem
  // intactos e continuam sendo emitidos por detectIsolationAxial. Os 8 novos são
  // emitidos por detectIsolationSegment (ver ISO_SEGMENT_TO_SUBTYPE mapping).
  // Convenção de nomeclatura interna: prefixo 'iso_' (novos) vs. 'isol_' (axiais
  // legados) — manter a divergência é intencional para rastreabilidade histórica.
  //
  // Rodada B7 — expandido com 11 subtipos de HIT/POP ISOLADO (categoria 2 da
  // taxonomia). Emitidos por detectHitIsolado (ver HIT_SEGMENT_TO_SUBTYPE mapping).
  // Semântica: pico curto de velocidade num segmento + silêncio ESTRITO de TODOS
  // os demais segmentos processáveis (mais restrito que a guarda-por-região de B6
  // — hit não admite transporte rígido de filhos-de-S). Cooldown SEPARADO POR
  // SUBTIPO (D7.a), key '__sub:iso_hit_<seg>', duração hitCooldownSec (menor que
  // cooldownSec global) — permite rajadas em segmentos distintos.
  //   iso_hit_head, iso_hit_torso, iso_hit_hips              (axiais)
  //   iso_hit_shoulder_left, iso_hit_shoulder_right          (ombros)
  //   iso_hit_arm_left, iso_hit_arm_right                    (braços)
  //   iso_hit_hand_left, iso_hit_hand_right                  (mãos)
  //   iso_hit_leg_left, iso_hit_leg_right                    (pernas)
  isolacoes:  Object.freeze([
    'isol_escapular', 'isol_pelvica', 'isol_cefalica',
    'iso_shoulder_left', 'iso_shoulder_right',
    'iso_arm_left',      'iso_arm_right',
    'iso_hand_left',     'iso_hand_right',
    'iso_leg_left',      'iso_leg_right',
    'iso_hit_head',      'iso_hit_torso',       'iso_hit_hips',
    'iso_hit_shoulder_left', 'iso_hit_shoulder_right',
    'iso_hit_arm_left',      'iso_hit_arm_right',
    'iso_hit_hand_left',     'iso_hit_hand_right',
    'iso_hit_leg_left',      'iso_hit_leg_right',
    // Rodada B9 — isolação ANGULAR (categoria 4: tutting grosso). Mudança
    // angular na junta com silêncio das outras regiões (guarda B6 reusada).
    // Dedos individuais fora de escopo (MediaPipe Pose não expõe falanges).
    'iso_ang_elbow_left',    'iso_ang_elbow_right',
    'iso_ang_wrist_left',    'iso_ang_wrist_right',
    'iso_ang_shoulder_left', 'iso_ang_shoulder_right',
    // Rodada B10 — isolação com BASE ESTÁVEL (categoria 5). Regime sustentado
    // (janela ~1.5s) com uma metade do corpo em silêncio e a outra ativa.
    // MUTEX natural: os dois subtipos são disjuntos por definição.
    //   iso_base_estavel_superior — base plantada (pernas + quadril parados),
    //     atividade na parte superior (tronco, cabeça, membros superiores).
    //   iso_base_estavel_inferior — parte superior parada (tronco, cabeça,
    //     membros superiores), atividade nas pernas + quadril.
    'iso_base_estavel_superior', 'iso_base_estavel_inferior'
  ]),
  // Rodada B8 — expandido com 3 subtipos de wave SEQUENCIAL (categoria 3 da
  // taxonomia): sequencialidade temporal entre segmentos.
  //   wave_propagante_sagital_seq — refino de wave_propagante_sagital: exige LAG
  //     TEMPORAL entre picos de z_dev_ht e z_dev_th (não apenas coocorrência).
  //     Emitido por detectWavePropagante quando lag ≥ propLagMinFrames. MUTEX
  //     interno com wave_propagante_sagital (mesmo evento físico; precedência
  //     para o mais específico).
  //   wave_propagante_coronal / wave_propagante_coronal_seq — Rodada B12.
  //     Homólogos coronais dos sagitais. Consomem z_dev_lat_ht/z_dev_lat_th do
  //     SpatialProxyLayer. Emitidos por detectWavePropaganteCoronal com a mesma
  //     lógica de coocorrência/lag. MUTEX INTER-PLANOS aplicado no
  //     processFrame: vence o par (sagital-family, coronal-family) com maior
  //     soma htMax+thMax; empate → sagital (determinismo, prioridade legado).
  //   wave_cadeia_esq / wave_cadeia_dir — cadeia de picos de speed monotonicamente
  //     crescentes ao longo de WAVE_CHAIN_LEFT/RIGHT (hand → arm → shoulder →
  //     torso → hips). Emitidos por detectWaveSequencialMembro. Independentes —
  //     podem coexistir no mesmo frame (cooldown POR-SUBTIPO via infra B7).
  ondulacoes: Object.freeze([
    'wave_temporal',
    'wave_propagante_sagital', 'wave_propagante_sagital_seq',
    'wave_propagante_coronal', 'wave_propagante_coronal_seq',
    'wave_cadeia_esq', 'wave_cadeia_dir'
  ]),
  // Rodada B4 — pulsos como BOUNCES DE DANÇAS URBANAS: máquina de estado
  // postural transicional. Dois sinais primários DISPARAM eventos por
  // transição (Y do baricentro do tronco e ângulo médio dos joelhos),
  // classificados adaptativamente por P10/P90 rolling do buffer (janela
  // pulseWindowSec). Retorno ao 'neutro' não conta.
  //
  // Rodada B15 — adicionado SINAL DE PESO como terceiro voto na composição
  // do veredicto (majority rule). O sinal de peso vem da aceleração vertical
  // axial (ay ≈ 2ª diferença de torsoMidY) e distingue "onde o corpo está"
  // (postura, sinais de altura) de "para onde o peso está indo" (dinâmica,
  // sinal de aceleração). Não dispara eventos por si só; apenas informa a
  // direção do peso em eventos já disparados por torso/joelho. Tie-breaker
  // por distância tronco↔joelhos preservado como fallback quando torso ↔
  // joelho discordam E peso indisponível.
  //   pulso_aterrado — peso CARREGANDO (ay axial < 0 → aceleração p/ cima
  //                    → GRF > peso). Postura frequentemente baixa (torsoMidY
  //                    alto) e/ou joelhos flexionados, mas a caracterização
  //                    definitiva é dinâmica, não postural.
  //   pulso_suspenso — peso DESCARREGANDO (ay axial > 0 → aceleração p/
  //                    baixo → GRF < peso). Postura frequentemente elevada
  //                    e/ou joelhos estendidos, mesma ressalva.
  //   Ver PosturalPulseTracker._classifyWeight, composição de votos em
  //   ingest(), e bloco "PULSOS (transicional postural)" em processFrame.
  pulsos:     Object.freeze(['pulso_aterrado', 'pulso_suspenso']),
  // Rodada B5 → semântica revista em B14 → 3º subtipo adicionado em B14.2.
  // Balanços particionados pela POSIÇÃO DAS EXTREMIDADES do arco do hipCenter
  // dentro da amplitude vertical da janela (não mais pelo sinal da sagitta).
  // Rótulos ∩/∪ INVERTIDOS face à Rodada B5 — caracterizam o balanço pela
  // ancoragem das extremidades (posições de "repouso" no início/fim do arco),
  // não pela posição do meio.
  //   balanco_aterrado — extremidades no FUNDO da amplitude vertical
  //                      (ancoradas baixo, extremityRatio ≥ 1 − arcExtremityBiasMin);
  //                      geometricamente o arco descreve concavidade ∩ —
  //                      quadril SOBE no meio do gesto, extremidades baixas.
  //                      Peso ancora no chão nas extremidades do balanço.
  //   balanco_suspenso — extremidades no TOPO da amplitude vertical
  //                      (ancoradas alto, extremityRatio ≤ arcExtremityBiasMin);
  //                      geometricamente o arco descreve concavidade ∪ —
  //                      quadril DESCE no meio do gesto, extremidades altas.
  //                      Peso permanece suspenso nas extremidades do balanço.
  //   balanco_linear   — Rodada B14.2. Balanço RETILÍNEO axial (vai-e-vem sem
  //                      curvatura de arco). Disparado quando os gates
  //                      cinemáticos de balanço passam (dominance ∈
  //                      [swingDominance, linearDominance), curvFlips 
  //                      waveCurvFlipMin, meanSpeed ≥ swingMinSpeed) MAS a
  //                      trajetória do hipCenter FALHA em arco especificamente
  //                      por retilinearidade — arcClassification.isArc === false
  //                      COM (xDominance < arcXDominanceMin OU sagittaNormAbs
  //                      < arcSagittaMinAbs). Falhas de arco por outros motivos
  //                      (torsoCoupling baixo, verticalBias='neutro' com
  //                      geometria genuinamente arqueada) seguem rejeitadas
  //                      (comportamento B14). Nicho antes descartado em
  //                      classifyShape L2004-2009.
  //   Os TRÊS subtipos são atribuídos APENAS quando seg ∈ {hips, torso} —
  //   âncoras axiais do gesto corporal. head/shoulder_*/hand_* seguem sem
  //   subtipo (compatibilidade B4 preservada; eventos entram no agregado
  //   'balancos' mas não em bySubtype).
  //   Ver classifyArcTrajectory e bloco "BALANÇO OU LINEAR" em classifyShape.
  balancos:   Object.freeze(['balanco_aterrado', 'balanco_suspenso', 'balanco_linear']),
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
  // Rodada B6 — isolações de MEMBROS (guarda por região anatômica, D3.b).
  // Pai anatômico (via PARENT_MAP) e todas as outras regiões devem estar
  // abaixo do isolSpeedFloor para o subtipo disparar.
  iso_shoulder_left:   'isolação de ombro esquerdo (tronco + demais regiões parados)',
  iso_shoulder_right:  'isolação de ombro direito (tronco + demais regiões parados)',
  iso_arm_left:        'isolação de braço esquerdo (tronco + demais regiões parados)',
  iso_arm_right:       'isolação de braço direito (tronco + demais regiões parados)',
  iso_hand_left:       'isolação de mão esquerda (braço esq + demais regiões parados)',
  iso_hand_right:      'isolação de mão direita (braço dir + demais regiões parados)',
  iso_leg_left:        'isolação de perna esquerda (quadril + demais regiões parados)',
  iso_leg_right:       'isolação de perna direita (quadril + demais regiões parados)',
  // Rodada B7 — HIT / POP isolado (contração rápida e localizada; pico curto
  // de velocidade num segmento com silêncio ESTRITO dos demais segmentos).
  iso_hit_head:            'hit isolado de cabeça (pico curto, demais parados)',
  iso_hit_torso:           'hit isolado de peito (pico curto, demais parados)',
  iso_hit_hips:            'hit isolado de quadril (pico curto, demais parados)',
  iso_hit_shoulder_left:   'hit isolado de ombro esquerdo (pico curto, demais parados)',
  iso_hit_shoulder_right:  'hit isolado de ombro direito (pico curto, demais parados)',
  iso_hit_arm_left:        'hit isolado de braço esquerdo (pico curto, demais parados)',
  iso_hit_arm_right:       'hit isolado de braço direito (pico curto, demais parados)',
  iso_hit_hand_left:       'hit isolado de mão esquerda (pico curto, demais parados)',
  iso_hit_hand_right:      'hit isolado de mão direita (pico curto, demais parados)',
  iso_hit_leg_left:        'hit isolado de perna esquerda (pico curto, demais parados)',
  iso_hit_leg_right:       'hit isolado de perna direita (pico curto, demais parados)',
  // Rodada B9 — isolação ANGULAR (categoria 4). Mudança angular na junta com
  // silêncio das outras regiões anatômicas.
  iso_ang_elbow_left:      'isolação angular de cotovelo esquerdo (mudança de ângulo com demais regiões paradas)',
  iso_ang_elbow_right:     'isolação angular de cotovelo direito (mudança de ângulo com demais regiões paradas)',
  iso_ang_wrist_left:      'isolação angular de punho esquerdo (mudança de ângulo com demais regiões paradas)',
  iso_ang_wrist_right:     'isolação angular de punho direito (mudança de ângulo com demais regiões paradas)',
  iso_ang_shoulder_left:   'isolação angular de ombro esquerdo (abdução/adução com demais regiões paradas)',
  iso_ang_shoulder_right:  'isolação angular de ombro direito (abdução/adução com demais regiões paradas)',
  // Rodada B10 — base estável (categoria 5). Regime sustentado.
  iso_base_estavel_superior: 'base estável — pernas plantadas com parte superior ativa',
  iso_base_estavel_inferior: 'base estável — parte superior parada com pernas ativas',
  wave_temporal:                'ondulação temporal (intra-segmento)',
  // Rodada B12 — renomeação canônica (sagital explícito) + simetria coronal.
  wave_propagante_sagital:      'ondulação propagante sagital (body wave frontal)',
  wave_propagante_sagital_seq:  'ondulação propagante sagital sequencial (body wave sagital com lag entre cabeça↔tronco)',
  wave_propagante_coronal:      'ondulação propagante coronal (body wave lateral)',
  wave_propagante_coronal_seq:  'ondulação propagante coronal sequencial (body wave lateral com lag entre cabeça↔tronco)',
  wave_cadeia_esq:              'ondulação em cadeia esquerda (mão → braço → ombro → tronco → quadril)',
  wave_cadeia_dir:              'ondulação em cadeia direita (mão → braço → ombro → tronco → quadril)',
  linear:              'movimentos lineares',
  // Rodada B1 — rótulos alinhados com vocabulário de bounce hip-hop.
  // Mantém pt-BR (rótulo visível ao dançarino) + parêntese técnico.
  pulso_aterrado:      'pulso aterrado (down-bounce, peso carrega no chão no acento)',
  pulso_suspenso:      'pulso suspenso (up-bounce, peso descarrega do chão no acento)',
  // Rodada B5 → determinante revisto em B14 (extremityRatio) → 3º subtipo B14.2.
  balanco_aterrado:    'balanço aterrado (arco ∩: extremidades baixas, quadril sobe no meio do gesto)',
  balanco_suspenso:    'balanço suspenso (arco ∪: extremidades altas, quadril desce no meio do gesto)',
  balanco_linear:      'balanço linear (vai-e-vem axial retilíneo, sem curvatura de arco)',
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

// Movimentos lineares (Rodada 12 — redução de escopo): APENAS 2 agregados
// anatômicos globais — braços e pernas. Escopo reduzido a partir do conjunto
// anterior de 5 (Rodada 7) por decisão do usuário (decisões 1.a, 2.a, 3):
//   • 'hands' REMOVIDO      — mãos não disparam 'linear' (decisão 1.a).
//   • 'torso' REMOVIDO      — decisão 3 (também sai de EXCLUDE_BY_FUND.circulares).
//   • 'hips'  REMOVIDO      — decisão 3 (idem).
//   • 'arms' / 'legs'       — únicos elegíveis; lateralidade permanece FORA
//                             (decisão 2.a: apenas globais).
// Requisito no produtor: segments.arms e segments.legs devem ser injetados no
// snapshot passado a processFrame; ausência mantém o buffer vazio e o segmento
// nunca produz detecção linear (comportamento defensivo preservado).
// Cabeça permanece FORA por decisão histórica de escopo.
// Veto defensivo redundante em EXCLUDE_BY_FUND.linear (decisão 4.b) protege
// contra regressões que reintroduzam 'hands'/'torso'/'hips' em SEGS_LINEAR
// sem atualizar o gate de report.
const SEGS_LINEAR = Object.freeze([
  'arms', 'legs'
]);

// Isolações: apenas trio axial (3 subtipos coexistindo). Membros excluídos.
const SEGS_ISOLACOES_AXIAL = Object.freeze(['head', 'torso', 'hips']);

// ── ISOLAÇÕES DE MEMBROS (Rodada B6) ────────────────────────────────────────
// Guarda por REGIÃO ANATÔMICA (decisão D3.b). Um segmento-alvo S dispara
// isolação quando:
//   (i)   speed(S) ≥ isoMinSpeed                            [S ativo]
//   (ii)  speed(PARENT_MAP[S]) < isolSpeedFloor             [pai silencioso —
//         condição estrutural: S move sem arrastar o pai anatômico]
//   (iii) max{ speed(seg) : seg ∈ R } < isolSpeedFloor      [outras regiões]
//         para toda REGIÃO R ≠ ISO_REGION_OF[S]              silenciosas]
//
// A guarda por REGIÃO (não estrita global) permite que:
//   • filhos-de-S se mexam junto com S (transporte rígido — quando arms_left
//     se mexe, hand_left o acompanha sem invalidar a isolação de braço);
//   • agregados sem lateralidade (arms/legs/hands) fiquem FORA do gate — não
//     são segmentos-alvo nem participam do teste de silêncio (evita dupla
//     contagem com seus componentes lateralizados).
//
// Segmentos-alvo (8): shoulder_{left,right}, arms_{left,right},
// hand_{left,right}, legs_{left,right}. head/torso/hips continuam sob
// detectIsolationAxial (subtipos isol_escapular/pelvica/cefalica).

const SEGS_ISOLACOES_MEMBROS = Object.freeze([
  'shoulder_left', 'shoulder_right',
  'arms_left',     'arms_right',
  'hand_left',     'hand_right',
  'legs_left',     'legs_right'
]);

// Mapeamento seg-alvo → subtipo emitido. Segmento reportado em _markSub
// é o próprio seg (chave) — semântica: "isolação DESTE segmento".
const ISO_SEGMENT_TO_SUBTYPE = Object.freeze({
  shoulder_left:  'iso_shoulder_left',
  shoulder_right: 'iso_shoulder_right',
  arms_left:      'iso_arm_left',
  arms_right:     'iso_arm_right',
  hand_left:      'iso_hand_left',
  hand_right:     'iso_hand_right',
  legs_left:      'iso_leg_left',
  legs_right:     'iso_leg_right'
});

// Regiões anatômicas — particionam os segmentos LATERALIZADOS + head + axiais.
// Agregados sem lateralidade (arms, legs, hands) NÃO aparecem em nenhuma região
// (não são gate nem alvo). Union disjunta: cada segmento lateralizado ou axial
// pertence a exatamente uma região.
const ISO_REGIONS = Object.freeze({
  head:        Object.freeze(['head']),
  upper_left:  Object.freeze(['shoulder_left',  'arms_left',  'hand_left']),
  upper_right: Object.freeze(['shoulder_right', 'arms_right', 'hand_right']),
  axial:       Object.freeze(['torso', 'hips']),
  lower_left:  Object.freeze(['legs_left']),
  lower_right: Object.freeze(['legs_right'])
});

// Índice inverso: seg → nome da região à qual pertence. Construído a partir
// de ISO_REGIONS para garantir consistência (evita dual source of truth).
const ISO_REGION_OF = Object.freeze(
  Object.entries(ISO_REGIONS).reduce((acc, [regName, segList]) => {
    for (const s of segList) acc[s] = regName;
    return acc;
  }, {})
);


// ── HIT / POP ISOLADO (Rodada B7) ───────────────────────────────────────────
// 11 segmentos-alvo (axiais + membros lateralizados). Agregados sem
// lateralidade (arms/legs/hands) FORA — não são alvo nem participam do teste
// de silêncio (evita dupla contagem com seus componentes).
//
// Semântica de detecção (ver detectHitIsolado):
//   (i)   pico de speed(S) na janela hitWinSec ≥ hitPeakMin
//   (ii)  pico está próximo do fim da janela (recente)
//   (iii) speed(S) no último frame < peak * hitDecayRatio (decaiu — impulso curto)
//   (iv)  ∀ seg' ∈ SEGS_HIT_ISOLADO, seg' ≠ S:
//           mean{ speed(seg') sobre hitWinSec } < hitSilenceFloor
//         Silêncio ESTRITO — hit não admite transporte rígido de filhos.
//
// Cooldown: SEPARADO POR SUBTIPO (D7.a). Key: '__sub:iso_hit_<seg>'.
// Duração: hitCooldownSec (< cooldownSec global) — permite rajadas em segmentos
// distintos. Rajadas no MESMO segmento respeitam hitCooldownSec entre eventos.

const SEGS_HIT_ISOLADO = Object.freeze([
  'head', 'torso', 'hips',
  'shoulder_left', 'shoulder_right',
  'arms_left',     'arms_right',
  'hand_left',     'hand_right',
  'legs_left',     'legs_right'
]);

// Mapeamento seg-alvo → subtipo emitido.
const HIT_SEGMENT_TO_SUBTYPE = Object.freeze({
  head:           'iso_hit_head',
  torso:          'iso_hit_torso',
  hips:           'iso_hit_hips',
  shoulder_left:  'iso_hit_shoulder_left',
  shoulder_right: 'iso_hit_shoulder_right',
  arms_left:      'iso_hit_arm_left',
  arms_right:     'iso_hit_arm_right',
  hand_left:      'iso_hit_hand_left',
  hand_right:     'iso_hit_hand_right',
  legs_left:      'iso_hit_leg_left',
  legs_right:     'iso_hit_leg_right'
});

// ── WAVE SEQUENCIAL POR CADEIA (Rodada B8) ──────────────────────────────────
// Cadeias anatômicas ordenadas do EFETOR TERMINAL (mão) até a RAIZ (quadril),
// seguindo o percurso natural de uma body wave que se propaga do periférico
// para o axial. detectWaveSequencialMembro exige picos de speed
// MONOTONICAMENTE crescentes no tempo ao longo desta ordem, com lag mínimo
// entre picos consecutivos (waveSeqLagMinFrames).
//
// Duas cadeias INDEPENDENTES — podem coexistir no mesmo frame (wave bilateral).
// Cooldown por-subtipo via infra B7 (keys '__sub:wave_cadeia_esq' e
// '__sub:wave_cadeia_dir'), duração waveSeqCooldownSec.
//
// Observação sobre a raiz: torso e hips fazem parte de AMBAS as cadeias — uma
// wave esquerda que atinge o torso/hips também é picada pela wave direita se
// naquele frame houver pico coincidente do lado direito. Isso é aceito por
// design (evento fisicamente bilateral); a detecção monotônica exige que os
// picos do LADO INICIAL cheguem primeiro, então wave bilateral genuína dispara
// ambos os subtipos, enquanto wave unilateral só dispara o lado dominante.

const WAVE_CHAIN_LEFT  = Object.freeze(['hand_left',  'arms_left',  'shoulder_left',  'torso', 'hips']);
const WAVE_CHAIN_RIGHT = Object.freeze(['hand_right', 'arms_right', 'shoulder_right', 'torso', 'hips']);

// Mapeamento chain-id → { chain, subtipo }. Consumido pelo loop em processFrame.
const WAVE_CHAINS = Object.freeze([
  Object.freeze({ id: 'esq', chain: WAVE_CHAIN_LEFT,  subtipo: 'wave_cadeia_esq' }),
  Object.freeze({ id: 'dir', chain: WAVE_CHAIN_RIGHT, subtipo: 'wave_cadeia_dir' })
]);


// ── ISOLAÇÃO ANGULAR (Rodada B9) ────────────────────────────────────────────
// 6 juntas-alvo (cotovelo, punho, ombro por lado). Consome jointAngles do
// snapshot (populado por explosionCalculator a partir de landmarks MediaPipe
// Pose). Semântica: mudança angular consistente numa junta com silêncio das
// regiões anatômicas NÃO-participantes (reusa ISO_REGIONS/ISO_REGION_OF B6).
//
// Escopo restrito a MEMBROS SUPERIORES. Dedos individuais fora do escopo
// (MediaPipe Pose não expõe articulações de falanges). Ângulos posturais do
// tronco/cabeça/cintura escapular NÃO são cobertos aqui — se necessário no
// futuro, adicionar como rodada posterior.

const ANG_JOINTS = Object.freeze([
  'elbow_left', 'elbow_right',
  'wrist_left', 'wrist_right',
  'shoulder_left', 'shoulder_right'
]);

const ANG_JOINT_TO_SUBTYPE = Object.freeze({
  elbow_left:     'iso_ang_elbow_left',
  elbow_right:    'iso_ang_elbow_right',
  wrist_left:     'iso_ang_wrist_left',
  wrist_right:    'iso_ang_wrist_right',
  shoulder_left:  'iso_ang_shoulder_left',
  shoulder_right: 'iso_ang_shoulder_right'
});

// Segmento representativo de cada junta (para resolver a região via ISO_REGION_OF).
// Escolha do segmento: o mais próximo do EFETOR da junta na cadeia anatômica —
//   elbow_L    → arms_left    (o braço vs. hip)
//   wrist_L    → hand_left    (a mão vs. antebraço)
//   shoulder_L → shoulder_left (o ombro vs. tronco)
// Todos os segmentos-representativos das juntas de UM LADO caem na mesma REGIÃO
// (upper_left ou upper_right). Portanto o teste de silêncio para juntas do
// mesmo braço usa a mesma partição de regiões.
const ANG_JOINT_TO_REGION_SEG = Object.freeze({
  elbow_left:     'arms_left',
  elbow_right:    'arms_right',
  wrist_left:     'hand_left',
  wrist_right:    'hand_right',
  shoulder_left:  'shoulder_left',
  shoulder_right: 'shoulder_right'
});


// ── ISOLAÇÃO COM BASE ESTÁVEL (Rodada B10) ──────────────────────────────────
// Categoria 5 da taxonomia: regime SUSTENTADO com uma metade do corpo em
// silêncio e a outra ativa por janela contínua. Diferente das rodadas B6/B7/
// B8/B9 (eventos pontuais ou impulsivos), B10 detecta a POSTURA de operar
// com base fixa por segundos consecutivos — janela mais longa (baseWinSec
// ~1.5s).
//
// Partição do corpo em duas metades DISJUNTAS (não reusa ISO_REGIONS porque
// hips e torso pertencem à mesma região axial em B6 mas precisam estar em
// metades DIFERENTES aqui: hips participa da BASE, torso participa da parte
// superior).
//
// BASE_SEGS_UPPER: head + torso + membros superiores (cintura escapular +
// braços + mãos, esq e dir). Todos são candidatos a "parte ativa" na
// modalidade base_estavel_superior (pernas plantadas, tronco/braços movem).
//
// BASE_SEGS_LOWER: hips + pernas (esq e dir). Todos são candidatos a "base"
// na modalidade superior E a "parte ativa" na modalidade inferior.
//
// Agregados sem lateralidade (arms/legs/hands) NÃO participam — evita dupla
// contagem com componentes lateralizados.

const BASE_SEGS_UPPER = Object.freeze([
  'head', 'torso',
  'shoulder_left', 'shoulder_right',
  'arms_left',     'arms_right',
  'hand_left',     'hand_right'
]);

const BASE_SEGS_LOWER = Object.freeze([
  'hips',
  'legs_left', 'legs_right'
]);

// Modalidades (MUTEX natural — não podem coexistir por definição):
//   • base_estavel_superior: LOWER todo silencioso, algum UPPER ativo
//   • base_estavel_inferior: UPPER todo silencioso, algum LOWER ativo
const BASE_MODES = Object.freeze([
  Object.freeze({
    id: 'superior',
    subtipo: 'iso_base_estavel_superior',
    silentSegs: BASE_SEGS_LOWER,   // base plantada
    activeSegs: BASE_SEGS_UPPER    // parte ativa
  }),
  Object.freeze({
    id: 'inferior',
    subtipo: 'iso_base_estavel_inferior',
    silentSegs: BASE_SEGS_UPPER,   // superior parada
    activeSegs: BASE_SEGS_LOWER    // parte ativa
  })
]);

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

// Rodada 12 — Exclusão de density CONDICIONAL POR FUNDAMENTO (escopo reduzido).
// Rationale atualizado: 'linear' opera apenas sobre {arms, legs} (decisões
// 1.a/2.a/3). Os demais agregados globais (hands, torso, hips) e agregados
// lateralizados permanecem vetados. 'circulares' também deixa de admitir
// {torso, hips} (decisão 3) além do veto histórico a {arms, legs, hands}.
//
// Semântica: EXCLUDE_BY_FUND[f] é o set de segmentos vetados AO REPORTAR
// (não à detecção). O loop de classifyShape passa a chamar o classificador
// para todos os segmentos; a filtragem ocorre em getReport, e o veto agora
// depende do fundamento retornado.
//
// Dupla proteção para 'linear' (decisão 4.b): SEGS_LINEAR restringe no gate
// de classifyShape; EXCLUDE_BY_FUND.linear vale como veto defensivo redundante
// no report — se alguma regressão futura reintroduzir 'hands'/'torso'/'hips'
// em SEGS_LINEAR sem revisar este set, o report ainda descartará esses
// segmentos, evitando vazamento silencioso.
const EXCLUDE_BY_FUND = Object.freeze({
  balancos:   new Set(['arms', 'legs', 'hands']),
  circulares: new Set(['arms', 'legs', 'hands', 'torso', 'hips']),
  ondulacoes: new Set(['arms', 'legs', 'hands']),
  pulsos:     new Set(['arms', 'legs', 'hands']),
  isolacoes:  new Set(['arms', 'legs', 'hands']),
  caminhadas: new Set(['arms', 'legs', 'hands']),
  torcoes:    new Set(['arms', 'legs', 'hands']),
  linear:     new Set(['hands','torso', 'hips'])   // ← veto defensivo (decisão 4.b)
});

// Alias retrocompat: mantém o Set legado exportado para consumidores externos
// (harnesses, testes) que possam ter capturado a referência antiga. Representa
// o "veto default" — válido para todos os fundamentos exceto linear.
const SEGS_EXCLUDE_FROM_DENSITY = Object.freeze(new Set(['arms', 'legs', 'hands']));

// ── Rodada M1 (mobile-viable): layout compacto de entry.raw ─────────────────
// Float32Array por frame — reduz footprint de ~700 → ~232 bytes/frame vs.
// objeto V8, e habilita transferência 0-copy para Web Worker se necessário.
// Offsets fixos: alteração da ordem de SEGMENTS quebra o layout.
const N_SEG = SEGMENTS.length;  // 14 na versão atual
const RAW_LAYOUT = Object.freeze({
  speeds:      0,           // [0 .. N_SEG-1]
  vy:          N_SEG,       // [N_SEG .. 2*N_SEG-1]
  vx:          2 * N_SEG,   // [2*N_SEG .. 3*N_SEG-1]
  torsoMidY:   3 * N_SEG,       // escalar postural
  kneeMean:    3 * N_SEG + 1,
  torsoKneeD:  3 * N_SEG + 2,
  hipCx:       3 * N_SEG + 3, hipCy: 3 * N_SEG + 4,
  shCx:        3 * N_SEG + 5, shCy: 3 * N_SEG + 6,
  footVy:      3 * N_SEG + 7,
  // proxies (11 escalares)
  z_dev_ht:    3 * N_SEG + 8,  z_dev_th:    3 * N_SEG + 9,
  conf_z_ht:   3 * N_SEG + 10, conf_z_th:   3 * N_SEG + 11,
  rot_mag_sh:  3 * N_SEG + 12, rot_mag_hp:  3 * N_SEG + 13,
  rot_mag_ce:  3 * N_SEG + 14, conf_rot_ce: 3 * N_SEG + 15,
  twist_asym:  3 * N_SEG + 16, conf_twist:  3 * N_SEG + 17,
  posture_v:   3 * N_SEG + 18,  // 1.0 = vertical, 0.0 = horizontal
  // Rodada B11 — canais bilaterais orientados (SpatialProxyLayer L139-153).
  // Consumidos por detectGiro para discriminação giro-vs-torção-em-bloco.
  bi_sign_sh:  3 * N_SEG + 19, bi_sign_hp:  3 * N_SEG + 20,
  bi_conf_sh:  3 * N_SEG + 21, bi_conf_hp:  3 * N_SEG + 22,
  // ângulos articulares (6 juntas — ANG_JOINTS)
  ang0:        3 * N_SEG + 23,  // elbow_left
  ang1:        3 * N_SEG + 24,  // elbow_right
  ang2:        3 * N_SEG + 25,  // wrist_left
  ang3:        3 * N_SEG + 26,  // wrist_right
  ang4:        3 * N_SEG + 27,  // shoulder_left
  ang5:        3 * N_SEG + 28,  // shoulder_right
  // Rodada B12 — proxies coronais (SpatialProxyLayer L165-169). Consumidos
  // por detectWavePropaganteCoronal. Adicionados APÓS ang5 para preservar
  // TODOS os offsets pré-B12 (RAW_NULL/isNull, ang0-ang5, bilateral, etc.
  // permanecem intactos — não breaking para replay de dados serializados
  // pré-B12 desde que o consumidor tolere z_dev_lat_* ausentes = 0).
  z_dev_lat_ht:  3 * N_SEG + 29, z_dev_lat_th:  3 * N_SEG + 30,
  conf_z_lat_ht: 3 * N_SEG + 31, conf_z_lat_th: 3 * N_SEG + 32,
  SIZE:        3 * N_SEG + 33   // total = 75 floats (~300 bytes/frame)
});
// Sentinela para "valor ausente" (Float32Array não admite null).
const RAW_NULL = -1e30;

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de

// Parâmetros default — todos em unidades físicas (segundos, magnitudes de
// velocidade normalizada por bodyScale, cosseno). fps converte para frames em
// runtime via secToFrames.
const DEFAULTS = Object.freeze({
  bufferSec:       2.5,
  // ── Rodada M1: replay range-aware ────────────────────────────────────────
  // false (default) — getReport com sub-range apenas FILTRA a timeline global
  //                   (contagens herdam cooldowns e percentis do pré-range).
  //                   Zero overhead de memória/CPU. Recomendado para vídeos
  //                   longos em dispositivos constrangidos quando o usuário
  //                   nunca seleciona sub-range.
  // true            — cada entry.raw é materializado (Float32Array 268 bytes)
  //                   e getReport com sub-range REPROCESSA o intervalo em
  //                   instância descartável (contagens causalmente contidas
  //                   no range). Overhead: ~1.25 MB / 3 min de vídeo + latência
  //                   por consulta (~30–200 ms para ranges ≤ 15 s em mobile).
  enableRangeReplay: false,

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
  //     APENAS torso e joelho podem DISPARAR eventos (transição de estado).
  //     O sinal de peso (Rodada B15) participa da COMPOSIÇÃO do veredicto do
  //     evento já disparado, mas nunca o dispara sozinho.
  //
  //   COMPOSIÇÃO POR VOTO DE MAIORIA (Rodada B15) — substitui a lógica de
  //   concordância binária ± tie-breaker:
  //     Cada um de {torso, joelho, peso} contribui com 0 ou 1 voto:
  //       • torso vota SE transicionou neste frame (torsoVerdict ≠ null)
  //       • joelho vota SE transicionou neste frame (kneeVerdict ≠ null)
  //       • peso vota SEMPRE que _classifyWeight retornar ≠ 'neutro'/null
  //         (não exige transição — o sinal de peso é de estado, não de evento)
  //     Vence o subtipo com mais votos. Empate (1-1-0, exclusivamente quando
  //     torso ↔ joelho discordam E peso indisponível) recorre ao tie-breaker
  //     por torsoToKneeDist (decisão #5, preservado):
  //       dist atual < mediana rolling do buffer  →  aterrado vence
  //       dist atual > mediana rolling do buffer  →  suspenso vence
  //
  //   FALLBACK sob oclusão (decisão #7 ≡ #5):
  //     kneeAngle indisponível (perna(s) ocluída(s))  →  torso + peso decidem
  //     torsoMidY indisponível (ombros/quadris)       →  joelho decide sozinho
  //                                                      (peso também fica
  //                                                       indisponível — ay é
  //                                                       derivado de torsoMidY)
  //     torsoToKneeDist indisponível                  →  em 1-1-0, evento é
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

  // ── SINAL DE PESO (Rodada B15) ────────────────────────────────────────────
  // Complementa os sinais de POSTURA (torsoMidY, kneeAngle) com um sinal de
  // DIREÇÃO DE PESO derivado da aceleração vertical axial (ay ≈ 2ª diferença
  // de torsoMidY). Convenção MediaPipe (Y cresce para baixo):
  //   ay < 0  →  aceleração aponta p/ CIMA  →  GRF > peso  →  peso CARREGANDO  →  aterrado
  //   ay > 0  →  aceleração aponta p/ BAIXO →  GRF < peso  →  peso DESCARREGANDO →  suspenso
  // Usado por PosturalPulseTracker._classifyWeight como TERCEIRO VOTO na
  // composição (majority rule); NÃO dispara evento por si só.
  //
  // pulseWeightWindowSec — janela sobre _bufTorso para computar ay. Curta o
  //   bastante para capturar a fase local do evento (não a média longa da
  //   dança), longa o bastante para promediar o ruído da 2ª diferença.
  // pulseWeightAyMin — piso de |ayMediano| para caracterizar direção de peso
  //   inequívoca; abaixo disso o veredicto é 'neutro' (não vota). Unidade:
  //   (fração de altura de imagem) · s⁻². Bounce urbano típico deposita
  //   |ay| ≈ 1–5 nesta unidade; piso ~0.5 rejeita jitter estático.
  pulseWeightWindowSec: 0.20, /* CALIBRAR-B15: grade [0.10, 0.15, 0.20, 0.30]  */
  pulseWeightAyMin:     0.5,  /* CALIBRAR-B15: grade [0.2, 0.5, 1.0, 2.0]      */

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

  // ── balanços — filtro de arco posicional (Rodada B5) ─────────────────────
  // Opera sobre trajetória 2D do hipCenter / shoulderCenter do snapshot.postural.
  // Janela: arcWinSec (fixo, dentro do range [0.6, 1.2] pedido pelo usuário).
  // arcMinSamples: piso duro do sub-buffer para operar (protege classifier em
  // warm-up e após oclusão prolongada do par de quadris).
  // arcMinChordLen: comprimento mínimo do vetor (P0 → PN) para haver corda
  // significativa; abaixo disso, movimento é estacionário (nem arco nem reta).
  // arcSagittaMinAbs: |mean(dY)| / |chord| mínimo para o desvio da linha reta
  // caracterizar arco (adimensional; fração da corda).
  // arcXDominanceMin: piso de X-dominância posicional (Σ|Δx|/(Σ|Δx|+Σ|Δy|))
  // para caracterizar arco LATERAL (não bounce vertical).
  // arcTorsoCouplingMin: correlação de Pearson mínima entre trajetória Y do
  // tronco e Y dos hips na janela — evita subir balanço quando quadril arqueia
  // isoladamente sem carregar o tronco (assinatura de isolação, não balanço).
  // arcVetoPulseXDominanceMin: piso de X-dominância para o VETO de pulso
  // (mais agressivo que o gate de confirmação: só veta pulso quando o arco
  // é inequivocamente lateral).
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. Marcados CALIBRAR-B5 até validação
  // sobre clipes de sway/step-touch/rock rotulados.
  arcWinSec:                    0.9,   /* Decisão #1.c — janela do arco (0.6–1.2) */
  arcMinSamples:                18,    /* CALIBRAR-B5: piso ≈ 0.6s @30fps         */
  arcMinChordLen:               0.02,  /* CALIBRAR-B5: fração de altura de imagem */
  arcSagittaMinAbs:             0.08,  /* CALIBRAR-B5: sagitta ≥ 8% da corda      */
  arcXDominanceMin:             0.60,  /* CALIBRAR-B5: gate confirmação balanço   */
  arcTorsoCouplingMin:          0.40,  /* CALIBRAR-B5: Pearson tronco↔hips        */
  arcVetoPulseXDominanceMin:    0.70,  /* CALIBRAR-B5: gate veto pulso            */
  // arcExtremityBiasMin (Rodada B14): distância mínima da razão normalizada
  // extremityRatio = (yExt - yMin)/(yMax - yMin) em relação aos extremos
  // {0, 1} para caracterizar bias de extremidades inequívoco. Default 0.30
  // mantém simetria com o antigo piso de 30% do módulo da sagitta.
  //   extremityRatio ≤ arcExtremityBiasMin        → 'suspenso'
  //   extremityRatio ≥ 1 - arcExtremityBiasMin    → 'aterrado'
  //   caso contrário                              → 'neutro'
  arcExtremityBiasMin:          0.30,  /* CALIBRAR-B14: piso de bias extremidades */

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
  

  // ondulacoes canal propagante SAGITAL — body wave frontal via SpatialProxyLayer (Rodada 4)
  // Ambos z_dev_ht e z_dev_th devem cruzar propMagMin dentro de uma janela de
  // propWinSec, com confiança mínima propConfMin em ambos.
  propWinSec:      0.80,
  propMagMin:      0.06,
  propConfMin:     0.40,

  // ondulacoes canal propagante CORONAL — body wave lateral (Rodada B12)
  // Ambos z_dev_lat_ht e z_dev_lat_th devem cruzar propMagMinCoronal dentro de
  // uma janela de propWinSecCoronal, com confiança mínima propConfMinCoronal.
  // Iniciados IGUAIS aos sagitais mas isolados para calibração independente
  // sobre clipes de body wave lateral (waacking / vogue / dancehall side wave).
  propWinSecCoronal:   0.80, /* CALIBRAR-B12 */
  propMagMinCoronal:   0.06, /* CALIBRAR-B12 */
  propConfMinCoronal:  0.40, /* CALIBRAR-B12 */

  // ── WAVE SEQUENCIAL (Rodada B8) ──────────────────────────────────────────
  // (a) Refino de detectWavePropagante — lag temporal entre picos de z_dev_ht
  //     e z_dev_th. Coocorrência sem lag emite 'wave_propagante' (comportamento
  //     legado); coocorrência COM lag ≥ propLagMinFrames emite
  //     'wave_propagante_seq' (subtipo mais específico, MUTEX com o anterior).
  //
  //     propLagMinFrames — separação temporal mínima entre picos de z_dev_ht
  //     e z_dev_th (em frames). Grade: [2, 3, 4, 5]. A 30 fps, 2 frames ≈ 67ms,
  //     limite inferior de perceptibilidade de sequência em wave axial.
  //
  //     propLagMaxFrac   — fração máxima da janela em que o lag pode residir
  //     (evita "lag" espúrio quando um dos canais tem pico logo no início e o
  //     outro logo no fim — sem propagação genuína). Grade: [0.4, 0.5, 0.6, 0.7].
  //
  // (b) detectWaveSequencialMembro — cadeia de picos monotônicos ao longo de
  //     WAVE_CHAIN_LEFT/RIGHT. Emite wave_cadeia_esq / wave_cadeia_dir.
  //
  //     waveSeqWinSec       — janela de busca de picos por segmento na cadeia.
  //     Longa o suficiente para uma wave completa mão→quadril passar.
  //     Grade: [0.6, 0.8, 1.0, 1.2].
  //
  //     waveSeqPeakMin      — pico mínimo de speed por segmento. Todos os
  //     segmentos da cadeia devem cruzar este piso na janela.
  //     Grade: [0.05, 0.08, 0.10, 0.15].
  //
  //     waveSeqLagMinFrames — separação temporal mínima entre picos consecutivos
  //     (garante SEQUÊNCIA, não coocorrência simultânea). Grade: [1, 2, 3, 4].
  //
  //     waveSeqCooldownSec  — cooldown POR-SUBTIPO das cadeias (D8.c + infra B7).
  //     Menor que cooldownSec global para permitir waves sucessivas.
  //     Grade: [0.30, 0.50, 0.80, 1.00].
  //
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. Marcados CALIBRAR-B8 até validação
  // sobre clipes de body wave / arm wave / bilateral wave rotulados.
  propLagMinFrames:    2,    /* CALIBRAR-B8 */
  propLagMaxFrac:      0.60, /* CALIBRAR-B8 */
  // Rodada B12 — lag coronal isolado para calibração independente.
  propLagMinFramesCoronal:   2,    /* CALIBRAR-B12 */
  propLagMaxFracCoronal:     0.60, /* CALIBRAR-B12 */
  waveSeqWinSec:       0.80, /* CALIBRAR-B8 */
  waveSeqPeakMin:      0.08, /* CALIBRAR-B8 */
  waveSeqLagMinFrames: 2,    /* CALIBRAR-B8 */
  waveSeqCooldownSec:  0.50, /* CALIBRAR-B8 */

  // ── ISOLAÇÃO ANGULAR (Rodada B9) ─────────────────────────────────────────
  // Detecção de isolação por mudança de ângulo articular (categoria 4: tutting
  // grosso — cotovelo/punho/ombro). Consome jointAngles do snapshot.
  //
  //   angWinSec       — janela de análise angular. Determina o intervalo
  //                     temporal sobre o qual a variação angular é medida
  //                     (max−min do buffer). Grade: [0.3, 0.5, 0.7, 1.0].
  //   angDeltaMin     — mudança angular MÍNIMA (em GRAUS) no buffer para
  //                     considerar movimento angular ativo. Grade: [10, 15, 20, 30].
  //   angCooldownSec  — cooldown POR-SUBTIPO (D7.a + infra B7). Cada junta tem
  //                     timer independente. Grade: [0.20, 0.30, 0.40, 0.50].
  //   angBufferFrames — capacidade máxima do buffer angular por junta. Igual
  //                     a secToFrames(angWinSec, fps) na inicialização.
  //
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. Marcados CALIBRAR-B9 até validação
  // sobre clipes de tutting (elbow flex/ext, wrist flex/ext, arm raise/lower).
  angWinSec:      0.50, /* CALIBRAR-B9 */
  angDeltaMin:    15,   /* CALIBRAR-B9 — graus */
  angCooldownSec: 0.30, /* CALIBRAR-B9 */

  // ── ISOLAÇÃO COM BASE ESTÁVEL (Rodada B10) ───────────────────────────────
  // Regime SUSTENTADO: uma metade do corpo silenciosa, a outra ativa, por
  // janela contínua (~1.5s). Difere das rodadas anteriores (eventos pontuais).
  //
  //   baseWinSec         — janela de sustentação. Deve ser LONGA para capturar
  //                        regime, não flutuações instantâneas. Grade:
  //                        [1.0, 1.5, 2.0, 2.5].
  //   baseSilenceFloor   — piso de silêncio dos segmentos da metade INATIVA.
  //                        Aplicado a TODOS os segmentos processáveis da metade
  //                        (silêncio ESTRITO). Mais tolerante que isolSpeedFloor
  //                        (movimento residual da base em pé é fisiológico).
  //                        Grade: [0.010, 0.015, 0.020, 0.025].
  //   baseActiveMin      — piso de atividade da metade ATIVA (max sobre segs).
  //                        Ao menos UM segmento da metade ativa deve cruzar
  //                        este piso — sem isso, corpo inteiro parado (freeze
  //                        total), não configura base estável. Grade:
  //                        [0.030, 0.050, 0.070, 0.100].
  //   baseCooldownSec    — cooldown POR-SUBTIPO (D7.a + infra B7). Longo para
  //                        não gerar spam durante regime prolongado — cada
  //                        entrada em base estável emite ~1 evento por período.
  //                        Grade: [1.0, 1.5, 2.0, 3.0].
  //
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. Marcados CALIBRAR-B10 até validação
  // sobre clipes de popping standing / footwork isolado / freezes de tronco.
  baseWinSec:       1.50,  /* CALIBRAR-B10 */
  baseSilenceFloor: 0.015, /* CALIBRAR-B10 */
  baseActiveMin:    0.05,  /* CALIBRAR-B10 */
  baseCooldownSec:  1.50,  /* CALIBRAR-B10 */

  // isolacoes — 3 subtipos axiais (Rodada 4/8) + 8 subtipos de membros (Rodada B6).
  // Cooldown agregado '__body' compartilhado por TODOS os 11 subtipos (decisão 5).
  //
  // AXIAIS (detectIsolationAxial, escopo head/torso/hips):
  //   Rodada 8 (D.3(a)) — isol_escapular renomeado de isol_axial. Semântica
  //   RELAXADA: não exige mais cos(vHead, vTorso) ≥ isolAxialCosMin. Passou a
  //   ser exclusivamente estrutural (tronco ativo, quadril parado).
  //     isol_escapular: torsoSpd ≥ isoMinSpeed AND hipsSpd < isolSpeedFloor
  //     isol_pelvica:   hipsSpd  ≥ isoMinSpeed AND torsoSpd < isolSpeedFloor
  //     isol_cefalica:  headSpd  ≥ isoMinSpeed AND torsoSpd < isolSpeedFloor
  //   isolAxialCosMin é RETIDO como MÉTRICA de tooltip (cosHT em metricas),
  //   NÃO é mais gate (D9.a). Valor mantido em 0.85 para permitir análise
  //   histórica cruzada entre rodadas <8 e ≥8 sob o mesmo critério numérico.
  //
  // MEMBROS (detectIsolationSegment, escopo SEGS_ISOLACOES_MEMBROS — Rodada B6):
  //   Guarda por REGIÃO ANATÔMICA (D3.b). Ver ISO_REGIONS / ISO_REGION_OF.
  //     (i)   speed(S)              ≥ isoMinSpeed
  //     (ii)  speed(PARENT_MAP[S])  < isolSpeedFloor
  //     (iii) ∀ R ≠ ISO_REGION_OF[S]: max{speed(seg ∈ R)} < isolSpeedFloor
  //   Reusa isoMinSpeed / isolSpeedFloor / isoWinSec (zero constantes novas).
  //
  // LEGADO: detectIsolation (função) — @deprecated, não chamada por processFrame.
  // isoCosMax retido apenas para retrocompat da assinatura da função legada.
    isoWinSec:       0.30,
  isoCosMax:       0.85,      // @deprecated — usado apenas por detectIsolation legado
  isoMinSpeed:     0.05,
  isolAxialCosMin: 0.85,      // MÉTRICA (não-gate desde Rodada 8) — cosHT em tooltip
  isolSpeedFloor:  0.025,     // "parado" = speed < isolSpeedFloor (metade de isoMinSpeed)

  // ── HIT / POP ISOLADO (Rodada B7) ────────────────────────────────────────
  // Detecção de contração rápida e localizada — pico curto de velocidade num
  // segmento com silêncio ESTRITO dos demais. Ver detectHitIsolado.
  //
  // ⚠ VALORES ABAIXO SÃO PROVISÓRIOS. Marcados CALIBRAR-B7 até validação
  // sobre clipes de chest pop / shoulder pop / hip hit / arm hit rotulados.
  //
  //   hitWinSec        — janela curta de busca do pico (~4-5 frames a 30fps).
  //                      Curta o suficiente para diluição por média ser mínima
  //                      (compare com isoWinSec=0.30 — hits desaparecem em janela
  //                      longa). Grade: [0.10, 0.15, 0.20, 0.25].
  //   hitPeakMin       — pico mínimo de speed no segmento-alvo. Bem acima de
  //                      isoMinSpeed (0.05) — hit é explosivo por definição.
  //                      Grade: [0.15, 0.20, 0.25, 0.35].
  //   hitDecayRatio    — no último frame da janela, speed deve ser 
  //                      peak * hitDecayRatio (impulso curto — decaiu após o pico).
  //                      Discrimina hit de aceleração sustentada. Grade: [0.4, 0.5, 0.6, 0.7].
  //   hitSilenceFloor  — piso de silêncio dos DEMAIS segmentos (mais restritivo
  //                      que isolSpeedFloor=0.025 — hit exige "quase nenhuma
  //                      transferência pro resto do corpo"). Grade: [0.02, 0.03, 0.04, 0.05].
  //   hitCooldownSec   — cooldown POR SUBTIPO (D7.a). Menor que cooldownSec
  //                      global (0.30) para permitir rajadas rápidas de hits em
  //                      segmentos distintos. Grade: [0.08, 0.12, 0.15, 0.20].
  //   hitPeakRecencyMin — fração mínima da janela em que o pico deve residir
  //                      (contando do fim). 0.5 = pico na segunda metade da
  //                      janela (recente). Impede detectar hit "antigo" que já
  //                      passou. Grade: [0.5, 0.6, 0.7].
  hitWinSec:         0.15, /* CALIBRAR-B7 */
  hitPeakMin:        0.25, /* CALIBRAR-B7 */
  hitDecayRatio:     0.60, /* CALIBRAR-B7 */
  hitSilenceFloor:   0.03, /* CALIBRAR-B7 */
  hitCooldownSec:    0.12, /* CALIBRAR-B7 */
  hitPeakRecencyMin: 0.60, /* CALIBRAR-B7 */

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

    // ── Discriminação giro vs torção-em-bloco (Rodada B11) ───────────────────
  // Ativados APENAS quando detectTorcao já identificou candidato bloco
  // (torc_bloco / torc_bloco_axial / torc_bloco_cefalico). Não afetam
  // torc_escapular / torc_pelvica / torc_cervical (torções internas).
  //
  // giroWinSec: janela para contar inversões de sinal bilateral.
  //   1.00s = 30 frames a 30fps — cobre giro típico urbano (0,5-1,5s) e
  //   permite capturar 2+ flips em um giro completo (uma inversão por 180°).
  // giroMinFlips: 2 inversões = ~360° cumulativos (revolução completa).
  //   1 flip (~180°) NÃO é suficiente — pode ser meia-volta lenta ou noise.
  // giroSignConfMin: largura bilateral ≥ 25% do P90 para considerar sinal
  //   confiável. Filtros perpendicularidade (fase ≈ 90°/270°) onde o sinal
  //   é ruidoso por definição.
  // giroMinRotMag: pelo menos um pico de encurtamento ≥ 0,35 na janela.
  //   Confirma que o cíngulo passou pela perpendicularidade — sem isto,
  //   uma sequência de posições oblíquas alternadas geraria flips falsos.
  // giroTwistMaxMean: |twist_asymmetry| média baixa — giro é em bloco
  //   (ombros e quadris sincronizados). Contrarotação real tem twist alto e
  //   NÃO é suprimida.
  giroWinSec:        1.00,
  giroMinFlips:      2,
  giroSignConfMin:   0.25,
  giroMinRotMag:     0.35,
  giroTwistMaxMean:  0.08,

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

  // ── SINAL DE PESO (Rodada B15) ────────────────────────────────────────────
  // Classifica a DIREÇÃO DO PESO no instante do evento a partir da aceleração
  // vertical axial (ay ≈ 2ª diferença de torsoMidY). Convenção MediaPipe
  // (Y cresce para baixo):
  //   ay < 0  →  aceleração p/ cima  →  GRF > peso  →  peso CARREGANDO   → 'aterrado'
  //   ay > 0  →  aceleração p/ baixo →  GRF < peso  →  peso DESCARREGANDO → 'suspenso'
  //
  // Usa apenas triplas (i-1, i, i+1) do _bufTorso com frameIdx CONSECUTIVOS
  // (gap === 1). Triplas com gap ≠ 1 são descartadas — a 2ª diferença precisa
  // de amostragem uniforme e a Rodada B4 permite gaps de oclusão no buffer
  // (push só ocorre em frames com torsoMidY válido). Mediana das ay válidas
  // como estimador robusto contra spikes de landmark.
  //
  // Retorna null se:
  //   • Menos de 3 amostras válidas no _bufTorso
  //   • Nenhuma tripla consecutiva na janela pulseWeightWindowSec
  // Retorna 'neutro' se |ayMediano| < pulseWeightAyMin (piso de ruído).
  //
  // Também retorna {ayMedian, samples} via propriedade lateral quando invocado
  // via _classifyWeightWithDiag — para exposição em metricas.
  _classifyWeight(currentFrameIdx) {
    const diag = this._classifyWeightWithDiag(currentFrameIdx);
    return diag ? diag.verdict : null;
  }

  _classifyWeightWithDiag(currentFrameIdx) {
    const b = this._bufTorso;
    if (b.length < 3) return null;
    const wFrames = secToFrames(this.params.pulseWeightWindowSec, this.fps);
    const idxLo = currentFrameIdx - wFrames;
    // Filtra a janela mantendo ordem cronológica (buffer já é FIFO).
    const slice = [];
    for (let i = 0; i < b.length; i++) {
      if (b[i].frameIdx >= idxLo && b[i].frameIdx <= currentFrameIdx) slice.push(b[i]);
    }
    if (slice.length < 3) return null;
    const ayArr = [];
    for (let i = 1; i < slice.length - 1; i++) {
      // Tripla consecutiva (gap===1 em ambos os lados) é pré-requisito da
      // 2ª diferença centrada em amostragem uniforme.
      if (slice[i].frameIdx === slice[i - 1].frameIdx + 1 &&
          slice[i + 1].frameIdx === slice[i].frameIdx + 1) {
        const ay = (slice[i + 1].v - 2 * slice[i].v + slice[i - 1].v) * this.fps * this.fps;
        if (Number.isFinite(ay)) ayArr.push(ay);
      }
    }
    if (ayArr.length === 0) return null;
    const ayMedian = median(ayArr);
    let verdict;
    if (Math.abs(ayMedian) < this.params.pulseWeightAyMin) verdict = 'neutro';
    else verdict = ayMedian < 0 ? 'aterrado' : 'suspenso';
    return { verdict, ayMedian, samples: ayArr.length };
  }

  static _weightStateToSubtipo(state) {
    if (state === 'aterrado') return 'pulso_aterrado';
    if (state === 'suspenso') return 'pulso_suspenso';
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
   * @param {number} frameIdx   frameIdx corrente do detector (para refratário,
   *                            para _classifyWeight, e para o veto de salto
   *                            downstream).
   * @returns {Object|null}     null (nenhum evento) OU
   *   {
   *     subtipo: 'pulso_aterrado' | 'pulso_suspenso',
   *     metricas: {
   *       torsoMidY, kneeAngleMean, torsoToKneeDist,
   *       torsoState, kneeState,
   *       torsoVerdict, kneeVerdict,
   *       // Rodada B15 — sinal de peso e composição por voto de maioria.
   *       weightState:      'aterrado'|'suspenso'|'neutro'|null,
   *       weightVerdict:    'pulso_aterrado'|'pulso_suspenso'|null,
   *       weightAyMedian:   number|null,  // (fração de altura de imagem)·s⁻²
   *       weightAySamples:  number,       // #triplas consecutivas usadas
   *       voteAterrado:     number,       // 0..3
   *       voteSuspenso:     number,       // 0..3
   *       composedVerdict, tieBreakerApplied, tieBreakerVerdict
   *     }
   *   }
   *
   * @param {Object|null} arcClassification  Rodada B5 — resultado de
   *   classifyArcTrajectory do frame corrente, ou null se indisponível.
   *   Quando presente com isArc=true E xDominance ≥ arcVetoPulseXDominanceMin,
   *   VETA o evento de pulso (arco lateral acentuado do quadril = balanço,
   *   não bounce). Ausente/null preserva comportamento B4 integralmente.
   */
  ingest(postural, frameIdx, arcClassification = null) {
    if (!postural || typeof postural !== 'object') return null;

    // ── Rodada B5 — VETO POR ARCO LATERAL ───────────────────────────────────
    // Aplicado no INÍCIO, antes de push de buffers e classificação, para não
    // poluir o histórico de estados com transições que seriam vetadas depois.
    // Nota: veto NÃO reseta estados internos — se o arco cessar em frames
    // subsequentes, o tracker retoma naturalmente com os buffers preservados.
    if (arcClassification
        && arcClassification.isArc === true
        && arcClassification.xDominance >= this.params.arcVetoPulseXDominanceMin) {
      return null;
    }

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

        // Composição dos verdicts (Rodada B15 — voto de maioria com sinal de peso).
    // Torso e joelho votam APENAS se transicionaram neste frame (semântica B4
    // preservada). Peso vota SEMPRE que _classifyWeight retornar ≠ 'neutro'/null
    // (sinal de estado, não de evento) — mas nunca dispara evento sozinho.
    const torsoVerdict = torsoIsEvent
      ? PosturalPulseTracker._torsoStateToSubtipo(currTorsoState) : null;
    const kneeVerdict  = kneeIsEvent
      ? PosturalPulseTracker._kneeStateToSubtipo(currKneeState) : null;

    // Sinal de peso — calculado após passar refratário. weightDiag preserva
    // ayMedian e sample count para diagnóstico downstream.
    const weightDiag    = this._classifyWeightWithDiag(frameIdx);
    const weightState   = weightDiag ? weightDiag.verdict : null;
    const weightVerdict = PosturalPulseTracker._weightStateToSubtipo(weightState);

    // Voto de maioria. Contabiliza apenas verdicts não-nulos.
    let nAterrado = 0, nSuspenso = 0;
    for (const v of [torsoVerdict, kneeVerdict, weightVerdict]) {
      if (v === 'pulso_aterrado')      nAterrado++;
      else if (v === 'pulso_suspenso') nSuspenso++;
    }

    let composedVerdict   = null;
    let tieBreakerApplied = false;
    let tieBreakerVerdict = null;

    if (nAterrado === 0 && nSuspenso === 0) {
      // Impossível pelo guard `!torsoIsEvent && !kneeIsEvent` acima
      // (pelo menos um verdict transicional existe). Belt-and-suspenders.
      return null;
    } else if (nAterrado > nSuspenso) {
      composedVerdict = 'pulso_aterrado';
    } else if (nSuspenso > nAterrado) {
      composedVerdict = 'pulso_suspenso';
    } else {
      // Empate — configurável apenas como 1-1 com peso indisponível
      // (weightVerdict === null). Cenário 1-1-1 é aritmeticamente impossível
      // com 2 outcomes: peso sempre desempata quando presente. Fallback ao
      // tie-breaker legado por torsoToKneeDist (semântica B4 #5 preservada).
      tieBreakerApplied = true;
      const tb = this._tieBreak(torsoToKneeDist);
      if (tb === 'aterrado')       { tieBreakerVerdict = 'pulso_aterrado'; composedVerdict = 'pulso_aterrado'; }
      else if (tb === 'suspenso')  { tieBreakerVerdict = 'pulso_suspenso'; composedVerdict = 'pulso_suspenso'; }
      else {
        // Tie-breaker indisponível → descarta evento (semântica B4 preservada).
        return null;
      }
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
        // Rodada B15 — sinal de peso e tally dos votos.
        weightState:       weightState,       // 'aterrado'|'suspenso'|'neutro'|null
        weightVerdict:     weightVerdict,     // 'pulso_aterrado'|'pulso_suspenso'|null
        weightAyMedian:    weightDiag ? weightDiag.ayMedian : null,
        weightAySamples:   weightDiag ? weightDiag.samples  : 0,
        voteAterrado:      nAterrado,
        voteSuspenso:      nSuspenso,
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

// ── CLASSIFICADOR DE ARCO POSICIONAL (Rodada B5 / semântica revista em B14) ──
// Opera sobre um buffer rolling de {t, hipCenter:{x,y}, shoulderCenter:{x,y}}.
// Retorna { isArc, verticalBias, xDominance, sagittaNormAbs, sagittaSignedMean,
// extremityRatio, torsoCoupling, chordLen, samples } ou null.
//
// SEMÂNTICA (respeita MediaPipe Y cresce para baixo) — Rodada B14:
//   Determinante do verticalBias passou a ser a POSIÇÃO DAS EXTREMIDADES
//   (P0 e PN) dentro da amplitude vertical [yMin, yMax] observada na janela,
//   não mais o sinal da sagitta dos pontos intermediários.
//
//   yExt = (P0.y + PN.y) / 2
//   extremityRatio = (yExt - yMin) / (yMax - yMin)   ∈ [0, 1]
//
//   verticalBias = 'suspenso' quando extremityRatio ≤ arcExtremityBiasMin
//                             (extremidades no TOPO da amplitude → dançarino
//                             ancorado alto; meio do arco desceu → concavidade ∪).
//   verticalBias = 'aterrado' quando extremityRatio ≥ 1 - arcExtremityBiasMin
//                             (extremidades no FUNDO da amplitude → ancorado
//                             baixo; meio do arco subiu → concavidade ∩).
//   verticalBias = 'neutro'   caso contrário (extremidades sem agrupamento
//                             claro no topo nem no fundo — inclui S-arcs
//                             assimétricos e arcos com amplitude Y degenerada).
//
// NOTA: sagittaSignedMean / sagittaAbsMean / sagittaNormAbs seguem computados;
//   sagittaNormAbs permanece integrando o gate isArc ("existe arco?").
//   Só a DERIVAÇÃO de verticalBias mudou de fonte. A INVERSÃO de rótulos
//   frente à Rodada B5 (∪ era 'aterrado', agora 'suspenso'; ∩ era 'suspenso',
//   agora 'aterrado') é intencional — reflete a semântica coreográfica de
//   ancoragem: a posição de repouso (extremidades) caracteriza o balanço.
//
// GATE isArc: sagittaNormAbs ≥ arcSagittaMinAbs AND xDominance ≥ arcXDominanceMin
//             AND torsoCoupling ≥ arcTorsoCouplingMin AND chordLen ≥ arcMinChordLen
//             AND verticalBias !== 'neutro'.
//             Falha em qualquer gate ⇒ isArc=false (mas ainda retorna métricas
//             para diagnóstico downstream — não retorna null).
//
// RETORNO null: buffer com menos de arcMinSamples entradas VÁLIDAS
// (hipCenter !== null) na janela arcWinSec. Consumidores devem tratar null como
// "sem veredicto" (backward-compat: preserva comportamento pré-B5).
function classifyArcTrajectory(trajBuf, fps, p, tCurrent) {
  if (!Array.isArray(trajBuf) || trajBuf.length === 0) return null;
  const winSec = p.arcWinSec;
  // Slice temporal por t (não por índice): janela [tCurrent - winSec, tCurrent].
  // Robusto a frames skipped (postureGuard) que não incrementam trajBuf mas
  // incrementam frameIndex.
  const tLo = tCurrent - winSec;
  const slice = [];
  for (let i = trajBuf.length - 1; i >= 0; i--) {
    const e = trajBuf[i];
    if (e.t < tLo) break;
    slice.push(e);
  }
  slice.reverse();
  // Filtra amostras sem hipCenter válido (oclusão parcial durante a janela).
  const valid = slice.filter(e => e.hipCenter && Number.isFinite(e.hipCenter.x) && Number.isFinite(e.hipCenter.y));
  if (valid.length < p.arcMinSamples) return null;

  const N = valid.length;
  const P0 = valid[0].hipCenter;
  const PN = valid[N - 1].hipCenter;
  const cX = PN.x - P0.x, cY = PN.y - P0.y;
  const chordLen = Math.hypot(cX, cY);

  // Se corda é degenerada, ainda computa métricas mas força isArc=false.
  const chordOk = chordLen >= p.arcMinChordLen;

  // Interpolação linear parametrizada por t=i/(N-1); desvio Y de cada ponto
  // intermediário à corda. Extremos (i=0 e i=N-1) têm desvio zero por construção
  // — excluídos da média para evitar diluição do sinal.
  let sumDy = 0, sumAbsDy = 0, midCount = 0;
  const dyArr = [];
  for (let i = 1; i < N - 1; i++) {
    const ti = i / (N - 1);
    const lineY = P0.y + ti * cY;
    const dy = valid[i].hipCenter.y - lineY;
    sumDy += dy;
    sumAbsDy += Math.abs(dy);
    dyArr.push(dy);
    midCount++;
  }
  const sagittaSignedMean = midCount > 0 ? sumDy / midCount : 0;
  const sagittaAbsMean    = midCount > 0 ? sumAbsDy / midCount : 0;
  const sagittaNormAbs    = chordLen > 1e-9 ? sagittaAbsMean / chordLen : 0;

  // X-dominância POSICIONAL (não velocitária): soma |Δx| e |Δy| entre frames
  // consecutivos VÁLIDOS. Adimensional em [0.5, 1].
  let sumAbsDx = 0, sumAbsDyIncr = 0;
  for (let i = 1; i < N; i++) {
    sumAbsDx     += Math.abs(valid[i].hipCenter.x - valid[i - 1].hipCenter.x);
    sumAbsDyIncr += Math.abs(valid[i].hipCenter.y - valid[i - 1].hipCenter.y);
  }
  const denomInc = sumAbsDx + sumAbsDyIncr;
  const xDominance = denomInc > 1e-9 ? sumAbsDx / denomInc : 0;

  // Acoplamento tronco↔hips: correlação de Pearson entre séries Y (só sobre
  // amostras com shoulderCenter também válido). Se insuficiente, torsoCoupling=0
  // e o gate de confirmação de balanço falha (conservador).
  let torsoCoupling = 0;
  const paired = valid.filter(e => e.shoulderCenter && Number.isFinite(e.shoulderCenter.y));
  if (paired.length >= p.arcMinSamples) {
    const ys_h = paired.map(e => e.hipCenter.y);
    const ys_s = paired.map(e => e.shoulderCenter.y);
    const M = paired.length;
    const meanH = ys_h.reduce((a, b) => a + b, 0) / M;
    const meanS = ys_s.reduce((a, b) => a + b, 0) / M;
    let num = 0, denH = 0, denS = 0;
    for (let i = 0; i < M; i++) {
      const dh = ys_h[i] - meanH, ds = ys_s[i] - meanS;
      num  += dh * ds;
      denH += dh * dh;
      denS += ds * ds;
    }
    const den = Math.sqrt(denH * denS);
    torsoCoupling = den > 1e-9 ? num / den : 0;
  }

    // ── verticalBias por EXTREMIDADES (Rodada B14) ───────────────────────────
  // Determinante: posição da média das extremidades (P0, PN) dentro da
  // amplitude vertical [yMin, yMax] observada na janela. Substitui a lógica
  // de sagitta como fonte do rótulo (a sagitta segue como GATE de isArc via
  // arcSagittaMinAbs, mas não define mais o SENTIDO do balanço).
  //
  // yRange degenerada (< 1e-9) força 'neutro' — dividir por ~0 produziria
  // extremityRatio ∈ {NaN, ±Inf}. Cenário só ocorre em arcos essencialmente
  // planos em Y, que também falhariam o gate arcSagittaMinAbs (sagittaNormAbs
  // baixa) — o guard aqui é belt-and-suspenders.
  let yMin =  Infinity, yMax = -Infinity;
  for (let i = 0; i < N; i++) {
    const y = valid[i].hipCenter.y;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  const yExt  = (P0.y + PN.y) / 2;
  const yRng  = yMax - yMin;
  let extremityRatio = 0.5;  // neutro por default (evita NaN em yRng degenerado)
  let verticalBias   = 'neutro';
  if (yRng > 1e-9) {
    extremityRatio = (yExt - yMin) / yRng;
    if      (extremityRatio <= p.arcExtremityBiasMin)         verticalBias = 'suspenso';
    else if (extremityRatio >= 1 - p.arcExtremityBiasMin)     verticalBias = 'aterrado';
    // faixa intermediária (arcExtremityBiasMin, 1 - arcExtremityBiasMin)
    // permanece 'neutro'.
  }

  const isArc =
    chordOk &&
    sagittaNormAbs >= p.arcSagittaMinAbs &&
    xDominance     >= p.arcXDominanceMin &&
    torsoCoupling  >= p.arcTorsoCouplingMin &&
    verticalBias   !== 'neutro';

  return {
    isArc, verticalBias, xDominance,
    sagittaNormAbs, sagittaSignedMean, torsoCoupling,
    // Rodada B14 — nova métrica exposta para diagnóstico / tooltip.
    // Range [0, 1]: 0 = extremidades no topo (suspenso), 1 = no fundo (aterrado).
    extremityRatio,
    chordLen, samples: N
  };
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
//
// Rodada B5 — 6º parâmetro `arcClassification` opcional (resultado de
// classifyArcTrajectory ou null). Semântica APENAS no ramo 'balancos':
//   • arcClassification === null              → comportamento B4 (subtipo=null).
//   • arcClassification.isArc === true        → se seg ∈ {hips, torso}, atribui
//                                                subtipo conforme verticalBias.
//                                                Demais segmentos: subtipo=null.
//   • arcClassification.isArc === false E     → Rodada B14.2: avaliar gate de
//     seg ∈ {hips, torso}                       RETILINEARIDADE
//                                                (xDominance < arcXDominanceMin
//                                                OU sagittaNormAbs 
//                                                arcSagittaMinAbs). Se passa,
//                                                atribui subtipo 'balanco_linear'.
//                                                Se falha (arco falhou por outro
//                                                motivo — torsoCoupling, verticalBias
//                                                'neutro' com geometria arqueada,
//                                                chordLen), REJEITA (retorna null,
//                                                comportamento B14). Demais
//                                                segmentos: subtipo=null.
// Circulares/ondulacoes/linear IGNORAM arcClassification (não é o escopo).
function classifyShape(velBuf, seg, fps, p, vetoBalancos = null, arcClassification = null) {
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
          // ── Rodada B5 — arbitragem por arco posicional para seg axiais ───
          // hips/torso são âncoras do gesto corporal; se o classifier de arco
          // está disponível, ele arbitra atribuição de subtipo E rejeição.
          // shoulder_*/hand_* mantêm comportamento B4 (subtipo=null; nunca
          // rejeitados por arcClassification).
          const isAxialAnchor = (seg === 'hips' || seg === 'torso');
          let subtipo = null;
          const metricas = { zx, zy, curvFlips, dominance, meanSpeed: meanSp };
                    if (arcClassification && isAxialAnchor) {
            if (arcClassification.isArc === true) {
              // Confirmação positiva: mapeia verticalBias para subtipo.
              if (arcClassification.verticalBias === 'aterrado')       subtipo = 'balanco_aterrado';
              else if (arcClassification.verticalBias === 'suspenso')  subtipo = 'balanco_suspenso';
              // verticalBias='neutro' com isArc=true não ocorre por construção
              // (verticalBias!=='neutro' é gate de isArc); belt-and-suspenders:
              // se ainda ocorrer, subtipo permanece null (sem regressão).
              metricas.arcSagittaNormAbs     = arcClassification.sagittaNormAbs;
              metricas.arcXDominance         = arcClassification.xDominance;
              metricas.arcTorsoCoupling      = arcClassification.torsoCoupling;
              metricas.arcVerticalBias       = arcClassification.verticalBias;
              metricas.arcSagittaSignedMean  = arcClassification.sagittaSignedMean;
              // Rodada B14 — novo determinante do verticalBias exposto ao tooltip.
              metricas.arcExtremityRatio     = arcClassification.extremityRatio;
            } else {
              // ── Rodada B14.2 — gate de RETILINEARIDADE (balanco_linear) ─────
              // Antes: qualquer arcClassification.isArc === false em {hips,torso}
              // rejeitava. Agora: se a falha do arco vem ESPECIFICAMENTE de
              // retilinearidade da trajetória do hipCenter — xDominance abaixo
              // do piso lateral OU sagitta normalizada abaixo do piso de arco —
              // caracteriza-se balanço LINEAR (vai-e-vem axial retilíneo em
              // torso/hips). Falhas por outros determinantes de isArc
              // (torsoCoupling < arcTorsoCouplingMin, verticalBias === 'neutro'
              // apesar de geometria arqueada, chordLen < arcMinChordLen) seguem
              // REJEITADAS — comportamento B14 preservado. Escopo estrito
              // {hips, torso} pela guarda isAxialAnchor externa.
              const failedByRetilinearity =
                (arcClassification.xDominance    < p.arcXDominanceMin) ||
                (arcClassification.sagittaNormAbs < p.arcSagittaMinAbs);
              if (failedByRetilinearity) {
                subtipo = 'balanco_linear';
                metricas.arcSagittaNormAbs     = arcClassification.sagittaNormAbs;
                metricas.arcXDominance         = arcClassification.xDominance;
                metricas.arcTorsoCoupling      = arcClassification.torsoCoupling;
                metricas.arcVerticalBias       = arcClassification.verticalBias;
                metricas.arcSagittaSignedMean  = arcClassification.sagittaSignedMean;
                metricas.arcExtremityRatio     = arcClassification.extremityRatio;
                // Diagnóstico: expõe qual das duas condições qualificou a
                // retilinearidade (permite calibração posterior discriminando
                // sway retilíneo horizontal vs. bounce vertical sem sagitta).
                metricas.linearGateXDominance    = arcClassification.xDominance    < p.arcXDominanceMin;
                metricas.linearGateSagittaLow    = arcClassification.sagittaNormAbs < p.arcSagittaMinAbs;
              } else {
                // Arco falhou por torsoCoupling / verticalBias 'neutro' com
                // geometria arqueada / chordLen degenerado → REJEITA (B14).
                return null;
              }
            }
          }
          return { tipo: 'balancos', subtipo, metricas };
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

/**
 * @deprecated Desde Rodada 4 esta função NÃO é chamada por processFrame.
 * Substituída semanticamente por:
 *   - detectIsolationAxial (trio head/torso/hips, 3 subtipos)
 *   - detectIsolationSegment (Rodada B6, 8 subtipos de membros com guarda
 *     por região anatômica — semântica canônica de isolação para gestos
 *     de membros vs. pai anatômico, superando o critério cos(seg, parent)
 *     usado aqui, que é permissivo demais para caracterizar isolação real).
 * Retida como export por retrocompat de consumidores externos (harnesses,
 * testes) e por completude do vocabulário de detectores. Não usar em novo
 * código — usar detectIsolationSegment ou detectIsolationAxial conforme
 * o escopo do gesto.
 */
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

// ── Rodada B6 — detectIsolationSegment ─────────────────────────────────────
// Detecção de isolação de MEMBROS com guarda por REGIÃO ANATÔMICA (D3.b).
// Chamada uma vez por segmento-alvo (∈ SEGS_ISOLACOES_MEMBROS) em processFrame.
//
// Precondições (todas OBRIGATÓRIAS — retorna null se qualquer uma falhar):
//   • buffers[seg] existe, com length ≥ secToFrames(isoWinSec, fps)
//   • PARENT_MAP[seg] resolve a um nome não-null e buffers[parent] existe com
//     length ≥ secToFrames(isoWinSec, fps)  — se pai não tem buffer suficiente,
//     não temos como aplicar (ii); rejeição por precaução (mais restrito que o
//     legado que aceitava neste caso).
//   • ISO_REGION_OF[seg] resolve — seg está em uma região conhecida.
//
// Gates (na ordem, curto-circuito):
//   (i)   speed(S)              ≥ isoMinSpeed
//   (ii)  speed(PARENT_MAP[S])  < isolSpeedFloor
//   (iii) ∀ R ≠ ISO_REGION_OF[S]:
//           max{ speed(seg') : seg' ∈ R, buffers[seg'] disponível } < isolSpeedFloor
//         Segmentos sem buffer (oclusão) são IGNORADOS no max — não invalidam
//         o silêncio da região. Isso é permissivo por design: buffer ausente
//         significa "não observado", não "ativo".
//
// Retorno: { seg, subtipo, metricas } | null.
//   metricas: {
//     segSpd, parentSeg, parSpd,
//     otherRegionsMax:    { [regName]: maxSpeedNaRegiao },
//     otherRegionsMaxSeg: { [regName]: segNaRegiaoComMaxSpeed | null }
//   }
function detectIsolationSegment(seg, buffers, fps, p) {
  const subtipo = ISO_SEGMENT_TO_SUBTYPE[seg];
  if (!subtipo) return null;

  const parentSeg = PARENT_MAP[seg];
  if (!parentSeg) return null;

  const win = secToFrames(p.isoWinSec, fps);
  const bSeg = buffers[seg];
  const bPar = buffers[parentSeg];
  if (!bSeg || bSeg.length < win) return null;
  if (!bPar || bPar.length < win) return null;

  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));
  const meanSpd = arr => arr.reduce((s, f) => s + speedOf(f), 0) / arr.length;

  const sSeg = sliceByWindow(bSeg, win);
  const sPar = sliceByWindow(bPar, win);
  const segSpd = meanSpd(sSeg);
  const parSpd = meanSpd(sPar);

  // Gate (i): S ativo
  if (segSpd < p.isoMinSpeed) return null;
  // Gate (ii): pai silencioso
  if (parSpd >= p.isolSpeedFloor) return null;

  // Gate (iii): outras regiões silenciosas
  const myRegion = ISO_REGION_OF[seg];
  const otherRegionsMax = {};
  const otherRegionsMaxSeg = {};
  for (const [regName, segList] of Object.entries(ISO_REGIONS)) {
    if (regName === myRegion) continue;
    let maxSpd = 0;
    let maxSeg = null;
    for (const s of segList) {
      const buf = buffers[s];
      if (!buf || buf.length < win) continue; // oclusão — ignora (permissivo)
      const spd = meanSpd(sliceByWindow(buf, win));
      if (spd > maxSpd) { maxSpd = spd; maxSeg = s; }
    }
    otherRegionsMax[regName] = maxSpd;
    otherRegionsMaxSeg[regName] = maxSeg;
    if (maxSpd >= p.isolSpeedFloor) return null; // região ativa → não isola
  }

  return {
    seg,
    subtipo,
    metricas: {
      segSpd, parentSeg, parSpd,
      otherRegionsMax, otherRegionsMaxSeg,
      windowFrames: win
    }
  };
}

// ── Rodada B10 — detectBaseEstavel ─────────────────────────────────────────
// Detecção de isolação com BASE ESTÁVEL (categoria 5 da taxonomia) — regime
// sustentado com uma metade do corpo silenciosa e a outra ativa por janela
// contínua. Chamada uma vez por modalidade (∈ BASE_MODES) em processFrame.
//
// Difere estruturalmente das rodadas anteriores:
//   • Janela LONGA (baseWinSec ~1.5s) — mede regime, não evento pontual.
//   • Partição do CORPO em duas metades disjuntas (BASE_SEGS_UPPER vs. LOWER)
//     — hips migra para a metade "base" na modalidade superior, o que exige
//     conjuntos próprios (não reusa ISO_REGIONS onde hips fica com torso).
//   • Coexiste (não compete) com as rodadas anteriores: um chest pop (B7)
//     durante base plantada (B10) é a assinatura clássica de popping — ambos
//     eventos disparam simultaneamente sob cooldowns independentes.
//
// Precondições (retorna null se qualquer uma falhar):
//   • buffers[seg] existe com length ≥ secToFrames(baseWinSec, fps) para
//     TODOS os segmentos da metade silente (silêncio ESTRITO requer buffer;
//     oclusão de UM segmento da base invalida a detecção). Segmentos da
//     metade ATIVA sem buffer são ignorados na busca do max (permissivo).
//
// Gates (na ordem, curto-circuito):
//   (i)   ∀ seg ∈ mode.silentSegs, com buffers[seg] ≥ win:
//           mean{ speed(seg) sobre baseWinSec } < baseSilenceFloor
//         Silêncio ESTRITO da metade inativa (todos os segs, sem exceção).
//   (ii)  max{ mean{ speed(seg) sobre baseWinSec } : seg ∈ mode.activeSegs,
//                                                     buffers[seg] ≥ win }
//         ≥ baseActiveMin
//         Ao menos UM segmento da metade ativa cruza o piso — sem isso,
//         corpo inteiro parado (freeze total), não configura base estável.
//
// Retorno: { subtipo, seg, metricas } | null.
//   seg: 'hips' para inferior, 'torso' para superior (âncora nominal).
//   metricas: {
//     silentMax:   max speed observado na metade silente (deve ser < floor),
//     silentMaxSeg: seg com maior atividade na metade silente (diagnóstico),
//     activeMax:   max speed observado na metade ativa (deve ser ≥ activeMin),
//     activeMaxSeg: seg com maior atividade na metade ativa (âncora do gesto),
//     windowFrames
//   }
function detectBaseEstavel(mode, buffers, fps, p) {
  const win = secToFrames(p.baseWinSec, fps);
  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));
  const meanSpd = arr => arr.reduce((s, f) => s + speedOf(f), 0) / arr.length;

  // Gate (i): silêncio ESTRITO da metade inativa
  let silentMax = 0;
  let silentMaxSeg = null;
  for (const seg of mode.silentSegs) {
    const buf = buffers[seg];
    if (!buf || buf.length < win) return null; // oclusão da base invalida
    const spd = meanSpd(sliceByWindow(buf, win));
    if (spd > silentMax) { silentMax = spd; silentMaxSeg = seg; }
    if (spd >= p.baseSilenceFloor) return null; // curto-circuito
  }

  // Gate (ii): atividade na metade ativa (max ≥ piso)
  let activeMax = 0;
  let activeMaxSeg = null;
  for (const seg of mode.activeSegs) {
    const buf = buffers[seg];
    if (!buf || buf.length < win) continue; // oclusão parcial — permissivo
    const spd = meanSpd(sliceByWindow(buf, win));
    if (spd > activeMax) { activeMax = spd; activeMaxSeg = seg; }
  }
  if (activeMax < p.baseActiveMin) return null;

  // Segmento âncora: para 'superior', a métrica anatômica é 'torso' (parte
  // ativa dominante do regime); para 'inferior', 'hips' (âncora da base ativa).
  const anchorSeg = (mode.id === 'superior') ? 'torso' : 'hips';

  return {
    subtipo: mode.subtipo,
    seg: anchorSeg,
    metricas: {
      silentMax, silentMaxSeg,
      activeMax, activeMaxSeg,
      windowFrames: win
    }
  };
}

// ── Rodada B7 — detectHitIsolado ───────────────────────────────────────────
// Detecção de HIT / POP ISOLADO (categoria 2 da taxonomia). Chamada uma vez
// por segmento-alvo (∈ SEGS_HIT_ISOLADO) em processFrame.
//
// Semântica: contração rápida e localizada — pico curto de speed no segmento
// com silêncio ESTRITO de TODOS os outros segmentos processáveis. Diferente
// da guarda-por-região B6: hit NÃO admite transporte rígido de filhos (chest
// hit real não empurra braço; se o braço vai junto, não é chest hit isolado —
// é gesto composto).
//
// Precondições (retorna null se qualquer uma falhar):
//   • buffers[seg] existe, com length ≥ secToFrames(hitWinSec, fps)
//   • HIT_SEGMENT_TO_SUBTYPE[seg] resolve
//
// Gates (na ordem, curto-circuito):
//   (i)   peak = max{ speed(f) : f ∈ janela hitWinSec }  ≥  hitPeakMin
//   (ii)  peakIndexNormalized = peakIdx / (win - 1)  ≥  hitPeakRecencyMin
//         (pico está na porção FINAL da janela — recente, não histórico)
//   (iii) speed do ÚLTIMO frame  <  peak * hitDecayRatio
//         (impulso curto — já decaiu após o pico)
//   (iv)  ∀ seg' ∈ SEGS_HIT_ISOLADO, seg' ≠ S, com buffers[seg'] ≥ win:
//           mean{ speed(seg') sobre hitWinSec }  <  hitSilenceFloor
//         Silêncio ESTRITO. Segmentos sem buffer (oclusão) são ignorados
//         (permissivo — buffer ausente ≠ ativo).
//
// Retorno: { seg, subtipo, metricas } | null.
//   metricas: {
//     peakSpd, peakIdxNorm, lastSpd, decayObserved,
//     othersMax:    { [seg']: meanSpd },
//     othersMaxSeg: seg' com maior meanSpd (candidato próximo de romper silêncio),
//     windowFrames
//   }
function detectHitIsolado(seg, buffers, fps, p) {
  const subtipo = HIT_SEGMENT_TO_SUBTYPE[seg];
  if (!subtipo) return null;

  const win = secToFrames(p.hitWinSec, fps);
  const bSeg = buffers[seg];
  if (!bSeg || bSeg.length < win) return null;

  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));
  const sSeg = sliceByWindow(bSeg, win);

  // Localiza pico
  let peakSpd = 0, peakIdx = 0;
  for (let i = 0; i < sSeg.length; i++) {
    const spd = speedOf(sSeg[i]);
    if (spd > peakSpd) { peakSpd = spd; peakIdx = i; }
  }

  // Gate (i): pico acima do piso de hit
  if (peakSpd < p.hitPeakMin) return null;

  // Gate (ii): pico está na porção final da janela (recente)
  const denom = Math.max(1, sSeg.length - 1);
  const peakIdxNorm = peakIdx / denom;
  if (peakIdxNorm < p.hitPeakRecencyMin) return null;

  // Gate (iii): último frame < peak * hitDecayRatio (decaimento)
  const lastSpd = speedOf(sSeg[sSeg.length - 1]);
  const decayThreshold = peakSpd * p.hitDecayRatio;
  const decayObserved = lastSpd < decayThreshold;
  if (!decayObserved) return null;

  // Gate (iv): silêncio ESTRITO dos demais segmentos processáveis
  const meanSpd = arr => arr.reduce((s, f) => s + speedOf(f), 0) / arr.length;
  const othersMax = {};
  let maxSpd = 0;
  let maxSeg = null;
  for (const sOther of SEGS_HIT_ISOLADO) {
    if (sOther === seg) continue;
    const buf = buffers[sOther];
    if (!buf || buf.length < win) continue; // oclusão — ignora
    const spd = meanSpd(sliceByWindow(buf, win));
    othersMax[sOther] = spd;
    if (spd > maxSpd) { maxSpd = spd; maxSeg = sOther; }
    if (spd >= p.hitSilenceFloor) return null; // curto-circuito
  }

  return {
    seg,
    subtipo,
    metricas: {
      peakSpd, peakIdxNorm, lastSpd,
      decayThreshold, decayObserved,
      othersMax, othersMaxSeg: maxSeg,
      windowFrames: win
    }
  };
}

// Rodada 4: detecção de onda propagante SAGITAL (body wave frontal).
// Consome histórico de proxies do SpatialProxyLayer. Ambos z_dev_ht e z_dev_th
// devem cruzar propMagMin na mesma janela, com confiança média ≥ propConfMin.
//
// Rodada B8 — retorno agora inclui SUBTIPO. Semântica MUTEX de precedência:
//   • Se coocorrência + lag entre picos ≥ propLagMinFrames E lag ≤ janela *
//     propLagMaxFrac → subtipo 'wave_propagante_sagital_seq' (mais específico).
//   • Se coocorrência SEM lag suficiente → subtipo 'wave_propagante_sagital'.
// Ambos compartilham cooldown '__body' (o mesmo evento físico não pode
// disparar ambos os subtipos; o mais específico ganha precedência).
//
// Rodada B12 — renomeação canônica dos subtipos (sagital explícito) e
// inclusão de metricas.plane='sagital'. MUTEX INTER-PLANOS com o canal
// coronal (detectWavePropaganteCoronal) é aplicado no processFrame,
// NÃO aqui — esta função é agnóstica ao outro canal.
//
// Retorno: { subtipo, metricas } | null.
//   metricas: { htMax, thMax, confHt, confTh, htPeakIdx, thPeakIdx, lagFrames,
//               lagAbsFrac, windowFrames, plane }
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
  let htPeakIdx = 0, thPeakIdx = 0;
  for (let i = 0; i < slice.length; i++) {
    const pr = slice[i];
    const zh = n(pr.z_dev_ht), zt = n(pr.z_dev_th);
    if (zh > htMax) { htMax = zh; htPeakIdx = i; }
    if (zt > thMax) { thMax = zt; thPeakIdx = i; }
    confHt += n(pr.conf_z_ht);
    confTh += n(pr.conf_z_th);
  }
  confHt /= slice.length;
  confTh /= slice.length;

  if (htMax < p.propMagMin || thMax < p.propMagMin) return null;
  if (confHt < p.propConfMin || confTh < p.propConfMin) return null;

  // Rodada B8 — lag temporal entre picos. Sinal positivo: ht antes de th
  // (propagação cabeça→tronco); negativo: th antes de ht (tronco→cabeça).
  // Semântica de wave é agnóstica ao sentido — usamos |lag| para o gate.
  const lagFrames = thPeakIdx - htPeakIdx;
  const lagAbs = Math.abs(lagFrames);
  const denom = Math.max(1, slice.length - 1);
  const lagAbsFrac = lagAbs / denom;

  // Precedência MUTEX: sequencial > coocorrência
  const lagOk = (lagAbs >= p.propLagMinFrames) && (lagAbsFrac <= p.propLagMaxFrac);
  const subtipo = lagOk ? 'wave_propagante_sagital_seq' : 'wave_propagante_sagital';

    return {
    subtipo,
    metricas: {
      htMax, thMax, confHt, confTh,
      htPeakIdx, thPeakIdx, lagFrames, lagAbsFrac,
      windowFrames: win,
      plane: 'sagital'   // Rodada B12 — tag explícita p/ tooltip / diagnóstico
    }
  };
}

// Rodada B12: detecção de onda propagante CORONAL (body wave lateral).
// Homólogo direto de detectWavePropagante, plano trocado. Consome
// z_dev_lat_ht/z_dev_lat_th (SpatialProxyLayer L165) em vez dos verticais.
// Guard de postura idêntico (decisão R4=a). Constantes dedicadas
// propWinSecCoronal/propMagMinCoronal/propConfMinCoronal/propLagMinFramesCoronal/
// propLagMaxFracCoronal permitem calibração independente sem afetar o sagital.
//
// Retorno: { subtipo, metricas } | null.
//   subtipo ∈ { 'wave_propagante_coronal', 'wave_propagante_coronal_seq' }
//   metricas: { htMax, thMax, confHt, confTh, htPeakIdx, thPeakIdx, lagFrames,
//               lagAbsFrac, windowFrames, plane }
function detectWavePropaganteCoronal(proxyHist, fps, p) {
  const win = secToFrames(p.propWinSecCoronal, fps);
  if (!proxyHist || proxyHist.length < win) return null;
  const slice = sliceByWindow(proxyHist, win);

  // Guard de postura (decisão R4=a): idêntico ao sagital. Amostras sem o
  // campo (retrocompat) são tratadas como verticais.
  for (const pr of slice) {
    if (pr.posture_vertical === false) return null;
  }

  let latHtMax = 0, latThMax = 0, confLatHt = 0, confLatTh = 0;
  let latHtPeakIdx = 0, latThPeakIdx = 0;
  for (let i = 0; i < slice.length; i++) {
    const pr = slice[i];
    const zh = n(pr.z_dev_lat_ht), zt = n(pr.z_dev_lat_th);
    if (zh > latHtMax) { latHtMax = zh; latHtPeakIdx = i; }
    if (zt > latThMax) { latThMax = zt; latThPeakIdx = i; }
    confLatHt += n(pr.conf_z_lat_ht);
    confLatTh += n(pr.conf_z_lat_th);
  }
  confLatHt /= slice.length;
  confLatTh /= slice.length;

  if (latHtMax < p.propMagMinCoronal || latThMax < p.propMagMinCoronal) return null;
  if (confLatHt < p.propConfMinCoronal || confLatTh < p.propConfMinCoronal) return null;

  const lagFrames = latThPeakIdx - latHtPeakIdx;
  const lagAbs = Math.abs(lagFrames);
  const denom = Math.max(1, slice.length - 1);
  const lagAbsFrac = lagAbs / denom;

  const lagOk = (lagAbs >= p.propLagMinFramesCoronal)
             && (lagAbsFrac <= p.propLagMaxFracCoronal);
  const subtipo = lagOk ? 'wave_propagante_coronal_seq' : 'wave_propagante_coronal';

  return {
    subtipo,
    metricas: {
      htMax: latHtMax, thMax: latThMax,
      confHt: confLatHt, confTh: confLatTh,
      htPeakIdx: latHtPeakIdx, thPeakIdx: latThPeakIdx,
      lagFrames, lagAbsFrac,
      windowFrames: win,
      plane: 'coronal'
    }
  };
}

// ── Rodada B8 — detectWaveSequencialMembro ─────────────────────────────────
// Detecção de onda em CADEIA (categoria 3 da taxonomia) — picos de speed
// monotonicamente crescentes ao longo de uma cadeia anatômica ordenada.
// Chamada uma vez por cadeia (∈ WAVE_CHAINS) em processFrame.
//
// Precondições (retorna null se qualquer uma falhar):
//   • buffers[seg] existe com length ≥ secToFrames(waveSeqWinSec, fps) para
//     TODOS os segmentos da cadeia
//
// Gates:
//   (i)   ∀ seg ∈ chain: peakSpeed(seg, janela) ≥ waveSeqPeakMin
//   (ii)  Índices dos picos são MONOTONICAMENTE crescentes na ordem da cadeia
//         (peak(hand) < peak(arm) < peak(shoulder) < peak(torso) < peak(hips))
//   (iii) Gaps entre picos consecutivos ≥ waveSeqLagMinFrames
//         (garante sequencialidade genuína, não coocorrência aproximada)
//
// Retorno: { subtipo, metricas } | null.
//   metricas: { peaks: [{seg, idx, spd}], gaps: [Δidx], spanFrames, windowFrames }
function detectWaveSequencialMembro(chainInfo, buffers, fps, p) {
  const { chain, subtipo } = chainInfo;
  const win = secToFrames(p.waveSeqWinSec, fps);

  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));

  // Precondição: TODOS os segmentos da cadeia com buffer suficiente
  const peaks = [];
  for (const seg of chain) {
    const buf = buffers[seg];
    if (!buf || buf.length < win) return null;
    const s = sliceByWindow(buf, win);
    let peakSpd = 0, peakIdx = 0;
    for (let i = 0; i < s.length; i++) {
      const spd = speedOf(s[i]);
      if (spd > peakSpd) { peakSpd = spd; peakIdx = i; }
    }
    peaks.push({ seg, idx: peakIdx, spd: peakSpd });
  }

  // Gate (i): todos os picos acima do piso
  for (const p2 of peaks) {
    if (p2.spd < p.waveSeqPeakMin) return null;
  }

  // Gate (ii) + (iii): monotonicidade estrita + lag mínimo entre consecutivos
  const gaps = [];
  for (let i = 1; i < peaks.length; i++) {
    const gap = peaks[i].idx - peaks[i - 1].idx;
    if (gap < p.waveSeqLagMinFrames) return null;
    gaps.push(gap);
  }

  const spanFrames = peaks[peaks.length - 1].idx - peaks[0].idx;

  return {
    subtipo,
        metricas: { peaks, gaps, spanFrames, windowFrames: win }
  };
}

// ── Rodada B9 — detectIsolacaoAngular ──────────────────────────────────────
// Detecção de isolação angular (categoria 4 da taxonomia — tutting grosso).
// Chamada uma vez por junta-alvo (∈ ANG_JOINTS) em processFrame.
//
// Semântica: mudança angular consistente numa junta com silêncio das REGIÕES
// anatômicas não-participantes (reusa ISO_REGIONS/ISO_REGION_OF de B6).
// Diferente da isolação por velocidade (B6): aqui o critério primário é
// variação de ÂNGULO ARTICULAR (não velocidade linear do segmento). Isso
// captura gestos com braço estruturalmente rígido mas com articulação
// mudando de configuração — a assinatura clássica de tutting.
//
// Precondições (retorna null se qualquer uma falhar):
//   • angleBuf[joint] existe com length ≥ secToFrames(angWinSec, fps)
//   • Todos os ângulos no buffer devem ser não-null (junta OBSERVADA em toda
//     a janela — oclusões parciais invalidam a detecção deste frame)
//   • ANG_JOINT_TO_SUBTYPE[joint] resolve
//   • ANG_JOINT_TO_REGION_SEG[joint] resolve a segmento com região conhecida
//
// Gates (na ordem, curto-circuito):
//   (i)   range(angleBuf[-win:]) = max−min sobre a janela  ≥  angDeltaMin
//         (mudança angular significativa em GRAUS)
//   (ii)  ∀ R ≠ ISO_REGION_OF[repSeg(joint)]:
//           max{ speed(seg ∈ R) } < isolSpeedFloor
//         Reusa a guarda-por-região B6 (D3.b). Segmentos sem buffer suficiente
//         são ignorados (permissivo — oclusão ≠ atividade).
//
// Retorno: { joint, subtipo, seg, metricas } | null.
//   seg: o segmento representativo (para bySegment do report).
//   metricas: {
//     angleNow, angleMin, angleMax, angleDelta,
//     otherRegionsMax:    { [regName]: maxSpeedNaRegiao },
//     otherRegionsMaxSeg: { [regName]: segComMaxSpeed | null },
//     windowFrames
//   }
function detectIsolacaoAngular(joint, angleBuf, buffers, fps, p) {
  const subtipo = ANG_JOINT_TO_SUBTYPE[joint];
  if (!subtipo) return null;
  const repSeg = ANG_JOINT_TO_REGION_SEG[joint];
  if (!repSeg) return null;
  const myRegion = ISO_REGION_OF[repSeg];
  if (!myRegion) return null;

  const win = secToFrames(p.angWinSec, fps);
  const buf = angleBuf?.[joint];
  if (!buf || buf.length < win) return null;

  const s = sliceByWindow(buf, win);

  // Precondição: todos os ângulos observados na janela (sem oclusão parcial)
  for (const v of s) {
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
  }

  // Gate (i): range angular
  let angleMin =  Infinity, angleMax = -Infinity;
  for (const v of s) {
    if (v < angleMin) angleMin = v;
    if (v > angleMax) angleMax = v;
  }
  const angleDelta = angleMax - angleMin;
  if (angleDelta < p.angDeltaMin) return null;

  // Gate (ii): silêncio das outras regiões (reusa guarda B6)
  const speedOf = f => n(f.speed) || Math.hypot(n(f.vx), n(f.vy), n(f.vz));
  const meanSpd = arr => arr.reduce((sum, f) => sum + speedOf(f), 0) / arr.length;
  const isoWin  = secToFrames(p.isoWinSec, fps);

  const otherRegionsMax = {};
  const otherRegionsMaxSeg = {};
  for (const [regName, segList] of Object.entries(ISO_REGIONS)) {
    if (regName === myRegion) continue;
    let maxSpd = 0;
    let maxSeg = null;
    for (const seg of segList) {
      const b = buffers[seg];
      if (!b || b.length < isoWin) continue; // oclusão — permissivo
      const spd = meanSpd(sliceByWindow(b, isoWin));
      if (spd > maxSpd) { maxSpd = spd; maxSeg = seg; }
    }
    otherRegionsMax[regName] = maxSpd;
    otherRegionsMaxSeg[regName] = maxSeg;
    if (maxSpd >= p.isolSpeedFloor) return null;
  }

  return {
    joint,
    subtipo,
    seg: repSeg,
    metricas: {
      angleNow: s[s.length - 1],
      angleMin, angleMax, angleDelta,
      otherRegionsMax, otherRegionsMaxSeg,
      windowFrames: win
    }
  };
}

// ─── DETECÇÃO DE GIRO (Rodada B11) ────────────────────────────────────────
// Helper INTERNO consumido exclusivamente por detectTorcao para suprimir
// disparos falsos de torc_bloco* que correspondem a giros de 360°+.
//
// Princípio: rot_mag_sh/hp/ce são módulos (perdem fase 180°). O canal signed
// bilateral (SpatialProxyLayer Rodada B11) inverte a cada 180° de rotação
// axial. Duas inversões consecutivas na janela = 360° cumulativos.
//
// A suprimir NÃO afeta contrarotação real (torc_bloco com twist alto — não
// entra aqui) nem torções internas (torc_escapular, torc_pelvica, torc_cervical
// — mantidas pelo detectTorcao mesmo quando giro é detectado).
//
// Retorna { isGiro, flips, revolutions } ou null.
function detectGiro(proxyHist, fps, p) {
  const win = secToFrames(p.giroWinSec, fps);
  if (!proxyHist || proxyHist.length < win) return null;
  const slice = sliceByWindow(proxyHist, win);

  // Postura vertical obrigatória — durante freeze horizontal o "giro" via
  // solo é semanticamente diferente (não é o alvo desta discriminação) e
  // além disso o proxy bilateral fica geometricamente ambíguo.
  for (const pr of slice) {
    if (pr.posture_vertical === false) return null;
  }

  // Conta inversões de sinal com gate de confiança bilateral.
  // Preferência: canal de OMBROS (rot_mag_sh tipicamente mais robusto que hp
  // em urbano por conta de saias/roupas largas no quadril). Fallback: hp.
  const countFlips = (signKey, confKey) => {
    let flips = 0, last = 0;
    for (const pr of slice) {
      const conf = n(pr[confKey]);
      if (conf < p.giroSignConfMin) { last = 0; continue; } // reseta cadeia sob baixa conf
      const s = n(pr[signKey]);
      if (s === 0) continue;
      if (last !== 0 && s !== last) flips++;
      last = s;
    }
    return flips;
  };
  const flipsSh = countFlips('bilateral_sign_sh', 'bilateral_conf_sh');
  const flipsHp = countFlips('bilateral_sign_hp', 'bilateral_conf_hp');
  const flips = Math.max(flipsSh, flipsHp);

  if (flips < p.giroMinFlips) return null;

  // Confirma passagem pela perpendicularidade — sem pico de rot_mag_X na
  // janela, os flips vieram de oscilação oblíqua e não de rotação real.
  let magShPeak = 0, magHpPeak = 0;
  let twistAbsSum = 0;
  for (const pr of slice) {
    const ms = n(pr.rot_mag_sh); if (ms > magShPeak) magShPeak = ms;
    const mh = n(pr.rot_mag_hp); if (mh > magHpPeak) magHpPeak = mh;
    twistAbsSum += Math.abs(n(pr.twist_asymmetry));
  }
  if (Math.max(magShPeak, magHpPeak) < p.giroMinRotMag) return null;

  // Sincronia bloco: assimetria média baixa. Contrarotação real (sh e hp em
  // oposição) tem twist_asymmetry alta em módulo e escapa desta supressão.
  const twistMean = twistAbsSum / slice.length;
  if (twistMean > p.giroTwistMaxMean) return null;

  // 2 flips = 1 revolução completa (2 × 180°).
  const revolutions = Math.floor(flips / 2);
  return { isGiro: true, flips, revolutions, windowFrames: win };
}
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

  // ─── SUPRESSÃO CIRÚRGICA DE GIRO (Rodada B11) ───────────────────────────
  // Só consulta detectGiro quando um subtipo bloco foi eleito. Torções
  // internas (torc_escapular, torc_pelvica, torc_cervical) são preservadas
  // integralmente — a supressão remove APENAS os subtipos-bloco falsamente
  // atribuídos a giros. Coexistência é possível (raro): se um giro rápido
  // co-ocorre com torção interna genuína na mesma janela, apenas o(s)
  // bloco(s) são removidos e as torções internas seguem emitidas.
  const hasBlocoCandidate = subtypes.has('torc_bloco')
                         || subtypes.has('torc_bloco_axial')
                         || subtypes.has('torc_bloco_cefalico');
  if (hasBlocoCandidate) {
    const giro = detectGiro(proxyHist, fps, p);
    if (giro && giro.isGiro) {
      subtypes.delete('torc_bloco');
      subtypes.delete('torc_bloco_axial');
      subtypes.delete('torc_bloco_cefalico');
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
    // Rodada B7 — cooldown por-subtipo para hits (D7.a). Menor que o global,
    // permite rajadas em segmentos distintos. Consumido por _markSub via
    // parâmetro cooldownOverrideFrames nas chamadas do bloco de hits.
    this.hitCooldownFrames = secToFrames(this.params.hitCooldownSec, fps);
    // Rodada B8 — cooldown por-subtipo para wave sequencial de membro (D8.c).
    // Cadeias esq e dir têm timers independentes ('__sub:wave_cadeia_<lado>').
    this.waveSeqCooldownFrames = secToFrames(this.params.waveSeqCooldownSec, fps);
    // Rodada B9 — cooldown por-subtipo para isolação angular (D7.a + infra B7).
    // Cada junta tem timer independente ('__sub:iso_ang_<junta>_<lado>').
    this.angleCooldownFrames = secToFrames(this.params.angCooldownSec, fps);
    // Rodada B10 — cooldown por-subtipo para base estável. Longo (~1.5s) para
    // não gerar spam durante regime prolongado. Cada modalidade tem timer
    // independente ('__sub:iso_base_estavel_<superior|inferior>').
    this.baseCooldownFrames = secToFrames(this.params.baseCooldownSec, fps);

    // Rodada B9 — buffers angulares por junta. Populados por _pushAngleBuffers
    // com os valores de snapshot.jointAngles. Cada buffer é uma série temporal
    // de graus (Number) ou null (oclusão parcial). Capacidade máxima igual à
    // janela angWinSec (histórico maior é desnecessário — janela do detector
    // opera sobre os últimos N frames apenas).
    this.angleBufferFrames = secToFrames(this.params.angWinSec, fps);
    this.angleBuffers = Object.fromEntries(
      ANG_JOINTS.map(j => [j, []])
    );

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
    // Rodada B12 — buffer dimensionado pela MAIOR janela entre canais sagital
    // e coronal. Iniciam iguais mas propWinSecCoronal é calibrável independente
    // (pode divergir); usar max protege contra sub-janela ao coronal.
    this.proxyBufferFrames = secToFrames(
      Math.max(this.params.propWinSec, this.params.propWinSecCoronal),
      fps
    );
    this.framesSkippedByPostureGuard = 0;

    // ── Rodada J1: histórico de footVel para veto de salto no detector de pulsos.
    // Cada entry: { frameIdx: number, vy: number|null }. Cresce UMA vez por
    // processFrame call (incondicional — mesmo em frames sem segmentos válidos),
    // capado em bufferFrames para acompanhar a janela dos buffers cinemáticos.
    // Alinhamento com segBuf feito via frameIdx (stamp no push, ambos os lados).
    // Preservado na Rodada B4 (decisão #6.a: veto de salto mantido no novo esquema).
    this.footVelHistory = [];

    // ── Rodada B5: buffer posicional 2D para classifyArcTrajectory ────────────
    // Cada entry: { t: number, hipCenter: {x,y}|null, shoulderCenter: {x,y}|null }.
    // Alimentado incondicionalmente a cada processFrame (mesmo em frames
    // skipped por posture guard — a série temporal precisa cobrir a janela
    // arcWinSec sem lacunas). O classifier faz slice por t (não por índice),
    // então frames skipped não corrompem a janela — apenas reduzem N.
    // Cap: bufferFrames (mesmo horizonte dos buffers cinemáticos, já cobre
    // arcWinSec ≤ 1.2s com folga).
    this.posturalTrajHistory = [];

    // ── Rodada B4: tracker postural transicional (novo detector de pulsos) ───
    // Encapsula buffers rolling de torsoMidY, kneeAngleMean e torsoToKneeDist,
    // e a máquina de estado transicional descrita em DEFAULTS. Instanciado uma
    // vez; alimentado a cada processFrame com snapshot.postural. O legado
    // (findPulseAccents + classifyPulseAccentR3 + composto axial de vy) foi
    // removido inteiramente da árvore de execução.
    this.pulseTracker = new PosturalPulseTracker(fps, this.params);

    // ── Rodada M1: cache LRU de replays por range ────────────────────────────
    // Chave: `${startSec.toFixed(2)}|${endSec.toFixed(2)}`. Value: timeline do
    // replay. Limite: 8 entradas (~ordem de kBytes cada — timeline enxuta sem
    // raw). Consultado apenas quando enableRangeReplay=true. Limpo em reset().
    this._replayRangeCache = new Map();
    this._replayRangeCacheMax = 8;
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

  // Rodada B9 — push de ângulos articulares. Aceita jointAngles=null (payload
  // ausente) ou objeto parcial (junta com valor null). Empurra o valor OU null
  // no buffer da junta correspondente — null representa oclusão nesse frame,
  // e detectIsolacaoAngular exige janela SEM nulls para disparar (comportamento
  // conservador: uma oclusão intermitente invalida a janela até que angWinSec
  // de frames observados consecutivos sejam acumulados).
  _pushAngleBuffers(jointAngles) {
    for (const joint of ANG_JOINTS) {
      const buf = this.angleBuffers[joint];
      const val = (jointAngles && Number.isFinite(jointAngles[joint])) ? jointAngles[joint] : null;
      buf.push(val);
      if (buf.length > this.angleBufferFrames) {
        buf.splice(0, buf.length - this.angleBufferFrames);
      }
    }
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
  // Rodada B7: parâmetro OPCIONAL cooldownOverrideFrames. Quando fornecido
  // (não-null), substitui this.cooldownFrames APENAS para este mark. Consumido
  // pelos hits que usam hitCooldownSec (menor que cooldownSec global) para
  // permitir rajadas por subtipo. Chamadas anteriores omitem o parâmetro e
  // preservam comportamento (semântica idêntica à pré-B7).
  _markSub(frameEntry, fundamentoRaiz, subtype, seg, cooldownKey = seg, metricas = null, cooldownOverrideFrames = null) {
    // Aggregate active
    frameEntry.active[fundamentoRaiz].add(seg);
    // Subtype active
    if (frameEntry.activeSub[subtype]) frameEntry.activeSub[subtype].add(seg);
    // Cooldown pelo raiz — override se fornecido, caso contrário usa global
    const cdFrames = (cooldownOverrideFrames != null && Number.isFinite(cooldownOverrideFrames))
      ? cooldownOverrideFrames
      : this.cooldownFrames;
    // Rodada B7 — chaves de cooldown DINÂMICAS (ex: '__sub:iso_hit_<seg>') não
    // são pré-populadas no constructor (que só inicializa SEGMENTS + __body).
    // Retornariam undefined; frameIndex - undefined = NaN, e NaN >= cdFrames é
    // sempre false — o evento nunca disparava. Fallback -Infinity garante que
    // a PRIMEIRA emissão sob uma chave dinâmica sempre passa o gate de cooldown.
    const rawLast = this.lastFire[fundamentoRaiz][cooldownKey];
    const last = (rawLast === undefined) ? -Infinity : rawLast;
    if (this.frameIndex - last >= cdFrames) {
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

  processFrame({ timestamp, segments, proxies, footVel, postural, jointAngles }) {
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

    // ── Rodada B9: push INCONDICIONAL dos ângulos articulares do frame ─────
    // Mesma disciplina do footVelHistory: um push por processFrame call,
    // mesmo quando jointAngles é null (payload ausente — retrocompat com
    // snapshots pré-B9) ou uma junta específica é null (oclusão). Nulls
    // permanecem no buffer e invalidam a detecção de detectIsolacaoAngular
    // até que angWinSec de frames sem-null consecutivos sejam acumulados.
    this._pushAngleBuffers(jointAngles);

    // ── Rodada B5: push INCONDICIONAL da trajetória posicional 2D ───────────
    // Mesma disciplina do footVelHistory: cresce um entry por processFrame
    // call, mesmo se hipCenter/shoulderCenter forem null (oclusão). O
    // classifyArcTrajectory filtra entradas com hipCenter válido dentro da
    // janela — nulls contam para a lacuna temporal mas não para o cômputo.
    // Timestamp em segundos (mesma referência de t abaixo).
    {
      const tPush = Number.isFinite(timestamp) ? Number(timestamp) : this.frameIndex / this.fps;
      const hc = postural && postural.hipCenter && Number.isFinite(postural.hipCenter.x)
                 && Number.isFinite(postural.hipCenter.y) ? postural.hipCenter : null;
      const sc = postural && postural.shoulderCenter && Number.isFinite(postural.shoulderCenter.x)
                 && Number.isFinite(postural.shoulderCenter.y) ? postural.shoulderCenter : null;
      this.posturalTrajHistory.push({ t: tPush, hipCenter: hc, shoulderCenter: sc });
      if (this.posturalTrajHistory.length > this.bufferFrames) {
        this.posturalTrajHistory.splice(0, this.posturalTrajHistory.length - this.bufferFrames);
      }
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
        // Rodada 8 (fix) — canais cervicais que detectTorcao L2384/L2395 já
        // lê do slice. Sem estes pushes, n(pr.rot_mag_ce) devolvia 0 em todos
        // os frames → magCeMax=0 → ceActive=false → torc_cervical /
        // torc_bloco_cefalico / torc_bloco_axial inatingíveis desde a Rodada 8.
        // O SpatialProxyLayer já emite ambos (L145 no return) e o raw já os
        // serializa/reconstrói (L3248-3249, L3410-3411); só faltava o push.
        rot_mag_ce:      n(proxies.rot_mag_ce),
        conf_rot_ce:     n(proxies.conf_rot_ce),
        // Rodada B11 — canais orientados para detectGiro (interno). Sem estes
        // pushes, detectGiro receberia proxyHistory sem os campos e cairia
        // silenciosamente em rot_mag desambiguado (regressão do quadro atual).
        bilateral_sign_sh: n(proxies.bilateral_sign_sh),
        bilateral_sign_hp: n(proxies.bilateral_sign_hp),
        bilateral_conf_sh: n(proxies.bilateral_conf_sh),
        bilateral_conf_hp: n(proxies.bilateral_conf_hp),
        // Rodada B12 — canais coronais. Sem estes pushes,
        // detectWavePropaganteCoronal receberia n(pr.z_dev_lat_*) === 0 em
        // todos os frames → latHtMax=0 → sempre null → canal inatingível.
        // Mesmo padrão do fix aplicado a rot_mag_ce na Rodada 8.
        z_dev_lat_ht:  n(proxies.z_dev_lat_ht),
        z_dev_lat_th:  n(proxies.z_dev_lat_th),
        conf_z_lat_ht: n(proxies.conf_z_lat_ht),
        conf_z_lat_th: n(proxies.conf_z_lat_th),
        // Rodada 5.1 — retido para filtro do detectWavePropagante: amostras
        // com posture_vertical=false podem inflar z_dev_ht/z_dev_th (cabeça
        // e quadril projetivamente próximos com o corpo horizontal), gerando
        // falso positivo de onda propagante ~propWinSec após retorno à
        // vertical. Sem este campo, o guard de postura vaza para a detecção.
        // (Aplica-se também ao canal coronal — decisão R4=a: ambos os planos
        // são abortados por posture_vertical=false na janela.)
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
        metricas:  { byFundamento: {}, bySubtipo: {} },
        skipped: true
      };
      // Rodada M1: skipped entries também carregam raw quando enableRangeReplay,
      // para que o replay reproduza fielmente a posture guard no sub-range.
      if (this.params.enableRangeReplay === true) {
        const raw = new Float32Array(RAW_LAYOUT.SIZE);
        raw.fill(RAW_NULL);
        raw[RAW_LAYOUT.posture_v] = 0;  // marca não-vertical
        skippedEntry.raw = raw;
      }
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

        // ── Rodada B5 — CLASSIFICAÇÃO DE ARCO POSICIONAL (UMA VEZ POR FRAME) ────
    // Computada ANTES do loop de FORMA (consumida por classifyShape/balancos)
    // E ANTES do bloco de PULSOS (consumida por pulseTracker.ingest como veto).
    // Resultado null quando janela insuficiente / trajetória indisponível.
    const arcClassification = classifyArcTrajectory(
      this.posturalTrajHistory, this.fps, this.params, t
    );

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
    // Rodada B5 — arcClassification propagado ao ramo balancos de classifyShape.
    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const shape = classifyShape(this.buffers[seg], seg, this.fps, this.params, vetoBalancos, arcClassification);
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
      // Rodada B5 — arcClassification (computado antes do bloco de FORMA)
      // atua como VETO ex-ante em pulseTracker.ingest quando o arco lateral
      // do quadril é pronunciado (xDominance ≥ arcVetoPulseXDominanceMin).
      const pulseEvent = this.pulseTracker.ingest(postural, this.frameIndex, arcClassification);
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

        // ── ISOLAÇÕES DE MEMBROS (Rodada B6) — 8 subtipos, guarda por região ──
    // Um segmento-alvo por iteração. Cooldown '__body' compartilhado com os
    // axiais acima: no máximo 1 evento de isolacoes por frame entra em `fired`
    // (os demais entram apenas em active/activeSub). Ordem de iteração segue
    // SEGS_ISOLACOES_MEMBROS (shoulder → arm → hand → leg, esq antes de dir);
    // essa ordem determina qual subtipo "vence" o cooldown quando múltiplos
    // membros isolam no mesmo frame (raro por construção — outras regiões
    // silenciosas é um gate restritivo). Refatoração de cooldown por-subtipo
    // fica reservada para Rodada B7 (decisão D7.a).
    for (const segIso of SEGS_ISOLACOES_MEMBROS) {
      if (!segments[segIso]) continue;
      const isoSeg = detectIsolationSegment(segIso, this.buffers, this.fps, this.params);
      if (!isoSeg) continue;
      this._markSub(entry, 'isolacoes', isoSeg.subtipo, isoSeg.seg, '__body', isoSeg.metricas);
    }

    // ── HIT / POP ISOLADO (Rodada B7) — 11 subtipos, cooldown por-subtipo ──
    // Um segmento-alvo por iteração. Cooldown SEPARADO POR SUBTIPO (D7.a):
    // cada iso_hit_<seg> tem seu próprio timer com key '__sub:iso_hit_<seg>'
    // e duração hitCooldownFrames (< cooldownFrames global). Permite rajadas
    // em segmentos distintos no mesmo frame — todos entram em fired/firedSub.
    // Rajadas no MESMO segmento respeitam hitCooldownFrames entre eventos.
    //
    // Observação sobre coexistência com isolações B6/axiais:
    // hits e isolações de sustentação NÃO se excluem geometricamente — um
    // segmento pode gerar iso_hit_torso (impulso curto agora) enquanto outro
    // simultaneamente gera iso_pelvica (sustentação). O aggregate 'isolacoes'
    // fired é populado tanto pelo hit quanto pela sustentação (cooldown key
    // diferente: '__sub:iso_hit_<seg>' vs. '__body'), sem colisão.
    for (const segHit of SEGS_HIT_ISOLADO) {
      if (!segments[segHit]) continue;
      const hitRes = detectHitIsolado(segHit, this.buffers, this.fps, this.params);
      if (!hitRes) continue;
      this._markSub(
        entry, 'isolacoes', hitRes.subtipo, hitRes.seg,
        `__sub:${hitRes.subtipo}`, hitRes.metricas,
        this.hitCooldownFrames
      );
    }

    // ── ISOLAÇÃO ANGULAR (Rodada B9) — 6 subtipos, cooldown por-subtipo ───
    // Uma junta-alvo por iteração. Cooldown SEPARADO POR SUBTIPO (D7.a + infra
    // B7): cada iso_ang_<junta>_<lado> tem seu timer com key
    // '__sub:iso_ang_<junta>_<lado>' e duração angleCooldownFrames.
    //
    // Reusa a guarda-por-região B6 via ISO_REGION_OF[ANG_JOINT_TO_REGION_SEG[joint]].
    // Um gesto de tutting genuíno movimenta apenas a junta com braço estruturalmente
    // rígido → as outras regiões (axial, membro contralateral, pernas) permanecem
    // silenciosas.
    //
    // Coexistência: iso_ang_elbow_left e iso_ang_wrist_left NÃO se excluem —
    // ambas as juntas do MESMO braço podem mudar de ângulo simultaneamente
    // (tutting composto). O gate (ii) usa a MESMA região (upper_left), então
    // não há veto cruzado entre juntas do mesmo lado.
    for (const joint of ANG_JOINTS) {
      const angRes = detectIsolacaoAngular(
        joint, this.angleBuffers, this.buffers, this.fps, this.params
      );
      if (!angRes) continue;
      this._markSub(
        entry, 'isolacoes', angRes.subtipo, angRes.seg,
        `__sub:${angRes.subtipo}`, angRes.metricas,
        this.angleCooldownFrames
      );
    }

    // ── ONDULAÇÃO PROPAGANTE (body wave — sagital + coronal via proxies) ──
    // Rodada B8 — detectWavePropagante retorna { subtipo, metricas } com
    // subtipo dinâmico do canal sagital:
    //   'wave_propagante_sagital_seq' — lag temporal entre picos z_dev_ht e z_dev_th
    //   'wave_propagante_sagital'     — coocorrência sem lag suficiente
    //
    // Rodada B12 — canal CORONAL adicionado (detectWavePropaganteCoronal),
    // com dois subtipos homólogos:
    //   'wave_propagante_coronal_seq' — lag temporal entre picos z_dev_lat_ht/th
    //   'wave_propagante_coronal'     — coocorrência sem lag suficiente
    //
    // MUTEX de precedência INTRA-PLANO (sagital-seq > sagital, coronal-seq >
    // coronal): já resolvido dentro de cada detector.
    //
    // MUTEX INTER-PLANOS (decisão R4=b): quando AMBOS os canais disparam no
    // mesmo frame, vence o de maior soma htMax+thMax (magnitude combinada do
    // encurtamento cabeça↔tronco↔quadril). Empate → sagital vence
    // (determinístico; prioridade legado). Cooldown '__body' compartilhado —
    // qualquer subtipo da família ondulação propagante bloqueia os outros
    // pelo mesmo período.
    const waveSag = detectWavePropagante(this.proxyHistory, this.fps, this.params);
    const waveCor = detectWavePropaganteCoronal(this.proxyHistory, this.fps, this.params);
    let waveProp = null;
    if (waveSag && waveCor) {
      const sumSag = waveSag.metricas.htMax + waveSag.metricas.thMax;
      const sumCor = waveCor.metricas.htMax + waveCor.metricas.thMax;
      waveProp = (sumCor > sumSag) ? waveCor : waveSag;
    } else {
      waveProp = waveSag || waveCor;
    }
    if (waveProp) {
      this._markSub(entry, 'ondulacoes', waveProp.subtipo, '__body', '__body', waveProp.metricas);
    }

    // ── WAVE SEQUENCIAL POR CADEIA (Rodada B8) ────────────────────────────
    // Duas cadeias INDEPENDENTES (esq e dir) — podem coexistir no mesmo frame
    // (wave bilateral). Cooldown POR-SUBTIPO via infra B7 (D7.a): cada cadeia
    // tem seu próprio timer com key '__sub:wave_cadeia_esq' e '__sub:wave_cadeia_dir',
    // duração waveSeqCooldownFrames (< cooldownFrames global). Segmento reportado
    // '__body' (a onda é corporal, não segmentada).
    for (const chainInfo of WAVE_CHAINS) {
      const waveSeq = detectWaveSequencialMembro(chainInfo, this.buffers, this.fps, this.params);
      if (!waveSeq) continue;
      this._markSub(
        entry, 'ondulacoes', waveSeq.subtipo, '__body',
        `__sub:${waveSeq.subtipo}`, waveSeq.metricas,
        this.waveSeqCooldownFrames
      );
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

    // ── BASE ESTÁVEL (Rodada B10) — 2 modalidades MUTEX, cooldown por-subtipo ──
    // Duas modalidades disjuntas por definição (uma metade silenciosa exclui a
    // outra estar silenciosa também). Cooldown SEPARADO POR SUBTIPO (D7.a +
    // infra B7): cada modalidade tem timer independente com key
    // '__sub:iso_base_estavel_<superior|inferior>' e duração baseCooldownFrames.
    //
    // Ordem: APÓS detectWalk propositalmente — caminhada implica pernas ativas,
    // então base_estavel_superior falha automaticamente pelos gates de silêncio.
    // Nenhum veto explícito por detectWalk é necessário.
    //
    // Coexistência com detectores anteriores: um chest pop (B7) ou tutting (B9)
    // durante base plantada (B10) são registrados SIMULTANEAMENTE — cooldowns
    // independentes, semântica fisicamente coerente (popping standing = base
    // superior + hit isolado). Mesma coexistência vale para wave sequencial
    // (B8) em base plantada.
    for (const mode of BASE_MODES) {
      const baseRes = detectBaseEstavel(mode, this.buffers, this.fps, this.params);
      if (!baseRes) continue;
      this._markSub(
        entry, 'isolacoes', baseRes.subtipo, baseRes.seg,
        `__sub:${baseRes.subtipo}`, baseRes.metricas,
        this.baseCooldownFrames
      );
    }

        // ── Rodada M1: snapshot cru do frame para replay range-aware ────────────
    // Populado APENAS quando params.enableRangeReplay === true (opt-in). Sem
    // a flag, o overhead contínuo é zero — vídeos longos em dispositivos
    // constrangidos podem operar em modo legado (getReport com sub-range
    // apenas filtra a timeline, sem correspondência causal).
    if (this.params.enableRangeReplay === true) {
      const raw = new Float32Array(RAW_LAYOUT.SIZE);
      for (let i = 0; i < N_SEG; i++) {
        const s = SEGMENTS[i];
        const seg = segments[s];
        raw[RAW_LAYOUT.speeds + i] = (seg && Number.isFinite(seg.speed)) ? seg.speed : RAW_NULL;
        raw[RAW_LAYOUT.vy     + i] = (seg && Number.isFinite(seg.vy))    ? seg.vy    : RAW_NULL;
        raw[RAW_LAYOUT.vx     + i] = (seg && Number.isFinite(seg.vx))    ? seg.vx    : RAW_NULL;
      }
      raw[RAW_LAYOUT.torsoMidY]  = (postural && Number.isFinite(postural.torsoMidY))       ? postural.torsoMidY       : RAW_NULL;
      raw[RAW_LAYOUT.kneeMean]   = (postural && Number.isFinite(postural.kneeAngleMean))    ? postural.kneeAngleMean    : RAW_NULL;
      raw[RAW_LAYOUT.torsoKneeD] = (postural && Number.isFinite(postural.torsoToKneeDist))  ? postural.torsoToKneeDist  : RAW_NULL;
      raw[RAW_LAYOUT.hipCx]      = (postural && postural.hipCenter && Number.isFinite(postural.hipCenter.x)) ? postural.hipCenter.x : RAW_NULL;
      raw[RAW_LAYOUT.hipCy]      = (postural && postural.hipCenter && Number.isFinite(postural.hipCenter.y)) ? postural.hipCenter.y : RAW_NULL;
      raw[RAW_LAYOUT.shCx]       = (postural && postural.shoulderCenter && Number.isFinite(postural.shoulderCenter.x)) ? postural.shoulderCenter.x : RAW_NULL;
      raw[RAW_LAYOUT.shCy]       = (postural && postural.shoulderCenter && Number.isFinite(postural.shoulderCenter.y)) ? postural.shoulderCenter.y : RAW_NULL;
      raw[RAW_LAYOUT.footVy]     = (footVel && Number.isFinite(footVel.vy)) ? footVel.vy : RAW_NULL;
      if (proxies) {
        raw[RAW_LAYOUT.z_dev_ht]    = Number.isFinite(proxies.z_dev_ht)    ? proxies.z_dev_ht    : RAW_NULL;
        raw[RAW_LAYOUT.z_dev_th]    = Number.isFinite(proxies.z_dev_th)    ? proxies.z_dev_th    : RAW_NULL;
        raw[RAW_LAYOUT.conf_z_ht]   = Number.isFinite(proxies.conf_z_ht)   ? proxies.conf_z_ht   : RAW_NULL;
        raw[RAW_LAYOUT.conf_z_th]   = Number.isFinite(proxies.conf_z_th)   ? proxies.conf_z_th   : RAW_NULL;
        raw[RAW_LAYOUT.rot_mag_sh]  = Number.isFinite(proxies.rot_mag_sh)  ? proxies.rot_mag_sh  : RAW_NULL;
        raw[RAW_LAYOUT.rot_mag_hp]  = Number.isFinite(proxies.rot_mag_hp)  ? proxies.rot_mag_hp  : RAW_NULL;
        raw[RAW_LAYOUT.rot_mag_ce]  = Number.isFinite(proxies.rot_mag_ce)  ? proxies.rot_mag_ce  : RAW_NULL;
        // Rodada B11 — bilateral signed / conf serializados para replay range-aware.
        raw[RAW_LAYOUT.bi_sign_sh]  = Number.isFinite(proxies.bilateral_sign_sh)  ? proxies.bilateral_sign_sh  : RAW_NULL;
        raw[RAW_LAYOUT.bi_sign_hp]  = Number.isFinite(proxies.bilateral_sign_hp)  ? proxies.bilateral_sign_hp  : RAW_NULL;
        raw[RAW_LAYOUT.bi_conf_sh]  = Number.isFinite(proxies.bilateral_conf_sh)  ? proxies.bilateral_conf_sh  : RAW_NULL;
        raw[RAW_LAYOUT.bi_conf_hp]  = Number.isFinite(proxies.bilateral_conf_hp)  ? proxies.bilateral_conf_hp  : RAW_NULL;
        raw[RAW_LAYOUT.conf_rot_ce] = Number.isFinite(proxies.conf_rot_ce) ? proxies.conf_rot_ce : RAW_NULL;
        raw[RAW_LAYOUT.twist_asym]  = Number.isFinite(proxies.twist_asymmetry) ? proxies.twist_asymmetry : RAW_NULL;
        raw[RAW_LAYOUT.conf_twist]  = Number.isFinite(proxies.conf_twist)  ? proxies.conf_twist  : RAW_NULL;
        raw[RAW_LAYOUT.posture_v]   = (proxies.posture_vertical !== false) ? 1 : 0;
        // Rodada B12 — canais coronais serializados para replay range-aware.
        raw[RAW_LAYOUT.z_dev_lat_ht]  = Number.isFinite(proxies.z_dev_lat_ht)  ? proxies.z_dev_lat_ht  : RAW_NULL;
        raw[RAW_LAYOUT.z_dev_lat_th]  = Number.isFinite(proxies.z_dev_lat_th)  ? proxies.z_dev_lat_th  : RAW_NULL;
        raw[RAW_LAYOUT.conf_z_lat_ht] = Number.isFinite(proxies.conf_z_lat_ht) ? proxies.conf_z_lat_ht : RAW_NULL;
        raw[RAW_LAYOUT.conf_z_lat_th] = Number.isFinite(proxies.conf_z_lat_th) ? proxies.conf_z_lat_th : RAW_NULL;
      } else {
        // Rodada B11 — limite superior estendido para incluir bi_conf_hp.
        // Rodada B12 — segundo range para os 4 slots coronais (adicionados
        // APÓS ang0-ang5; contíguos entre si mas fora do range B11).
        for (let k = RAW_LAYOUT.z_dev_ht;     k <= RAW_LAYOUT.bi_conf_hp;   k++) raw[k] = RAW_NULL;
        for (let k = RAW_LAYOUT.z_dev_lat_ht; k <= RAW_LAYOUT.conf_z_lat_th; k++) raw[k] = RAW_NULL;
      }
      if (jointAngles) {
        raw[RAW_LAYOUT.ang0] = Number.isFinite(jointAngles.elbow_left)     ? jointAngles.elbow_left     : RAW_NULL;
        raw[RAW_LAYOUT.ang1] = Number.isFinite(jointAngles.elbow_right)    ? jointAngles.elbow_right    : RAW_NULL;
        raw[RAW_LAYOUT.ang2] = Number.isFinite(jointAngles.wrist_left)     ? jointAngles.wrist_left     : RAW_NULL;
        raw[RAW_LAYOUT.ang3] = Number.isFinite(jointAngles.wrist_right)    ? jointAngles.wrist_right    : RAW_NULL;
        raw[RAW_LAYOUT.ang4] = Number.isFinite(jointAngles.shoulder_left)  ? jointAngles.shoulder_left  : RAW_NULL;
        raw[RAW_LAYOUT.ang5] = Number.isFinite(jointAngles.shoulder_right) ? jointAngles.shoulder_right : RAW_NULL;
      } else {
        raw[RAW_LAYOUT.ang0] = raw[RAW_LAYOUT.ang1] = raw[RAW_LAYOUT.ang2] =
        raw[RAW_LAYOUT.ang3] = raw[RAW_LAYOUT.ang4] = raw[RAW_LAYOUT.ang5] = RAW_NULL;
      }
      entry.raw = raw;
    }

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

      // ── Rodada M1: replay range-aware por instância descartável ───────────────
  // Cria uma nova FundamentalsDetector com os mesmos params/fps, alimenta com
  // os raws do range em ordem cronológica, e devolve a timeline resultante.
  // Não toca no estado da instância principal (isolamento total).
  //
  // Custo: O(N_frames_in_range × custo_processFrame). Em mobile A14/SD 778G,
  // ~200–400 µs/frame. Ranges ≤ 15 s (≤ 450 frames) ficam em 30–180 ms.
  // Ranges maiores exigem _replayRangeYielding (Patch 6).
  _replayRange(rangeStart, rangeEnd) {
    if (this.params.enableRangeReplay !== true) return null;
    const rawEntries = this.timeline.filter(
      e => e.t >= rangeStart && e.t <= rangeEnd && e.raw
    );
    if (rawEntries.length === 0) return [];
    // Instância descartável — mesmos params, mesmo fps. Flag desligada para
    // evitar materialização de raw dentro do replay (recursão inútil).
    const replayParams = { ...this.params, enableRangeReplay: false };
    const scratch = new FundamentalsDetector({ fps: this.fps, params: replayParams });
    for (const e of rawEntries) {
      const input = FundamentalsDetector._reconstructInputFromRaw(e.raw, e.t);
      scratch.processFrame(input);
    }
    return scratch.timeline;
  }

  // Variante cooperativa: processa em chunks com yield para o event loop.
  // Uso obrigatório em mobile para ranges > 15 s — sem isto, main thread
  // bloqueia por 300 ms+ e a UI congela.
  async _replayRangeYielding(rangeStart, rangeEnd, chunkSize = 300) {
    if (this.params.enableRangeReplay !== true) return null;
    const rawEntries = this.timeline.filter(
      e => e.t >= rangeStart && e.t <= rangeEnd && e.raw
    );
    if (rawEntries.length === 0) return [];
    const replayParams = { ...this.params, enableRangeReplay: false };
    const scratch = new FundamentalsDetector({ fps: this.fps, params: replayParams });
    for (let i = 0; i < rawEntries.length; i += chunkSize) {
      const end = Math.min(i + chunkSize, rawEntries.length);
      for (let k = i; k < end; k++) {
        const input = FundamentalsDetector._reconstructInputFromRaw(rawEntries[k].raw, rawEntries[k].t);
        scratch.processFrame(input);
      }
      // Cede o event loop entre chunks. requestAnimationFrame quando disponível
      // (browser), setTimeout(0) como fallback (Worker / Node).
      if (typeof requestAnimationFrame === 'function') {
        await new Promise(r => requestAnimationFrame(() => r()));
      } else {
        await new Promise(r => setTimeout(r, 0));
      }
    }
        return scratch.timeline;
  }

  // ── Rodada M1: reconstrução inversa do layout raw → payload processFrame ─────
  // Espelho ESTRITO do bloco de escrita em processFrame (l. 3225‑3267). Se aquele
  // bloco mudar (novos campos em RAW_LAYOUT, remoção de escalares, etc.), este
  // método precisa ser sincronizado — caso contrário o replay recria payloads
  // incompletos e os detectores divergem entre run principal e replay.
  //
  // Convenções:
  //   • RAW_NULL (l. 649) representa "campo ausente" no layout; convertido para
  //     null em jointAngles/postural/proxies/footVel (semântica de oclusão) e
  //     omitido em segments[seg] (pushBuffer trata ausência do próprio segmento).
  //   • vz NÃO é preservado no layout raw (Rodada M1 focou em 2D) — o replay
  //     assume 0. Detectores que dependam de vz (nenhum na Rodada B10 atual)
  //     precisam de extensão do layout ANTES de habilitar replay em produção.
  //   • posture_vertical é serializado como 1/0; qualquer valor ≠ 0 vira true
  //     (coerente com o gate `proxies.posture_vertical === false` em l. 2906).
  static _reconstructInputFromRaw(raw, t) {
    const isNull = v => v === RAW_NULL;

    // segments — omite entradas totalmente nulas (segmento ausente do frame).
    const segments = {};
    for (let i = 0; i < N_SEG; i++) {
      const speed = raw[RAW_LAYOUT.speeds + i];
      const vy    = raw[RAW_LAYOUT.vy     + i];
      const vx    = raw[RAW_LAYOUT.vx     + i];
      if (isNull(speed) && isNull(vy) && isNull(vx)) continue;
      segments[SEGMENTS[i]] = {
        vx:    isNull(vx)    ? 0 : vx,
        vy:    isNull(vy)    ? 0 : vy,
        vz:    0,  // não preservado no layout raw (ver comentário)
        speed: isNull(speed) ? undefined : speed
      };
    }

    // postural — reconstrói pares hipCenter/shoulderCenter como null se
    // qualquer coordenada estiver ausente (mesma regra do push em l. 2861‑2864).
    const tm  = raw[RAW_LAYOUT.torsoMidY];
    const km  = raw[RAW_LAYOUT.kneeMean];
    const td  = raw[RAW_LAYOUT.torsoKneeD];
    const hcx = raw[RAW_LAYOUT.hipCx], hcy = raw[RAW_LAYOUT.hipCy];
    const scx = raw[RAW_LAYOUT.shCx],  scy = raw[RAW_LAYOUT.shCy];
    const posturalAllNull = isNull(tm) && isNull(km) && isNull(td)
                         && isNull(hcx) && isNull(hcy) && isNull(scx) && isNull(scy);
    const postural = posturalAllNull ? null : {
      torsoMidY:       isNull(tm) ? null : tm,
      kneeAngleMean:   isNull(km) ? null : km,
      torsoToKneeDist: isNull(td) ? null : td,
      hipCenter:      (isNull(hcx) || isNull(hcy)) ? null : { x: hcx, y: hcy },
      shoulderCenter: (isNull(scx) || isNull(scy)) ? null : { x: scx, y: scy }
    };

    // footVel — objeto { vy } ou null (mesma forma consumida em l. 2839).
    const fvy = raw[RAW_LAYOUT.footVy];
    const footVel = isNull(fvy) ? null : { vy: fvy };

    // proxies — null se z_dev_ht e z_dev_th estiverem ambos ausentes.
    const zht = raw[RAW_LAYOUT.z_dev_ht];
    const zth = raw[RAW_LAYOUT.z_dev_th];
    const proxies = (isNull(zht) && isNull(zth)) ? null : {
      z_dev_ht:         isNull(zht)                           ? 0 : zht,
      z_dev_th:         isNull(zth)                           ? 0 : zth,
      conf_z_ht:        isNull(raw[RAW_LAYOUT.conf_z_ht])     ? 0 : raw[RAW_LAYOUT.conf_z_ht],
      conf_z_th:        isNull(raw[RAW_LAYOUT.conf_z_th])     ? 0 : raw[RAW_LAYOUT.conf_z_th],
      rot_mag_sh:       isNull(raw[RAW_LAYOUT.rot_mag_sh])    ? 0 : raw[RAW_LAYOUT.rot_mag_sh],
      rot_mag_hp:       isNull(raw[RAW_LAYOUT.rot_mag_hp])    ? 0 : raw[RAW_LAYOUT.rot_mag_hp],
      rot_mag_ce:       isNull(raw[RAW_LAYOUT.rot_mag_ce])    ? 0 : raw[RAW_LAYOUT.rot_mag_ce],
      conf_rot_ce:      isNull(raw[RAW_LAYOUT.conf_rot_ce])   ? 0 : raw[RAW_LAYOUT.conf_rot_ce],
      twist_asymmetry:  isNull(raw[RAW_LAYOUT.twist_asym])    ? 0 : raw[RAW_LAYOUT.twist_asym],
      conf_twist:       isNull(raw[RAW_LAYOUT.conf_twist])    ? 0 : raw[RAW_LAYOUT.conf_twist],
      posture_vertical: raw[RAW_LAYOUT.posture_v] !== 0,
      // Rodada B11 — canais orientados (sinal 0 = indeterminado; conf 0 = ausente).
      bilateral_sign_sh: isNull(raw[RAW_LAYOUT.bi_sign_sh])   ? 0 : raw[RAW_LAYOUT.bi_sign_sh],
      bilateral_sign_hp: isNull(raw[RAW_LAYOUT.bi_sign_hp])   ? 0 : raw[RAW_LAYOUT.bi_sign_hp],
      bilateral_conf_sh: isNull(raw[RAW_LAYOUT.bi_conf_sh])   ? 0 : raw[RAW_LAYOUT.bi_conf_sh],
      bilateral_conf_hp: isNull(raw[RAW_LAYOUT.bi_conf_hp])   ? 0 : raw[RAW_LAYOUT.bi_conf_hp],
      // Rodada B12 — canais coronais (ausente → 0; consumidor trata como
      // "sem sinal", detectWavePropaganteCoronal falha gate magMin/confMin).
      // Raws pré-B12 (sem slots) devolvem RAW_NULL nos offsets 29-32 e
      // caem no ramo isNull → 0, retrocompat preservada.
      z_dev_lat_ht:      isNull(raw[RAW_LAYOUT.z_dev_lat_ht])  ? 0 : raw[RAW_LAYOUT.z_dev_lat_ht],
      z_dev_lat_th:      isNull(raw[RAW_LAYOUT.z_dev_lat_th])  ? 0 : raw[RAW_LAYOUT.z_dev_lat_th],
      conf_z_lat_ht:     isNull(raw[RAW_LAYOUT.conf_z_lat_ht]) ? 0 : raw[RAW_LAYOUT.conf_z_lat_ht],
      conf_z_lat_th:     isNull(raw[RAW_LAYOUT.conf_z_lat_th]) ? 0 : raw[RAW_LAYOUT.conf_z_lat_th]
    };

    // jointAngles — null se todas as 6 juntas estiverem ausentes.
    const a0 = raw[RAW_LAYOUT.ang0], a1 = raw[RAW_LAYOUT.ang1],
          a2 = raw[RAW_LAYOUT.ang2], a3 = raw[RAW_LAYOUT.ang3],
          a4 = raw[RAW_LAYOUT.ang4], a5 = raw[RAW_LAYOUT.ang5];
    const angAllNull = isNull(a0) && isNull(a1) && isNull(a2)
                    && isNull(a3) && isNull(a4) && isNull(a5);
    const jointAngles = angAllNull ? null : {
      elbow_left:     isNull(a0) ? null : a0,
      elbow_right:    isNull(a1) ? null : a1,
      wrist_left:     isNull(a2) ? null : a2,
      wrist_right:    isNull(a3) ? null : a3,
      shoulder_left:  isNull(a4) ? null : a4,
      shoulder_right: isNull(a5) ? null : a5
    };

    return { timestamp: t, segments, postural, footVel, proxies, jointAngles };
  }

  // Wrapper de cache — modo síncrono. ...
  _replayRangeMemoized(rangeStart, rangeEnd) {
    const key = `${rangeStart.toFixed(2)}|${rangeEnd.toFixed(2)}`;
    const cached = this._replayRangeCache.get(key);
    if (cached) {
      // LRU touch: move a entrada para o topo (delete + set).
      this._replayRangeCache.delete(key);
      this._replayRangeCache.set(key, cached);
      return cached;
    }
    const result = this._replayRange(rangeStart, rangeEnd);
    if (result === null) return null;   // enableRangeReplay=false
    this._replayRangeCache.set(key, result);
    if (this._replayRangeCache.size > this._replayRangeCacheMax) {
      this._replayRangeCache.delete(this._replayRangeCache.keys().next().value);
    }
    return result;
  }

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
    // foi pedido"; a cobertura efetivamente analisada é reportada abaixo em
    // framesUsed / effectiveDurationSec.
    const rangeStart = Number.isFinite(startSec)
      ? startSec
      : (hasTs ? tl[0].t : 0);
    const rangeEnd = Number.isFinite(endSec)
      ? endSec
      : (hasTs ? tl[tl.length - 1].t : 0);

    // ── Rodada M1: range-aware replay ────────────────────────────────────────
    // Quando o usuário selecionou sub-intervalo E enableRangeReplay=true,
    // usa a timeline REPROCESSADA (cooldowns/percentis calibrados sobre o
    // próprio range). Caso contrário, cai no filtro passivo legado.
    // Tolerância de ±0.5/fps na fronteira remove sensibilidade a jitter numérico
    // de timestamps produzidos por fontes distintas (fps calculado vs. declarado).
    const isSubRange = Number.isFinite(startSec) || Number.isFinite(endSec);
    const tol = 0.5 / this.fps;
    let framesInRange;
    let replayUsed = false;
    if (isSubRange && this.params.enableRangeReplay === true) {
      const replayed = this._replayRangeMemoized(rangeStart, rangeEnd);
      if (replayed !== null) {
        framesInRange = replayed;
        replayUsed = true;
      }
    }
    if (!framesInRange) {
      framesInRange = tl.filter(
        e => e.t >= (rangeStart - tol) && e.t <= (rangeEnd + tol)
      );
    }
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
          // Rodada 12 — veto vem de EXCLUDE_BY_FUND[f]. Para 'linear', o set
          // agora contém {hands, torso, hips} como veto defensivo redundante
          // (decisão 4.b); apenas arms/legs entram no total e no bySegment,
          // coerente com SEGS_LINEAR reduzido (decisões 1.a/2.a/3).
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
          effectiveDurationSec: parseFloat(effectiveDurationSec.toFixed(3)),
          // ── Rodada M1 ──────────────────────────────────────────────────────
          // replayUsed=true: contagens causalmente contidas no range (detectores
          //   recalibrados sobre o próprio intervalo).
          // replayUsed=false: contagens herdam cooldowns e percentis do pré-range;
          //   fronteira ±0.5/fps aplicada em vez de replay isolado.
          // warmupSec: fração inicial do range com sensibilidade reduzida por
          //   buffers subpopulados — só se aplica quando replayUsed=true.
          // skippedFraction: proporção do range descartada pelo posture guard;
          //   valores > 0.3 indicam range dominado por ground moves — densidades
          //   inflam pela redução do denominador.
          replayUsed:           replayUsed,
          warmupSec:            replayUsed
                                  ? parseFloat(Math.min(this.params.bufferSec, rangeDurationSec).toFixed(3))
                                  : 0,
          skippedFraction:      framesInRange.length > 0
                                  ? parseFloat((framesSkippedInRange / framesInRange.length).toFixed(4))
                                  : 0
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
    // ── Rodada M1: cache de replay é anulado no reset ────────────────────────
    // Sem isto, uma consulta com o mesmo (startSec, endSec) após reset()
    // retornaria o cache de um vídeo diferente — vetor silencioso de
    // resultado inconsistente entre execuções.
    if (this._replayRangeCache) this._replayRangeCache.clear();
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
    // Rodada B5: reset do buffer posicional 2D usado por classifyArcTrajectory.
    this.posturalTrajHistory = [];
  }
}

export const _internals = Object.freeze({
  // Detectores e utilitários vivos
  classifyShape, classifyArcTrajectory, detectIsolation, detectWalk,
  autocorrelation, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS, PRESENCE_BANDS, classifyPresence,
  SEGS_BALANCOS, SEGS_LINEAR, SEGS_ISOLACOES_AXIAL,
  // Rodada B6 — isolações de membros com guarda por região.
  SEGS_ISOLACOES_MEMBROS, ISO_SEGMENT_TO_SUBTYPE, ISO_REGIONS, ISO_REGION_OF,
  detectIsolationSegment,
  // Rodada B7 — hit/pop isolado com cooldown por-subtipo.
  SEGS_HIT_ISOLADO, HIT_SEGMENT_TO_SUBTYPE, detectHitIsolado,
  // Rodada B8 — wave sequencial (refino propagante + cadeias de membros).
  WAVE_CHAIN_LEFT, WAVE_CHAIN_RIGHT, WAVE_CHAINS, detectWaveSequencialMembro,
  // Rodada B9 — isolação angular (tutting grosso: cotovelo/punho/ombro).
  ANG_JOINTS, ANG_JOINT_TO_SUBTYPE, ANG_JOINT_TO_REGION_SEG, detectIsolacaoAngular,
  // Rodada B10 — base estável (regime sustentado com metade do corpo em silêncio).
  BASE_SEGS_UPPER, BASE_SEGS_LOWER, BASE_MODES, detectBaseEstavel,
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