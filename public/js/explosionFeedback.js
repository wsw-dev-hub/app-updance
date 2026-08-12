// ============================================================================
// FEEDBACK COREOGRÁFICO POR SEGMENTO — correspondente a renderExplosionChart
// ----------------------------------------------------------------------------
// REGRA ÚNICA DESTE MÓDULO:
//
//   Todo número deste painel vem da MESMA função que alimenta as barras
//   exibidas pelo renderExplosionChart: buildSegmentOverlap(data) — a
//   decomposição da CONVERGÊNCIA por segmento (perLabel/index/pairs), com
//   arms/legs = laterais (arms_left+arms_right, legs_left+legs_right).
//   NÃO se recomputa a matriz a partir de data.segments, NÃO se lê
//   effortWeighted/effortCounts — isso reintroduziria a dupla fonte de verdade
//   que o chart deixou de usar (a pilha 'esforco' foi desativada; a única
//   pilha ativa é 'convergencia').
//
// DISTINÇÃO vs. effortFeedback.js:
//   effortFeedback.js mede a série do DOUGHNUT via buildOverlapSeries (anel
//   interno; escopo global agregado). ESTE módulo mede a CONVERGÊNCIA POR
//   SEGMENTO (buildSegmentOverlap; matriz seg × qualidade). São séries
//   diferentes na FORMA (global vs. per-segmento), embora ambas partam de
//   overlapRaw. Por isso o % de uma dimensão aqui pode divergir do painel do
//   doughnut para o MESMO perfil — é o preço da granularidade por segmento
//   que este painel entrega e que justifica sua existência.
//
//   ATENÇÃO — SANEAMENTO POSTERIOR: os OBJETIVOS.alvos importados de
//   effortFeedback.js foram calibrados contra buildOverlapSeries (global).
//   A aplicação de OBJETIVOS sobre a % por level derivada de
//   buildSegmentOverlap (matriz per-segmento) é aritméticamente coerente,
//   mas a semântica das faixas-alvo precisa ser reavaliada em passe futuro.
//
// O que reusa de effortFeedback.js (fonte única do vocabulário/perfis e da
// MATEMÁTICA de aderência — nunca das dicas):
//   OBJETIVOS, DIMENSAO, FAIXA_DA_DIMENSAO, DIMENSOES, PERFIS, validarObjetivo,
//   aderenciaDe.
//   → As DICAS são NATIVAS deste módulo (catálogo DICA_ESCOPO) e cientes de
//     segmento: não há import de SUGESTAO/ACAO_LEIGA/EXERCICIO. A dica aponta
//     EM QUAL segmento agir, calculado a partir da própria matriz do chart —
//     recurso que só este painel tem, e que justifica o catálogo separado.
//   → `agil_leve` NÃO é definido aqui. A resolução (agil_leve→percussivo) é do
//     resolvePerfilFeedback() em fpsCalculate.js. Este módulo recebe já a chave
//     resolvida; se receber uma chave fora de OBJETIVOS, degrada APENAS o bloco
//     de dicas (mantém influência, notas e desempenho).
//
// CONTRATO DE FORMATAÇÃO: reusa as classes udx-report* já definidas em
// index.html / format_modal-trilhas.css. Nenhuma classe/token/ícone/variável
// CSS é criada, renomeada ou removida.
// ============================================================================

import {
  buildSegmentOverlap,
  EFFORT_LEVELS,
  EXPLOSION_DISPLAY_SEGMENTS
} from './explosionChart.js';

import {
  OBJETIVOS, DIMENSAO, FAIXA_DA_DIMENSAO, DIMENSOES, PERFIS, validarObjetivo,
  aderenciaDe
} from './effortFeedback.js';

import {
  paraHtmlTreino,
  paraTextoTreino,
  resumoTreino
} from './explosionTraining.js';

// ── Rótulo humano de cada segmento (só apresentação; não é fonte de dado) ────
const NOME_SEGMENTO = Object.freeze({
  head: 'Cabeça', torso: 'Tronco', hips: 'Quadril', arms: 'Braços', legs: 'Pernas'
});
// Rótulo humano dos 5 sinais de intenção motora (motorIntentProfile).
const NOME_RECURSO = Object.freeze({
  dinamica: 'Dinâmica', energia: 'Energia', fluidez: 'Fluidez',
  resistencia: 'Resistência', impacto: 'Impacto'
});
const RECURSOS = Object.freeze(['dinamica', 'energia', 'fluidez', 'resistencia', 'impacto']);

// ── CATÁLOGO NATIVO DE DICAS (escopo por segmento) ───────────────────────────
// Estrutura própria deste painel. NÃO reaproveita SUGESTAO/ACAO_LEIGA/EXERCICIO
// de effortFeedback.js. Cada dimensão traz:
//   foco    — o que a qualidade representa, em uma linha.
//   aumentar/reduzir — { acao, drill } estruturados por DIREÇÃO do ajuste.
// O ALVO NO CORPO (em qual segmento agir) não fica aqui: é calculado por
// _segmentosAlvo() a partir da matriz do chart e injetado na renderização.
const DICA_ESCOPO = Object.freeze({
  Impacto: Object.freeze({
    foco: 'ataque percussivo: acentos, chegadas marcadas e freios secos',
    aumentar: Object.freeze({
      acao: 'cravar acentos e paradas abruptas, levando o gesto ao pico e travando-o',
      drill: 'execute a frase marcando cada acento com um freio seco de 1 tempo antes de seguir' }),
    reduzir: Object.freeze({
      acao: 'deixar parte dos gestos chegar sem freio, diluindo os acentos mais fortes',
      drill: 'refaça a frase permitindo que metade das chegadas escorra sem travar' })
  }),
  Agilidade: Object.freeze({
    foco: 'velocidade de transição e trocas rápidas de direção',
    aumentar: Object.freeze({
      acao: 'encurtar as passagens e multiplicar as mudanças de direção',
      drill: 'repita a mesma sequência cortando o tempo de cada transição pela metade' }),
    reduzir: Object.freeze({
      acao: 'dar mais tempo às passagens, deixando trechos respirarem entre trocas',
      drill: 'insira uma suspensão de 1 tempo antes de cada mudança de direção' })
  }),
  Densidade: Object.freeze({
    foco: 'peso ativo, resistência e sustentação carregada',
    aumentar: Object.freeze({
      acao: 'adicionar resistência e apoios sustentados, como se movesse contra carga',
      drill: 'faça a frase empurrando um peso imaginário, sustentando cada apoio' }),
    reduzir: Object.freeze({
      acao: 'aliviar o esforço muscular, soltando o peso em parte do material',
      drill: 'refaça reduzindo o tônus, deixando o gesto cair pela própria gravidade' })
  }),
  Fluidez: Object.freeze({
    foco: 'continuidade encadeada, ondulação e trajetória sem freio',
    aumentar: Object.freeze({
      acao: 'ligar um gesto ao outro sem interrupção, criando trajetórias contínuas',
      drill: 'encadeie duas frases sem nenhuma parada entre elas, num só fluxo' }),
    reduzir: Object.freeze({
      acao: 'quebrar alguns encadeamentos e assumir cortes mais definidos',
      drill: 'divida a frase em três blocos com paradas nítidas entre eles' })
  }),
  Leveza: Object.freeze({
    foco: 'ausência de peso, distalidade e qualidade aérea',
    aumentar: Object.freeze({
      acao: 'tirar o peso dos apoios e levar o gesto às extremidades e ao ar',
      drill: 'execute nas meias-pontas, conduzindo o movimento pelas pontas dos dedos' }),
    reduzir: Object.freeze({
      acao: 'ancorar mais o corpo no chão, assumindo apoios plenos',
      drill: 'refaça com os pés inteiros no solo, buscando o peso a cada apoio' })
  }),
  Detalhamento: Object.freeze({
    foco: 'micro-amplitude, isolamentos e economia gestual',
    aumentar: Object.freeze({
      acao: 'incluir isolamentos e articulações pequenas, reduzindo a amplitude',
      drill: 'refaça a frase na metade da amplitude, mantendo a mesma intenção' }),
    reduzir: Object.freeze({
      acao: 'abrir a amplitude e ocupar mais espaço com o corpo inteiro',
      drill: 'amplie cada gesto ao máximo alcance, projetando-o para fora do corpo' })
  })
});

// ════════════════════════════════════════════════════════════════════════════
// §1 UTILIDADES PURAS
// ════════════════════════════════════════════════════════════════════════════

const _num = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const _r1  = v => Math.round(_num(v) * 10) / 10;

// Entropia de Shannon normalizada pelo nº de categorias ATIVAS → [0,1].
// 1 = distribuição perfeitamente uniforme entre as qualidades ativas;
// 0 = concentração total numa única qualidade (ou nada ativo).
function _entropiaNorm(vals) {
  const ativos = vals.filter(v => v > 0);
  const tot = ativos.reduce((a, b) => a + b, 0);
  if (tot <= 0 || ativos.length <= 1) return 0;
  let H = 0;
  ativos.forEach(v => { const p = v / tot; H -= p * Math.log2(p); });
  return H / Math.log2(ativos.length);
}
// [0,1] → nota 0–10 com 1 casa.
const _nota10 = x => Math.round(Math.max(0, Math.min(1, _num(x))) * 100) / 10;

// ════════════════════════════════════════════════════════════════════════════
// §2 LEITURA — data → objeto puro (números são CAMPOS, nunca texto)
// ════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════
// §2 LEITURA — data → objeto puro (números são CAMPOS, nunca texto)
// ════════════════════════════════════════════════════════════════════════════

// ── FONTE ÚNICA: matriz de CONVERGÊNCIA por segmento × qualidade ─────────────
// Wrapper leve sobre buildSegmentOverlap com a MESMA forma que a antiga matriz
// de esforço {segments, levels, perSeg, globalPerLevel}. Isso permite que
// _segmentosAlvo e demais consumidores permaneçam com assinatura inalterada.
//
// perSeg[seg][lvl]     = ov[seg].perLabel[lvl]  (participação da qualidade lvl
//                        na convergência do segmento — Σ_pairs que incluem lvl)
// globalPerLevel[lvl]  = Σ_seg perSeg[seg][lvl]  (altura visual da camada lvl
//                        somada em todos os segmentos, no chart)
//
// Invariantes (harness T1–T3): Σ_seg (Σ_l perSeg[s][l]) == Σ_l globalPerLevel[l];
// influencia (Σ_l perSeg[s][l] / grande) coincide com a fração de altura da
// coluna do segmento no chart (porque cada par contribui com 2 partes, mas o
// fator 2 cancela no quociente).
function _matrizOverlap(data) {
  const ov = buildSegmentOverlap(data);
  const segData = data?.segments ?? {};
  const segs = EXPLOSION_DISPLAY_SEGMENTS.filter(s => segData[s]);
  const levels = EFFORT_LEVELS.slice();
  const perSeg = {};
  segs.forEach(s => {
    perSeg[s] = {};
    levels.forEach(l => { perSeg[s][l] = _num(ov[s]?.perLabel?.[l]); });
  });
  const globalPerLevel = {};
  levels.forEach(l => {
    globalPerLevel[l] = segs.reduce((a, s) => a + perSeg[s][l], 0);
  });
  return { segments: segs, levels, perSeg, globalPerLevel, _ov: ov };
}

// ── Item 1: percentual de INFLUÊNCIA de cada segmento na coreografia ──────────
// influencia[seg] = (Σ_nível esforço ponderado do segmento) / (Σ global) × 100.
// Fonte: buildSegmentEffortMatrix — a MESMA coluna do explosionChart. Invariante
// garantida por construção: Σ_seg influencia == 100 (harness T1/T2).
export function lerInfluencia(data) {
  const m = _matrizOverlap(data);
  const totais = {};
  let grande = 0;
  m.segments.forEach(seg => {
    const t = m.levels.reduce((s, l) => s + _num(m.perSeg[seg][l]), 0);
    totais[seg] = t; grande += t;
  });
  const itens = m.segments.map(seg => ({
    seg,
    nome: NOME_SEGMENTO[seg] ?? seg,
    total: _r1(totais[seg]),
    pct: grande > 0 ? _r1((totais[seg] / grande) * 100) : 0
  })).sort((a, b) => b.pct - a.pct || a.seg.localeCompare(b.seg, 'pt-BR'));
  return { ok: grande > 0, segments: m.segments, grande: _r1(grande), itens };
}

// ── Item 3: notas 0–10 por segmento ──────────────────────────────────────────
// complexidade  = seg.complexity (métrica canônica do calculator, l.6035-6041,
//                 entropia sobre faixas de VELOCIDADE) × 10 — REUSO, sem 2ª fonte.
// versatilidade = entropia normalizada da distribuição QUALITATIVA do segmento
//                 (perLabel da CONVERGÊNCIA — mesma fonte do chart) × 10 — mede
//                 quão distribuído entre as 6 qualidades o segmento converge.
// recursos.*    = motorIntentProfile (já normalizado [0,1] no calculator,
//                 l.5942-5948) × 10 — os 5 sinais de intenção motora.
// convergencia  = ov[seg].index (índice bruto de sobreposição do seg) — mesma
//                 base que agora alimenta perSeg via _matrizOverlap._ov.
export function lerNotas(data) {
  const m  = _matrizOverlap(data);
  const ov = m._ov;
  const segData = data?.segments ?? {};
  const out = {};
  m.segments.forEach(seg => {
    const dist = m.levels.map(l => _num(m.perSeg[seg][l]));
    const versatilidade = _nota10(_entropiaNorm(dist));
    const complexidade  = _nota10(_num(segData[seg]?.complexity));   // canônico
    const mip = segData[seg]?.motorIntentProfile ?? {};
    const recursos = {};
    RECURSOS.forEach(d => { recursos[d] = _nota10(_num(mip[d])); });
    out[seg] = {
      seg, nome: NOME_SEGMENTO[seg] ?? seg,
      complexidade, versatilidade, recursos,
      convergencia: _r1(ov[seg]?.index ?? 0)   // índice bruto de sobreposição do seg
    };
  });
  return out;
}

// ── Item 2 (núcleo): aderência da coreografia ao perfil desejado ──────────────
// Mapeia a distribuição QUALITATIVA global (Σ_seg perLabel da convergência —
// mesma base do chart) para o espaço de DIMENSAO e compara com as faixas-alvo
// de OBJETIVOS via aderenciaDe. Se o objetivo não existir em OBJETIVOS,
// retorna ok:false COM motivo (o bloco de dicas dirá isso; os demais blocos
// continuam). Ver nota de saneamento no cabeçalho sobre calibração das faixas.
export function lerAderencia(data, objetivo = 'equilibrado') {
  const obj = (typeof objetivo === 'string') ? OBJETIVOS[objetivo] : objetivo;
  if (!obj) return { ok: false, motivo: `perfil "${objetivo}" não existe no catálogo (OBJETIVOS)`, objetivo };
  const errs = validarObjetivo(obj);
  if (errs.length) return { ok: false, motivo: 'perfil inválido', erros: errs, objetivo };

  const m = _matrizOverlap(data);
  const tot = m.levels.reduce((s, l) => s + _num(m.globalPerLevel[l]), 0);
  if (tot <= 0) return { ok: false, motivo: 'sem convergência qualitativa detectada', objetivo };

  const pesos = obj.pesos ?? {};
  const porDim = DIMENSOES.map(dim => {
    const lvl = FAIXA_DA_DIMENSAO[dim];
    const pct = (_num(m.globalPerLevel[lvl]) / tot) * 100;
    const a   = obj.alvos[dim];
    const ad  = aderenciaDe(pct, a);
    return {
      dimensao: dim, faixa: lvl,
      pct: _r1(pct),
      alvoIdeal: `${_r1(a.idealMin)}–${_r1(a.idealMax)}%`,
      status: ad.status, acao: ad.acao,
      lacuna: _r1(ad.lacuna), excessivo: !!ad.excessivo,
      peso: _num(pesos[dim]) || 1,
      // prioridade = lacuna × peso do objetivo (dimensões-âncora pesam mais)
      prioridade: _r1(ad.lacuna * (_num(pesos[dim]) || 1))
    };
  });
  const aderenciaMedia = _r1(
    porDim.reduce((s, d) => s + (d.status === 'ideal' ? 1 : d.status === 'dentro' ? 0.85 : Math.max(0, 1 - d.lacuna / 40)), 0)
    / porDim.length * 10
  );
  return {
    ok: true, objetivo: obj.id, nome: obj.nome, descricao: obj.descricao,
    porDim, aderenciaMedia,
    ordem: porDim.slice().sort((a, b) => b.prioridade - a.prioridade)
  };
}

// ── ALVO NO CORPO: em quais segmentos agir para mover a qualidade `lvl` ────────
// Puramente data-driven (matriz do chart) — nada semântico:
//   reduzir  → segmentos onde a qualidade está mais CONCENTRADA (maior perSeg[lvl]).
//   aumentar → segmentos de maior INFLUÊNCIA que SUBUTILIZAM a qualidade
//              (share do segmento ≤ share médio) → maior oportunidade de ganho.
function _segmentosAlvo(m, lvl, direcao, topK = 2) {
  const segs = m.segments;
  const totalSeg = {};
  segs.forEach(s => { totalSeg[s] = m.levels.reduce((a, l) => a + _num(m.perSeg[s][l]), 0); });
  const grande = segs.reduce((a, s) => a + totalSeg[s], 0) || 1;
  const somaLvl = segs.reduce((a, s) => a + _num(m.perSeg[s][lvl]), 0);
  const shareGlobalLvl = somaLvl / grande;
  const shareSeg = s => (totalSeg[s] > 0 ? _num(m.perSeg[s][lvl]) / totalSeg[s] : 0);

  let ranked;
  if (direcao === 'reduzir') {
    ranked = segs.filter(s => _num(m.perSeg[s][lvl]) > 0)
                 .sort((a, b) => _num(m.perSeg[b][lvl]) - _num(m.perSeg[a][lvl]));
  } else {
    const cand = segs.filter(s => totalSeg[s] > 0 && shareSeg(s) <= shareGlobalLvl);
    const base = cand.length ? cand : segs.filter(s => totalSeg[s] > 0);
    ranked = base.sort((a, b) => (totalSeg[b] - totalSeg[a]) || (shareSeg(a) - shareSeg(b)));
  }
  return ranked.slice(0, topK).map(s => ({
    seg: s, nome: NOME_SEGMENTO[s] ?? s,
    valor: _r1(m.perSeg[s][lvl]),
    influencia: _r1((totalSeg[s] / grande) * 100)
  }));
}

// ── Item 2 (dicas): catálogo NATIVO + alvo por segmento calculado da matriz ────
// Estrutura por dica: { dimensao, faixa, direcao, atual, alvo, foco, acao, drill,
//                       segmentos[], segmentosTexto }. Não usa as tabelas de
// effortFeedback.js — atende ao escopo por segmento deste painel. O ranking dos
// segmentos-alvo agora opera sobre a matriz de convergência (perLabel), coerente
// com o que o usuário lê no chart.
export function buildDicas(data, aderencia, topN = 4) {
  if (!aderencia?.ok) return { ok: false, motivo: aderencia?.motivo ?? 'indisponível', lista: [] };
  const m = _matrizOverlap(data);
  const alvos = aderencia.ordem.filter(d => d.acao !== 'manter').slice(0, topN);
  const lista = alvos.map(d => {
    const cat = DICA_ESCOPO[d.dimensao] ?? {};
    const dir = cat[d.acao] ?? {};
    const segs = _segmentosAlvo(m, d.faixa, d.acao);
    return {
      dimensao: d.dimensao, faixa: d.faixa,
      direcao: d.acao,                                 // 'aumentar' | 'reduzir'
      atual: d.pct, alvo: d.alvoIdeal,
      foco: cat.foco ?? '',
      acao: dir.acao ?? '',
      drill: dir.drill ?? '',
      segmentos: segs,
      segmentosTexto: segs.length ? segs.map(s => s.nome).join(' e ') : '—'
    };
  });
  const emDia = aderencia.porDim.filter(d => d.acao === 'manter').map(d => d.dimensao);
  return { ok: true, lista, emDia };
}

// ── Item 4: análise de desempenho coreográfico (síntese) ──────────────────────
export function lerDesempenho(data, influencia, notas, aderencia) {
  const m = _matrizOverlap(data);
  const tot = m.levels.reduce((s, l) => s + _num(m.globalPerLevel[l]), 0) || 1;

  // Qualidade dominante global = maior camada empilhada do chart (soma vertical
  // por qualidade cruzando todos os segmentos).
  const porNivel = m.levels
    .map(l => ({ nivel: l, pct: _r1((_num(m.globalPerLevel[l]) / tot) * 100) }))
    .sort((a, b) => b.pct - a.pct);
  const dominante = porNivel[0];

  // Segmento mais influente e mais versátil.
  const maisInfluente = influencia.itens[0] ?? null;
  const arrNotas = Object.values(notas);
  const maisVersatil = arrNotas.slice().sort((a, b) => b.versatilidade - a.versatilidade)[0] ?? null;
  const maisComplexo = arrNotas.slice().sort((a, b) => b.complexidade - a.complexidade)[0] ?? null;

  // Equilíbrio de influência entre segmentos (entropia das % de influência).
  const equilibrioInfluencia = _nota10(
    _entropiaNorm(influencia.itens.map(i => i.pct))
  );

  return {
    ok: true,
    densidade: data?.global?.density ?? '—',
    nivel: data?.global?.level ?? '—',
    qualidadeDominante: dominante,
    distribuicaoNiveis: porNivel,
    maisInfluente, maisVersatil, maisComplexo,
    equilibrioInfluencia,
    aderenciaMedia: aderencia?.ok ? aderencia.aderenciaMedia : null,
    perfilNome: aderencia?.ok ? aderencia.nome : null
  };
}

// ── LEITURA COMPLETA (pura) ───────────────────────────────────────────────────
export function ler(data, objetivo = 'equilibrado') {
  if (!data || !data.segments) {
    return { ok: false, motivo: 'dados de explosão inválidos ou inexistentes' };
  }
  const influencia = lerInfluencia(data);
  if (!influencia.ok) {
    return { ok: false, motivo: 'nenhum esforço qualitativo por segmento detectado' };
  }
  const notas     = lerNotas(data);
  const aderencia  = lerAderencia(data, objetivo);
  const dicas      = buildDicas(data, aderencia);
  const desempenho = lerDesempenho(data, influencia, notas, aderencia);
  return { ok: true, objetivo, influencia, notas, aderencia, dicas, desempenho };
}

// ════════════════════════════════════════════════════════════════════════════
// §3 RENDERIZAÇÃO — reusa as classes udx-report* (nenhuma CSS nova)
// ════════════════════════════════════════════════════════════════════════════

function _esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function _bloco(id, fam, titulo, icone, corpoHtml) {
  const head = `<div class="udx-report__head">` +
    `<span class="udx-report__chip" aria-hidden="true"><i class="mdi ${_esc(icone)}"></i></span>` +
    `<h4 class="udx-report__title">${_esc(titulo)}</h4></div>`;
  return `<section class="udx-report__block" data-bloco="${_esc(fam)}" data-id="${_esc(id)}">${head}${corpoHtml}</section>`;
}
function _li(texto, marca = '•', tom = '', barra = null) {
  const dtom = tom ? ` data-tom="${_esc(tom)}"` : '';
  const nb = Number(barra);
  const b = Number.isFinite(nb)
    ? `<span class="udx-report__bar" role="presentation" style="--udx-bar:${Math.max(0, Math.min(100, nb)).toFixed(1)}%"></span>` : '';
  const m = marca ? `<span class="udx-report__marker" aria-hidden="true">${_esc(marca)}</span>` : '';
  return `<li class="udx-report__item"${dtom}>${m}<span class="udx-report__text">${_esc(texto)}${b}</span></li>`;
}

// ── MODOS (independentes do modo global de effortFeedback.js) ────────────────
export const MODOS = Object.freeze({
  especialista: { id: 'especialista', nome: 'Especialista' },
  simplificado: { id: 'simplificado', nome: 'Simplificado' },
  dicas:        { id: 'dicas',        nome: 'Dicas de Treino' }
});
export const MODO_PADRAO = 'especialista';
export function normalizarModo(m) {
  const raw = (m && typeof m === 'object') ? (m.modo ?? m.mode ?? m.id) : m;
  const k = String(raw ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODOS, k) ? k : MODO_PADRAO;
}
// Grau qualitativo (usado no modo simplificado — sem números).
const _grauNota = n => (n >= 7 ? 'alto' : n >= 4 ? 'moderado' : 'baixo');
const _grauAderencia = n => (n >= 8 ? 'forte' : n >= 5 ? 'moderada' : 'ainda distante');

// ── HTML — modo ESPECIALISTA (com números) ───────────────────────────────────
function _htmlEspecialista(leitura) {
  const { influencia, notas, aderencia, dicas, desempenho } = leitura;

  const b1 = _bloco('influencia', 'caracteristicas', 'Influência de cada segmento', 'mdi-chart-donut',
    `<ul class="udx-report__list">` +
    influencia.itens.map(i => _li(`${i.nome}: ${i.pct.toFixed(1)}%`, '•', 'nota', i.pct)).join('') +
    `</ul>`);

  let b2;
  if (dicas.ok) {
    const cab = `<p class="udx-report__para">Perfil desejado: <strong>${_esc(aderencia.nome)}</strong> — ${_esc(aderencia.descricao)}</p>`;
    const itens = dicas.lista.length
      ? dicas.lista.map(d => {
          const seta = d.direcao === 'aumentar' ? '↑' : '↓';
          const tom  = d.direcao === 'aumentar' ? 'subir' : 'descer';
          const verbo = d.direcao === 'aumentar' ? 'Aumentar' : 'Reduzir';
          const onde  = d.direcao === 'aumentar'
            ? `Onde agir: ${d.segmentosTexto} (maior influência com menor uso da qualidade).`
            : `Onde agir: ${d.segmentosTexto} (onde a qualidade está concentrada).`;
          const texto = `${verbo} ${d.dimensao} — ${d.foco}. ` +
            `Atual ${d.atual.toFixed(1)}% → alvo ${d.alvo}. ` +
            `${onde} Ação: ${d.acao}. Exercício: ${d.drill}.`;
          return _li(texto, seta, tom);
        }).join('')
      : _li('Todas as dimensões já estão dentro da faixa-alvo. Mantenha.', '✓', 'ok');
    const emDia = dicas.emDia?.length
      ? `<p class="udx-report__para">Já no alvo: ${_esc(dicas.emDia.join(', '))}.</p>` : '';
    b2 = _bloco('dicas', 'sugestoes', 'Dicas de treino para o perfil desejado', 'mdi-dumbbell',
      `<div class="udx-report__prose">${cab}</div><ul class="udx-report__list">${itens}</ul>` +
      `<div class="udx-report__prose">${emDia}</div>`);
  } else {
    b2 = _bloco('dicas', 'sugestoes', 'Dicas de treino para o perfil desejado', 'mdi-dumbbell',
      `<p class="udx-report__empty">Perfil sem faixas-alvo no catálogo: ${_esc(aderencia?.motivo ?? '—')}. ` +
      `Selecione um perfil implementado em OBJETIVOS (effortFeedback.js) para gerar dicas.</p>`);
  }

  const b3corpo = Object.values(notas).map(n => {
    const rec = RECURSOS.map(d => `${NOME_RECURSO[d]} ${n.recursos[d].toFixed(1)}`).join(' · ');
    return `<li class="udx-report__item"><span class="udx-report__marker" aria-hidden="true">•</span>` +
      `<span class="udx-report__text"><strong>${_esc(n.nome)}</strong> — ` +
      `Complexidade ${n.complexidade.toFixed(1)}/10 · Versatilidade ${n.versatilidade.toFixed(1)}/10<br>` +
      `Recursos: ${_esc(rec)}</span></li>`;
  }).join('');
  const b3 = _bloco('notas', 'perfil', 'Notas por segmento (0–10)', 'mdi-numeric',
    `<ul class="udx-report__list">${b3corpo}</ul>`);

  const d = desempenho;
  const linhas = [
    `Densidade global: ${_esc(d.densidade)} · Nível: ${_esc(d.nivel)}.`,
    `Qualidade dominante: ${_esc(d.qualidadeDominante.nivel)} (${d.qualidadeDominante.pct.toFixed(1)}%).`,
    d.maisInfluente ? `Segmento mais influente: ${_esc(d.maisInfluente.nome)} (${d.maisInfluente.pct.toFixed(1)}%).` : '',
    d.maisVersatil ? `Mais versátil: ${_esc(d.maisVersatil.nome)} (${d.maisVersatil.versatilidade.toFixed(1)}/10).` : '',
    d.maisComplexo ? `Mais complexo: ${_esc(d.maisComplexo.nome)} (${d.maisComplexo.complexidade.toFixed(1)}/10).` : '',
    `Equilíbrio de influência entre segmentos: ${d.equilibrioInfluencia.toFixed(1)}/10.`,
    (d.aderenciaMedia != null) ? `Aderência ao perfil "${_esc(d.perfilNome)}": ${d.aderenciaMedia.toFixed(1)}/10.` : ''
  ].filter(Boolean);
  const b4 = _bloco('desempenho', 'veredito', 'Análise de desempenho coreográfico', 'mdi-chart-line',
    `<div class="udx-report__prose">${linhas.map(t => `<p class="udx-report__para">${_esc(t)}</p>`).join('')}</div>`);

  const rodape = `Números derivados da mesma série do gráfico "Explosão Coreográfica" ` +
    `(convergência decomposta por segmento). O painel do doughnut usa a série ` +
    `de sobreposição global — mesma origem em overlapRaw, forma diferente.`;
  return `<div class="udx-report udx-report--especialista" data-mode="especialista">` +
    b1 + b2 + b3 + b4 +
    `<p class="udx-report__footer">${_esc(rodape)}</p></div>`;
}

// ── HTML — modo SIMPLIFICADO (dissertativo, sem números) ──────────────────────
function _htmlSimplificado(leitura) {
  const { influencia, notas, aderencia, dicas, desempenho } = leitura;
  const itens = influencia.itens;
  const topInf = itens.slice(0, 2).map(i => i.nome).join(' e ');
  const ultInf = itens.length ? itens[itens.length - 1].nome : '—';
  const b1 = _bloco('influencia', 'caracteristicas', 'Quem conduz a coreografia', 'mdi-chart-donut',
    `<div class="udx-report__prose"><p class="udx-report__para">` +
    `A coreografia é conduzida sobretudo por ${_esc(topInf)}, enquanto ${_esc(ultInf)} participa de forma mais discreta.` +
    `</p></div>`);

  let b2;
  if (dicas.ok) {
    const frases = dicas.lista.length
      ? dicas.lista.slice(0, 2).map(d => {
          const verbo = d.direcao === 'aumentar' ? 'reforçar' : 'aliviar';
          return `<p class="udx-report__para">Para ${_esc(verbo)} a qualidade de ${_esc(d.dimensao.toLowerCase())} ` +
            `(${_esc(d.foco)}), concentre o treino em ${_esc(d.segmentosTexto)}: ${_esc(d.acao)}.</p>`;
        }).join('')
      : `<p class="udx-report__para">O material já está próximo do perfil desejado — mantenha o trabalho atual.</p>`;
    b2 = _bloco('dicas', 'sugestoes', `Como se aproximar do perfil ${aderencia.nome}`, 'mdi-dumbbell',
      `<div class="udx-report__prose">${frases}</div>`);
  } else {
    b2 = _bloco('dicas', 'sugestoes', 'Dicas de treino', 'mdi-dumbbell',
      `<p class="udx-report__empty">Selecione um perfil com faixas-alvo para receber dicas de treino.</p>`);
  }

  const arr = Object.values(notas);
  const versTop = arr.slice().sort((a, b) => b.versatilidade - a.versatilidade).slice(0, 2).map(n => n.nome).join(' e ');
  const cxTop = arr.slice().sort((a, b) => b.complexidade - a.complexidade)[0]?.nome ?? '—';
  const b3 = _bloco('notas', 'perfil', 'Riqueza dos segmentos', 'mdi-numeric',
    `<div class="udx-report__prose"><p class="udx-report__para">` +
    `Os segmentos mais versáteis são ${_esc(versTop)}; o de execução mais complexa é ${_esc(cxTop)}.` +
    `</p></div>`);

  const dq = desempenho.qualidadeDominante?.nivel ?? '—';
  const grauAd = (desempenho.aderenciaMedia != null)
    ? `e sua aproximação ao perfil ${desempenho.perfilNome} é ${_grauAderencia(desempenho.aderenciaMedia)}`
    : 'e o perfil desejado não pôde ser avaliado';
  const b4 = _bloco('desempenho', 'veredito', 'Leitura geral', 'mdi-chart-line',
    `<div class="udx-report__prose"><p class="udx-report__para">` +
    `O material é predominantemente ${_esc(dq.toLowerCase())}, ${_esc(grauAd)}.` +
    `</p></div>`);

  return `<div class="udx-report udx-report--simplificado" data-mode="simplificado">` +
    b1 + b2 + b3 + b4 +
    `<p class="udx-report__footer">Leitura dissertativa. Ative o modo Especialista para percentuais e notas.</p></div>`;
}

// Dispatcher HTML (default especialista → compatível com chamadas anteriores).
export function paraHtml(leitura, modo = MODO_PADRAO) {
  if (!leitura?.ok) {
    return `<p class="udx-report__empty">${_esc(leitura?.motivo ?? 'Sem dados para o feedback por segmento.')}</p>`;
  }
  const m = normalizarModo(modo);
  if (m === 'dicas')        return paraHtmlTreino(leitura);
  if (m === 'simplificado') return _htmlSimplificado(leitura);
  return _htmlEspecialista(leitura);
}

// Resumo curto (para o <pre>): com números no especialista; sem números no simplificado.
function _resumo(leitura, modo) {
  if (!leitura?.ok) return leitura?.motivo ?? 'Sem dados.';
  const m = normalizarModo(modo);
  if (m === 'dicas') return resumoTreino(leitura);
  const d = leitura.desempenho;
  if (m === 'simplificado') {
    const grau = (d.aderenciaMedia != null) ? _grauAderencia(d.aderenciaMedia) : 'não avaliada';
    return `Material predominantemente ${d.qualidadeDominante.nivel.toLowerCase()}; ` +
      `aderência ao perfil ${leitura.aderencia?.nome ?? '—'}: ${grau}.`;
  }
  const ad = (d.aderenciaMedia != null) ? `${d.aderenciaMedia.toFixed(1)}/10` : '—';
  const inf = d.maisInfluente ? `${d.maisInfluente.nome} (${d.maisInfluente.pct.toFixed(1)}%)` : '—';
  return `Perfil ${leitura.aderencia?.nome ?? '—'} · aderência ${ad} · ` +
    `dominante ${d.qualidadeDominante.nivel} ${d.qualidadeDominante.pct.toFixed(1)}% · mais influente ${inf}`;
}

export function paraTexto(leitura, modo = MODO_PADRAO) {
  if (!leitura?.ok) return leitura?.motivo ?? 'Sem dados.';
  const m = normalizarModo(modo);
  if (m === 'dicas') return paraTextoTreino(leitura);
  if (m === 'simplificado') {
    // Versão plana do simplificado (mesmo conteúdo do HTML, sem marcação).
    const it = leitura.influencia.itens;
    const L = [];
    L.push('■ Quem conduz a coreografia');
    L.push(`  A coreografia é conduzida sobretudo por ${it.slice(0, 2).map(i => i.nome).join(' e ')}, ` +
           `enquanto ${it.length ? it[it.length - 1].nome : '—'} participa de forma mais discreta.`);
    L.push('');
    L.push(`■ Como se aproximar do perfil ${leitura.aderencia?.nome ?? '—'}`);
    if (leitura.dicas.ok && leitura.dicas.lista.length) {
      leitura.dicas.lista.slice(0, 2).forEach(d => {
        const verbo = d.direcao === 'aumentar' ? 'reforçar' : 'aliviar';
        L.push(`  Para ${verbo} ${d.dimensao.toLowerCase()} em ${d.segmentosTexto}: ${d.acao}.`);
      });
    } else {
      L.push('  Mantenha o trabalho atual.');
    }
    return L.join('\n');
  }
  const L = [];
  L.push('■ Influência de cada segmento');
  leitura.influencia.itens.forEach(i => L.push(`  ${i.nome}: ${i.pct.toFixed(1)}%`));
  L.push('');
  L.push('■ Dicas de treino para o perfil desejado');
  if (leitura.dicas.ok) {
    L.push(`  Perfil: ${leitura.aderencia.nome}`);
    if (leitura.dicas.lista.length) {
      leitura.dicas.lista.forEach(d => {
        const verbo = d.direcao === 'aumentar' ? 'Aumentar' : 'Reduzir';
        L.push(`  - ${verbo} ${d.dimensao} (${d.atual.toFixed(1)}% → ${d.alvo}) em ${d.segmentosTexto}: ${d.acao}. Exercício: ${d.drill}.`);
      });
    } else {
      L.push('  Tudo no alvo — manter.');
    }
  } else {
    L.push(`  Indisponível: ${leitura.aderencia?.motivo ?? '—'}`);
  }
  L.push('');
  L.push('■ Notas por segmento (0–10)');
  Object.values(leitura.notas).forEach(n =>
    L.push(`  ${n.nome}: complexidade ${n.complexidade.toFixed(1)} · versatilidade ${n.versatilidade.toFixed(1)}`));
  L.push('');
  L.push('■ Análise de desempenho coreográfico');
  const d = leitura.desempenho;
  L.push(`  Qualidade dominante: ${d.qualidadeDominante.nivel} (${d.qualidadeDominante.pct.toFixed(1)}%)`);
  if (d.maisInfluente) L.push(`  Mais influente: ${d.maisInfluente.nome} (${d.maisInfluente.pct.toFixed(1)}%)`);
  if (d.aderenciaMedia != null) L.push(`  Aderência ao perfil: ${d.aderenciaMedia.toFixed(1)}/10`);
  return L.join('\n');
}

// Composição por modo — fonte única de resumo/html/texto do painel.
export function compor(leitura, modo = MODO_PADRAO) {
  const m = normalizarModo(modo);
  return { modo: m, resumo: _resumo(leitura, m), html: paraHtml(leitura, m), texto: paraTexto(leitura, m) };
}

// ════════════════════════════════════════════════════════════════════════════
// §4 API DOM — aparato próprio (botões + descrição + modal), espelhando o
//    do effortDoughnut, porém INDEPENDENTE (atributo data-udx-exp-feedback-mode).
// ════════════════════════════════════════════════════════════════════════════

const _CHAVE_MODO = 'udx:explosionFeedbackMode';
const _estado = {
  leitura: null, data: null, objetivo: 'equilibrado', alvo: null,
  modo: (() => { try { return normalizarModo(globalThis.localStorage?.getItem(_CHAVE_MODO)); } catch { return MODO_PADRAO; } })()
};

// Sincroniza os botões do seletor DESTE painel (não toca nos do effortDoughnut).
function _sincronizarBotoes(m) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-udx-exp-feedback-mode]').forEach(b => {
    const ativo = b.getAttribute('data-udx-exp-feedback-mode') === m;
    b.classList.toggle('is-active', ativo);
    b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
  });
}

// Pinta os três destinos: resumo (<pre>), corpo inline (se existir) e modal.
function _pintar(alvo, leitura, modo) {
  const c = compor(leitura, modo);

  let elResumo = null;
  if (alvo && typeof alvo === 'object' && 'textContent' in alvo) elResumo = alvo;
  else if (typeof alvo === 'string' && typeof document !== 'undefined') elResumo = document.getElementById(alvo);
  if (elResumo) elResumo.textContent = c.resumo;
  else console.warn('[explosionFeedback] alvo não encontrado:', alvo);

  if (typeof document !== 'undefined') {
    const inline = document.getElementById('explosionFeedbackBody');
    if (inline) inline.innerHTML = c.html;
    const modalBody = document.getElementById('explosionFeedbackModalBody');
    if (modalBody) { modalBody.innerHTML = c.html; if (modalBody.dataset) modalBody.dataset.mode = c.modo; }
  }
  _sincronizarBotoes(c.modo);
  return c;
}

export function definirModo(modo) {
  const m = normalizarModo(modo);
  _estado.modo = m;
  try { globalThis.localStorage?.setItem(_CHAVE_MODO, m); } catch { /* modo privado */ }
  _sincronizarBotoes(m);
  if (!_estado.leitura) return false;
  _pintar(_estado.alvo, _estado.leitura, m);
  return true;
}
export const obterModo = () => _estado.modo;

// Um ÚNICO listener, guardado — só reage a [data-udx-exp-feedback-mode].
export function vincularSeletorDeModo(raiz) {
  if (typeof document === 'undefined') return false;
  const host = raiz || document;
  if (host.__udxExpFeedbackModeBound) { _sincronizarBotoes(_estado.modo); return true; }
  host.addEventListener('click', ev => {
    const alvo = ev.target?.closest?.('[data-udx-exp-feedback-mode]');
    if (!alvo) return;
    ev.preventDefault();
    definirModo(alvo.getAttribute('data-udx-exp-feedback-mode'));
  });
  host.__udxExpFeedbackModeBound = true;
  _sincronizarBotoes(_estado.modo);
  return true;
}
if (typeof document !== 'undefined') vincularSeletorDeModo();

// Entrada principal — assinatura compatível: (alvo, data, objetivo[, opts]).
export function montarFeedback(alvo, data, objetivo = 'equilibrado', opts = {}) {
  const leitura = ler(data, objetivo);
  const modo = normalizarModo(opts.modo ?? _estado.modo);
  Object.assign(_estado, { leitura, data, objetivo, alvo, modo });
  const c = _pintar(alvo, leitura, modo);
  vincularSeletorDeModo();
  return { leitura, html: c.html, texto: c.texto, resumo: c.resumo, modo: c.modo };
}

// Aliases de fachada (paralelo a effortFeedback.js).
export const mountExplosionFeedback       = montarFeedback;
export const buildExplosionFeedback       = (data, objetivo = 'equilibrado') => ler(data, objetivo);
export const setExplosionFeedbackMode     = definirModo;
export const getExplosionFeedbackMode     = obterModo;
export const attachExplosionFeedbackModeSwitch = vincularSeletorDeModo;
export const EXPLOSION_FEEDBACK_MODES     = MODOS;
export const EXPLOSION_FEEDBACK_MODE_DEFAULT = MODO_PADRAO;