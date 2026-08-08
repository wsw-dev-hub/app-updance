// overlapSeries.js — FONTE-DE-VERDADE ÚNICA DAS FAIXAS DE SOBREPOSIÇÃO
// ============================================================================
// Módulo PURO: sem DOM, sem estado, sem efeito colateral, sem dependência de
// ordem de execução. Importado por explosionChart.js (anéis + tooltip) E por
// effortFeedback.js (dimensões, perfil, convergências).
//
// POR QUE ESTE MÓDULO EXISTE — os três vícios que ele fecha
// ----------------------------------------------------------------------------
// V1. DUAS CAMADAS NA MESMA TELA.
//     O anel do doughnut resolvia para `Convergência por segmento`
//     (explosionChart l.958-963) enquanto o bloco de CONVERGÊNCIAS do painel
//     começava sempre em `overlapSemantic` (effortFeedback l.1302-1304). São
//     camadas diferentes do mesmo fenômeno: o par lido como 56% e o anel lido
//     como 37,2% nunca foram comparáveis. Aqui, por-rótulo e pares saem
//     SEMPRE da MESMA camada, resolvida uma única vez.
//
// V2. A CADEIA TERMINAVA EM effortPercentages.
//     Ambas as cadeias antigas caíam, no fim, em `Potencial de sobreposição`
//     (P(A)·(1−P(A)) sobre a ocupação) e depois na própria ocupação. Com
//     Explosivo inflado a 74,8%, o potencial devolve Explosivo dominante — e o
//     perfil volta a dizer IMPACTANTE mesmo "usando sobreposição". Este módulo
//     NÃO tem esse degrau: sem camada de sobreposição real, devolve ok:false.
//     Ausência de dado é reportada, nunca substituída pelo dado proibido.
//
// V3. HANDSHAKE POR ESTADO MUTÁVEL.
//     O painel lia `data.global.__udxRingSeries`, escrito pelo gráfico. Isso
//     torna o resultado dependente da ordem de execução e do gráfico ter
//     renderizado. Aqui não há publicação nem leitura de canal lateral: os dois
//     consumidores CHAMAM A MESMA FUNÇÃO PURA sobre o mesmo `data`. Não é
//     "verificado igual" — é literalmente o mesmo cálculo.
// ============================================================================

import { OVERLAP_BANDS, classifyOverlapBand, isRelevantOverlap } from './overlapBands.js';

export const FAIXAS = Object.freeze([
  'Explosivo', 'Rápido', 'Pesado', 'Fluidos', 'Leves', 'Minimalista'
]);

// Chaves legadas que colapsam em rótulo canônico. O colapso ACUMULA: atribuir
// fazia a segunda chave apagar a primeira (Explosivo saía com metade ou dobro).
const LEGADO = Object.freeze({
  'Rápido/Explosivo':              'Explosivo',
  'Pesado/Denso-Alta Resistência': 'Pesado'
});
export const canon = k => LEGADO[String(k ?? '')] ?? String(k ?? '');

// Segmentos exibidos e suas fontes brutas.
export const SEGMENTOS = Object.freeze(['head', 'torso', 'hips', 'arms', 'legs']);
const SEG_FONTES = Object.freeze({
  head: ['head'], torso: ['torso'], hips: ['hips'],
  arms: ['arms_left', 'arms_right'], legs: ['legs_left', 'legs_right']
});

// Camadas admissíveis, em ordem de preferência. Todas são MEDIDAS DE
// CO-OCORRÊNCIA genuínas. Nenhuma deriva de contagem de esforço.
export const CAMADAS = Object.freeze({
  segmento:  { id: 'segmento',  rotulo: 'Convergência por segmento' },
  semantica: { id: 'semantica', rotulo: 'Sobreposição semântica'    },
  taxa:      { id: 'taxa',      rotulo: 'Taxa de sobreposição'      }
});

const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

// Mescla todos os mapas de pares de uma camada num único { "A|B": valor }.
function paresDaCamada(data) {
  const g = data?.global ?? {};
  const segs = data?.segments ?? {};

  // C1 — pares por segmento (a camada que o anel do doughnut já usava).
  const porSeg = {};
  SEGMENTOS.forEach(s => (SEG_FONTES[s] ?? [s]).forEach(raw => {
    Object.entries(segs?.[raw]?.overlapRaw ?? {}).forEach(([k, v]) => {
      if (typeof k !== 'string' || !k.includes('|')) return;
      const chave = k.split('|').map(canon).sort().join('|');
      porSeg[chave] = n(porSeg[chave]) + n(v);
    });
  }));
  if (Object.values(porSeg).some(v => v > 0)) return { camada: CAMADAS.segmento, pares: porSeg };

  // C2 / C3 — pares globais.
  for (const [camada, mapa] of [[CAMADAS.semantica, g.overlapSemantic], [CAMADAS.taxa, g.overlapRate]]) {
    if (!mapa || typeof mapa !== 'object') continue;
    const out = {};
    Object.entries(mapa).forEach(([k, v]) => {
      if (typeof k !== 'string' || !k.includes('|')) return;
      const chave = k.split('|').map(canon).sort().join('|');
      out[chave] = n(out[chave]) + n(v);
    });
    if (Object.values(out).some(v => v > 0)) return { camada, pares: out };
  }

  // SEM DEGRAU DE ESFORÇO. Ausência é ausência.
  return null;
}

// Escala dos valores da camada. `taxa` quando todos cabem em [0,1] (rates
// diretamente interpretáveis pelas bandas); `quota` quando são magnitudes
// (contagens) e só a participação relativa é interpretável. Detectado, não
// suposto: as duas formas convivem no payload conforme a camada.
function escalaDe(pares) {
  const vs = Object.values(pares);
  return vs.every(v => v >= 0 && v <= 1) ? 'taxa' : 'quota';
}

/**
 * Série de faixas + pares, resolvidos da MESMA camada, numa única passada.
 * Determinística, pura e independente de o gráfico ter renderizado.
 *
 * @returns {{
 *   ok: boolean, motivo?: string,
 *   camada: {id,rotulo}, escala: 'taxa'|'quota',
 *   faixas: string[], bruto: number[], pct: number[], total: number,
 *   dominante: string, dominantePct: number,
 *   share(faixa): number,                      // % da faixa (Σ = 100)
 *   pares: Array<{a,b,valor,pct,faixaId,rotulo,leigo}>,
 *   paresOmitidos: number, assinatura: string
 * }}
 */
export function buildOverlapSeries(data) {
  const achado = paresDaCamada(data);
  if (!achado) {
    return Object.freeze({
      ok: false,
      motivo: 'nenhuma camada de sobreposição disponível (segmento, semântica ou taxa)',
      camada: null, escala: null,
      faixas: FAIXAS.slice(), bruto: FAIXAS.map(() => 0), pct: FAIXAS.map(() => 0), total: 0,
      dominante: null, dominantePct: 0,
      share: () => 0, pares: [], paresOmitidos: 0, assinatura: null
    });
  }

  const { camada, pares } = achado;
  const escala = escalaDe(pares);

  // ── POR-RÓTULO: soma dos pares que contêm a faixa ─────────────────────────
  const bruto = {};
  FAIXAS.forEach(f => { bruto[f] = 0; });
  Object.entries(pares).forEach(([k, v]) => {
    // Set: um par "X|X" (degenerado) contaria duas vezes na soma ingênua.
    new Set(k.split('|')).forEach(p => { if (p in bruto) bruto[p] += n(v); });
  });

  const arrBruto = FAIXAS.map(f => bruto[f]);
  const total = arrBruto.reduce((a, b) => a + b, 0);
  if (!(total > 0)) {
    return Object.freeze({
      ok: false, motivo: 'camada de sobreposição presente porém zerada',
      camada, escala, faixas: FAIXAS.slice(), bruto: arrBruto, pct: FAIXAS.map(() => 0), total: 0,
      dominante: null, dominantePct: 0, share: () => 0, pares: [], paresOmitidos: 0, assinatura: null
    });
  }
  const pct = arrBruto.map(v => (v / total) * 100);
  let iMax = 0;
  for (let i = 1; i < pct.length; i++) if (pct[i] > pct[iMax]) iMax = i;
  const idx = Object.fromEntries(FAIXAS.map((f, i) => [f, i]));

  // ── PARES: mesma camada, mesma escala ─────────────────────────────────────
  // Em `quota`, o valor comparável às bandas é a participação do par no total
  // de convergência; em `taxa`, é o próprio valor. Os LIMIARES são os mesmos
  // (overlapBands.js) nos dois casos — uma única definição de forte/moderada/leve.
  const somaPares = Object.values(pares).reduce((a, b) => a + n(b), 0) || 1;
  const listados = Object.entries(pares)
    .map(([k, v]) => {
      const [a, b] = k.split('|');
      const valor = escala === 'taxa' ? n(v) : n(v) / somaPares;
      return { a, b, valor, bruto: n(v) };
    })
    .filter(p => p.a !== p.b && p.a in idx && p.b in idx && isRelevantOverlap(p.valor))
    .sort((x, y) => y.valor - x.valor || `${x.a}|${x.b}`.localeCompare(`${y.a}|${y.b}`, 'pt-BR'))
    .map(p => {
      const f = classifyOverlapBand(p.valor) ?? OVERLAP_BANDS.faixas[OVERLAP_BANDS.faixas.length - 1];
      return Object.freeze({
        a: p.a, b: p.b, valor: p.valor, bruto: p.bruto,
        pct: Math.round(p.valor * 1000) / 10,
        faixaId: f.id, rotulo: f.rotulo, leigo: f.leigo
      });
    });

  return Object.freeze({
    ok: true,
    camada, escala,
    faixas: FAIXAS.slice(),
    bruto: arrBruto,
    pct,
    total,
    dominante: FAIXAS[iMax],
    dominantePct: Math.round(pct[iMax] * 10) / 10,
    share(faixa) { const i = idx[canon(faixa)]; return i === undefined ? 0 : pct[i]; },
    pares: Object.freeze(listados),
    paresOmitidos: Object.keys(pares).length - listados.length,
    assinatura: `${camada.id}:${escala}:` + FAIXAS.map((f, i) => `${f}=${arrBruto[i].toFixed(4)}`).join('|')
  });
}
