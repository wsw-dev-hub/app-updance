// liveScoring.js — cópia integral de /js/fundamentalsScoring.js (rodada 19), usada só pela captura ao vivo.
// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// fundamentalsScoring.js — NOTAS E FEEDBACK DOS FUNDAMENTOS DETECTADOS
// ============================================================================
// Módulo INDEPENDENTE que consome exclusivamente o contrato observável de
// `fundamentalsDetector.js :: getReport()` e produz:
//
//   • Nota 0..100 por fundamento, com sub-scores auditáveis
//     (presenca, frequencia, distribuicao, variedade).
//   • Rótulo qualitativo por fundamento (SCORE_BANDS).
//   • Feedback textual (diagnóstico + pontos fortes + sugestões) por fundamento,
//     em DOIS registros paralelos:
//       - ESPECIALISTA  → strings técnicas herdadas de N1/N2 (top-level).
//       - SIMPLIFICADO  → strings acessíveis para dançarinos/aspirantes
//                         (aninhadas em `feedback.simplificado`).
//   • Notas por subtipo (quando fundamento tem subtipos).
//   • Duas notas globais: scoreOverall (média ponderada) e richness (cobertura).
//   • Ranking dos fundamentos por score.
//
// DEPENDÊNCIAS: NENHUMA. Não importa nada do pipeline de esforços
// (explosionCalculator.js, effortFeedback.js, explosionChart.js).
// Recebe um report já produzido; não conhece MediaPipe, Kalman, Vite, etc.
//
// CONTRATO DE ENTRADA (report):
//   {
//     meta: {
//       fps, framesProcessed, totalDurationSec,
//       range: { framesUsed, effectiveDurationSec, ... }
//     },
//     byFundamental: {
//       [f]: {
//         hasSubtypes, events, activeSec, density, presence, rotulo,
//         bySegment: { eventsBySegment, activeSecBySegment },
//         metricas, bySubtype (quando hasSubtypes)
//       }
//     },
//     fundamentals, subtypes, subtypeLabels, presenceBands
//   }
//
// DETERMINISMO: para o mesmo report, o output é bit-a-bit idêntico. Nenhuma
// aleatoriedade, nenhum acesso a Date.now(), nenhuma mutação de estado.
//
// ── RODADA N2b (aditividade estrita) ────────────────────────────────────────
//   S1 · SCORE_BANDS_SIMPLIFICADO + classifyScoreSimplificado()
//   S2 · SIMPLIFIED_DIAGNOSTICOS + SIMPLIFIED_COMPONENT_STRINGS
//   S3 · buildFeedbackSimplificado()
//   S4 · feedback.simplificado aninhado (top-level intacto)
//   S5 · rotuloBandaSimplificado por fundamento no return
//   S6 · warningsSimplificado paralelo 1:1 + rotuloOverallSimplificado
//
//   TODOS OS CAMPOS PRÉ-N2b PERMANECEM INTACTOS. Consumidores antigos não
//   quebram; consumidores novos leem os campos *.simplificado / *_simplificado.
// ============================================================================

// ── Constantes públicas ─────────────────────────────────────────────────────

// Bandas de nota (SCORE_BANDS). Ordem: min DESC. Mesmo padrão de PRESENCE_BANDS.
export const SCORE_BANDS = Object.freeze([
  Object.freeze({ id: 'excelente', min: 85, rotulo: 'excelente' }),
  Object.freeze({ id: 'adequado',  min: 60, rotulo: 'adequado'  }),
  Object.freeze({ id: 'modesto',   min: 30, rotulo: 'modesto'   }),
  Object.freeze({ id: 'pobre',     min: 10, rotulo: 'pobre'     }),
  Object.freeze({ id: 'nulo',      min:  0, rotulo: 'nulo'      })
]);

export function classifyScore(nota) {
  const n = Number(nota);
  if (!Number.isFinite(n) || n <= 0) return SCORE_BANDS[SCORE_BANDS.length - 1];
  return SCORE_BANDS.find(b => n >= b.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1];
}

// ── S1 · Bandas SIMPLIFICADAS (P1) ──────────────────────────────────────────
// Mesmos IDs e mesmos `min` — apenas o `rotulo` muda, para vocabulário
// acessível a dançarinos/aspirantes. Deriva de SCORE_BANDS para eliminar
// deriva silenciosa entre as duas tabelas em rodadas futuras.
const SIMPLIFIED_BAND_ROTULOS = Object.freeze({
  excelente: 'dominado',          /* CALIBRAR-N2b */
  adequado:  'bem trabalhado',    /* CALIBRAR-N2b */
  modesto:   'ainda tímido',      /* CALIBRAR-N2b */
  pobre:     'pouco explorado',   /* CALIBRAR-N2b */
  nulo:      'ausente'            /* CALIBRAR-N2b */
});

export const SCORE_BANDS_SIMPLIFICADO = Object.freeze(
  SCORE_BANDS.map(b => Object.freeze({
    id: b.id,
    min: b.min,
    rotulo: SIMPLIFIED_BAND_ROTULOS[b.id] ?? b.rotulo
  }))
);

export function classifyScoreSimplificado(nota) {
  const n = Number(nota);
  if (!Number.isFinite(n) || n <= 0) return SCORE_BANDS_SIMPLIFICADO[SCORE_BANDS_SIMPLIFICADO.length - 1];
  return SCORE_BANDS_SIMPLIFICADO.find(b => n >= b.min) ?? SCORE_BANDS_SIMPLIFICADO[SCORE_BANDS_SIMPLIFICADO.length - 1];
}

// ── Parametrização (todos os valores CALIBRAR-N1 são placeholders até que
// haja calibração empírica contra clipes rotulados). ────────────────────────

// Alvos de frequência (events/s) usados para normalizar o sub-score
// `frequencia`. Placeholder: se o consumidor preferir `frequencia=null` até
// calibração, passe `params.frequencyTargets={}` (redistribui peso).
export const FREQUENCY_TARGETS = Object.freeze({
  pulsos:     2.0,  /* CALIBRAR-N1 */
  balancos:   1.2,  /* CALIBRAR-N1 */
  circulares: 0.6,  /* CALIBRAR-N1 */
  ondulacoes: 0.8,  /* CALIBRAR-N1 */
  isolacoes:  0.8,  /* CALIBRAR-N1 */
  caminhadas: 1.5,  /* CALIBRAR-N1 */
  linear:     1.0,  /* CALIBRAR-N1 */
  torcoes:    0.7,  /* CALIBRAR-N1 */
  // Rodada 12 (rodada 15: 'rolls' removido — dados contidos em circulares)
  fragmentacao: 0.25  /* CALIBRAR-R12 — uma pausa a cada 4 s */
});

// Pesos por componente para cada fundamento. Cada linha DEVE somar 1.0 antes
// da redistribuição por indefinidos (variedade nula em fundamentos sem
// subtipos; distribuicao nula quando events=0). Redistribuição preserva
// razão relativa entre pesos remanescentes.
export const COMPONENT_WEIGHTS = Object.freeze({
  //           presenca  frequencia  distribuicao  variedade
  pulsos:     Object.freeze({ presenca: 0.45, frequencia: 0.25, distribuicao: 0.10, variedade: 0.20 }),
  balancos:   Object.freeze({ presenca: 0.40, frequencia: 0.20, distribuicao: 0.20, variedade: 0.20 }),
  circulares: Object.freeze({ presenca: 0.55, frequencia: 0.25, distribuicao: 0.20, variedade: 0.00 }),
  ondulacoes: Object.freeze({ presenca: 0.35, frequencia: 0.15, distribuicao: 0.20, variedade: 0.30 }),
  isolacoes:  Object.freeze({ presenca: 0.25, frequencia: 0.15, distribuicao: 0.20, variedade: 0.40 }),
  caminhadas: Object.freeze({ presenca: 0.40, frequencia: 0.25, distribuicao: 0.15, variedade: 0.20 }),
  linear:     Object.freeze({ presenca: 0.50, frequencia: 0.20, distribuicao: 0.30, variedade: 0.00 }),
  torcoes:    Object.freeze({ presenca: 0.35, frequencia: 0.15, distribuicao: 0.20, variedade: 0.30 }),
  // Rodada 12 — fragmentacao: pausa do gesto inteiro, sem distribuição por
  // segmento (null → peso redistribuído). Rodada 15: 'rolls' removido.
  fragmentacao: Object.freeze({ presenca: 0.45, frequencia: 0.30, distribuicao: 0.00, variedade: 0.25 }), /* CALIBRAR-R12 */
  // Rodada 17 — variações do sorteio (chaves geradas só pelo Movement Lab,
  // entradas com tipo 'variacao'): presença da variante sorteada no trecho +
  // predominância (variante sorteada ÷ variante mais usada).
  niveis:      Object.freeze({ presenca: 0.70, predominancia: 0.30 }), /* CALIBRAR-R17 */
  direcoes:    Object.freeze({ presenca: 0.70, predominancia: 0.30 }), /* CALIBRAR-R17 */
  velocidade:  Object.freeze({ presenca: 0.70, predominancia: 0.30 }), /* CALIBRAR-R17 */
  intensidade: Object.freeze({ presenca: 0.70, predominancia: 0.30 })  /* CALIBRAR-R17 */
});

// Pesos das notas globais (média ponderada). Uniformes por default.
// Consumidores podem sobrepor via `params.overallWeights`.
export const OVERALL_WEIGHTS_UNIFORM = Object.freeze({
  pulsos:     1, balancos: 1, circulares: 1, ondulacoes: 1,
  isolacoes:  1, caminhadas: 1, linear: 1, torcoes: 1,
  fragmentacao: 1,  // rodada 12 (rodada 15: 'rolls' removido)
  niveis: 1, direcoes: 1, velocidade: 1, intensidade: 1   // rodada 17 (só Movement Lab)
});

// Piso de presença para contar em `richness` (fração de fundamentos com
// densidade ≥ ocasional). Ancorado em PRESENCE_BANDS.ocasional=0.10.
export const RICHNESS_MIN_DENSITY = 0.10;

// Duração mínima efetiva para que a nota de um range seja considerada
// estatisticamente significativa. Abaixo disso, o campo `warning` do
// resultado sinaliza baixa confiança.
export const MIN_EFFECTIVE_DURATION_SEC = 2.0;  /* CALIBRAR-N1 */

// ── Utilitários ─────────────────────────────────────────────────────────────

function clamp01(x) {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : (x > 1 ? 1 : x);
}

function round(x, n = 2) {
  if (!Number.isFinite(x)) return null;
  const p = 10 ** n;
  return Math.round(x * p) / p;
}

// Interpola density (0..1) → nota (0..100) usando PRESENCE_BANDS como âncoras.
// Âncoras: ausente=0 (density<0.02→0..30 linear), esporadico(0.02)=15,
// ocasional(0.10)=45, frequente(0.25)=75, dominante(0.50)=95, teto=100.
// Escolha das âncoras: monotônica, contínua, e coincide com as bandas de
// PRESENCE_BANDS declaradas em fundamentalsDetector.js — assim a nota de
// presença sobe atravessando bandas sem descontinuidade.
function densityToPresenceScore(density) {
  const d = Number(density);
  if (!Number.isFinite(d) || d <= 0) return 0;
  // Pares (density, score) monótonos crescentes.
  const anchors = [
    [0.00, 0],
    [0.02, 15],
    [0.10, 45],
    [0.25, 75],
    [0.50, 95],
    [1.00, 100]
  ];
  for (let i = 1; i < anchors.length; i++) {
    const [d0, s0] = anchors[i - 1];
    const [d1, s1] = anchors[i];
    if (d <= d1) {
      const t = (d - d0) / (d1 - d0);
      return s0 + t * (s1 - s0);
    }
  }
  return 100;
}

// Normaliza taxa de eventos (ev/s) contra alvo, com saturação suave.
// rate=target → 75; rate=2*target → ~95; rate=0 → 0.
// Função: 100 * (1 - exp(-1.4 * rate / target)) — saturação exponencial,
// evita que taxa muito alta (spam de eventos ruidosos) suba nota indefinidamente.
function rateToFrequencyScore(rate, target) {
  const r = Number(rate);
  const t = Number(target);
  if (!Number.isFinite(r) || r <= 0) return 0;
  if (!Number.isFinite(t) || t <= 0) return null; // alvo ausente → subscore indefinido
  const s = 100 * (1 - Math.exp(-1.4 * r / t));
  return clamp01(s / 100) * 100;
}

// Distribuição corporal via 1 - Herfindahl normalizado.
// Retorna null quando eventsTotal=0 (não há distribuição a medir).
// Segmentos com contagem 0 são incluídos no denominador (não-coberto conta).
function distributionScore(eventsBySegment) {
  if (!eventsBySegment || typeof eventsBySegment !== 'object') return null;
  const counts = Object.values(eventsBySegment).map(v => Number(v) || 0);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const k = counts.length;
  if (k <= 1) return 100; // segmento único: distribuição trivial (não penalizar)
  // Herfindahl H = Σ p_i² ; p_i = c_i / total ; H ∈ [1/k, 1].
  // 1 - Hnormalizado onde Hnorm = (H - 1/k) / (1 - 1/k) ∈ [0, 1].
  // score = (1 - Hnorm) * 100 ; distribuição uniforme → 100 ; concentrada em 1 → 0.
  let h = 0;
  for (const c of counts) {
    const p = c / total;
    h += p * p;
  }
  const hMin = 1 / k;
  const hNorm = (h - hMin) / (1 - hMin);
  return (1 - hNorm) * 100;
}

// Variedade de subtipos: fração de subtipos com events>0 sobre total declarado.
// Retorna null quando o fundamento não tem subtipos (não aplicável).
function varietyScore(fundEntry, subtypeList) {
  if (!fundEntry || !fundEntry.hasSubtypes || !fundEntry.bySubtype) return null;
  if (!Array.isArray(subtypeList) || subtypeList.length === 0) return null;
  let active = 0;
  for (const sub of subtypeList) {
    const s = fundEntry.bySubtype[sub];
    if (s && Number(s.events) > 0) active++;
  }
  return (active / subtypeList.length) * 100;
}

// Redistribui pesos quando componentes são null. Preserva razão relativa
// entre os componentes remanescentes.
function combineWithWeights(components, weights) {
  let sumWeighted = 0;
  let sumWeights = 0;
  for (const key of Object.keys(weights)) {
    const w = Number(weights[key]) || 0;
    const v = components[key];
    if (w <= 0) continue;
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    sumWeighted += w * v;
    sumWeights += w;
  }
  if (sumWeights <= 0) return 0;
  return sumWeighted / sumWeights;
}

// ── S2 · Dicionários do modo SIMPLIFICADO (P2 + P3) ─────────────────────────
// Vocabulário de dançarino: sem "densidade temporal", "eventos/s", "alvo",
// "segmentos", "distribuição corporal", "variedade de subtipos".
// Aprovado item-a-item na rodada N2b. Marcado para calibração pedagógica.

const SIMPLIFIED_DIAGNOSTICOS = Object.freeze({
  excelente: 'Você domina esse fundamento — ele estrutura a sua dança nesse trecho.', /* CALIBRAR-N2b */
  adequado:  'Esse fundamento já aparece bem no seu trecho — dá pra afinar mais.',    /* CALIBRAR-N2b */
  modesto:   'Esse fundamento aparece um pouco — vale explorar mais.',                /* CALIBRAR-N2b */
  pobre:     'Esse fundamento quase não apareceu — experimente incluí-lo mais vezes.',/* CALIBRAR-N2b */
  nulo:      'Esse fundamento praticamente não aparece nesse trecho.'                 /* CALIBRAR-N2b */
});

const SIMPLIFIED_COMPONENT_STRINGS = Object.freeze({
  presenca: Object.freeze({
    forte:       'Aparece o tempo todo no trecho — dá muita identidade à dança.',      /* CALIBRAR-N2b */
    adequada:    'Aparece de forma consistente ao longo do trecho.',                   /* CALIBRAR-N2b */
    baixa:       'Aparece pouco — tente usar em mais momentos do trecho.',             /* CALIBRAR-N2b */
    muito_baixa: 'Quase não aparece — inclua momentos que tragam esse fundamento.'     /* CALIBRAR-N2b */
  }),
  frequencia: Object.freeze({
    forte:    'Bom ritmo: os gestos vêm na cadência esperada.',                        /* CALIBRAR-N2b */
    adequada: 'Ritmo razoável, dentro de uma cadência aceitável.',                     /* CALIBRAR-N2b */
    baixa:    'Ritmo lento — busque emendar mais gestos em sequência.'                 /* CALIBRAR-N2b */
  }),
  distribuicao: Object.freeze({
    forte:       'Você usa o corpo todo — várias partes participam de forma equilibrada.', /* CALIBRAR-N2b */
    adequada:    'Boa distribuição entre partes do corpo.',                                 /* CALIBRAR-N2b */
    baixa:       'Se concentra em poucas partes do corpo — envolva outras regiões.',        /* CALIBRAR-N2b */
    muito_baixa: 'Fica preso a uma parte só do corpo — explore em outras regiões.'          /* CALIBRAR-N2b */
  }),
  variedade: Object.freeze({
    forte:    'Bastante variedade: você experimenta várias formas desse fundamento.',  /* CALIBRAR-N2b */
    adequada: 'Variedade razoável de formas.',                                         /* CALIBRAR-N2b */
    baixa:    'Ainda repete poucas formas — experimente outras variações desse fundamento.', /* CALIBRAR-N2b */
    nula:     'Você usa só a forma mais básica — experimente as variações.'            /* CALIBRAR-N2b */
  })
});

// ── Feedback textual (ESPECIALISTA) ─────────────────────────────────────────

// Gera diagnóstico, pontos fortes e sugestões a partir dos sub-scores.
// Todas as strings são pt-BR (convenção do projeto).
function buildFeedback({
  fundamento,
  score,
  components,
  fundEntry,
  subtypeList,
  ratePerSec,
  targetRate,
  effectiveDurationSec
}) {
  const banda = classifyScore(score);
  const pontosFortes = [];
  const sugestoes = [];

  // Presença
  if (components.presenca >= 75) {
    pontosFortes.push(`presença ${fundEntry.rotulo} — o fundamento estrutura o trecho`);
  } else if (components.presenca >= 45) {
    pontosFortes.push(`presença ${fundEntry.rotulo} — o fundamento aparece de forma consistente`);
  } else if (components.presenca >= 15) {
    sugestoes.push(`presença ${fundEntry.rotulo} — considere ampliar a densidade temporal deste fundamento`);
  } else {
    sugestoes.push(`fundamento praticamente ausente do trecho — introduza passagens que o mobilizem`);
  }

  // Frequência
  if (components.frequencia === null) {
    // Alvo indisponível — não gera crítica nem elogio.
  } else if (components.frequencia >= 75) {
    pontosFortes.push(`taxa de ${ratePerSec.toFixed(2)} eventos/s próxima ou acima do alvo (${targetRate})`);
  } else if (components.frequencia >= 45) {
    pontosFortes.push(`taxa de ${ratePerSec.toFixed(2)} eventos/s dentro de faixa aceitável`);
  } else if (components.frequencia > 0) {
    sugestoes.push(`taxa baixa (${ratePerSec.toFixed(2)} ev/s vs. alvo ${targetRate}) — busque mais acentos no gesto`);
  }

  // Distribuição corporal
  if (components.distribuicao === null) {
    // sem eventos — coberto pelo diagnóstico de presença.
  } else if (components.distribuicao >= 75) {
    pontosFortes.push('distribuição corporal ampla — múltiplos segmentos participam de forma equilibrada');
  } else if (components.distribuicao >= 45) {
    pontosFortes.push('distribuição corporal razoável entre segmentos');
  } else if (components.distribuicao >= 15) {
    sugestoes.push('distribuição concentrada em poucos segmentos — envolva mais partes do corpo');
  } else {
    sugestoes.push('distribuição muito concentrada em um único segmento — explore o fundamento em outras regiões corporais');
  }

  // Variedade (apenas quando aplicável)
  if (components.variedade !== null) {
    const totalSub = subtypeList.length;
    const activeSub = Math.round((components.variedade / 100) * totalSub);
    if (components.variedade >= 75) {
      pontosFortes.push(`variedade de subtipos rica (${activeSub}/${totalSub} subtipos acionados)`);
    } else if (components.variedade >= 45) {
      pontosFortes.push(`variedade de subtipos razoável (${activeSub}/${totalSub})`);
    } else if (components.variedade > 0) {
      sugestoes.push(`variedade limitada (${activeSub}/${totalSub} subtipos) — explore outros modos deste fundamento`);
    } else {
      sugestoes.push('nenhum subtipo foi acionado — a categoria genérica pode estar rasa');
    }
  }

  let diagnostico;
  if (banda.id === 'excelente') {
    diagnostico = `Fundamento em nível excelente para o trecho analisado (${effectiveDurationSec.toFixed(1)}s efetivos).`;
  } else if (banda.id === 'adequado') {
    diagnostico = `Fundamento presente e bem articulado no trecho (${effectiveDurationSec.toFixed(1)}s efetivos), com margem para refinamento.`;
  } else if (banda.id === 'modesto') {
    diagnostico = `Fundamento presente de forma modesta no trecho (${effectiveDurationSec.toFixed(1)}s efetivos); ganharia com mais exploração.`;
  } else if (banda.id === 'pobre') {
    diagnostico = `Fundamento pouco explorado no trecho (${effectiveDurationSec.toFixed(1)}s efetivos).`;
  } else {
    diagnostico = `Fundamento praticamente ausente do trecho analisado (${effectiveDurationSec.toFixed(1)}s efetivos).`;
  }

  return { diagnostico, pontosFortes, sugestoes };
}

// ── S3 · Feedback textual (SIMPLIFICADO) ────────────────────────────────────
// Mesma assinatura e mesmos thresholds do buildFeedback especialista, para
// garantir isomorfismo diagnóstico (mesma decisão de banda em todo ponto).
// Diferenças: (a) NÃO usa `ratePerSec/targetRate/effectiveDurationSec` nas
// strings — decisão 7.b oculta métricas técnicas; (b) NÃO nomeia "subtipos"
// nas sugestões de variedade — decisão 6.c; (c) diagnóstico curto sem "Xs
// efetivos" apendado.
function buildFeedbackSimplificado({
  score,
  components,
  // fundEntry, subtypeList, ratePerSec, targetRate, effectiveDurationSec
  // → recebidos por paridade de assinatura mas não consumidos: mantidos
  // deliberadamente para simetria com buildFeedback (rodadas futuras podem
  // querer, ex., pluralizar por nome de fundamento).
}) {
  const banda = classifyScoreSimplificado(score);
  const pontosFortes = [];
  const sugestoes = [];

  const P = SIMPLIFIED_COMPONENT_STRINGS.presenca;
  const F = SIMPLIFIED_COMPONENT_STRINGS.frequencia;
  const D = SIMPLIFIED_COMPONENT_STRINGS.distribuicao;
  const V = SIMPLIFIED_COMPONENT_STRINGS.variedade;

  // Presença — 4 faixas (≥75 / ≥45 / ≥15 / <15). Mesmas de buildFeedback.
  if (components.presenca >= 75) {
    pontosFortes.push(P.forte);
  } else if (components.presenca >= 45) {
    pontosFortes.push(P.adequada);
  } else if (components.presenca >= 15) {
    sugestoes.push(P.baixa);
  } else {
    sugestoes.push(P.muito_baixa);
  }

  // Frequência — 3 faixas (≥75 / ≥45 / >0). null → skip.
  if (components.frequencia === null) {
    // sem alvo — não emite mensagem (paridade com buildFeedback).
  } else if (components.frequencia >= 75) {
    pontosFortes.push(F.forte);
  } else if (components.frequencia >= 45) {
    pontosFortes.push(F.adequada);
  } else if (components.frequencia > 0) {
    sugestoes.push(F.baixa);
  }

  // Distribuição — 4 faixas (≥75 / ≥45 / ≥15 / <15). null → skip.
  if (components.distribuicao === null) {
    // sem eventos — coberto pela presença.
  } else if (components.distribuicao >= 75) {
    pontosFortes.push(D.forte);
  } else if (components.distribuicao >= 45) {
    pontosFortes.push(D.adequada);
  } else if (components.distribuicao >= 15) {
    sugestoes.push(D.baixa);
  } else {
    sugestoes.push(D.muito_baixa);
  }

  // Variedade — 4 faixas (≥75 / ≥45 / >0 / =0). null → skip.
  if (components.variedade !== null) {
    if (components.variedade >= 75) {
      pontosFortes.push(V.forte);
    } else if (components.variedade >= 45) {
      pontosFortes.push(V.adequada);
    } else if (components.variedade > 0) {
      sugestoes.push(V.baixa);
    } else {
      sugestoes.push(V.nula);
    }
  }

  const diagnostico = SIMPLIFIED_DIAGNOSTICOS[banda.id] ?? SIMPLIFIED_DIAGNOSTICOS.nulo;

  return { diagnostico, pontosFortes, sugestoes };
}

// ── Rodada 17: variações do sorteio (entradas com tipo 'variacao') ──────────
// Só o Movement Lab gera essas entradas (drawFundamentals.reportForDraw); os
// relatórios dos outros apps nunca as trazem, então nada muda para eles.
// Componentes: presenca (âncoras de densityToPresenceScore sobre a parte do
// trecho com a variante sorteada) e predominancia (0–100: variante sorteada ÷
// variante mais usada). frequencia / distribuicao / variedade não se aplicam.
const BANDA_VARIACAO = Object.freeze({
  excelente: 'muito bem aproveitada',
  adequado:  'bem aproveitada, com margem para refinamento',
  modesto:   'aproveitada de forma modesta — ganharia com mais exploração',
  pobre:     'pouco aproveitada',
  nulo:      'praticamente não aproveitada'
}); /* CALIBRAR-R17 */
const BANDA_VARIACAO_SIMPLIFICADO = Object.freeze({
  excelente: 'Você aproveitou muito bem a variação sorteada — ela marca o seu trecho.',
  adequado:  'A variação sorteada aparece bem no seu trecho — dá pra afinar mais.',
  modesto:   'A variação sorteada aparece um pouco — vale explorar mais.',
  pobre:     'A variação sorteada quase não apareceu — experimente usá-la mais vezes.',
  nulo:      'A variação sorteada praticamente não aparece nesse trecho.'
}); /* CALIBRAR-R17 */

function buildFeedbackVariacao({ score, components, fundEntry, effectiveDurationSec }) {
  const va = fundEntry.variacao || {};
  const v = va.variante ?? '—';
  const q = s => `"${s}"`;
  const dist = va.distribuicao || {};
  const baseDist = va.baseDistribuicao || '';
  const pct = `${((Number(fundEntry.density) || 0) * 100).toFixed(1)}% ${va.base || ''}`.trim();
  const banda = classifyScore(score);
  const p = components.presenca;
  const empate = Array.isArray(va.empate) ? va.empate : null;
  const topo = va.dominante ? [va.dominante] : (empate || []);

  const pf = [], sg = [], pfS = [], sgS = [];
  // Presença (mesmas faixas dos fundamentos)
  if (p >= 75)      { pf.push(`presença ${fundEntry.rotulo} da variante ${q(v)} (${pct}) — marca o trecho`); pfS.push(`${q(v)} aparece o tempo todo no trecho.`); }
  else if (p >= 45) { pf.push(`presença ${fundEntry.rotulo} da variante ${q(v)} (${pct}) — aparece de forma consistente`); pfS.push(`${q(v)} aparece de forma consistente.`); }
  else if (p >= 15) { sg.push(`presença ${fundEntry.rotulo} da variante ${q(v)} (${pct}) — amplie o uso dela no trecho`); sgS.push(`${q(v)} aparece pouco — use mais vezes.`); }
  else              { sg.push(`variante ${q(v)} praticamente ausente (${pct}) — inclua passagens que a explorem`); sgS.push(`${q(v)} quase não aparece — inclua momentos com ela.`); }
  // Predominância
  if (va.dominante === v) {
    pf.push(`${q(v)} é a variante predominante (${dist[v]}% ${baseDist})`);
    pfS.push(`${q(v)} foi a mais usada.`);
  } else if (empate && empate.includes(v)) {
    const outras = empate.filter(k => k !== v).map(q).join(' e ');
    pf.push(`${q(v)} divide a predominância com ${outras} (${dist[v]}% ${baseDist})`);
    pfS.push(`${q(v)} empatou com ${outras} como a mais usada.`);
  } else if (topo.length) {
    sg.push(`${topo.map(q).join(' e ')} ${topo.length > 1 ? 'predominam' : 'predomina'} (${dist[topo[0]]}% ${baseDist}) sobre ${q(v)} (${dist[v] ?? 0}%)`);
    sgS.push(`${topo.map(q).join(' e ')} apareceu mais que ${q(v)}.`);
  }
  return {
    diagnostico: `Variante sorteada ${q(v)} ${BANDA_VARIACAO[banda.id] ?? BANDA_VARIACAO.nulo}: ${pct} (${(Number(effectiveDurationSec) || 0).toFixed(1)}s efetivos).`,
    pontosFortes: pf,
    sugestoes: sg,
    simplificado: {
      diagnostico: BANDA_VARIACAO_SIMPLIFICADO[banda.id] ?? BANDA_VARIACAO_SIMPLIFICADO.nulo,
      pontosFortes: pfS,
      sugestoes: sgS
    }
  };
}

function scoreVariacaoOne({ fundamento, fundEntry, effectiveDurationSec, weights }) {
  const density = Number(fundEntry.density) || 0;
  const pred = clamp01(Number(fundEntry.predominancia)) * 100;
  const components = { presenca: densityToPresenceScore(density), frequencia: null, distribuicao: null, variedade: null, predominancia: pred };
  const score = combineWithWeights(components, weights);
  const banda = classifyScore(score);
  return {
    fundamento,
    score:        round(score, 1),
    banda:        banda.id,
    rotuloBanda:  banda.rotulo,
    rotuloBandaSimplificado: classifyScoreSimplificado(score).rotulo,
    presenceBand: fundEntry.presence,
    density,
    events:       Number(fundEntry.events) || 0,
    ratePerSec:   null,
    targetRate:   null,
    components: {
      presenca: round(components.presenca, 1), frequencia: null, distribuicao: null, variedade: null,
      predominancia: round(pred, 1)
    },
    pesos:        weights,
    feedback:     buildFeedbackVariacao({ score, components, fundEntry, effectiveDurationSec }),
    bySubtype:    null,
    complementos: Array.isArray(fundEntry.complementos) ? fundEntry.complementos : null,
    variacao:     fundEntry.variacao || null,
    ...(fundEntry.grupo ? { grupo: fundEntry.grupo } : {})   // rodada 18
  };
}

// ── Núcleo: scoreFundamental ────────────────────────────────────────────────

function scoreFundamentalOne({
  fundamento,
  fundEntry,
  subtypeList,
  effectiveDurationSec,
  weights,
  targetRate
}) {
  // Rodada 17: variação do sorteio (só Movement Lab) — pontuação própria
  if (fundEntry && fundEntry.tipo === 'variacao') {
    return scoreVariacaoOne({ fundamento, fundEntry, effectiveDurationSec, weights });
  }
  const events = Number(fundEntry.events) || 0;
  const density = Number(fundEntry.density) || 0;

  const presencaScore     = densityToPresenceScore(density);
  const ratePerSec        = effectiveDurationSec > 0 ? (events / effectiveDurationSec) : 0;
  const frequenciaScore   = rateToFrequencyScore(ratePerSec, targetRate);
  const distribuicaoScore = distributionScore(fundEntry.bySegment && fundEntry.bySegment.eventsBySegment);
  const variedadeScoreVal = varietyScore(fundEntry, subtypeList);

  const components = {
    presenca:     presencaScore,
    frequencia:   frequenciaScore,
    distribuicao: distribuicaoScore,
    variedade:    variedadeScoreVal
  };

  const score = combineWithWeights(components, weights);
  const banda = classifyScore(score);

  // ── S4 · feedback dual (top-level = especialista; .simplificado = aditivo)
  const feedbackEsp = buildFeedback({
    fundamento,
    score,
    components,
    fundEntry,
    subtypeList: subtypeList || [],
    ratePerSec,
    targetRate,
    effectiveDurationSec
  });
  const feedbackSimp = buildFeedbackSimplificado({
    fundamento,
    score,
    components,
    fundEntry,
    subtypeList: subtypeList || [],
    ratePerSec,
    targetRate,
    effectiveDurationSec
  });
  const feedback = {
    diagnostico:  feedbackEsp.diagnostico,
    pontosFortes: feedbackEsp.pontosFortes,
    sugestoes:    feedbackEsp.sugestoes,
    simplificado: {
      diagnostico:  feedbackSimp.diagnostico,
      pontosFortes: feedbackSimp.pontosFortes,
      sugestoes:    feedbackSimp.sugestoes
    }
  };

  // Subtipos: pontuação individual (só presenca+frequencia+distribuicao — não
  // há sub-subtipos para variedade). Pesos redistribuídos internamente.
  let bySubtype = null;
  if (fundEntry.hasSubtypes && fundEntry.bySubtype) {
    bySubtype = {};
    const subWeights = { presenca: 0.55, frequencia: 0.20, distribuicao: 0.25 };
    for (const sub of subtypeList) {
      const s = fundEntry.bySubtype[sub];
      if (!s) continue;
      const sEvents  = Number(s.events) || 0;
      const sDensity = Number(s.density) || 0;
      const sRate    = effectiveDurationSec > 0 ? (sEvents / effectiveDurationSec) : 0;
      const sComp = {
        presenca:     densityToPresenceScore(sDensity),
        frequencia:   rateToFrequencyScore(sRate, targetRate),
        distribuicao: distributionScore(s.bySegment && s.bySegment.eventsBySegment)
      };
      const sScore = combineWithWeights(sComp, subWeights);
      const sBanda = classifyScore(sScore);
      bySubtype[sub] = {
        score:        round(sScore, 1),
        banda:        sBanda.id,
        rotuloBanda:  sBanda.rotulo,
        rotuloSubtipo: s.rotuloSubtipo ?? sub,
        events:       sEvents,
        density:      sDensity,
        components:   {
          presenca:     round(sComp.presenca, 1),
          frequencia:   sComp.frequencia === null ? null : round(sComp.frequencia, 1),
          distribuicao: sComp.distribuicao === null ? null : round(sComp.distribuicao, 1)
        }
      };
    }
  }

  return {
    fundamento,
    score:        round(score, 1),
    banda:        banda.id,
    rotuloBanda:  banda.rotulo,
    // S5 · rótulo simplificado paralelo ao rotuloBanda (mesma banda, vocab
    // acessível). Consumidores antigos ignoram; novos leem quando renderizando
    // no modo simplificado.
    rotuloBandaSimplificado: classifyScoreSimplificado(score).rotulo,
    presenceBand: fundEntry.presence,      // ecoa a banda de densidade do detector
    density:      density,
    events:       events,
    ratePerSec:   round(ratePerSec, 3),
    targetRate:   targetRate ?? null,
    components: {
      presenca:     round(components.presenca, 1),
      frequencia:   components.frequencia   === null ? null : round(components.frequencia, 1),
      distribuicao: components.distribuicao === null ? null : round(components.distribuicao, 1),
      variedade:    components.variedade    === null ? null : round(components.variedade, 1)
    },
    pesos:        weights,
    feedback,
    bySubtype,
    // Rodada 12: leituras complementares do relatório (Fragmentação: percurso e
    // membros dos fragmentos). Repassadas sem pontuar.
    complementos: Array.isArray(fundEntry.complementos) ? fundEntry.complementos : null,
    // Rodada 18: grupo do sorteio (só no relatório restrito do Movement Lab)
    ...(fundEntry.grupo ? { grupo: fundEntry.grupo } : {})
  };
}

// ── API principal ───────────────────────────────────────────────────────────

/**
 * Pontua um report produzido por FundamentalsDetector.getReport().
 *
 * @param {object} report — objeto retornado por getReport(). Objeto congelado
 *                          é aceito (função é read-only sobre o report).
 * @param {object} [params]
 * @param {object} [params.frequencyTargets] — sobrepõe FREQUENCY_TARGETS.
 *                                             Chaves faltantes → alvo herdado
 *                                             do default; valores null → alvo
 *                                             ausente (subscore frequencia=null).
 * @param {object} [params.componentWeights] — sobrepõe COMPONENT_WEIGHTS
 *                                             (por fundamento; deep merge).
 * @param {object} [params.overallWeights]   — pesos da nota global (default:
 *                                             uniforme).
 * @param {number} [params.minEffectiveDurationSec] — override do piso de
 *                                             significância (default:
 *                                             MIN_EFFECTIVE_DURATION_SEC).
 * @returns {object} objeto congelado (shallow no top level) com meta,
 *                   byFundamental, ranking. Contrato N2b:
 *                   - meta.warnings (técnico) + meta.warnings_simplificado
 *                     (paralelo 1:1, mesmo índice, vocab acessível).
 *                   - rotuloOverall (técnico) + rotuloOverallSimplificado
 *                     (mesma banda, vocab acessível).
 */
export function scoreReport(report, params = {}) {
  if (!report || typeof report !== 'object' || !report.byFundamental) {
    throw new TypeError('scoreReport: `report` inválido — esperado objeto com byFundamental.');
  }
  const fundamentals = Array.isArray(report.fundamentals)
    ? report.fundamentals
    : Object.keys(report.byFundamental);

  const subtypes = report.subtypes && typeof report.subtypes === 'object'
    ? report.subtypes
    : {};

  const meta = report.meta || {};
  const range = meta.range || {};
  const effectiveDurationSec = Number(range.effectiveDurationSec) || 0;
  const framesUsed = Number(range.framesUsed) || 0;

  const minDur = Number.isFinite(params.minEffectiveDurationSec)
    ? params.minEffectiveDurationSec
    : MIN_EFFECTIVE_DURATION_SEC;

  const freqTargets = { ...FREQUENCY_TARGETS, ...(params.frequencyTargets || {}) };
  const weightsAll  = { ...COMPONENT_WEIGHTS };
  if (params.componentWeights && typeof params.componentWeights === 'object') {
    for (const f of Object.keys(params.componentWeights)) {
      weightsAll[f] = { ...(weightsAll[f] || {}), ...params.componentWeights[f] };
    }
  }
  const overallWeights = params.overallWeights && typeof params.overallWeights === 'object'
    ? params.overallWeights
    : OVERALL_WEIGHTS_UNIFORM;

  const byFundamental = {};

  // ── S6 · Warnings paralelos (técnico + simplificado). Índice 1:1 garantido
  // por push simultâneo em cada ramo condicional. Rodadas futuras que
  // adicionarem warnings DEVEM manter a paridade.
  const warnings = [];
  const warningsSimplificado = [];

  if (framesUsed === 0 || effectiveDurationSec <= 0) {
    warnings.push('range sem frames efetivos — todos os scores serão 0');
    warningsSimplificado.push(
      'Não deu pra ler frames suficientes desse trecho — as notas ficaram zeradas.' /* CALIBRAR-N2b */
    );
  } else if (effectiveDurationSec < minDur) {
    warnings.push(
      `duração efetiva (${effectiveDurationSec.toFixed(2)}s) abaixo do piso de significância ` +
      `(${minDur}s) — resultados de baixa confiança`
    );
    warningsSimplificado.push(
      `Trecho muito curto (${effectiveDurationSec.toFixed(2)}s) pra uma análise confiável — leia os resultados com cautela.` /* CALIBRAR-N2b */
    );
  }
  if (Number(range.skippedFraction) > 0.30) {
    const pct = (range.skippedFraction * 100).toFixed(0);
    warnings.push(
      `${pct}% dos frames do range foram descartados pelo posture guard — ` +
      `densidades podem estar infladas`
    );
    warningsSimplificado.push(
      `${pct}% do trecho foi descartado porque a pose não estava clara — os resultados podem estar exagerados.` /* CALIBRAR-N2b */
    );
  }

  for (const f of fundamentals) {
    const fundEntry = report.byFundamental[f];
    if (!fundEntry) continue;
    const subList = Array.isArray(subtypes[f]) ? subtypes[f] : [];
    const weights = weightsAll[f] || COMPONENT_WEIGHTS[f] || { presenca: 1 };
    const target  = Object.prototype.hasOwnProperty.call(freqTargets, f)
      ? freqTargets[f]
      : null;

    byFundamental[f] = scoreFundamentalOne({
      fundamento: f,
      fundEntry,
      subtypeList: subList,
      effectiveDurationSec,
      weights,
      targetRate: target
    });
  }

  // Notas globais
  let sumW = 0, sumWS = 0;
  let richHits = 0, richTotal = 0;
  for (const f of fundamentals) {
    const entry = byFundamental[f];
    if (!entry) continue;
    const w = Number(overallWeights[f]) || 0;
    if (w > 0) {
      sumW  += w;
      sumWS += w * (Number(entry.score) || 0);
    }
    richTotal++;
    const dens = Number(entry.density) || 0;
    if (dens >= RICHNESS_MIN_DENSITY) richHits++;
  }
  const scoreOverall = sumW > 0 ? sumWS / sumW : 0;
  const richness     = richTotal > 0 ? richHits / richTotal : 0;

  // Ranking
  const ranking = fundamentals
    .filter(f => byFundamental[f])
    .map(f => ({
      fundamento: f,
      score: byFundamental[f].score,
      banda: byFundamental[f].banda
    }))
    .sort((a, b) => b.score - a.score);

  const overallBanda      = classifyScore(scoreOverall);
  const overallBandaSimp  = classifyScoreSimplificado(scoreOverall);

  return Object.freeze({
    meta: Object.freeze({
      effectiveDurationSec: round(effectiveDurationSec, 3),
      framesUsed,
      fps: Number(meta.fps) || null,
      rangeStartSec: Number.isFinite(range.startSec) ? range.startSec : null,
      rangeEndSec:   Number.isFinite(range.endSec)   ? range.endSec   : null,
      replayUsed:    Boolean(range.replayUsed),
      warnings:              Object.freeze(warnings),
      warnings_simplificado: Object.freeze(warningsSimplificado) // S6
    }),
    scoreOverall: round(scoreOverall, 1),
    bandaOverall: overallBanda.id,
    rotuloOverall:            overallBanda.rotulo,
    rotuloOverallSimplificado: overallBandaSimp.rotulo,           // S6
    richness: round(richness, 3),
    richnessCount: `${richHits}/${richTotal}`,
    byFundamental: Object.freeze(byFundamental),
    ranking: Object.freeze(ranking)
  });
}

// ── Helpers exportados para reuso e testabilidade ───────────────────────────

export const _internals = Object.freeze({
  densityToPresenceScore,
  rateToFrequencyScore,
  distributionScore,
  varietyScore,
  combineWithWeights,
  clamp01,
  round,
  // N2b — internals do modo simplificado
  buildFeedback,
  buildFeedbackSimplificado,
  SIMPLIFIED_BAND_ROTULOS,
  SIMPLIFIED_DIAGNOSTICOS,
  SIMPLIFIED_COMPONENT_STRINGS
});