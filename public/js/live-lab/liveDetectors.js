// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// liveDetectors.js — DETECTOR DE FUNDAMENTOS DA CAPTURA AO VIVO
// ============================================================================
// Módulo independente (sem import de /js/). Os blocos marcados [cópia] são o
// TEXTO das funções do detector do vídeo gravado (fundamentalsDetector.js,
// rodada 19), copiado sem alteração pelo gerador da rodada 25 — os critérios,
// janelas e limiares são os mesmos. A classe LiveFundamentalsDetector refaz o
// processFrame/getReport do detector original só com os fundamentos que o
// sorteio pode pedir e os que interferem neles:
//   pulsos, balancos, circulares, ondulacoes, caminhadas  → lidos pelo sorteio
//   linear, torcoes                                      → mesmo classificador
//       de forma / veto de balanços sob torção (mantidos para a exclusividade
//       por quadro ser a mesma do vídeo gravado)
// Isolações (axiais, membros, hit, angular, base estável) ficam de fora: não
// são sorteáveis e não alteram nenhum dos fundamentos acima.
// Sem replay por trecho: a captura inteira é o trecho (o motor do vídeo
// gravado também lê a linha do tempo direta — enableRangeReplay=false).
// ============================================================================

export const LIVE_FUNDAMENTALS = Object.freeze([
  'pulsos', 'balancos', 'circulares', 'ondulacoes', 'caminhadas', 'linear', 'torcoes'
]);

// Subtipos [cópia parcial de FUNDAMENTAL_SUBTYPES] — só das famílias acima
export const FUNDAMENTAL_SUBTYPES = Object.freeze({
  ondulacoes: Object.freeze([
    'wave_temporal',
    'wave_propagante_sagital', 'wave_propagante_sagital_seq',
    'wave_propagante_coronal', 'wave_propagante_coronal_seq',
    'wave_cadeia_esq', 'wave_cadeia_dir'
  ]),
  pulsos:     Object.freeze(['pulso_aterrado', 'pulso_suspenso']),
  balancos:   Object.freeze(['balanco_aterrado', 'balanco_suspenso', 'balanco_linear']),
  caminhadas: Object.freeze(['walk_lenta', 'walk_moderada', 'walk_rapida']),
  torcoes:    Object.freeze([
    'torc_escapular', 'torc_pelvica', 'torc_cervical',
    'torc_bloco', 'torc_bloco_cefalico', 'torc_bloco_axial'
  ])
});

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

const SEGS_BALANCOS = Object.freeze([
  'head', 'torso', 'hips',
  'shoulder_left', 'shoulder_right',
  'hand_left', 'hand_right'
]);
const SEGS_LINEAR = Object.freeze([
  'arms', 'legs'
]);
const WAVE_CHAIN_LEFT  = Object.freeze(['hand_left',  'arms_left',  'shoulder_left',  'torso', 'hips']);
const WAVE_CHAIN_RIGHT = Object.freeze(['hand_right', 'arms_right', 'shoulder_right', 'torso', 'hips']);

// Mapeamento chain-id → { chain, subtipo }. Consumido pelo loop em processFrame.
const WAVE_CHAINS = Object.freeze([
  Object.freeze({ id: 'esq', chain: WAVE_CHAIN_LEFT,  subtipo: 'wave_cadeia_esq' }),
  Object.freeze({ id: 'dir', chain: WAVE_CHAIN_RIGHT, subtipo: 'wave_cadeia_dir' })
]);
const SEGS_TORCAO_VETO_BALANCOS = Object.freeze(new Set([
  'shoulder_left', 'shoulder_right',
  'hand_left', 'hand_right',
  'arms_left', 'arms_right'
]));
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
const SEGS_EXCLUDE_FROM_DENSITY = Object.freeze(new Set(['arms', 'legs', 'hands']));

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

// ---- Utilitários [cópia] ---------------------------------------------------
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

// ---- Pulsos: tracker postural transicional [cópia] -------------------------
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

// ---- Forma: curvatura, arco e classificador [cópia] ------------------------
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

const _SET_SEGS_BALANCOS = new Set(SEGS_BALANCOS);
const _SET_SEGS_LINEAR   = new Set(SEGS_LINEAR);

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

// ---- Ondulação propagante e em cadeia [cópia] ------------------------------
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

// ---- Torções (veto de balanços) [cópia] ------------------------------------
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

// ---- Caminhada [cópia] -----------------------------------------------------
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

// ---- Classe ---------------------------------------------------------------
export class LiveFundamentalsDetector {
  constructor({ fps = 30, params = {} } = {}) {
    if (!(fps > 0)) throw new Error('LiveFundamentalsDetector: fps deve ser > 0');
    this.fps = fps;
    this.params = { ...DEFAULTS, ...params, enableRangeReplay: false };
    this.bufferFrames = secToFrames(this.params.bufferSec, fps);
    this.cooldownFrames = secToFrames(this.params.cooldownSec, fps);
    this.waveSeqCooldownFrames = secToFrames(this.params.waveSeqCooldownSec, fps);
    this.buffers = Object.fromEntries(SEGMENTS.map(s => [s, []]));
    this.timeline = [];
    this.lastFire = {};
    for (const f of LIVE_FUNDAMENTALS) {
      this.lastFire[f] = Object.fromEntries(SEGMENTS.map(s => [s, -Infinity]));
      this.lastFire[f].__body = -Infinity;
    }
    this.frameIndex = 0;
    this.totalDurationSec = 0;
    this.lastTs = null;
    this.proxyHistory = [];
    this.proxyBufferFrames = secToFrames(Math.max(this.params.propWinSec, this.params.propWinSecCoronal), fps);
    this.framesSkippedByPostureGuard = 0;
    this.footVelHistory = [];
    this.posturalTrajHistory = [];
    this.pulseTracker = new PosturalPulseTracker(fps, this.params);
    // [ao vivo] contadores incrementais para os indicadores durante a captura
    this.live = { framesUsed: 0, active: Object.fromEntries(LIVE_FUNDAMENTALS.map(f => [f, 0])),
                  events: Object.fromEntries(LIVE_FUNDAMENTALS.map(f => [f, 0])) };
  }

  _emptyActive() { const o = {}; for (const f of LIVE_FUNDAMENTALS) o[f] = new Set(); return o; }
  _emptyActiveSub() {
    const o = {};
    for (const parent of Object.keys(FUNDAMENTAL_SUBTYPES)) for (const sub of FUNDAMENTAL_SUBTYPES[parent]) o[sub] = new Set();
    return o;
  }

  _pushBuffer(seg, sample) {
    const buf = this.buffers[seg];
    if (!buf) return;
    buf.push({
      vx: n(sample.vx), vy: n(sample.vy), vz: n(sample.vz),
      speed: n(sample.speed) || Math.hypot(n(sample.vx), n(sample.vy), n(sample.vz)),
      frameIdx: this.frameIndex
    });
    if (buf.length > this.bufferFrames) buf.splice(0, buf.length - this.bufferFrames);
  }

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

  // processFrame [cópia adaptada]: mesma ordem do original — buffers, footVel,
  // trajetória, proxies, guarda de postura, torções (veto), arco, forma,
  // pulsos, ondulação propagante, cadeias, caminhada.
  processFrame({ timestamp, segments, proxies, footVel, postural }) {
    if (!segments || typeof segments !== 'object') return;
    for (const seg of SEGMENTS) { if (segments[seg]) this._pushBuffer(seg, segments[seg]); }

    this.footVelHistory.push({ frameIdx: this.frameIndex, vy: (footVel && Number.isFinite(footVel.vy)) ? Number(footVel.vy) : null });
    if (this.footVelHistory.length > this.bufferFrames) this.footVelHistory.splice(0, this.footVelHistory.length - this.bufferFrames);

    {
      const tPush = Number.isFinite(timestamp) ? Number(timestamp) : this.frameIndex / this.fps;
      const hc = postural && postural.hipCenter && Number.isFinite(postural.hipCenter.x) && Number.isFinite(postural.hipCenter.y) ? postural.hipCenter : null;
      const sc = postural && postural.shoulderCenter && Number.isFinite(postural.shoulderCenter.x) && Number.isFinite(postural.shoulderCenter.y) ? postural.shoulderCenter : null;
      this.posturalTrajHistory.push({ t: tPush, hipCenter: hc, shoulderCenter: sc });
      if (this.posturalTrajHistory.length > this.bufferFrames) this.posturalTrajHistory.splice(0, this.posturalTrajHistory.length - this.bufferFrames);
    }

    if (proxies && typeof proxies === 'object') {
      this.proxyHistory.push({
        z_dev_ht: n(proxies.z_dev_ht), z_dev_th: n(proxies.z_dev_th),
        conf_z_ht: n(proxies.conf_z_ht), conf_z_th: n(proxies.conf_z_th),
        rot_mag_sh: n(proxies.rot_mag_sh), rot_mag_hp: n(proxies.rot_mag_hp),
        twist_asymmetry: n(proxies.twist_asymmetry), conf_twist: n(proxies.conf_twist),
        rot_mag_ce: n(proxies.rot_mag_ce), conf_rot_ce: n(proxies.conf_rot_ce),
        bilateral_sign_sh: n(proxies.bilateral_sign_sh), bilateral_sign_hp: n(proxies.bilateral_sign_hp),
        bilateral_conf_sh: n(proxies.bilateral_conf_sh), bilateral_conf_hp: n(proxies.bilateral_conf_hp),
        z_dev_lat_ht: n(proxies.z_dev_lat_ht), z_dev_lat_th: n(proxies.z_dev_lat_th),
        conf_z_lat_ht: n(proxies.conf_z_lat_ht), conf_z_lat_th: n(proxies.conf_z_lat_th),
        posture_vertical: proxies.posture_vertical !== false
      });
      if (this.proxyHistory.length > this.proxyBufferFrames) this.proxyHistory.splice(0, this.proxyHistory.length - this.proxyBufferFrames);
    }

    const t = Number.isFinite(timestamp) ? Number(timestamp) : this.frameIndex / this.fps;
    const postureBlocks = this.params.postureGuardEnabled === true && proxies && proxies.posture_vertical === false;
    if (postureBlocks) {
      this.framesSkippedByPostureGuard++;
      this.timeline.push({ t, active: this._emptyActive(), fired: this._emptyActive(),
        activeSub: this._emptyActiveSub(), firedSub: this._emptyActiveSub(),
        metricas: { byFundamento: {}, bySubtipo: {} }, skipped: true });
      if (this.lastTs !== null && Number.isFinite(timestamp)) this.totalDurationSec += Math.max(0, timestamp - this.lastTs);
      this.lastTs = Number.isFinite(timestamp) ? timestamp : this.lastTs;
      this.frameIndex++;
      return;
    }

    const entry = { t, active: this._emptyActive(), fired: this._emptyActive(),
      activeSub: this._emptyActiveSub(), firedSub: this._emptyActiveSub(),
      metricas: { byFundamento: {}, bySubtipo: {} }, skipped: false };

    let vetoBalancos = null;
    const torc = detectTorcao(this.proxyHistory, this.fps, this.params);
    if (torc && torc.subtypes.size > 0) {
      vetoBalancos = SEGS_TORCAO_VETO_BALANCOS;
      for (const sub of torc.subtypes) {
        if (sub === 'torc_escapular')      this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
        else if (sub === 'torc_pelvica')   this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        else if (sub === 'torc_cervical')  this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
        else if (sub === 'torc_bloco') {
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        } else if (sub === 'torc_bloco_cefalico') {
          this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
        } else if (sub === 'torc_bloco_axial') {
          this._markSub(entry, 'torcoes', sub, 'head',  '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'torso', '__body', torc.metricas);
          this._markSub(entry, 'torcoes', sub, 'hips',  '__body', torc.metricas);
        }
      }
    }

    const arcClassification = classifyArcTrajectory(this.posturalTrajHistory, this.fps, this.params, t);

    for (const seg of SEGMENTS) {
      if (!segments[seg]) continue;
      const shape = classifyShape(this.buffers[seg], seg, this.fps, this.params, vetoBalancos, arcClassification);
      if (!shape) continue;
      const vetoSet = EXCLUDE_BY_FUND[shape.tipo];
      if (vetoSet && vetoSet.has(seg)) continue;
      if (shape.subtipo) this._markSub(entry, shape.tipo, shape.subtipo, seg, '__body', shape.metricas);
      else this._mark(entry, shape.tipo, seg, seg, shape.metricas);
    }

    if (postural && typeof postural === 'object') {
      const pulseEvent = this.pulseTracker.ingest(postural, this.frameIndex, arcClassification);
      if (pulseEvent) {
        const guardResult = this._isJumpAroundPeak(this.frameIndex, this.buffers.hips);
        const jumpDiag = guardResult.diag;
        if (!guardResult.veto) {
          const metricas = {
            ...pulseEvent.metricas,
            jumpFootPathLen:     jumpDiag?.jumpFootPathLen     ?? 0,
            jumpPairedFrames:    jumpDiag?.jumpPairedFrames    ?? 0,
            jumpWindowFrameSpan: jumpDiag?.jumpWindowFrameSpan ?? null,
            source: 'postural_transicional (torsoMidY + kneeAngle)',
            windowSec: this.params.pulseWindowSec
          };
          this._markSub(entry, 'pulsos', pulseEvent.subtipo, 'hips', '__body', metricas);
        }
      }
    }

    const waveSag = detectWavePropagante(this.proxyHistory, this.fps, this.params);
    const waveCor = detectWavePropaganteCoronal(this.proxyHistory, this.fps, this.params);
    let waveProp = null;
    if (waveSag && waveCor) {
      const sumSag = waveSag.metricas.htMax + waveSag.metricas.thMax;
      const sumCor = waveCor.metricas.htMax + waveCor.metricas.thMax;
      waveProp = (sumCor > sumSag) ? waveCor : waveSag;
    } else waveProp = waveSag || waveCor;
    if (waveProp) this._markSub(entry, 'ondulacoes', waveProp.subtipo, '__body', '__body', waveProp.metricas);

    for (const chainInfo of WAVE_CHAINS) {
      const waveSeq = detectWaveSequencialMembro(chainInfo, this.buffers, this.fps, this.params);
      if (!waveSeq) continue;
      this._markSub(entry, 'ondulacoes', waveSeq.subtipo, '__body', `__sub:${waveSeq.subtipo}`, waveSeq.metricas, this.waveSeqCooldownFrames);
    }

    const walkRes = detectWalk(this.buffers.hips, this.buffers.torso, this.buffers.legs_left, this.buffers.legs_right, this.fps, this.params);
    if (walkRes) this._markSub(entry, 'caminhadas', walkRes.subtipo, 'hips', '__body', walkRes.metricas);

    this.timeline.push(entry);
    // [ao vivo] contadores dos indicadores (mesma regra de getReport: quadro
    // ativo = algum segmento ativo; evento = disparo fora dos vetos)
    this.live.framesUsed++;
    for (const f of LIVE_FUNDAMENTALS) {
      if (entry.active[f].size > 0) this.live.active[f]++;
      const veto = EXCLUDE_BY_FUND[f];
      for (const s of entry.fired[f]) if (!(veto && veto.has(s))) this.live.events[f]++;
    }

    if (this.lastTs !== null && Number.isFinite(timestamp)) this.totalDurationSec += Math.max(0, timestamp - this.lastTs);
    this.lastTs = Number.isFinite(timestamp) ? timestamp : this.lastTs;
    this.frameIndex++;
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
    // [ao vivo] sem replay por trecho: a captura inteira é o trecho.
    void isSubRange;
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
    for (const f of LIVE_FUNDAMENTALS) {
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
      for (const f of LIVE_FUNDAMENTALS) {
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
    for (const f of LIVE_FUNDAMENTALS) {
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
      fundamentals: LIVE_FUNDAMENTALS.slice(),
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
}

export const _internals = Object.freeze({
  classifyShape, classifyArcTrajectory, detectWalk, zcr, cosBetween, avgVel, secToFrames, sliceByWindow,
  PARENT_MAP, SEGMENTS, DEFAULTS, PRESENCE_BANDS, classifyPresence, SEGS_BALANCOS, SEGS_LINEAR,
  WAVE_CHAINS, detectWaveSequencialMembro, detectWavePropagante, detectWavePropaganteCoronal,
  detectTorcao, detectGiro, SEGS_TORCAO_VETO_BALANCOS, EXCLUDE_BY_FUND, SEGS_EXCLUDE_FROM_DENSITY,
  FUNDAMENTAL_SUBTYPES, SUBTYPE_LABELS, PosturalPulseTracker, percentile
});
