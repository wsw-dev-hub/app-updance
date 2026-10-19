// ============================================================================
// drawFundamentals.js — FUNDAMENTOS DO SORTEIO (Conexões de Movimento)
// ============================================================================
// Lê o resultado do motor (calculateExplosionPicos → explosionData) e devolve,
// para cada um dos 10 fundamentos do sorteio, a presença no trecho analisado
// (eixos principal e secundário) ou a distribuição entre as variações (eixo
// externo). Módulo PURO: sem DOM, sem estado, sem efeito colateral.
//
// NADA DO MOTOR É ALTERADO OU RECALCULADO. Cada fundamento é lido de uma
// saída que o motor já produz, ou de um critério do próprio detector aplicado
// a dados que o motor já expõe:
//
//   Pulso, Balanço, Caminhada, Wave  → fundamentalsReport (pulsos, balancos,
//                                      caminhadas, ondulacoes) — as mesmas
//                                      detecções do "Mapa dos Fundamentos".
//   Roll                             → classifyShape do detector (critério de
//                                      CIRCULARES, mesmos parâmetros DEFAULTS)
//                                      sobre o velocityHistory do motor em
//                                      ombros, tronco, braços, antebraços e
//                                      quadril. O detector oficial veta tronco
//                                      e quadril em circulares e não tem
//                                      antebraços — por isso a leitura é feita
//                                      aqui, sem tocar no detector.
//   Fragmentação                     → pausas curtas (micro e médias do motor:
//                                      PAUSE_MICRO_LIMIT ≤ d < PAUSE_LONG_LIMIT)
//                                      do GESTO INTEIRO entre trechos de
//                                      movimento: todos os segmentos do gesto
//                                      (braços, cabeça, tronco) inativos ao
//                                      mesmo tempo. Inativo = quadro em que o
//                                      motor pôs o segmento no ramo de pausa
//                                      (não há entrada no velocityHistory) ou
//                                      speed < verySlowThreshold. Um braço
//                                      parado enquanto o outro se move é
//                                      isolação, não fragmentação.
//   Níveis                           → postureAnalysis.timeDistribution:
//                                      alto = em pé, médio = inclinado,
//                                      baixo = agachado + chão.
//   Direções                         → postureAnalysis.trajectory (aditivo,
//                                      rodada 8): lateral pelo deslocamento do
//                                      quadril; frente/trás pela variação da
//                                      escala — exige que a largura dos ombros
//                                      (bodyScale) E a altura do tronco variem
//                                      no mesmo sentido (giro do tronco muda só
//                                      a largura; inclinação muda só a altura);
//                                      diagonal = lateral + frente/trás.
//   Velocidade                       → faixas LEVELS do motor (segments.counts
//                                      dos 7 segmentos principais).
//   Intensidade                      → effortSummary com o MESMO agrupamento
//                                      que o motor usa em suave/forte.
//
// Valores marcados /* CALIBRAR-R8 */ são escolhas desta rodada, não do motor.
// ============================================================================

import { _internals as DET, classifyPresence, PRESENCE_BANDS } from './fundamentalsDetector.js';
import { canon } from './overlapSeries.js';

// ── Constantes do motor (espelho declarado; fonte entre parênteses) ─────────
const VERY_SLOW_THRESHOLD = 0.05;   // explosionCalculator.js L45 (config.verySlowThreshold)
const PAUSE_MICRO_LIMIT   = 0.35;   // explosionCalculator.js (config.pauseMicroLimit)
const PAUSE_MID_LIMIT     = 2.0;    // explosionCalculator.js (config.pauseMidLimit)
const PAUSE_LONG_LIMIT    = 5.0;    // explosionCalculator.js (config.pauseLongLimit)
const MAIN_SEGS = Object.freeze(['head', 'torso', 'hips', 'arms_left', 'arms_right', 'legs_left', 'legs_right']);

// ── Escolhas desta rodada ───────────────────────────────────────────────────
export const ROLL_SEGS = Object.freeze([            // decisão do usuário (rodada 8)
  'shoulder_left', 'shoulder_right', 'torso', 'arms_left', 'arms_right',
  'forearm_left', 'forearm_right', 'hips'
]);
export const FRAG_SEGS = Object.freeze(['arms_left', 'arms_right', 'head', 'torso']);   /* CALIBRAR-R8 */
export const SPEED_GROUPS = Object.freeze({                                            /* CALIBRAR-R8 */
  lenta:    ['Muito Lento', 'Lento'],
  moderada: ['Suave', 'Moderado'],
  rápida:   ['Rápido', 'Muito Rápido']
});
export const EFFORT_GROUPS = Object.freeze({        // explosionCalculator.js L7075-7082 (suave/forte)
  suave:    ['Leves', 'Fluidos'],
  moderada: ['Rápido', 'Minimalista'],              // os rótulos que o motor deixa fora de suave e forte
  forte:    ['Explosivo', 'Pesado']
});
export const LEVEL_GROUPS = Object.freeze({         // postureAnalysis.timeDistribution
  baixo: ['crouched', 'ground'],
  médio: ['inclined'],
  alto:  ['standing']
});
export const DIR_WIN_SEC        = DET.DEFAULTS.walkWinSec;       // janela da caminhada do detector (0,8 s)
export const DIR_LAT_MIN_SPEED  = DET.DEFAULTS.walkMinHipSpeed;  // quadril mínimo da caminhada (u/s)
export const DIR_DEPTH_RATE_MIN = 0.06;                          /* CALIBRAR-R8 — variação relativa da escala por segundo */

// Rodada 10 — Roll agrupado pelas regiões escolhidas pelo usuário (rodada 8),
// lados somados; ordem da escolha: ombros, tronco, braços, antebraços, quadril.
export const ROLL_REGIOES = Object.freeze({
  ombros:     ['shoulder_left', 'shoulder_right'],
  tronco:     ['torso'],
  'braços':   ['arms_left', 'arms_right'],
  'antebraços': ['forearm_left', 'forearm_right'],
  quadril:    ['hips']
});
// Base de cada distribuição (texto exibido após o percentual)
export const BASE_PERCENTUAL = Object.freeze({
  niveis:      'do trecho',                      // tempo por postura
  direcoes:    'do trecho',                      // janelas de tempo
  velocidade:  'dos picos de velocidade',        // contagens LEVELS
  intensidade: 'das classificações de esforço',  // contagens de effortSummary
  tipos:       'das ocorrências'                 // principal / secundário (rodada 10)
});

// Fundamentos do sorteio: id do sorteador → leitura
export const DRAW_FUNDAMENTALS = Object.freeze({
  pulso:        { eixo: 'principal', fonte: 'detector', fundamento: 'pulsos' },
  balanco:      { eixo: 'principal', fonte: 'detector', fundamento: 'balancos' },
  caminhada:    { eixo: 'principal', fonte: 'detector', fundamento: 'caminhadas' },
  wave:         { eixo: 'secondary', fonte: 'detector', fundamento: 'ondulacoes' },
  roll:         { eixo: 'secondary', fonte: 'roll' },
  fragmentacao: { eixo: 'secondary', fonte: 'fragmentacao' },
  niveis:       { eixo: 'external', variacoes: ['baixo', 'médio', 'alto'] },
  direcoes:     { eixo: 'external', variacoes: ['à frente', 'para trás', 'à esquerda', 'à direita', 'em diagonal'] },
  velocidade:   { eixo: 'external', variacoes: ['lenta', 'moderada', 'rápida'] },
  intensidade:  { eixo: 'external', variacoes: ['suave', 'moderada', 'forte'] }
});

const num = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r3 = v => Math.round(num(v) * 1000) / 1000;
const band = d => { const b = classifyPresence(d); return { id: b.id, rotulo: b.rotulo }; };

// Linha do tempo dos quadros analisados. O motor NÃO grava entrada no
// velocityHistory de um segmento em pausa ou sem visibilidade, então os
// históricos têm comprimentos distintos e só se alinham pelo tempo (o mesmo
// curr.time em todos). União de todos os históricos + trajetória.
function linhaDoTempo(segments, trajectory) {
  const set = new Set();
  Object.values(segments || {}).forEach(s => (s?.velocityHistory || []).forEach(f => set.add(f.time)));
  (trajectory || []).forEach(f => set.add(f.time));
  return [...set].filter(Number.isFinite).sort((a, b) => a - b);
}

// Distribuição { variação: fração } a partir de contagens; dominante = maior.
// Rodada 10: empate no máximo (pelas contagens exatas) → dominante = null e
// empate = [categorias empatadas]; antes valia a primeira da lista.
function distribuicao(contagens) {
  const total = Object.values(contagens).reduce((a, b) => a + num(b), 0);
  const frac = {};
  Object.keys(contagens).forEach(k => { frac[k] = total > 0 ? r3(num(contagens[k]) / total) : 0; });
  let dominante = null, empate = null;
  if (total > 0) {
    const max = Math.max(...Object.values(contagens).map(num));
    const topo = Object.keys(contagens).filter(k => num(contagens[k]) === max);
    if (topo.length === 1) dominante = topo[0]; else empate = topo;
  }
  return { total: r3(total), frac, dominante, empate };
}

// ── Principal / secundário via detector ─────────────────────────────────────
function lerDetector(report, fundamento) {
  const e = report?.byFundamental?.[fundamento];
  if (!e) return { ok: false, motivo: 'fundamento ausente do relatório' };
  const density = num(e.density);
  // Rodada 10: % das ocorrências por subtipo (todas as categorias, inclusive 0).
  // Ocorrências sem subtipo atribuído entram em "outros (sem subtipo)".
  let tipos = null, tiposRotulos = null;
  if (e.bySubtype && typeof e.bySubtype === 'object') {
    const cont = {}; tiposRotulos = {};
    Object.entries(e.bySubtype).forEach(([k, st]) => {
      const longo = st?.rotuloSubtipo ?? report.subtypeLabels?.[k] ?? k;
      let curto = String(longo).split(' (')[0];
      if (curto in cont) curto = longo;                       // colisão de rótulo curto
      cont[curto] = num(st?.events); tiposRotulos[curto] = longo;
    });
    const resto = num(e.events) - Object.values(cont).reduce((a, b) => a + b, 0);
    if (resto > 0) { cont['outros (sem subtipo)'] = resto; tiposRotulos['outros (sem subtipo)'] = 'ocorrências sem subtipo atribuído pelo detector'; }
    tipos = distribuicao(cont);
  }
  return {
    ok: true, density: r3(density), events: num(e.events), activeSec: r3(e.activeSec),
    presenca: band(density), tipos, tiposRotulos, tiposEixo: 'tipo',
    subtipos: e.bySubtype
      ? Object.fromEntries(Object.entries(e.bySubtype)
          .filter(([, s]) => num(s?.events) > 0)
          .map(([k, s]) => [report.subtypeLabels?.[k] ?? k, num(s.events)]))
      : null
  };
}

// ── Roll: critério de circulares do detector nos segmentos escolhidos ───────
// Mesma mecânica do detector: o buffer do segmento só recebe os quadros em
// que ele tem entrada (processFrame: `if (segments[seg])`), classifyShape
// lê as últimas janelas desse buffer e o ramo CIRCULAR é o primeiro avaliado
// (não depende de vetoBalancos/arcClassification). Cooldown em quadros
// analisados (o detector conta frameIndex global, não o do segmento).
function lerRoll(segments, fps, tempos) {
  const P = DET.DEFAULTS;
  const maxWin = Math.max(
    DET.secToFrames(P.circleWinSec, fps), DET.secToFrames(P.waveWinSec, fps),
    DET.secToFrames(P.swingWinSec, fps), DET.secToFrames(P.linearWinSec, fps));
  const cooldown = DET.secToFrames(P.cooldownSec, fps);
  const series = ROLL_SEGS.filter(s => Array.isArray(segments?.[s]?.velocityHistory) && segments[s].velocityHistory.length);
  if (!series.length || !tempos.length) return { ok: false, motivo: 'segmentos sem histórico de velocidade' };
  const idx = new Map(tempos.map((t, k) => [t, k]));
  const ativo = new Uint8Array(tempos.length);
  const porSegmento = {};
  series.forEach(seg => {
    const vh = segments[seg].velocityHistory;
    const h = vh.map(f => ({ vx: num(f.vx), vy: num(f.vy), vz: num(f.vz), speed: num(f.speed) }));
    let last = -Infinity, events = 0, frames = 0;
    for (let i = maxWin - 1; i < h.length; i++) {
      const shape = DET.classifyShape(h.slice(i - maxWin + 1, i + 1), seg, fps, P, null, null);
      if (shape?.tipo !== 'circulares') continue;
      const k = idx.get(vh[i].time);
      ativo[k] = 1; frames++;
      if (k - last >= cooldown) { events++; last = k; }
    }
    porSegmento[seg] = { events, activeSec: r3(frames / fps) };
  });
  const activeFrames = ativo.reduce((a, b) => a + b, 0);
  const density = activeFrames / tempos.length;
  const regioes = {};
  Object.entries(ROLL_REGIOES).forEach(([reg, segs]) => { regioes[reg] = segs.reduce((a, sg) => a + num(porSegmento[sg]?.events), 0); });
  return {
    ok: true, density: r3(density), activeSec: r3(activeFrames / fps),
    events: Object.values(porSegmento).reduce((a, s) => a + s.events, 0),
    presenca: band(density), porSegmento,
    tipos: distribuicao(regioes), tiposEixo: 'região do corpo'          // rodada 10
  };
}

// ── Fragmentação: pausas curtas entre trechos de movimento ──────────────────
function lerFragmentacao(segments, fps, tempos) {
  const series = FRAG_SEGS.filter(s => Array.isArray(segments?.[s]?.velocityHistory));
  if (series.length !== FRAG_SEGS.length || !tempos.length) return { ok: false, motivo: 'segmentos sem histórico de velocidade' };
  const veloc = series.map(seg => new Map(segments[seg].velocityHistory.map(f => [f.time, num(f.speed)])));
  // quadro parado = TODOS os segmentos do gesto inativos (sem entrada ou muito lentos)
  const parado = tempos.map(t => veloc.every(m => !m.has(t) || m.get(t) < VERY_SLOW_THRESHOLD));
  const emPausa = new Uint8Array(tempos.length);
  const pausas = [];
  let i = 0;
  while (i < tempos.length) {
    if (!parado[i]) { i++; continue; }
    let j = i; while (j < tempos.length && parado[j]) j++;
    // "entre gestos": há movimento antes (i > 0) e depois (j < fim); duração
    // até o quadro da retomada, como o inactiveTime do motor (+= dt).
    if (i > 0 && j < tempos.length) {
      const dur = tempos[j] - tempos[i];
      if (dur >= PAUSE_MICRO_LIMIT && dur < PAUSE_LONG_LIMIT) {
        pausas.push({ inicio: r3(tempos[i]), duracao: r3(dur), tipo: dur < PAUSE_MID_LIMIT ? 'micro' : 'media' });
        for (let k = i; k < j; k++) emPausa[k] = 1;
      }
    }
    i = j;
  }
  const frames = emPausa.reduce((a, b) => a + b, 0);
  const density = frames / tempos.length;
  const curtas = pausas.filter(p => p.tipo === 'micro').length;
  return {
    ok: true, density: r3(density), activeSec: r3(frames / fps),
    events: pausas.length, presenca: band(density), pausas,
    tipos: distribuicao({ 'curtas (até 2 s)': curtas, 'médias (2 a 5 s)': pausas.length - curtas }),   // rodada 10
    tiposEixo: 'duração da pausa'
  };
}

// ── Níveis: distribuição de postura do motor ────────────────────────────────
function lerNiveis(postureAnalysis) {
  const td = postureAnalysis?.timeDistribution;
  if (!td) return { ok: false, motivo: 'postureAnalysis indisponível' };
  const c = {};
  Object.entries(LEVEL_GROUPS).forEach(([v, keys]) => { c[v] = keys.reduce((a, k) => a + num(td[k]), 0); });
  const d = distribuicao(c);
  return d.total > 0 ? { ok: true, ...d } : { ok: false, motivo: 'nenhuma postura reconhecida no trecho' };
}

// ── Direções: quadril (lateral) + escala corporal (frente/trás) ─────────────
// Convenção MediaPipe: com o dançarino de frente, o ombro ESQUERDO aparece à
// direita da tela (facing = +1); de costas, facing = −1. A direção é a do
// dançarino: de frente, andar para a direita da tela = à esquerda dele.
// Escala maior = mais perto da câmera = à frente (de frente) / para trás (de costas).
// Frente/trás só conta quando largura dos ombros e altura do tronco variam no
// mesmo sentido, ambas acima de DIR_DEPTH_RATE_MIN (média de até 3 quadros
// em cada ponta da janela, contra o jitter).
const ponta = (seg, campo, fim) => {
  const v = (fim ? seg.slice(-3) : seg.slice(0, 3)).map(f => num(f[campo])).filter(x => x > 0);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
};
const taxaLog = (a, b, dt) => (a > 0 && b > 0) ? Math.log(b / a) / dt : 0;
function lerDirecoes(postureAnalysis) {
  const tr = postureAnalysis?.trajectory;
  if (!Array.isArray(tr) || tr.length < 2) return { ok: false, motivo: 'trajetória indisponível (motor sem a extensão da rodada 8)' };
  const c = { 'à frente': 0, 'para trás': 0, 'à esquerda': 0, 'à direita': 0, 'em diagonal': 0 };
  let parado = 0, janelas = 0;
  let i = 0;
  while (i < tr.length - 1) {
    let j = i; while (j + 1 < tr.length && tr[j + 1].time - tr[i].time <= DIR_WIN_SEC) j++;
    if (j === i) { i++; continue; }
    const a = tr[i], b = tr[j], dt = b.time - a.time;
    const seg = tr.slice(i, j + 1);
    const facing = Math.sign(seg.reduce((s, f) => s + num(f.facing), 0)) || 1;
    const scaleMean = seg.reduce((s, f) => s + (num(f.bodyScale) || 1), 0) / seg.length;
    const vLat = (num(b.hipX) - num(a.hipX)) / dt / scaleMean;            // u/s normalizado (como o velocityHistory)
    const vOmb = taxaLog(ponta(seg, 'bodyScale', false), ponta(seg, 'bodyScale', true), dt);   // variação relativa por segundo
    const vTro = taxaLog(ponta(seg, 'torsoLen', false),  ponta(seg, 'torsoLen', true), dt);
    const dep = Math.sign(vOmb) === Math.sign(vTro)
             && Math.abs(vOmb) >= DIR_DEPTH_RATE_MIN && Math.abs(vTro) >= DIR_DEPTH_RATE_MIN;
    const vDep = dep ? (vOmb + vTro) / 2 : 0;
    const lat = Math.abs(vLat) >= DIR_LAT_MIN_SPEED;
    janelas++;
    if (lat && dep) c['em diagonal']++;
    else if (lat) c[(vLat * facing > 0) ? 'à esquerda' : 'à direita']++;
    else if (dep) c[(vDep * facing > 0) ? 'à frente' : 'para trás']++;
    else parado++;
    i = j;
  }
  const d = distribuicao(c);
  return { ok: true, ...d, janelas, semDeslocamento: janelas ? r3(parado / janelas) : 0 };
}

// ── Velocidade: faixas LEVELS do motor ──────────────────────────────────────
function lerVelocidade(segments) {
  const c = {};
  Object.entries(SPEED_GROUPS).forEach(([v, levels]) => {
    c[v] = MAIN_SEGS.reduce((a, s) => a + levels.reduce((b, l) => b + num(segments?.[s]?.counts?.[l]), 0), 0);
  });
  const d = distribuicao(c);
  return d.total > 0 ? { ok: true, ...d } : { ok: false, motivo: 'nenhum pico de velocidade classificado' };
}

// ── Intensidade: agrupamento de esforço do motor ────────────────────────────
function lerIntensidade(global) {
  const es = global?.effortSummary;
  if (!es) return { ok: false, motivo: 'effortSummary indisponível' };
  const porRotulo = {};
  Object.entries(es).forEach(([k, v]) => { const c = canon(k); porRotulo[c] = num(porRotulo[c]) + num(v); });
  const c = {};
  Object.entries(EFFORT_GROUPS).forEach(([v, labels]) => { c[v] = labels.reduce((a, l) => a + num(porRotulo[l]), 0); });
  const d = distribuicao(c);
  return d.total > 0 ? { ok: true, ...d } : { ok: false, motivo: 'nenhum esforço classificado' };
}

/**
 * @param {object} explosionData — retorno de calculateExplosionPicos()
 * @param {{ ids?: string[] }} [opts] — rodada 9: calcula só os fundamentos
 *        indicados (os sorteados); ids desconhecidos são ignorados. Sem ids,
 *        calcula os 10.
 * @returns {{ ok, meta, byId: Record<string, object> }}
 */
export function detectDrawFundamentals(explosionData, opts = {}) {
  const g = explosionData?.global;
  const report = g?.fundamentalsReport;
  const segments = explosionData?.segments;
  if (!report || !segments) return { ok: false, motivo: 'dados do motor ausentes', byId: {} };
  const fps = num(report.meta?.fps) || 30;
  const tempos = linhaDoTempo(segments, explosionData.postureAnalysis?.trajectory);
  const byId = {};
  const alvo = Array.isArray(opts?.ids) && opts.ids.length
    ? Object.entries(DRAW_FUNDAMENTALS).filter(([id]) => opts.ids.includes(id))
    : Object.entries(DRAW_FUNDAMENTALS);
  alvo.forEach(([id, def]) => {
    let r;
    if (def.fonte === 'detector') r = lerDetector(report, def.fundamento);
    else if (id === 'roll') r = lerRoll(segments, fps, tempos);
    else if (id === 'fragmentacao') r = lerFragmentacao(segments, fps, tempos);
    else if (id === 'niveis') r = lerNiveis(explosionData.postureAnalysis);
    else if (id === 'direcoes') r = lerDirecoes(explosionData.postureAnalysis);
    else if (id === 'velocidade') r = lerVelocidade(segments);
    else if (id === 'intensidade') r = lerIntensidade(g);
    byId[id] = Object.freeze({ id, eixo: def.eixo, ...r });
  });
  return Object.freeze({
    ok: true,
    meta: Object.freeze({ fps, durationSec: r3(report.meta?.range?.durationSec ?? report.meta?.totalDurationSec), presenceBands: PRESENCE_BANDS }),
    byId: Object.freeze(byId)
  });
}

/**
 * Leitura de UMA combinação sorteada: { p, s, e, variante }.
 * Principal/secundário: presente quando a faixa de presença não é "ausente".
 * Externo: fração do trecho na variação sorteada, faixa de presença dessa
 * fração (mesmas PRESENCE_BANDS) e se ela é a variação dominante.
 */
export function readDrawSelection(result, sel) {
  if (!result?.ok || !sel) return null;
  const um = (id) => {
    const r = result.byId[id];
    if (!r?.ok) return { id, ok: false, motivo: r?.motivo ?? '—' };
    return { id, ok: true, presente: r.presenca.id !== 'ausente', presenca: r.presenca, density: r.density, events: r.events };
  };
  const ext = result.byId[sel.e];
  let externo;
  if (!ext?.ok) externo = { id: sel.e, ok: false, motivo: ext?.motivo ?? '—', variante: sel.variante };
  else {
    const f = num(ext.frac?.[sel.variante]);
    externo = { id: sel.e, ok: true, variante: sel.variante, fracao: r3(f), presenca: band(f),
                presente: band(f).id !== 'ausente', dominante: ext.dominante, eDominante: ext.dominante === sel.variante };
  }
  return { principal: um(sel.p), secundario: um(sel.s), externo };
}
