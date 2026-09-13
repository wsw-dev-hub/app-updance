// effortFeedback.js
// ============================================================================
// FEEDBACK COREOGRÁFICO POR OBJETIVO — modelo v3
// ----------------------------------------------------------------------------
// REGRA ÚNICA E INEGOCIÁVEL DESTE MÓDULO:
//
//     TODO percentual exibido vem de `buildOverlapSeries(data)`.
//     Não existe segunda fonte. Não existe cadeia de degradação. Não existe
//     fallback. Se a camada de sobreposição não existe, o painel DIZ ISSO.
//
// Os modelos anteriores foram descartados porque violavam a regra por três
// caminhos distintos, todos invisíveis ao usuário:
//
//   (a) o anel do doughnut resolvia para a camada de SEGMENTO enquanto o bloco
//       de convergências resolvia para a camada SEMÂNTICA — dois números da
//       mesma tela mediam coisas diferentes ("par 56%" × "anel 37,2%");
//   (b) as duas cadeias terminavam em `effortPercentages` (via "potencial de
//       sobreposição"), de modo que, sem overlap, o perfil voltava a IMPACTANTE
//       74,8% mesmo se declarando "baseado em sobreposição";
//   (c) o painel dependia de `__udxRingSeries`, escrito pelo gráfico em estado
//       mutável compartilhado — resultado dependente da ordem de execução.
//
// Aqui: (a) e (b) morrem em overlapSeries.js — camada única, sem degrau de
// esforço; (c) morre porque gráfico e painel CHAMAM A MESMA FUNÇÃO PURA.
//
// A ocupação (effortSummary/effortPercentages) é lida em UM ponto do arquivo,
// marcado, e só alimenta a coluna de contraste do bloco de faixas. A auditoria
// A5 falha se qualquer outro bloco imprimir um número vindo dela.
//
// ── CONTRATO DE FORMATAÇÃO (index.html · format_modal-trilhas.css) ──────────
//  #effortFeedback (<pre>, resumo) · #effortFeedbackModalBody[data-render=html]
//  .udx-report--{modo}[data-mode]
//    section.udx-report__block[data-bloco][data-id]
//      .udx-report__head > .udx-report__chip > i.mdi  +  h4.udx-report__title
//      ul.udx-report__list > li.udx-report__item[.is-flush][data-tom]
//          > span.udx-report__marker + span.udx-report__text [+ .udx-report__bar]
//      | div.udx-report__prose > p.udx-report__para
//    p.udx-report__footer · p.udx-report__empty
//  famílias: veredito perfil caracteristicas convergencias fortes fracas
//            sugestoes faixas          tons: ok subir descer alerta nota vazio paragrafo
//  barra: --udx-bar 0–100%     modo: [data-udx-feedback-mode] .is-active aria-pressed
//  modos suportados: especialista | simplificado | dicas
// Nenhuma classe, token, ícone ou variável CSS foi criada, renomeada ou removida.
// ============================================================================

import { buildOverlapSeries, FAIXAS, canon } from './overlapSeries.js';
import { OVERLAP_BANDS } from './overlapBands.js';
export { OVERLAP_BANDS };
export { FAIXAS, buildOverlapSeries };

// ════════════════════════════════════════════════════════════════════════════
// §1 VOCABULÁRIO
// ════════════════════════════════════════════════════════════════════════════

export const DIMENSAO = Object.freeze({
  'Explosivo': 'Impacto', 'Rápido': 'Agilidade', 'Pesado': 'Densidade',
  'Fluidos': 'Fluidez', 'Leves': 'Leveza', 'Minimalista': 'Detalhamento'
});
export const FAIXA_DA_DIMENSAO = Object.freeze(
  Object.fromEntries(Object.entries(DIMENSAO).map(([f, d]) => [d, f])));
export const DIMENSOES = Object.freeze(FAIXAS.map(f => DIMENSAO[f]));

export const PERFIS = Object.freeze({
  Impacto:      { id: 'impactante', adjetivo: 'IMPACTANTE', traco: 'ataque percussivo, acentos e chegadas marcadas' },
  Agilidade:    { id: 'agil',       adjetivo: 'ÁGIL',       traco: 'velocidade de transição e mudanças rápidas de direção' },
  Densidade:    { id: 'densa',      adjetivo: 'DENSA',      traco: 'peso ativo, resistência e sustentação carregada' },
  Fluidez:      { id: 'fluida',     adjetivo: 'FLUIDA',     traco: 'continuidade encadeada, ondulação e trajetória sem freio' },
  Leveza:       { id: 'leve',       adjetivo: 'LEVE',       traco: 'ausência de peso, distalidade e qualidade aérea' },
  Detalhamento: { id: 'detalhista', adjetivo: 'DETALHISTA', traco: 'micro-amplitude, isolamentos e economia gestual' }
});

const APELIDO = Object.freeze({
  'Explosivo': 'explosivo', 'Rápido': 'rápido', 'Pesado': 'pesado',
  'Fluidos': 'suave', 'Leves': 'leve', 'Minimalista': 'minimalista'
});
const LEIGO = Object.freeze({
  Impacto: 'energia e explosão', Agilidade: 'rapidez', Densidade: 'peso e sustentação',
  Fluidez: 'continuidade', Leveza: 'leveza', Detalhamento: 'detalhe e controle'
});
const SUGESTAO = Object.freeze({
  Impacto:      'acentos súbitos, freios abruptos (hits) e quebras de energia',
  Agilidade:    'transições rápidas, mudanças de direção e swings alternados',
  Densidade:    'peso ativo, resistência e empurrões/quedas controladas',
  Fluidez:      'encadeamentos contínuos, ondas e trajetórias sinuosas sem paradas',
  Leveza:       'toques leves, articulações finas e movimentos aéreos',
  Detalhamento: 'isolamentos, micro-movimentos e economia gestual precisa'
});
const ACAO_LEIGA = Object.freeze({
  Impacto:      { aumentar: 'marcar mais os acentos, as chegadas e as paradas secas',
                  reduzir:  'suavizar parte dos acentos e deixar alguns gestos chegarem sem freio' },
  Agilidade:    { aumentar: 'acelerar as transições e trocar de direção com mais frequência',
                  reduzir:  'dar mais tempo às passagens, deixando alguns trechos respirarem' },
  Densidade:    { aumentar: 'dar mais peso ao corpo, com resistência e apoios sustentados',
                  reduzir:  'aliviar o peso em parte do material, soltando o esforço muscular' },
  Fluidez:      { aumentar: 'encadear os gestos, ligando um movimento ao outro sem interrupção',
                  reduzir:  'quebrar alguns encadeamentos e assumir cortes mais definidos' },
  Leveza:       { aumentar: 'trabalhar o gesto com menos peso, mais no ar e nas extremidades',
                  reduzir:  'ancorar mais o corpo no chão em parte do material' },
  Detalhamento: { aumentar: 'incluir isolamentos, articulações pequenas e movimentos contidos',
                  reduzir:  'abrir a amplitude e ocupar mais espaço com o corpo inteiro' }
});
const EXERCICIO = Object.freeze({
  Impacto:      'pare o gesto no ponto máximo, sem deixá-lo escorrer',
  Agilidade:    'refaça a mesma frase em metade do tempo',
  Densidade:    'execute a frase como se empurrasse um peso invisível',
  Fluidez:      'ligue duas frases sem nenhuma parada entre elas',
  Leveza:       'tire o peso dos apoios e leve o gesto às pontas',
  Detalhamento: 'reduza a amplitude pela metade, mantendo a mesma intenção'
});

// Subtipos — espelho campo-a-campo dos tooltips de renderEffortDoughnut.
// `false` = conta no total (paridade com shapedTotal) mas não é narrado,
// porque o tooltip correspondente também não o imprime.
export const SUBTIPOS = Object.freeze({
  'Explosivo': g => { const i = g.impactCounts ?? {}; return [
    ['socar', i.punch], ['furar', i.thrust], ['cotovelada', i.elbow], ['chutar', i.kick],
    ['joelhada', i.knee], ['contração', i.hit], ['chicotear', i.whip], ['cortar', i.slash],
    ['puxar', i.pull], ['círculo', i.circular]]; },
  'Rápido': g => { const r = g.rapidShapeSummary ?? {}; return [
    ['arco rápido', r.arco], ['circular rápido', r.circular], ['pop de peito', r.chestPopRapid],
    ['isolamento de quadril', r.hipIsolationRapid], ['swing alternado', r.swingAlternating],
    ['translação', r.translationRapid], ['fluxo sustentado', r.sustainedFlow],
    ['linear', r.linear, false], ['chicote', r.whip, false], ['estocada', r.thrust, false],
    ['puxada', r.pull, false], ['onda encadeada', r.chainWave, false], ['zigue-zague', r.zigzag, false]]; },
  'Pesado': g => { const d = g.densityCounts ?? {}, h = g.heavyShapeSummary ?? {}; return [
    ['empurrar/resistir', d.heavyPush], ['puxar/resistir', d.heavyPull], ['isométrico', d.heavyIsometric],
    ['denso dinâmico', d.heavyDynamic], ['sinuoso pesado', h.sinuoso], ['circular pesado', h.circular],
    ['body wave', h.bodyWave], ['segment wave', h.segmentWave], ['contra-rotação', h.torso_twistCounter],
    ['rotação isolada', h.torso_twistIsolated], ['isolamento de ombro E', h.shoulder_left_isolation],
    ['isolamento de ombro D', h.shoulder_right_isolation], ['antebraço E arco', h.forearm_left_arco],
    ['antebraço E circular', h.forearm_left_circular], ['antebraço D arco', h.forearm_right_arco],
    ['antebraço D circular', h.forearm_right_circular], ['tíbia E arco', h.forelegs_left_arco],
    ['tíbia E circular', h.forelegs_left_circular], ['tíbia D arco', h.forelegs_right_arco],
    ['tíbia D circular', h.forelegs_right_circular], ['arco pesado', h.arco, false]]; },
  'Fluidos': g => { const f = g.fluidCounts ?? {}, b = g.motionShapeSummary?.bodyWaveByChain ?? {};
    const membros = (b.armLeft ?? 0) + (b.armRight ?? 0) + (b.legLeft ?? 0) + (b.legRight ?? 0); return [
    ['sinuoso', f.sinuoso], ['arco', f.arco], ['circular', f.circular],
    ['body wave', b.spine ?? g.motionShapeSummary?.bodyWave], ['segment wave', membros],
    ['fluxo encadeado', g.fluidFlowCount],
    // impactCounts é populado pela classificação de EXPLOSIVO: contaminação
    // herdada do tooltip. Invisível até o gráfico ser corrigido.
    ['chicotada fluida', g.impactCounts?.whip, false]]; },
  'Leves': g => { const l = g.lightShapeSummary ?? {}; return [
    ['sinuoso leve', l.sinuoso], ['arco leve', l.arco], ['circular leve', l.circular],
    ['articulação leve', g.lightArticulationCount], ['suspensão leve', g.pauseEvents?.micro],
    ['deslocamento suave', g.impactCounts?.pull, false]]; },
  'Minimalista': g => [
    ['pausas sutis', g.pauseEvents?.micro],
    ['baixa amplitude sustentada', g.densityCounts?.heavyIsometric],
    ['contenção expressiva', g.minimalistControlCount]]
});

export const MODOS = Object.freeze({
  especialista: { id: 'especialista', nome: 'Especialista', descricao: 'Percentuais, faixas-alvo, lacunas e subtipos.' },
  simplificado: { id: 'simplificado', nome: 'Simplificado', descricao: 'Leitura dissertativa, sem números.' },
  dicas:        { id: 'dicas',        nome: 'Dicas de Treino', descricao: 'Plano prático derivado das mesmas qualidades, lacunas e subtipos do doughnut.' }
});
export const MODO_PADRAO = 'especialista';
export function normalizarModo(m) {
  const raw = (m && typeof m === 'object') ? (m.modo ?? m.mode ?? m.id) : m;
  const k = String(raw ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODOS, k) ? k : MODO_PADRAO;
}

// ════════════════════════════════════════════════════════════════════════════
// §2 OBJETIVOS
// ════════════════════════════════════════════════════════════════════════════

function alvo(min, a2, a3, a4) {
  const explicito = a4 !== undefined;
  const max = explicito ? a4 : a3;
  const ideal = explicito ? (a2 + a3) / 2 : a2;
  const nums = explicito ? [min, a2, a3, a4] : [min, a2, a3];
  if (!nums.every(Number.isFinite)) throw new Error('alvo(): argumentos devem ser finitos');
  let iMin = explicito ? a2 : null, iMax = explicito ? a3 : null;
  if (!explicito) {
    let d = Math.max(1, Math.round((max - min) * 0.15));
    d = Math.max(0, Math.min(d, ideal - min, max - ideal));
    iMin = ideal - d; iMax = ideal + d;
  }
  if (!(min <= iMin && iMin <= iMax && iMax <= max)) throw new Error(`alvo(${min},${iMin},${iMax},${max}) inválido`);
  return Object.freeze({ min, idealMin: iMin, ideal, idealMax: iMax, max, lo: min, hi: max });
}

export const OBJETIVOS = Object.freeze({
  equilibrado: Object.freeze({ id: 'equilibrado', nome: 'Equilibrado / Versátil',
    descricao: 'Repertório técnico balanceado, sem qualidade dominante.',
    alvos: Object.freeze({ Impacto: alvo(12,17,22), Agilidade: alvo(12,17,22), Densidade: alvo(12,17,22),
                           Fluidez: alvo(12,17,22), Leveza: alvo(12,17,22), Detalhamento: alvo(12,17,22) }) }),

  agil: Object.freeze({ id: 'agil', nome: 'Agilidade / Flúido',
    descricao: 'Agilidade/Fluidez: velocidade, fluxo e suavidade dão o tom.',
    alvos: Object.freeze({ Impacto: alvo(4,8,10), Agilidade: alvo(29,34,46), Densidade: alvo(5,10,15),
                           Fluidez: alvo(26,30,39), Leveza: alvo(6,10,14), Detalhamento: alvo(6,10,16) }),
    pesos: Object.freeze({ Agilidade: 1.5, Fluidez: 1.3, Leveza: 1 }) }),

  percussivo: Object.freeze({ id: 'percussivo', nome: 'Percussivo / Explosivo',
    descricao: 'Urbano/percussivo: acento, ataque e rapidez em primeiro plano.',
    alvos: Object.freeze({ Impacto: alvo(28,35,40), Agilidade: alvo(20,26,32), Densidade: alvo(10,14,20),
                           Fluidez: alvo(6,10,16), Leveza: alvo(6,10,14), Detalhamento: alvo(6,10,16) }),
    pesos: Object.freeze({ Impacto: 1.5, Agilidade: 1.3, Densidade: 1 }) }),

  fluido_lirico: Object.freeze({ id: 'fluido_lirico', nome: 'Fluido / Lírico',
    descricao: 'Contemporâneo/lírico: continuidade e leveza sustentadas.',
    alvos: Object.freeze({ Impacto: alvo(4,8,12), Agilidade: alvo(6,10,14), Densidade: alvo(6,10,14),
                           Fluidez: alvo(26,34,42), Leveza: alvo(22,27,32), Detalhamento: alvo(6,10,14) }),
    pesos: Object.freeze({ Fluidez: 1.5, Leveza: 1.3,Agilidade: 1 }) }),

  contido_minimal: Object.freeze({ id: 'contido_minimal', nome: 'Contido / Minimalista',
    descricao: 'Minimalismo controlado: micro-amplitude e contenção expressiva.',
    alvos: Object.freeze({ Impacto: alvo(4,8,12), Agilidade: alvo(6,10,14), Densidade: alvo(8,12,18),
                           Fluidez: alvo(10,14,20), Leveza: alvo(22,27,32), Detalhamento: alvo(28,34,42) }),
    pesos: Object.freeze({ Detalhamento: 1.5, Leveza: 1.3, Densidade: 1 }) }),

  denso_dramatico: Object.freeze({ id: 'denso_dramatico', nome: 'Denso / Dramático',
    descricao: 'Peso e drama: sustentação carregada com acentos de impacto.',
    alvos: Object.freeze({ Impacto: alvo(20,26,32), Agilidade: alvo(4,8,12), Densidade: alvo(28,34,42),
                           Fluidez: alvo(6,10,16), Leveza: alvo(4,8,12), Detalhamento: alvo(8,12,16) }),
    pesos: Object.freeze({ Densidade: 1.5, Impacto: 1.3, Detalhamento: 1 }) })
});

export function validarObjetivo(o) {
  const e = [];
  if (!o || typeof o !== 'object') return ['objetivo ausente'];
  const alvos = o.alvos ?? o.bands;
  if (!alvos) return ['objetivo sem "alvos"'];
  let soma = 0;
  DIMENSOES.forEach(d => {
    const a = alvos[d];
    if (!a) { e.push(`alvo ausente para "${d}"`); return; }
    const min = a.min ?? a.lo, max = a.max ?? a.hi;
    const iMin = a.idealMin ?? a.ideal, iMax = a.idealMax ?? a.ideal;
    if (![min, iMin, iMax, max].every(Number.isFinite)) { e.push(`alvo inválido em "${d}"`); return; }
    if (!(min <= iMin && iMin <= iMax && iMax <= max)) e.push(`ordem inválida em "${d}"`);
    if (min < 0 || max > 100) e.push(`fora de [0,100] em "${d}"`);
    soma += (iMin + iMax) / 2;
  });
  if (!e.length && Math.abs(soma - 100) > 12) e.push(`ideais somam ${soma.toFixed(1)} (esperado ≈100)`);
  return e;
}

const LIMIARES = Object.freeze({
  liftDominante: 1.80, liftAcentuado: 1.25, liftPresente: 0.75, liftDiscreto: 0.40,
  margemClara: 6, margemTendencia: 2, entropiaHomogenea: 0.97, entropiaPerfilada: 0.90, poloLimiar: 5
});

// ════════════════════════════════════════════════════════════════════════════
// §3 LEITURA — data → objeto puro. Números são CAMPOS, nunca texto.
// ════════════════════════════════════════════════════════════════════════════

const num = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r1  = v => Math.round(num(v) * 10) / 10;

//function aderenciaDe(pct, a) {
export function aderenciaDe(pct, a) {
  const min = a.min ?? a.lo, max = a.max ?? a.hi;
  const iMin = a.idealMin ?? a.ideal, iMax = a.idealMax ?? a.ideal;
  const larg = Math.max(max - min, 1e-6);
  if (pct >= iMin && pct <= iMax) return { status: 'ideal',  aderencia: 1, acao: 'manter', lacuna: 0, excessivo: false };
  if (pct >= min && pct < iMin)   return { status: 'dentro', aderencia: 0.7 + 0.3 * ((pct - min) / Math.max(iMin - min, 1e-6)), acao: 'manter', lacuna: 0, excessivo: false };
  if (pct > iMax && pct <= max)   return { status: 'dentro', aderencia: 0.7 + 0.3 * ((max - pct) / Math.max(max - iMax, 1e-6)), acao: 'manter', lacuna: 0, excessivo: false };
  const abaixo = pct < min;
  const d = Math.abs(pct - (abaixo ? min : max));
  return { status: abaixo ? 'abaixo' : 'acima',
           aderencia: Math.max(0, 0.7 - 0.7 * Math.min(1, d / larg)),
           acao: abaixo ? 'aumentar' : 'reduzir', lacuna: d,
           excessivo: !abaixo && d > 0.25 * larg };
}

function lerSubtipos(data, topN = 3) {
  const g = data?.global ?? {};
  const out = {};
  FAIXAS.forEach(f => {
    const fn = SUBTIPOS[f];
    const todos = (typeof fn === 'function' ? fn(g) : [])
      .map(([nome, v, visivel]) => ({ nome, valor: num(v), visivel: visivel !== false }))
      .filter(x => x.valor > 0)
      .sort((a, b) => b.valor - a.valor || a.nome.localeCompare(b.nome, 'pt-BR'));
    const visiveis = todos.filter(x => x.visivel);
    out[f] = { total: todos.reduce((s, x) => s + x.valor, 0),
               totalVisivel: visiveis.reduce((s, x) => s + x.valor, 0),
               lista: visiveis, ocultos: todos.filter(x => !x.visivel),
               topo: visiveis.slice(0, topN), nomes: visiveis.map(x => x.nome) };
  });
  return out;
}

// ── ÚNICO PONTO DO ARQUIVO QUE TOCA A FAMÍLIA DE ESFORÇO ────────────────────
// Marcado deliberadamente. O retorno é etiquetado `contraste: true` e só pode
// alimentar a coluna comparativa do bloco de faixas. A auditoria A5 varre os
// demais blocos atrás desses números e falha se algum vazar. Nunca alimenta
// dimensões, aderência, perfil nem características — foi exatamente esse
// vazamento que inflava Explosivo.
function lerOcupacaoParaContraste(data) {
  const g = data?.global ?? {};
  for (const [rotulo, obj] of [['effortSummary (canônico)', g.effortSummaryCanonico],
                               ['effortPercentages',        g.effortPercentages],
                               ['effortSummary',            g.effortSummary],
                               ['effortFracSummary',        g.effortFracSummary]]) {
    if (!obj || typeof obj !== 'object') continue;
    const b = {}; FAIXAS.forEach(f => { b[f] = 0; });
    Object.entries(obj).forEach(([k, v]) => { const f = canon(k); if (f in b) b[f] += Math.max(0, num(v)); });
    const total = FAIXAS.reduce((s, f) => s + b[f], 0);
    if (total > 0) {
      const pct = {}; FAIXAS.forEach(f => { pct[f] = (b[f] / total) * 100; });
      return { contraste: true, ok: true, rotulo, pct, valores: FAIXAS.map(f => r1(pct[f])) };
    }
  }
  return { contraste: true, ok: false, rotulo: null, pct: null, valores: [] };
}

function lerPerfil(serie) {
  const nDim = DIMENSOES.length;
  const esperado = 100 / nDim;
  const grau = l => l >= LIMIARES.liftDominante ? 'dominante'
    : l >= LIMIARES.liftAcentuado ? 'acentuada'
    : l >= LIMIARES.liftPresente ? 'equilibrada'
    : l >= LIMIARES.liftDiscreto ? 'discreta' : 'rarefeita';

  const ranking = FAIXAS.map((faixa, i) => {
    const dim = DIMENSAO[faixa], p = serie.share(faixa), lift = p / esperado, cp = PERFIS[dim];
    return { ordem: i, faixa, dimensao: dim, id: cp.id, adjetivo: cp.adjetivo, traco: cp.traco,
             pct: r1(p), lift: Math.round(lift * 1000) / 1000, intensidade: grau(lift) };
  }).sort((a, b) => (b.lift - a.lift) || (b.pct - a.pct) || (a.ordem - b.ordem));

  let H = 0;
  FAIXAS.forEach(f => { const p = serie.share(f) / 100; if (p > 0) H -= p * Math.log(p); });
  const entropia = Math.round(Math.min(1, Math.max(0, H / Math.log(nDim))) * 1000) / 1000;

  const p1 = ranking[0], p2 = ranking[1];
  const margemPp = r1((p1.lift - p2.lift) * esperado);
  const v = d => serie.share(FAIXA_DA_DIMENSAO[d]);
  const eixos = { tempo: r1((v('Impacto') + v('Agilidade')) - (v('Fluidez') + v('Leveza'))),
                  peso: r1(v('Densidade') - v('Leveza')),
                  amplitude: r1((v('Impacto') + v('Fluidez')) - v('Detalhamento')) };
  const polo = (x, alto, baixo) => Math.abs(x) < LIMIARES.poloLimiar ? 'equilibrado' : (x > 0 ? alto : baixo);

  return {
    ok: true, id: p1.id, adjetivo: p1.adjetivo, traco: p1.traco,
    dimensao: p1.dimensao, faixa: p1.faixa, pct: p1.pct, lift: p1.lift,
    segundo: { id: p2.id, adjetivo: p2.adjetivo, faixa: p2.faixa, pct: p2.pct },
    margemPp,
    confianca: margemPp >= LIMIARES.margemClara ? 'dominância clara'
             : margemPp >= LIMIARES.margemTendencia ? 'tendência' : 'limítrofe',
    entropia,
    homogeneidade: entropia >= LIMIARES.entropiaHomogenea ? 'homogênea'
                 : entropia >= LIMIARES.entropiaPerfilada ? 'moderadamente perfilada' : 'fortemente perfilada',
    eixos,
    polos: { tempo: polo(eixos.tempo, 'súbito/percussivo', 'sustentado/contínuo'),
             peso: polo(eixos.peso, 'forte/carregado', 'leve/aéreo'),
             amplitude: polo(eixos.amplitude, 'amplo/expansivo', 'contido/miniaturizado') },
    ranking,
    destaques: ranking.filter(r => r.intensidade === 'dominante' || r.intensidade === 'acentuada'),
    escassas:  ranking.filter(r => r.intensidade === 'rarefeita' || r.intensidade === 'discreta')
  };
}

/**
 * LEITURA COMPLETA — pura. `data` → objeto sem uma única string numérica.
 * Se não houver camada de sobreposição, devolve ok:false COM a razão. Não
 * inventa número a partir da família de esforço. Essa recusa é o modelo.
 */
export function ler(data, objetivo = 'equilibrado') {
  const obj = (typeof objetivo === 'string') ? OBJETIVOS[objetivo] : objetivo;
  if (!obj) return { ok: false, motivo: `objetivo "${objetivo}" não encontrado`, causa: 'objetivo' };
  const errs = validarObjetivo(obj);
  if (errs.length) return { ok: false, motivo: 'objetivo inválido', erros: errs, causa: 'objetivo' };

  const serie = buildOverlapSeries(data);       // ← FONTE ÚNICA
  const contraste = lerOcupacaoParaContraste(data);

  if (!serie.ok) {
    // Recusa explícita. O painel dirá o que falta; não haverá perfil, nem
    // características, nem aderência — nada derivado da família de esforço.
    return { ok: false, causa: 'sobreposicao', motivo: serie.motivo,
             objetivo: { id: obj.id, nome: obj.nome }, serie, contraste };
  }

  const alvos = obj.alvos ?? obj.bands;
  const pesos = obj.pesos ?? obj.weights ?? {};
  let wSoma = 0, wAder = 0, dentro = 0;
  const dimensoes = DIMENSOES.map(dim => {
    const faixa = FAIXA_DA_DIMENSAO[dim];
    const pct = serie.share(faixa);              // ← única origem do número
    const a = alvos[dim];
    const s = aderenciaDe(pct, a);
    const w = Number.isFinite(pesos[dim]) ? pesos[dim] : 1;
    wSoma += w; wAder += w * s.aderencia;
    if (s.acao === 'manter') dentro += 1;
    return { dimensao: dim, faixa, pct: r1(pct), alvo: a, status: s.status, acao: s.acao,
             aderencia: r1(s.aderencia * 100), lacunaPp: r1(s.lacuna), excessivo: s.excessivo };
  });

  const alinhamento = wSoma > 0 ? r1((wAder / wSoma) * 100) : 0;
  const subtipos = lerSubtipos(data);

  return {
    ok: true,
    objetivo: { id: obj.id, nome: obj.nome, descricao: obj.descricao },
    serie, contraste, subtipos,
    dimensoes, perfil: lerPerfil(serie),
    aderencia: { pct: alinhamento, dentro, total: DIMENSOES.length,
                 classe: alinhamento >= 80 ? 'alinhado' : alinhamento >= 55 ? 'parcial' : 'divergente' },
    assinatura: serie.assinatura
  };
}

// ════════════════════════════════════════════════════════════════════════════
// §4 TEXTO — único lugar do módulo onde número vira string.
// ════════════════════════════════════════════════════════════════════════════

const ICONE = Object.freeze({
  veredito: 'mdi-flag-checkered', caracteristicas: 'mdi-dance-ballroom',
  convergencias: 'mdi-vector-intersection', faixas: 'mdi-format-list-bulleted-type',
  fortes: 'mdi-check-decagram', fracas: 'mdi-trending-up',
  perfil: 'mdi-account-star-outline', sugestoes: 'mdi-lightbulb-on-outline'
});
const FAMILIA_CSS = Object.freeze({
  simp_veredito: 'veredito', simp_perfil: 'perfil', simp_caracteristicas: 'caracteristicas',
  simp_fortes: 'fortes', simp_fracas: 'fracas', simp_convergencias: 'convergencias',
  simp_proximos: 'sugestoes', indisponivel: 'veredito', contraste: 'faixas'
});
const familiaDe = id => FAMILIA_CSS[String(id ?? '')] ?? String(id ?? '');

const it    = (marca, texto, tom = '', extra = {}) => ({ marca, texto, tom, ...extra });
const nota  = texto => it('', texto, 'nota');
const par   = texto => it('', texto, 'paragrafo');
const nulo  = texto => it('—', texto, 'vazio');
const pct   = v => `${r1(v)}%`;
const enume = a => { const x = (a || []).filter(Boolean); return !x.length ? ''
  : x.length === 1 ? x[0]
  : x.some(s => / e /.test(s)) ? x.join('; ')
  : `${x.slice(0, -1).join(', ')} e ${x[x.length - 1]}`; };
const faixaAceit = a => `${a.min ?? a.lo}–${a.max ?? a.hi}`;
const faixaIdeal = a => (a.idealMin === a.idealMax ? `${a.idealMin}` : `${a.idealMin}–${a.idealMax}`);
const capital = s => { const t = String(s ?? '').trim(); return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : ''; };
const contagens = lista => lista.map(x => `${x.nome} (${x.valor})`).join(', ');

// Procedência: uma frase, gerada de `serie`, usada por todos os blocos que
// imprimem número. Repetir a frase por bloco foi como, no modelo antigo, o
// rodapé passou a declarar uma camada e o número a vir de outra.
function procedencia(serie) {
  const esc = serie.escala === 'taxa'
    ? 'valores são taxas de co-ocorrência'
    : 'valores são participações relativas (a camada fornece magnitudes, não taxas)';
  return `camada: ${serie.camada.rotulo}; ${esc}; percentual = valor ÷ soma das seis faixas × 100 ` +
         `— o mesmo cálculo do tooltip do anel`;
}

const ORCAMENTO = Object.freeze({ blocos: 6, fracasDetalhadas: 2, proximosPassos: 2, subtiposPorItem: 2, charsAlvo: 2600 });
export { ORCAMENTO };

// ── Painel de INDISPONIBILIDADE ─────────────────────────────────────────────
// Substitui o antigo fallback silencioso. Diz o que falta e por que nenhum
// número foi inventado. O bloco de contraste aparece SEMPRE rotulado.
function blocosIndisponivel(L, modo) {
  const B = [];
  if (modo === 'simplificado') {
    B.push({ id: 'indisponivel', titulo: 'AINDA NÃO DÁ PARA LER ESTA COREOGRAFIA', itens: [
      par('A leitura de estilo depende de identificar quais qualidades de movimento acontecem ao mesmo tempo. Neste vídeo essa informação não foi obtida — normalmente porque o trecho é curto demais, ou porque o corpo não aparece inteiro durante tempo suficiente.'),
      par('Um trecho mais longo, com o corpo enquadrado por completo, costuma resolver. Nada foi estimado por aproximação: preferimos não dizer a dizer errado.')
    ]});
    return B;
  }
  B.push({ id: 'indisponivel', titulo: 'ANÁLISE INDISPONÍVEL', itens: [
    it('', `Nenhuma camada de sobreposição foi produzida nesta análise (${L.motivo}).`, 'alerta'),
    it('•', 'As faixas de sobreposição são a base de TODO percentual deste painel: dimensões, aderência, perfil e características.'),
    // Não se nomeia aqui nenhum adjetivo de perfil: imprimir "IMPACTANTE" numa
    // tela que declara não ter perfil é exatamente a confusão que se quer evitar.
    it('•', 'Nenhum número foi derivado da distribuição de esforço para preencher a lacuna. Essa substituição é o que, historicamente, produzia um perfil a partir de contagens infladas de uma única faixa.'),
    nota('(o que costuma faltar: overlapRaw por segmento, overlapSemantic ou overlapRate. Verifique se o cálculo de sobreposição rodou antes de montar o painel.)')
  ]});
  if (L.contraste?.ok) {
    B.push({ id: 'contraste', titulo: 'DISTRIBUIÇÃO DE ESFORÇO — APENAS INFORMATIVO',
      itens: FAIXAS.map(f => it('•', `${f} (${APELIDO[f]}): ${pct(L.contraste.pct[f])} de ocupação.`))
        .concat([nota(`(fonte: ${L.contraste.rotulo}. OCUPAÇÃO não é sobreposição: mede quanto cada qualidade aparece, ` +
                      `não com quais outras ela coincide. Não sustenta perfil nem aderência, e por isso nada acima foi calculado.)`)]) });
  }
  return B;
}

// ── MODO ESPECIALISTA ───────────────────────────────────────────────────────
function blocosEspecialista(L) {
  const B = [];
  const { serie, contraste, perfil, subtipos, dimensoes, aderencia: ad } = L;
  const fortes = dimensoes.filter(d => d.acao === 'manter');
  const fracas = dimensoes.filter(d => d.acao !== 'manter').sort((a, b) => b.lacunaPp - a.lacunaPp);

  B.push({ id: 'veredito', titulo: `VEREDITO — objetivo: ${L.objetivo.nome}`, itens: [
    it('', ad.classe === 'alinhado'
      ? `Você está PRÓXIMO do objetivo (${Math.round(ad.pct)}% de alinhamento). A distribuição de qualidades já reflete bem a intenção.`
      : ad.classe === 'parcial'
        ? `Você está a CAMINHO do objetivo (${Math.round(ad.pct)}% de alinhamento). A base está correta, mas há ajustes de proporção a fazer.`
        : `Você está DISTANTE do objetivo (${Math.round(ad.pct)}% de alinhamento). A distribuição atual difere bastante da intenção pretendida.`,
      ad.classe === 'alinhado' ? 'ok' : ad.classe === 'parcial' ? 'subir' : 'alerta') ]});

  // CARACTERÍSTICAS — QUALITATIVO. Zero dígitos; A6 varre e falha se houver.
  const car = [
    it('•', perfil.destaques.length
      ? `Qualidades em destaque: ${enume(perfil.destaques.map(r => `${r.faixa.toLowerCase()} (${r.dimensao.toLowerCase()})`))} — ${perfil.destaques[0].traco}.`
      : 'Nenhuma qualidade se destaca acima do esperado — repertório distribuído entre as seis faixas.'),
    ...(perfil.escassas.length
      ? [it('•', `Qualidades pouco exploradas: ${enume(perfil.escassas.map(r => `${r.faixa.toLowerCase()} (${r.dimensao.toLowerCase()})`))}.`)] : []),
    it('•', perfil.homogeneidade === 'homogênea'
      ? 'Distribuição homogênea — as seis qualidades ocupam espaços comparáveis, sem assinatura óbvia.'
      : perfil.homogeneidade === 'moderadamente perfilada'
        ? 'Distribuição moderadamente perfilada — algumas qualidades se sobressaem sem dominar a cena.'
        : 'Distribuição fortemente perfilada — poucas qualidades concentram quase todo o material.'),
    it('•', `Eixo temporal: ${perfil.polos.tempo}.`),
    it('•', `Eixo de peso: ${perfil.polos.peso}.`),
    it('•', `Eixo de amplitude: ${perfil.polos.amplitude}.`)
  ];
  const comSub = FAIXAS.map(f => ({ f, nomes: subtipos[f]?.topo?.map(x => x.nome) ?? [] })).filter(x => x.nomes.length);
  comSub.forEach(({ f, nomes }) => car.push(it('•', `${f} (${DIMENSAO[f]}): aparece sobretudo como ${enume(nomes)}.`)));
  if (!comSub.length) car.push(nulo('Nenhum subtipo de movimento registrado neste trecho.'));
  car.push(nota('(descrição QUALITATIVA das qualidades de movimento — sem valores, por construção. ' +
                'Os percentuais aparecem uma única vez, nos blocos de faixas e de perfil, ambos sobre a mesma camada.)'));
  B.push({ id: 'caracteristicas', titulo: 'CARACTERÍSTICAS DA COREOGRAFIA', itens: car });

  // CONVERGÊNCIAS — pares vindos da MESMA camada da série (correção de V1).
  const tomPar = f => (f === 'forte' ? 'alerta' : f === 'moderada' ? 'subir' : '');
  const topo = serie.pares.slice(0, 4);
  B.push({ id: 'convergencias', titulo: 'CONVERGÊNCIAS (SOBREPOSIÇÕES)', itens: topo.length
    ? topo.map(p => {
        const sa = subtipos[p.a]?.topo?.[0]?.nome, sb = subtipos[p.b]?.topo?.[0]?.nome;
        const anc = (sa && sb) ? ` Sobretudo entre "${sa}" e "${sb}".` : (sa || sb) ? ` Sobretudo via "${sa || sb}".` : '';
        return it('•', `${p.a} + ${p.b} (${DIMENSAO[p.a]}/${DIMENSAO[p.b]}): convergência ${p.rotulo} (${pct(p.pct)}).${anc}`, tomPar(p.faixaId));
      }).concat([nota(
        `(co-ocorrência no tempo — não altera a proporção de cada qualidade. ${procedencia(serie)}; ` +
        `faixas: forte ≥${Math.round(OVERLAP_BANDS.faixas[0].min * 100)}%, moderada ≥${Math.round(OVERLAP_BANDS.faixas[1].min * 100)}%, leve abaixo disso` +
        `${serie.pares.length > topo.length ? `; +${serie.pares.length - topo.length} par(es) acima do piso não exibido(s)` : ''}.)`)])
    : [it('•', 'Sem convergências relevantes acima do piso — qualidades bem separadas no tempo.')] });

  B.push({ id: 'fortes', titulo: `PONTOS FORTES (${fortes.length})`, itens: fortes.length
    ? fortes.map(d => {
        const s = subtipos[d.faixa]?.topo ?? [];
        const suf = s.length ? ` Características: ${contagens(s)}.` : '';
        return it('✓', d.status === 'ideal'
          ? `${d.dimensao} (${d.faixa}): ${pct(d.pct)} — no RANGE IDEAL ${faixaIdeal(d.alvo)}% (faixa aceitável ${faixaAceit(d.alvo)}%). Mantenha.${suf}`
          : `${d.dimensao} (${d.faixa}): ${pct(d.pct)} — dentro da faixa aceitável ${faixaAceit(d.alvo)}%, fora do range ideal ${faixaIdeal(d.alvo)}%. Aproxime-se do ideal.${suf}`, 'ok');
      })
    : [nulo('Nenhuma dimensão está integralmente no alvo ainda.')] });

  B.push({ id: 'fracas', titulo: `PONTOS A DESENVOLVER (${fracas.length})`, itens: fracas.length
    ? fracas.map(d => {
        const subir = d.acao === 'aumentar';
        const e = subtipos[d.faixa];
        const anc = !e?.topo?.length ? ' Nenhuma característica registrada nesta faixa.'
          : subir ? ` Já presentes: ${contagens(e.topo)} — amplie a partir daí.`
                  : ` Concentrado em: ${contagens(e.topo)} — redistribua parte desse volume.`;
        return it(subir ? '↑' : '↓',
          `${d.dimensao} (${d.faixa}): ${pct(d.pct)} — faixa aceitável ${faixaAceit(d.alvo)}% (ideal ${faixaIdeal(d.alvo)}%), lacuna ~${d.lacunaPp} pp. ` +
          `${subir ? 'Aumente' : 'Reduza'}, ${subir ? `introduzindo mais ${SUGESTAO[d.dimensao]}` : 'abrindo espaço para as dimensões deficitárias'}.` +
          `${d.excessivo ? ' ATENÇÃO: excesso acentuado.' : ''}${anc}`,
          d.excessivo ? 'alerta' : (subir ? 'subir' : 'descer'));
      })
    : [nulo('Distribuição já equilibrada para o objetivo. Refine a execução, não a proporção.')] });

  // FAIXAS — único bloco com barra e único bloco autorizado a citar ocupação.
  const ordem = FAIXAS.slice().sort((a, b) => serie.share(b) - serie.share(a));
  const itensFx = ordem.map(f => {
    const v = serie.share(f), e = subtipos[f];
    const det = e?.topo?.length
      ? `${contagens(e.topo)}${e.lista.length > e.topo.length ? ` (+${e.lista.length - e.topo.length} outras)` : ''}`
      : 'sem subtipos registrados';
    const puro = contraste.ok ? contraste.pct[f] : null;
    const delta = puro == null ? null : r1(v - puro);
    const cmp = puro == null ? '' : ` · ocupação ${pct(puro)}${delta === 0 ? '' : ` (${delta > 0 ? '+' : ''}${delta} pp)`}`;
    return it('•', `${f} (${APELIDO[f]}) — sobreposição ${pct(v)}${cmp} · ${DIMENSAO[f]}: ${det}.`,
      !e?.topo?.length ? 'vazio' : (Math.abs(delta ?? 0) >= 8 ? 'alerta' : ''), { barra: v });
  });
  itensFx.push(nota(`(ordenado por SOBREPOSIÇÃO — ${procedencia(serie)}.` +
    `${contraste.ok ? ` A coluna "ocupação" (fonte: ${contraste.rotulo}) é CONTRASTE e não entra em nenhum cálculo: é a família que inflava Explosivo.` : ''}` +
    ` Subtipos são contagens de eventos, não percentuais.)`));
  B.push({ id: 'faixas',
    titulo: contraste.ok ? 'FAIXAS DE ESFORÇO — SOBREPOSIÇÃO, OCUPAÇÃO E SUBTIPOS' : 'FAIXAS DE ESFORÇO — SOBREPOSIÇÃO E SUBTIPOS',
    itens: itensFx });

  // PERFIL — percentuais idênticos aos do anel, por construção (mesma função).
  B.push({ id: 'perfil', titulo: 'PERFIL APROXIMADO', itens: [
    it('•', `Perfil mais aproximado: ${perfil.adjetivo} — ${perfil.traco}.`),
    it('•', `Sustentação: ${perfil.faixa} responde por ${pct(perfil.pct)} das faixas de sobreposição ` +
            `(${perfil.lift.toFixed(2)}× o esperado); confiança: ${perfil.confianca} (margem ${perfil.margemPp} pp sobre ${perfil.segundo.adjetivo}).`),
    ...(perfil.confianca === 'limítrofe' ? [it('•',
      `Ressalva: a coreografia é HÍBRIDA entre ${perfil.adjetivo} e ${perfil.segundo.adjetivo} — a escolha do primeiro é marginal e pode inverter com pequena variação de execução.`, 'subir')] : []),
    it('•', `Ordem de aproximação: ${perfil.ranking.map(r => `${r.adjetivo} (${pct(r.pct)})`).join(' > ')}.`),
    nota(`(perfil OBSERVADO — descreve o que a coreografia É; não se confunde com o objetivo "${L.objetivo.nome}", ` +
         `que é o que se PRETENDE. Todos os percentuais acima são os do anel do doughnut: ${procedencia(serie)}.)`)
  ]});

  const subirDims = fracas.filter(d => d.acao === 'aumentar').slice(0, 3);
  if (subirDims.length) B.push({ id: 'sugestoes', titulo: 'SUGESTÕES PRÁTICAS',
    itens: subirDims.map((d, i) => it(`${i + 1}.`, `Para ganhar ${d.dimensao}: explore ${SUGESTAO[d.dimensao]}.`)) });

  return B;
}

// ── MODO SIMPLIFICADO ───────────────────────────────────────────────────────
function grauDe(d) {
  const w = Math.max((d.alvo.max ?? d.alvo.hi) - (d.alvo.min ?? d.alvo.lo), 1);
  const r = Math.max(0, d.lacunaPp) / w;
  return r < 0.20 ? 'ligeiramente' : r < 0.60 ? 'um pouco' : r < 1.20 ? 'bastante' : 'muito';
}
function blocosSimplificado(L) {
  const B = [];
  const { perfil, subtipos, serie, dimensoes } = L;
  const fortes = dimensoes.filter(d => d.acao === 'manter');
  const fracas = dimensoes.filter(d => d.acao !== 'manter').sort((a, b) => b.lacunaPp - a.lacunaPp);
  const sub = (f, n = ORCAMENTO.subtiposPorItem) => enume((subtipos[f]?.topo ?? []).slice(0, n).map(x => x.nome));

  B.push({ id: 'simp_veredito', titulo: 'COMO ESTÁ A SUA COREOGRAFIA', itens: [
    par(`Objetivo escolhido: ${L.objetivo.nome}. ` + (
      L.aderencia.classe === 'alinhado'
        ? 'A coreografia já reflete bem o que você quis colocar em primeiro plano — daqui em diante o trabalho é de refinamento, não de mudança de rota.'
        : L.aderencia.classe === 'parcial'
          ? 'A coreografia caminha na direção certa, mas ainda falta acertar a proporção entre as qualidades de movimento.'
          : 'A coreografia conta hoje uma história diferente da que o objetivo propõe — vale decidir entre reaproximá-la ou assumir o caminho que ela já tomou.'))]});

  const grau = perfil.confianca === 'dominância clara' ? 'de forma bem definida'
    : perfil.confianca === 'tendência' ? 'como tendência' : 'de forma ainda indecisa';
  B.push({ id: 'simp_perfil', titulo: 'O ESTILO QUE APARECE', itens: [
    par(`O que o corpo mais entrega, no conjunto, é uma dança ${capital(perfil.adjetivo).toLowerCase()} — ${perfil.traco}. Esse traço aparece ${grau}.` +
        (perfil.confianca === 'limítrofe' ? ' Na prática, a coreografia vive entre dois estilos, e pequenas mudanças de execução bastam para inclinar a leitura para um lado ou para o outro.' : '')),
    par(perfil.homogeneidade === 'homogênea'
      ? 'As seis qualidades de movimento estão espalhadas de modo bastante parecido. Isso dá versatilidade, mas também deixa a coreografia sem uma assinatura óbvia para quem assiste.'
      : perfil.homogeneidade === 'moderadamente perfilada'
        ? 'Algumas qualidades se destacam sobre as outras, sem que nenhuma domine a cena. É um desenho equilibrado, com personalidade reconhecível.'
        : 'Poucas qualidades concentram quase toda a coreografia. A identidade é forte e imediata, ao custo de menor variedade ao longo do trabalho.')]});

  const itF = [];
  if (fortes.length) {
    itF.push(par(`Já está no ponto o trabalho de ${enume(fortes.map(d => LEIGO[d.dimensao]))}. ` +
      `${fortes.length === 1 ? 'Essa qualidade aparece' : 'Essas qualidades aparecem'} na medida que o objetivo pede — não é preciso insistir mais nesse território.`));
    const cs = fortes.map(d => ({ nome: LEIGO[d.dimensao], s: sub(d.faixa) })).filter(x => x.s);
    if (cs.length) itF.push(par(`Na prática, isso aparece em recursos como ${enume(cs.slice(0, 2).map(x => `${x.s} (${x.nome})`))} — vocabulário já consolidado do seu repertório.`));
  } else {
    itF.push(par('Nenhuma das seis qualidades está, por ora, na proporção que o objetivo pede. Isso costuma acontecer quando o trecho analisado é curto ou muito concentrado em um tipo de movimento — vale repetir a análise com um material mais representativo antes de reescrever a coreografia.'));
  }
  B.push({ id: 'simp_fortes', titulo: 'O QUE JÁ ESTÁ FUNCIONANDO', itens: itF });

  const itW = [];
  if (fracas.length) {
    fracas.slice(0, ORCAMENTO.fracasDetalhadas).forEach((d, i) => {
      const subir = d.acao === 'aumentar';
      const como = ACAO_LEIGA[d.dimensao]?.[d.acao] ?? (subir ? 'explorar variações desse gesto' : 'abrir espaço para outras qualidades');
      const conector = ['O caminho é', 'O que ajuda aqui é', 'Vale experimentar'][i % 3];
      const s = sub(d.faixa);
      const anc = s ? (subir ? ` Você já usa ${s} nesse território — é daí que dá para ampliar, sem inventar do zero.`
                             : ` O volume está concentrado em ${s}; redistribuir parte disso já muda a percepção do conjunto.`)
                    : (subir ? ' Esse território ainda está praticamente inexplorado no material.' : '');
      // Fraseado neutro em gênero: "o trabalho de X" concorda com os seis
      // rótulos leigos (que misturam feminino e masculino) por construção.
      itW.push(par(`O trabalho de ${LEIGO[d.dimensao]} está ${grauDe(d)} ${subir ? 'abaixo' : 'acima'} do que o objetivo pede. ${conector} ${como}.${anc}`));
    });
    if (fracas.length > ORCAMENTO.fracasDetalhadas)
      itW.push(par(`Há outras qualidades fora do alvo, mas com desvio menor: ${enume(fracas.slice(ORCAMENTO.fracasDetalhadas).map(d => LEIGO[d.dimensao]))}. Elas tendem a se acomodar sozinhas quando os ajustes acima forem feitos.`));
  } else {
    itW.push(par('Nenhuma qualidade está fora da faixa esperada para o objetivo. A proporção entre elas já está resolvida — o que resta é ganho de qualidade na execução: precisão, acabamento e intenção.'));
  }
  B.push({ id: 'simp_fracas', titulo: 'O QUE PODE CRESCER', itens: itW });

  const itC = [];
  if (serie.pares.length) {
    const dois = serie.pares.slice(0, 2).map(p => {
      const sa = subtipos[p.a]?.topo?.[0]?.nome, sb = subtipos[p.b]?.topo?.[0]?.nome;
      const via = (sa && sb) ? ` (sobretudo em ${sa} e ${sb})` : (sa || sb) ? ` (sobretudo em ${sa || sb})` : '';
      return `${LEIGO[DIMENSAO[p.a]]} com ${LEIGO[DIMENSAO[p.b]]} — ${p.leigo}${via}`;
    });
    itC.push(par(`Algumas qualidades caminham juntas na sua coreografia: ${enume(dois)}.`));
    itC.push(par(serie.pares[0].faixaId === 'forte'
      ? 'Quando duas qualidades andam quase sempre coladas, o público tende a lê-las como uma só — separá-las em alguns momentos rende mais contraste do que acrescentar material novo.'
      : 'Essa mistura é saudável: dá liga ao movimento sem apagar a diferença entre as qualidades.'));
  } else {
    itC.push(par('As qualidades de movimento aparecem bem separadas no tempo, cada uma no seu momento. Isso deixa a leitura clara, e abre espaço para experimentar combinações se quiser mais complexidade.'));
  }
  B.push({ id: 'simp_convergencias', titulo: 'COMO AS QUALIDADES SE MISTURAM', itens: itC });

  const passos = fracas.slice(0, ORCAMENTO.proximosPassos);
  B.push({ id: 'simp_proximos', titulo: 'POR ONDE COMEÇAR', itens: passos.length
    ? passos.map((d, i) => it(`${i + 1}.`, `Para ${LEIGO[d.dimensao]}: ${EXERCICIO[d.dimensao]}.`))
    : [par('Sem correção de rota pendente. Escolha um trecho e trabalhe o acabamento: precisão de início e fim, direção do olhar, respiração.')] });

  return B;
}

// ── MODO DICAS DE TREINO ────────────────────────────────────────────────────
// Este modo NÃO calcula novas métricas.
// Toda decisão de treino nasce de:
//   • L.dimensoes  -> mesma série global do doughnut;
//   • L.subtipos   -> mesmos contadores globais já usados nos tooltips;
//   • L.serie.pares -> mesmas convergências exibidas no gráfico/feedback.
//
// Assim, "Dicas de Treino" é uma NOVA APRESENTAÇÃO do mesmo resultado,
// não uma segunda análise concorrente.
function blocosDicasTreino(L) {
  const B = [];
  const { dimensoes, subtipos, serie } = L;

  const ajustar = dimensoes
    .filter(d => d.acao !== 'manter')
    .sort((a, b) => b.lacunaPp - a.lacunaPp);

  const manter = dimensoes
    .filter(d => d.acao === 'manter')
    .sort((a, b) => b.pct - a.pct);

  const prioridade = ajustar.slice(0, 3);

  // 1. Prioridades
  B.push({
    id: 'treino_prioridades',
    titulo: 'PRIORIDADES DO PRÓXIMO TREINO',
    itens: prioridade.length
      ? prioridade.map((d, i) => {
          const verbo = d.acao === 'aumentar' ? 'desenvolver' : 'equilibrar';
          const tom = d.acao === 'aumentar' ? 'subir' : 'descer';
          return it(
            `${i + 1}.`,
            `${capital(verbo)} ${LEIGO[d.dimensao]} (${d.faixa}). ` +
            `${ACAO_LEIGA[d.dimensao]?.[d.acao] ?? 'Explore esta qualidade com intenção clara.'}`,
            tom
          );
        })
      : [it('✓', 'A distribuição está próxima do objetivo. Use o treino para acabamento, precisão e intenção.', 'ok')]
  });

  // 2. Exercícios objetivos
  if (prioridade.length) {
    B.push({
      id: 'treino_exercicios',
      titulo: 'EXERCÍCIOS DIRECIONADOS',
      itens: prioridade.map((d, i) => {
        const subt = subtipos[d.faixa]?.topo?.[0]?.nome;
        const ancora = subt
          ? ` Use "${subt}" como ponto de partida, porque esse recurso já aparece no seu movimento.`
          : ' Comece em uma frase curta e simples para isolar a qualidade.';
        return it(
          `${i + 1}.`,
          `${capital(EXERCICIO[d.dimensao])}.${ancora}`,
          i === 0 ? 'subir' : 'nota'
        );
      })
    });
  }

  // 3. Progressão
  B.push({
    id: 'treino_progressao',
    titulo: 'PROGRESSÃO',
    itens: [
      par('Treine uma prioridade por vez em blocos de 8 a 12 minutos. Evite corrigir todas as qualidades na mesma repetição.'),
      par('Faça 3 etapas: execução isolada da qualidade → aplicação em uma frase curta → aplicação na coreografia completa.'),
      par('Grave uma repetição antes e outra depois do bloco. Reprocesse o vídeo e só avance quando a prioridade deixar de ser a maior lacuna.')
    ]
  });

  // 4. Frequência
  B.push({
    id: 'treino_frequencia',
    titulo: 'FREQUÊNCIA SUGERIDA',
    itens: prioridade.length
      ? [
          it('•', '2 a 3 blocos curtos por sessão para a prioridade principal.'),
          it('•', '1 bloco de manutenção para uma qualidade que já está no alvo.'),
          it('•', 'Reavalie com novo vídeo após 2 a 4 sessões para verificar mudança real na distribuição.')
        ]
      : [
          it('•', '1 a 2 blocos de refinamento por sessão.'),
          it('•', 'Alterne qualidades para preservar versatilidade e evitar excesso de uma única assinatura.')
        ]
  });

  // 5. Combinações
  const pares = (serie?.pares ?? []).slice(0, 2);
  if (pares.length) {
    B.push({
      id: 'treino_combinacoes',
      titulo: 'COMBINAÇÕES A EXPLORAR',
      itens: pares.map((p, i) => {
        const a = LEIGO[DIMENSAO[p.a]] ?? p.a;
        const b = LEIGO[DIMENSAO[p.b]] ?? p.b;
        return it(
          `${i + 1}.`,
          `Explore ${a} + ${b} conscientemente em uma frase curta. Depois, separe as duas qualidades em momentos diferentes para treinar contraste.`
        );
      })
    });
  }

  // 6. O que preservar
  if (manter.length) {
    B.push({
      id: 'treino_preservar',
      titulo: 'O QUE PRESERVAR',
      itens: manter.slice(0, 3).map(d =>
        it('✓', `${capital(LEIGO[d.dimensao])}: já está próxima da faixa desejada. Mantenha sem aumentar desnecessariamente o volume.`, 'ok')
      )
    });
  }

  // 7. Atenção
  B.push({
    id: 'treino_atencao',
    titulo: 'ATENÇÃO DURANTE O TREINO',
    itens: [
      par('Priorize qualidade de execução sobre velocidade ou quantidade de repetições.'),
      par('Se a alteração técnica mudar completamente a intenção artística do trecho, preserve a intenção e ajuste apenas a proporção da qualidade.')
    ]
  });

  return B;
}

function rodapeDe(L, modo) {
  if (!L.ok) {
    if (modo === 'simplificado')
      return '— leitura automática do movimento · não substitui avaliação artística.';
    if (modo === 'dicas')
      return '— dicas de treino indisponíveis sem uma leitura válida das qualidades de movimento.';
    return '— nenhuma base de sobreposição disponível · nenhum valor foi estimado.';
  }

  if (modo === 'simplificado')
    return '— leitura automática do movimento · não substitui avaliação artística.';
  if (modo === 'dicas')
    return `— plano de treino derivado de ${L.serie.camada.rotulo}; não cria métricas paralelas e não substitui orientação presencial.`;
  return `— ${L.serie.camada.rotulo} · feedback automático (não substitui avaliação artística).`;
}
function resumoDe(L, modo) {
  if (!L.ok) return modo === 'simplificado'
    ? 'Ainda não foi possível ler esta coreografia. Envie um trecho mais longo, com o corpo inteiro visível.'
    : `Análise indisponível: ${L.motivo}. Nenhum percentual foi estimado a partir da distribuição de esforço.`;
  const fr = L.dimensoes.filter(d => d.acao !== 'manter').sort((a, b) => b.lacunaPp - a.lacunaPp);

  if (modo === 'dicas') {
    if (!fr.length) {
      return [
        'Treino: refinamento e manutenção.',
        'As qualidades principais já estão próximas do objetivo.',
        'Priorize precisão, acabamento, intenção e contraste.'
      ].join('\n');
    }

    const p = fr[0];
    return [
      `Prioridade de treino: ${LEIGO[p.dimensao]}.`,
      `${capital(ACAO_LEIGA[p.dimensao]?.[p.acao] ?? 'Explore esta qualidade de forma consciente')}.`,
      `Exercício inicial: ${capital(EXERCICIO[p.dimensao])}.`,
      fr[1] ? `Segunda prioridade: ${LEIGO[fr[1].dimensao]}.` : 'Depois, reavalie o vídeo antes de adicionar outra prioridade.'
    ].join('\n');
  }

  if (modo === 'simplificado') return [
    `Objetivo: ${L.objetivo.nome}.`,
    L.aderencia.classe === 'alinhado' ? 'A coreografia já reflete bem essa intenção.'
      : L.aderencia.classe === 'parcial' ? 'A coreografia caminha nessa direção, com ajustes de proporção a fazer.'
      : 'A coreografia segue hoje por um caminho diferente dessa intenção.',
    `No conjunto, o movimento se apresenta como uma dança ${capital(L.perfil.adjetivo).toLowerCase()}.`,
    fr.length ? `Primeiro ponto a trabalhar: ${LEIGO[fr[0].dimensao]}.` : 'Nada crítico a corrigir na proporção.'
  ].join('\n');
  const top = L.serie.pares[0];
  return `Objetivo: ${L.objetivo.nome} — alinhamento ${Math.round(L.aderencia.pct)}% (${L.aderencia.classe}).\n` +
    `Dimensões no alvo: ${L.aderencia.dentro}/${L.aderencia.total}. ` +
    (fr.length ? `Prioridade: ${fr[0].dimensao} (${fr[0].acao}).` : 'Nenhum ajuste crítico pendente.') +
    (top ? `\nConvergência dominante: ${top.a}+${top.b} (${pct(top.pct)}).` : '') +
    `\nPerfil aproximado: ${L.perfil.adjetivo} (${L.perfil.confianca}).`;
}

/** Leitura → modelo de blocos. Pura. */
export function compor(leitura, modo = MODO_PADRAO) {
  const m = normalizarModo(modo);
  if (!leitura) return { modo: m, blocos: [], rodape: '', resumo: 'Feedback indisponível.' };
  if (!leitura.ok && leitura.causa === 'objetivo')
    return { modo: m, blocos: [], rodape: '', resumo: `Feedback indisponível: ${leitura.motivo}.` };
  const blocos = !leitura.ok ? blocosIndisponivel(leitura, m)
    : (m === 'dicas'
      ? blocosDicasTreino(leitura)
      : m === 'simplificado'
        ? blocosSimplificado(leitura)
        : blocosEspecialista(leitura));
  return { modo: m, blocos, rodape: rodapeDe(leitura, m), resumo: resumoDe(leitura, m) };
}

// ════════════════════════════════════════════════════════════════════════════
// §5 AUDITORIA — as regras que o modelo antigo mantinha como comentário
// ════════════════════════════════════════════════════════════════════════════

const TOL = 0.06;   // percentuais impressos têm 1 casa: 0.06 cobre o pior caso

export function auditar(leitura, composicao = null, data = null) {
  const e = [];
  if (!leitura) return ['leitura ausente'];
  if (!leitura.ok) {
    // Regra da recusa: sem série, nenhum bloco pode conter percentual, EXCETO
    // o bloco `contraste`, que é explicitamente rotulado como ocupação.
    (composicao?.blocos ?? []).forEach(b => {
      if (b.id === 'contraste') return;
      const t = b.itens.map(i => i.texto).join(' ');
      if (/\d+(?:[.,]\d+)?%/.test(t)) e.push(`A0 ${b.id} imprime percentual sem base de sobreposição`);
    });
    return e;
  }

  const { serie, perfil, contraste } = leitura;

  // A1 — a série soma 100.
  const soma = serie.pct.reduce((a, b) => a + b, 0);
  if (Math.abs(soma - 100) > 1e-6) e.push(`A1 série não soma 100 (${soma.toFixed(4)})`);

  // A2 — toda dimensão espelha a série.
  leitura.dimensoes.forEach(d => {
    if (Math.abs(d.pct - r1(serie.share(d.faixa))) > TOL)
      e.push(`A2 ${d.faixa}: dimensão ${d.pct}% ≠ série ${r1(serie.share(d.faixa))}%`);
  });

  // A3 — todo pct do perfil vem da série.
  perfil.ranking.forEach(r => {
    if (Math.abs(r.pct - r1(serie.share(r.faixa))) > TOL)
      e.push(`A3 perfil ${r.faixa}: ${r.pct}% ≠ série ${r1(serie.share(r.faixa))}%`);
  });

  // A4 — dominante do perfil = dominante da série.
  if (perfil.faixa !== serie.dominante) e.push(`A4 dominante: perfil="${perfil.faixa}" ≠ série="${serie.dominante}"`);

  // A8 — pares e por-rótulo saem da MESMA camada (correção estrutural de V1).
  const rotulosNosPares = new Set(serie.pares.flatMap(p => [p.a, p.b]));
  rotulosNosPares.forEach(f => {
    if (!(serie.share(f) > 0)) e.push(`A8 ${f} aparece nos pares mas tem share 0 — camadas divergentes`);
  });

  if (!composicao?.blocos?.length) return e;
  const txt = id => (composicao.blocos.find(b => b.id === id)?.itens ?? []).map(i => i.texto).join(' ');

  // A5 — NENHUM bloco além de `faixas` pode citar um número de ocupação.
  // É a regra que impede a família inflada de reaparecer por qualquer rota.
  if (contraste.ok) {
    const proibidos = FAIXAS.map(f => r1(contraste.pct[f])).filter(v => v > 0);
    const validos = FAIXAS.map(f => r1(serie.share(f)));
    composicao.blocos.filter(b => b.id !== 'faixas' && b.id !== 'contraste').forEach(b => {
      const achados = [...b.itens.map(i => i.texto).join(' ').matchAll(/(\d+(?:[.,]\d+)?)%/g)]
        .map(m => parseFloat(m[1].replace(',', '.')));
      achados.forEach(p => {
        const ehOcupacao = proibidos.some(v => Math.abs(v - p) <= TOL);
        const ehSerie    = validos.some(v => Math.abs(v - p) <= TOL);
        if (ehOcupacao && !ehSerie) e.push(`A5 ${b.id} imprime ${p}% — valor da família de OCUPAÇÃO fora do bloco de faixas`);
      });
    });
  }

  // A6 — características sem nenhum dígito.
  const car = txt('caracteristicas');
  if (car && /\d/.test(car)) e.push(`A6 características contém números: ${car.match(/\S*\d\S*/g).slice(0, 4).join(', ')}`);

  // A7 — todo % do bloco de perfil pertence à série.
  const validos = FAIXAS.map(f => r1(serie.share(f)));
  [...txt('perfil').matchAll(/(\d+(?:[.,]\d+)?)%/g)].map(m => parseFloat(m[1].replace(',', '.'))).forEach(p => {
    if (!validos.some(v => Math.abs(v - p) <= TOL)) e.push(`A7 perfil imprime ${p}% — ausente da série de faixas`);
  });

  // A9 — modo simplificado sem números.
  if (composicao.modo === 'simplificado') composicao.blocos.forEach(b => {
    if (/\d/.test(b.itens.map(i => i.texto).join(' '))) e.push(`A9 ${b.id} contém números no modo simplificado`);
  });

  // A10 — diagnóstico de adoção: se o gráfico ainda publica série própria, ela
  // TEM de bater com a compartilhada. Divergência = explosionChart.js não foi
  // migrado para buildOverlapSeries.
  const pub = data?.global?.__udxRingSeries;
  if (pub && Array.isArray(pub.labels) && Array.isArray(pub.values)) {
    const tot = pub.values.reduce((a, b) => a + num(b), 0) || 1;
    FAIXAS.forEach(f => {
      const i = pub.labels.findIndex(x => canon(x) === f);
      const g = i >= 0 ? (num(pub.values[i]) / tot) * 100 : 0;
      if (Math.abs(g - serie.share(f)) > TOL)
        e.push(`A10 ${f}: gráfico ${g.toFixed(1)}% ≠ série compartilhada ${serie.share(f).toFixed(1)}% — migre renderEffortDoughnut para buildOverlapSeries`);
    });
  }
  return e;
}

// ════════════════════════════════════════════════════════════════════════════
// §6 DOM — único ponto do módulo que conhece o navegador
// ════════════════════════════════════════════════════════════════════════════

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function paraHtml(blocos, rodape, modo = MODO_PADRAO, vazio = null) {
  const m = normalizarModo(modo);
  if (vazio) return `<p class="udx-report__empty">${esc(vazio)}</p>`;
  const secoes = (blocos ?? []).map(b => {
    const fam = familiaDe(b.id), itens = b.itens ?? [];
    const head = `<div class="udx-report__head">` +
      `<span class="udx-report__chip" aria-hidden="true"><i class="mdi ${esc(ICONE[fam] ?? 'mdi-circle-medium')}"></i></span>` +
      `<h4 class="udx-report__title">${esc(b.titulo)}</h4></div>`;
    const soProsa = itens.length > 0 && itens.every(i => i.tom === 'paragrafo');
    const corpo = soProsa
      ? `<div class="udx-report__prose">` + itens.map(i => `<p class="udx-report__para">${esc(i.texto)}</p>`).join('') + `</div>`
      : `<ul class="udx-report__list">` + itens.map(i => {
          const tom = i.tom ? ` data-tom="${esc(i.tom)}"` : '';
          const flush = i.marca ? '' : ' is-flush';
          // aria-hidden só em glifo decorativo: "1." carrega ordem e precisa
          // continuar audível para leitor de tela.
          const deco = /^[\u2022\u2713\u2191\u2193\u2014\u2013-]+$/.test(String(i.marca ?? ''));
          const marca = i.marca ? `<span class="udx-report__marker"${deco ? ' aria-hidden="true"' : ''}>${esc(i.marca)}</span>` : '';
          const nb = Number(i.barra);
          const barra = Number.isFinite(nb)
            ? `<span class="udx-report__bar" role="presentation" style="--udx-bar:${Math.max(0, Math.min(100, nb)).toFixed(1)}%"></span>` : '';
          return `<li class="udx-report__item${flush}"${tom}>${marca}<span class="udx-report__text">${esc(i.texto)}${barra}</span></li>`;
        }).join('') + `</ul>`;
    return `<section class="udx-report__block" data-bloco="${esc(fam)}" data-id="${esc(b.id)}">${head}${corpo}</section>`;
  }).join('');
  return `<div class="udx-report udx-report--${esc(m)}" data-mode="${esc(m)}">${secoes}` +
         `<p class="udx-report__footer">${esc(rodape)}</p></div>`;
}

export function paraTexto(blocos, rodape) {
  const L = [];
  (blocos ?? []).forEach(b => {
    L.push(`■ ${b.titulo}`);
    (b.itens ?? []).forEach(i => L.push(i.tom === 'nota' ? `  ${i.texto}` : (i.marca ? `${i.marca} ${i.texto}` : i.texto)));
    L.push('');
  });
  L.push(rodape);
  return L.join('\n');
}

const CHAVE = 'udx.feedbackMode';
const estado = { leitura: null, data: null, modo: (() => {
  try { return normalizarModo(globalThis.localStorage?.getItem(CHAVE)); } catch { return MODO_PADRAO; }
})(), alvo: null, assinatura: null, objetivo: 'equilibrado' };

function sincronizarBotoes(m) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-udx-feedback-mode]').forEach(b => {
    const ativo = b.getAttribute('data-udx-feedback-mode') === m;
    b.classList.toggle('is-active', ativo);
    b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
  });
}

export function pintar(alvo, leitura, data, modo = MODO_PADRAO) {
  const c = compor(leitura, modo);
  const html = paraHtml(c.blocos, c.rodape, c.modo);
  const texto = paraTexto(c.blocos, c.rodape);

  let el = null;
  if (alvo && typeof alvo === 'object' && 'textContent' in alvo) el = alvo;
  else if (typeof alvo === 'string' && typeof document !== 'undefined') el = document.getElementById(alvo);
  if (el) el.textContent = c.resumo; else console.warn('[effortFeedback] alvo não encontrado:', alvo);

  if (typeof document !== 'undefined') {
    const corpo = document.getElementById('effortFeedbackModalBody');
    if (corpo) {
      const aceitaHtml = (corpo.dataset?.render === 'html')
        || (typeof corpo.tagName === 'string' && corpo.tagName.toUpperCase() !== 'PRE');
      if (aceitaHtml) corpo.innerHTML = html; else corpo.textContent = texto;
      if (corpo.dataset) corpo.dataset.mode = c.modo;
    }
  }
  sincronizarBotoes(c.modo);

  try {
    const errs = auditar(leitura, c, data);
    if (errs.length) console.warn('[effortFeedback] auditoria:', errs);
  } catch (err) { console.warn('[effortFeedback] auditoria falhou:', err); }

  return { modo: c.modo, resumo: c.resumo, relatorio: texto, html, blocos: c.blocos, rodape: c.rodape };
}

export function definirModo(modo) {
  const m = normalizarModo(modo);
  const mudou = m !== estado.modo;
  estado.modo = m;
  try { globalThis.localStorage?.setItem(CHAVE, m); } catch { /* modo privado */ }
  sincronizarBotoes(m);
  if (!estado.leitura) return false;
  if (!mudou) return true;
  // Revalidação: assinatura vem da SÉRIE COMPARTILHADA, não de canal lateral.
  const atual = buildOverlapSeries(estado.data).assinatura;
  if (estado.assinatura !== null && atual !== null && atual !== estado.assinatura) {
    console.warn('[effortFeedback] análise mudou desde a montagem — recomputando.');
    estado.leitura = ler(estado.data, estado.objetivo);
    estado.assinatura = atual;
  }
  pintar(estado.alvo, estado.leitura, estado.data, m);
  return true;
}
export const obterModo = () => estado.modo;

export function vincularSeletorDeModo(raiz) {
  if (typeof document === 'undefined') return false;
  const host = raiz || document;
  if (host.__udxFeedbackModeBound) { sincronizarBotoes(estado.modo); return true; }
  host.addEventListener('click', ev => {
    const alvo = ev.target?.closest?.('[data-udx-feedback-mode]');
    if (!alvo) return;
    ev.preventDefault();
    definirModo(alvo.getAttribute('data-udx-feedback-mode'));
  });
  host.__udxFeedbackModeBound = true;
  sincronizarBotoes(estado.modo);
  return true;
}
if (typeof document !== 'undefined') vincularSeletorDeModo();

/**
 * Entrada principal. Pode ser chamada ANTES ou DEPOIS de renderEffortDoughnut:
 * a série vem de buildOverlapSeries(data), não de canal publicado pelo gráfico.
 */
export function montarFeedback(alvo, data, objetivo = 'equilibrado', opts = {}) {
  const leitura = ler(data, objetivo);
  const modo = normalizarModo(opts.modo ?? estado.modo);
  Object.assign(estado, { leitura, data, modo, alvo, objetivo,
                          assinatura: buildOverlapSeries(data).assinatura });
  pintar(alvo, leitura, data, modo);
  vincularSeletorDeModo();
  return leitura;
}

// ── Nomes usados hoje por fpsCalculate.js (delegam; não reimplementam) ───────
export const mountEffortFeedback   = montarFeedback;
export const setFeedbackMode       = definirModo;
export const getFeedbackMode       = obterModo;
export const attachFeedbackModeSwitch = vincularSeletorDeModo;
export const normalizeFeedbackMode = normalizarModo;
export const FEEDBACK_MODES        = MODOS;
export const FEEDBACK_MODE_DEFAULT = MODO_PADRAO;
export const OBJECTIVE_PROFILES    = OBJETIVOS;
export const CANONICAL_EFFORT_LABELS = FAIXAS;
export const FEEDBACK_DIMENSIONS   = Object.freeze(
  Object.fromEntries(DIMENSOES.map(d => [d, FAIXA_DA_DIMENSAO[d]])));
export const FEEDBACK_DIMENSION_NAMES = DIMENSOES;
export const subtiposPorEsforco    = lerSubtipos;
export const buildEffortFeedback   = (data, objetivo = 'equilibrado') => ler(data, objetivo);
export const renderEffortFeedback  = (alvo, leitura, data, modo) => pintar(alvo, leitura, data, modo);
export const assertChartFeedbackConsistency = (entrada, leitura) => {
  const ehData = entrada && typeof entrada === 'object' && !('ok' in entrada);
  return auditar(leitura, compor(leitura, 'especialista'), ehData ? entrada : null);
};
export function formatEffortFeedbackNarrative(leitura, data = {}, opts = {}) {
  const c = compor(leitura, opts?.modo ?? opts?.mode ?? opts);
  return { modo: c.modo, resumo: c.resumo, relatorio: paraTexto(c.blocos, c.rodape),
           html: paraHtml(c.blocos, c.rodape, c.modo), blocos: c.blocos, rodape: c.rodape };
}
export const formatEffortFeedbackText = leitura => {
  const c = compor(leitura, 'especialista');
  return paraTexto(c.blocos, c.rodape);
};
