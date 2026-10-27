// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// liveReport.js — FUNDAMENTOS DO SORTEIO NA CAPTURA AO VIVO
// Cópia de /js/drawFundamentals.js (rodada 19) com os imports trocados para
// os módulos de /js/live-lab/. As leituras são as mesmas; o objeto de entrada
// é o de LiveEngine.finalize() (mesmo formato de calculateExplosionPicos).
// No fim, acréscimos da captura ao vivo: leitura parcial para os indicadores.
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
//   Fragmentação (rodada 11)         → além das pausas, os TRECHOS DE MOVIMENTO
//                                      entre elas (fragmentos) são classificados
//                                      pelo percurso dos punhos/tornozelos em
//                                      relação ao centro do tronco (para o
//                                      centro, para as extremidades, ambos) e
//                                      pelos membros que o fazem (superiores,
//                                      inferiores, ambos) — trajectory[].limbs.
//   Fragmentação (pausas)            → pausas curtas (micro e médias do motor:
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

import { _internals as DET, classifyPresence, PRESENCE_BANDS } from './liveDetectors.js';
// canon [cópia de overlapSeries.js]: rótulos legados de esforço → rótulo canônico
const LEGADO = Object.freeze({ 'Rápido/Explosivo': 'Explosivo', 'Pesado/Denso-Alta Resistência': 'Pesado' });
const canon = k => LEGADO[String(k ?? '')] ?? String(k ?? '');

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
// Rodada 11 — percurso dos fragmentos
export const LIMBS = Object.freeze({ wl: 'superiores', wr: 'superiores', al: 'inferiores', ar: 'inferiores' });   // punhos e tornozelos
export const LIMB_EXC_MIN = 0.25;   /* CALIBRAR-R11 — excursão radial mínima, em alturas de tronco (mediana do fragmento) */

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
  // Rodada 17 (correção): a distribuição de Direções é entre as janelas COM
  // deslocamento (as paradas ficam em semDeslocamento) — "do trecho" somava
  // mais de 100% com o "sem deslocamento em X% do trecho" exibido ao lado.
  direcoes:    'dos deslocamentos',              // janelas com deslocamento
  velocidade:  'dos picos de velocidade',        // contagens LEVELS
  intensidade: 'das classificações de esforço',  // contagens de effortSummary
  tipos:       'das ocorrências',                // principal / secundário (rodada 10)
  fragmentos:  'dos fragmentos'                  // percurso e membros da Fragmentação (rodada 11)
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
// Rodada 11: a trajetória entra pelo tempo ABSOLUTO (timeAbs). Seu campo time é
// relativo ao início da análise, enquanto o velocityHistory usa o tempo do
// vídeo — com recorte iniciando depois de 0 s as duas bases não coincidiam,
// o que inflava o denominador e apagava pausas do fim do trecho. Trajetória
// sem timeAbs (motor anterior à rodada 11) fica fora da união.
function linhaDoTempo(segments, trajectory) {
  const set = new Set();
  Object.values(segments || {}).forEach(s => (s?.velocityHistory || []).forEach(f => set.add(f.time)));
  (trajectory || []).forEach(f => { if (Number.isFinite(f?.timeAbs)) set.add(f.timeAbs); });
  return [...set].filter(Number.isFinite).sort((a, b) => a - b);
}

// Rodada 11 — percurso de um membro no fragmento: excursão radial em relação ao
// centro do tronco, em alturas de tronco (mediana do fragmento). Mediana móvel de
// 3 contra o jitter. para dentro = maior queda desde um máximo anterior; para
// fora = maior subida desde um mínimo anterior (ida e volta contam as duas).
function excursao(valores) {
  const v = valores.map((x, k, a) => {
    if (k === 0 || k === a.length - 1) return x;
    return [a[k - 1], x, a[k + 1]].sort((p, q) => p - q)[1];
  });
  let min = Infinity, max = -Infinity, fora = 0, dentro = 0;
  v.forEach(x => {
    min = Math.min(min, x); max = Math.max(max, x);
    fora = Math.max(fora, x - min); dentro = Math.max(dentro, max - x);
  });
  return { fora, dentro };
}
function percursoDoFragmento(traj, t0, t1) {
  const fr = traj.filter(f => f.timeAbs >= t0 && f.timeAbs <= t1 && f.limbs && num(f.torsoLen2) > 0);
  if (fr.length < 3) return { percurso: 'sem percurso', membros: 'sem percurso', porMembro: {} };
  const escala = fr.map(f => num(f.torsoLen2)).sort((a, b) => a - b)[Math.floor(fr.length / 2)];
  const porMembro = {};
  let dentro = false, fora = false, sup = false, inf = false;
  Object.keys(LIMBS).forEach(k => {
    const vals = fr.map(f => f.limbs[k]).filter(Number.isFinite).map(x => x / escala);
    if (vals.length < 3) return;
    const e = excursao(vals);
    const d = e.dentro >= LIMB_EXC_MIN, o = e.fora >= LIMB_EXC_MIN;
    porMembro[k] = { dentro: r3(e.dentro), fora: r3(e.fora) };
    if (d) dentro = true;
    if (o) fora = true;
    if (d || o) { if (LIMBS[k] === 'superiores') sup = true; else inf = true; }
  });
  return {
    percurso: dentro && fora ? 'ambos' : dentro ? 'para o centro' : fora ? 'para as extremidades' : 'sem percurso',
    membros: sup && inf ? 'superiores e inferiores' : sup ? 'superiores' : inf ? 'inferiores' : 'sem percurso',
    porMembro
  };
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
  // Rodada 17 (aditivo): contagens brutas — a presença de Direções no trecho
  // (feedback da variação) precisa da contagem da variante sobre TODAS as janelas.
  return { total: r3(total), frac, dominante, empate, contagens: Object.freeze({ ...contagens }) };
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
    const ativos = [], disparos = [];                          // rodada 13: tempos (base do vídeo)
    for (let i = maxWin - 1; i < h.length; i++) {
      const shape = DET.classifyShape(h.slice(i - maxWin + 1, i + 1), seg, fps, P, null, null);
      if (shape?.tipo !== 'circulares') continue;
      const k = idx.get(vh[i].time);
      ativo[k] = 1; frames++; ativos.push(vh[i].time);
      if (k - last >= cooldown) { events++; last = k; disparos.push(vh[i].time); }
    }
    porSegmento[seg] = { events, activeSec: r3(frames / fps), ativos, disparos };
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
function lerFragmentacao(segments, fps, tempos, trajectory) {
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
        pausas.push({ inicio: r3(tempos[i]), duracao: r3(dur), tipo: dur < PAUSE_MID_LIMIT ? 'micro' : 'media', i, j });
        for (let k = i; k < j; k++) emPausa[k] = 1;
      }
    }
    i = j;
  }
  const frames = emPausa.reduce((a, b) => a + b, 0);
  const density = frames / tempos.length;
  const curtas = pausas.filter(p => p.tipo === 'micro').length;
  // Rodada 12: quadros por tipo de pausa (subtipos no relatório de fundamentos)
  const porTipo = { micro: { events: 0, frames: 0 }, media: { events: 0, frames: 0 } };
  pausas.forEach(p => { porTipo[p.tipo].events++; porTipo[p.tipo].frames += p.j - p.i; });
  // Rodada 11: fragmentos = trechos de movimento antes, entre e depois das pausas.
  // Sem pausas não há fragmentos a classificar.
  const traj = Array.isArray(trajectory) ? trajectory.filter(f => Number.isFinite(f?.timeAbs)) : [];
  const fragmentos = [];
  if (pausas.length) {
    const cortes = [0, ...pausas.flatMap(p => [p.i, p.j]), tempos.length];
    for (let k = 0; k < cortes.length; k += 2) {
      const a = cortes[k], b = cortes[k + 1] - 1;            // [a, b] em índices de quadro
      if (b < a) continue;
      fragmentos.push({ inicio: r3(tempos[a]), fim: r3(tempos[b]), ...percursoDoFragmento(traj, tempos[a], tempos[b]) });
    }
  }
  const contar = (campo, cats) => distribuicao(Object.fromEntries(cats.map(c => [c, fragmentos.filter(f => f[campo] === c).length])));
  const extras = !pausas.length ? [] : !traj.some(f => f.limbs) ? null : [
    { titulo: 'Percurso dos fragmentos', campo: 'percurso', base: BASE_PERCENTUAL.fragmentos,
      dist: contar('percurso', ['para o centro', 'para as extremidades', 'ambos', 'sem percurso']) },
    { titulo: 'Membros no percurso', campo: 'membros', base: BASE_PERCENTUAL.fragmentos,
      dist: contar('membros', ['superiores', 'inferiores', 'superiores e inferiores', 'sem percurso']) }
  ];
  return {
    ok: true, density: r3(density), activeSec: r3(frames / fps),
    events: pausas.length, presenca: band(density),
    pausas: pausas.map(p => ({ inicio: p.inicio, duracao: p.duracao, tipo: p.tipo })),
    tipos: distribuicao({ 'curtas (até 2 s)': curtas, 'médias (2 a 5 s)': pausas.length - curtas }),   // rodada 10
    tiposEixo: 'duração da pausa',
    fragmentos,                                                   // rodada 11
    porTipo,                                                      // rodada 12
    extras,                                                       // null: motor sem trajectory[].limbs
    nota: !pausas.length ? 'Sem pausas no trecho: não há fragmentos para classificar o percurso.'
        : extras === null ? 'Percurso indisponível: o motor não registrou a posição dos membros.' : null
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
    else if (id === 'roll') r = report.drawReadings?.roll ?? lerRoll(segments, fps, tempos);
    else if (id === 'fragmentacao') r = report.drawReadings?.fragmentacao ?? lerFragmentacao(segments, fps, tempos, explosionData.postureAnalysis?.trajectory);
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

// ── Rodada 12: Fragmentação no relatório de fundamentos ─────────────────────
// Devolve um NOVO relatório (o do detector é congelado) com 'fragmentacao' no
// mesmo contrato de byFundamental — o gráfico "Fundamentos de Movimento", o
// scoring e o feedback passam a enxergá-la sem caminho paralelo. As leituras
// completas ficam em drawReadings, reaproveitadas pelo bloco "Fundamentos do
// sorteio" (mesmos números nos dois lugares).
//   fragmentacao → subtipos frag_curta / frag_media (duração da pausa);
//                  pausa é do gesto inteiro → bySegment null (distribuição
//                  não se aplica); complementos = percurso e membros.
// Rodada 15: 'rolls' saiu do relatório. Desde a rodada 13 Circulares contém
// todos os dados do Roll (segmentos do Roll que o detector não via entram na
// mescla; nos comuns o detector marca os mesmos quadros e eventos — T26), e a
// barra Rolls repetia a mesma leitura no gráfico, no scoring e no feedback.
// O Roll continua sorteável: drawReadings.roll alimenta o bloco 03.
export const REPORT_KEYS = Object.freeze({ fragmentacao: 'fragmentacao' });
export const FRAG_SUBTYPES = Object.freeze({
  frag_curta: { tipo: 'micro', rotulo: 'pausa curta (até 2 s)' },
  frag_media: { tipo: 'media', rotulo: 'pausa média (2 a 5 s)' }
});

// ── Rodada 13: Circulares com a configuração de detecção do Roll ────────────
// O Roll usa o MESMO critério de circulares do detector (classifyShape, mesmos
// parâmetros), sobre os segmentos escolhidos pelo usuário (ombros, tronco,
// braços, antebraços, quadril). O detector vetava tronco e quadril em
// circulares e não tem antebraços. Aqui Circulares passa a valer sobre a
// união: segmentos do detector + segmentos do Roll que o detector não reporta
// (lidos de meta.excludedFromDensityByFundamental e das chaves de bySegment —
// sem lista fixa). Nos segmentos comuns vale o próprio detector (resultado
// idêntico ao do Roll). A presença é refeita quadro a quadro sobre a timeline
// do detector, no mesmo trecho e com os mesmos quadros válidos de getReport.
// Sem a timeline (ou com replay de trecho ativo) → Circulares fica como veio.
function mesclarCircularesComRoll(report, det, roll) {
  const c = report?.byFundamental?.circulares;
  const rg = report?.meta?.range;
  if (!c || !roll?.ok || !det || !Array.isArray(det.timeline) || !rg || rg.replayUsed) return null;
  const vetados = new Set(report.meta?.excludedFromDensityByFundamental?.circulares || []);
  const conhecidos = new Set(Object.keys(c.bySegment?.eventsBySegment || {}));
  const extras = ROLL_SEGS.filter(sg => roll.porSegmento[sg] && (vetados.has(sg) || !conhecidos.has(sg)));
  if (!extras.length) return null;
  const fps = num(det.fps) || num(report.meta?.fps) || 30, tol = 0.5 / fps;
  const usados = det.timeline.filter(e => e.t >= rg.startSec - tol && e.t <= rg.endSec + tol && !e.skipped);
  if (!usados.length) return null;
  const tUsados = new Set(usados.map(e => e.t));
  const ativoExtra = new Set(), evSeg = {}, secSeg = {};
  extras.forEach(sg => {
    const ps = roll.porSegmento[sg];
    const at = ps.ativos.filter(t => tUsados.has(t));
    at.forEach(t => ativoExtra.add(t));
    evSeg[sg] = ps.disparos.filter(t => tUsados.has(t)).length;
    secSeg[sg] = r3(at.length / fps);
  });
  let total = 0;
  usados.forEach(e => { if ((e.active?.circulares?.size || 0) > 0 || ativoExtra.has(e.t)) total++; });
  const density = total / usados.length;
  const floor = num(det.params?.presenceFloor);
  const b = density < floor ? PRESENCE_BANDS[PRESENCE_BANDS.length - 1] : classifyPresence(density);
  const eventos = num(c.events) + Object.values(evSeg).reduce((a, x) => a + x, 0);
  return Object.freeze({
    ...c,
    events:    eventos,
    activeSec: parseFloat((total / fps).toFixed(3)),
    density:   parseFloat(density.toFixed(4)),
    presence:  b.id, rotulo: b.rotulo,
    bySegment: Object.freeze({
      eventsBySegment:    Object.freeze({ ...c.bySegment.eventsBySegment, ...evSeg }),
      activeSecBySegment: Object.freeze({ ...c.bySegment.activeSecBySegment, ...secSeg })
    }),
    segmentosRoll: Object.freeze(extras)          // transparência: o que veio do Roll
  });
}

export function augmentFundamentalsReport(explosionData) {
  const report = explosionData?.global?.fundamentalsReport;
  const segments = explosionData?.segments;
  if (!report?.byFundamental || !segments) return report;
  if (report.drawReadings) return report;   // já aumentado
  const fps = num(report.meta?.fps) || 30;
  const traj = explosionData.postureAnalysis?.trajectory;
  const tempos = linhaDoTempo(segments, traj);
  const roll = lerRoll(segments, fps, tempos);
  const frag = lerFragmentacao(segments, fps, tempos, traj);
  const n = tempos.length || 1;

  const byFundamental = { ...report.byFundamental };
  // Rodada 13: Circulares recebem a configuração de detecção do Roll
  const circ = mesclarCircularesComRoll(report, explosionData.global?.fundamentalsDetector, roll);
  if (circ) byFundamental.circulares = circ;
  if (frag.ok) {
    const bySubtype = {};
    Object.entries(FRAG_SUBTYPES).forEach(([k, def]) => {
      const t = frag.porTipo[def.tipo], d = r3(t.frames / n), b = band(d);
      bySubtype[k] = Object.freeze({ events: t.events, activeSec: r3(t.frames / fps), density: d,
        presence: b.id, rotulo: b.rotulo, rotuloSubtipo: def.rotulo, bySegment: null, metricas: null });
    });
    const complementos = (frag.extras || []).map(x => ({
      titulo: x.titulo,
      itens: Object.keys(x.dist.frac).map(c => {
        const q = frag.fragmentos.filter(f => f[x.campo] === c).length;
        return `${c}: ${q} de ${frag.fragmentos.length} fragmento${frag.fragmentos.length === 1 ? '' : 's'}`;
      })
    }));
    if (frag.nota) complementos.push({ titulo: 'Percurso', itens: [frag.nota] });
    byFundamental.fragmentacao = Object.freeze({
      hasSubtypes: true, events: frag.events, activeSec: frag.activeSec, density: frag.density,
      presence: frag.presenca.id, rotulo: frag.presenca.rotulo,
      bySegment: null, metricas: null, bySubtype: Object.freeze(bySubtype),
      complementos: Object.freeze(complementos)
    });
  }
  const novos = ['fragmentacao'].filter(k => byFundamental[k] && !report.byFundamental[k]);
  return Object.freeze({
    ...report,
    byFundamental: Object.freeze(byFundamental),
    fundamentals: Object.freeze([...(report.fundamentals || Object.keys(report.byFundamental)), ...novos]),
    subtypes: Object.freeze({ ...(report.subtypes || {}), ...(frag.ok ? { fragmentacao: Object.keys(FRAG_SUBTYPES) } : {}) }),
    subtypeLabels: Object.freeze({ ...(report.subtypeLabels || {}),
      ...Object.fromEntries(Object.entries(FRAG_SUBTYPES).map(([k, d]) => [k, d.rotulo])) }),
    drawReadings: Object.freeze({ roll, fragmentacao: frag })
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

// ── Rodada 16/17: relatório do feedback e do gráfico restrito ao sorteio ────
// Espelho do fundamentalsReport só com os fundamentos sorteados. O relatório
// original não é tocado; a cópia vai para mountFundamentalsFeedback(…, {
// report }) e para renderFundamentalsChart(…, { keys, labels }).
//   Principal / secundário → chave do relatório (FEEDBACK_KEYS).
//   Roll → circulares: desde a rodada 13 Circulares contém todos os dados do
//          Roll (T26); o feedback próprio do Roll saiu na rodada 15.
//   Variação (rodada 17) → entrada nova com a chave do sorteio ('niveis',
//          'direcoes', 'velocidade', 'intensidade') e tipo 'variacao':
//          presença = parte do trecho com a variante sorteada (Direções:
//          sobre todas as janelas, inclusive as paradas); predominância =
//          variante sorteada ÷ variante mais usada. Pontuada e comentada por
//          fundamentalsScoring.js / fundamentalsFeedback.js (entradas novas,
//          só lidas quando o relatório traz essas chaves).
// Ordem: principal, secundário, variação (a do sorteio).
export const FEEDBACK_KEYS = Object.freeze({
  pulso: 'pulsos', balanco: 'balancos', caminhada: 'caminhadas', wave: 'ondulacoes',
  roll: 'circulares', fragmentacao: 'fragmentacao'
});
export const VARIACAO_LABELS = Object.freeze({
  niveis: 'Níveis', direcoes: 'Direções', velocidade: 'Velocidade', intensidade: 'Intensidade'
});
// Rodada 18: os três grupos do sorteio (eixo → grupo). Organizam o feedback
// (entry.grupo, só no relatório restrito). Rodada 19: os nomes também estão na
// legenda da área de sorteio (index.html); o título do gráfico voltou ao da rodada 17.
export const GRUPOS_SORTEIO = Object.freeze({
  principal: Object.freeze({ id: 'principal', nome: 'Raízes do Groove', foco: 'Ritmo', titulo: 'Raízes do Groove – Ritmo', ordem: 1 }),
  secondary: Object.freeze({ id: 'secondary', nome: 'Arquitetura do Movimento', foco: 'Forma', titulo: 'Arquitetura do Movimento – Forma', ordem: 2 }),
  external:  Object.freeze({ id: 'external', nome: 'Alquimia da Expressividade', foco: 'Nuances & Variações', titulo: 'Alquimia da Expressividade – Nuances & Variações', ordem: 3 })
});

// Percentuais inteiros que somam 100 (maiores restos) — o mesmo método das
// barras do bloco 03, para os números coincidirem.
function inteirosPct(frac) {
  const ks = Object.keys(frac || {});
  const soma = ks.reduce((a, k) => a + num(frac[k]), 0);
  const alvo = Math.round(soma * 100);
  const out = {}; let usados = 0;
  const restos = ks.map(k => {
    const bruto = num(frac[k]) * 100 / (soma > 0 ? soma : 1) * (alvo / 100);
    out[k] = Math.floor(bruto); usados += out[k];
    return { k, r: bruto - out[k] };
  }).sort((a, b) => b.r - a.r);
  for (let i = 0; usados < alvo && i < restos.length; i++, usados++) out[restos[i].k]++;
  return out;
}

function entradaVariacao(id, r, variante) {
  if (!r?.ok || !variante || !r.frac || !(variante in r.frac)) return null;
  const share = num(r.frac[variante]);
  const maxShare = Math.max(...Object.values(r.frac).map(num));
  const presenca = (id === 'direcoes' && num(r.janelas) > 0)
    ? num(r.contagens?.[variante]) / num(r.janelas)
    : share;
  const b = band(presenca);
  const ints = inteirosPct(r.frac);
  const baseDist = BASE_PERCENTUAL[id];
  const complementos = [{ titulo: 'Distribuição entre as variantes', itens: Object.keys(r.frac).map(k => `${k}: ${ints[k]}% ${baseDist}`) }];
  if (id === 'direcoes') complementos.push({ titulo: 'Deslocamento', itens: [`sem deslocamento em ${Math.round(num(r.semDeslocamento) * 100)}% do trecho`] });
  const outrasNoTopo = Array.isArray(r.empate) ? r.empate.filter(k => k !== variante) : [];
  return Object.freeze({
    tipo: 'variacao',
    hasSubtypes: false, bySubtype: null, bySegment: null, metricas: null,
    events: id === 'niveis' ? 0 : num(r.contagens?.[variante]),   // níveis: tempo, não contagem
    activeSec: 0,
    density: r3(presenca),
    presence: b.id, rotulo: b.rotulo,
    predominancia: maxShare > 0 ? r3(share / maxShare) : 0,
    variacao: Object.freeze({
      variante,
      base: id === 'direcoes' ? 'do trecho' : BASE_PERCENTUAL[id],
      baseDistribuicao: baseDist,
      dominante: r.dominante ?? null,
      empate: r.empate ? Object.freeze([...r.empate]) : null,
      dominanteTexto: r.dominante && r.dominante !== variante ? r.dominante : outrasNoTopo.join(' e '),
      distribuicao: Object.freeze(ints)
    }),
    complementos: Object.freeze(complementos)
  });
}

export function reportForDraw(report, sel, explosionData) {
  if (!report?.byFundamental || !sel) return null;
  const pick = (obj, ks) => Object.freeze(Object.fromEntries(Object.entries(obj || {}).filter(([k]) => ks.includes(k))));
  const pedidos = [sel.p, sel.s, sel.e].filter(Boolean);
  const chaves = [], via = {}, semFeedback = [], motivos = {}, labels = {}, extras = {}, grupoDe = {};
  [[sel.p, 'principal'], [sel.s, 'secondary']].filter(([id]) => id).forEach(([id, eixo]) => {
    const k = FEEDBACK_KEYS[id];
    if (!k || !report.byFundamental[k]) { semFeedback.push(id); motivos[id] = 'fundamento ausente do relatório'; return; }
    if (!chaves.includes(k)) chaves.push(k);
    grupoDe[k] = eixo;
    if (id === 'roll') { via[id] = k; labels[k] = 'Circulares (Roll)'; }
  });
  if (sel.e) {
    let ent = null, motivo = 'leitura indisponível';
    if (DRAW_FUNDAMENTALS[sel.e]?.eixo === 'external' && explosionData) {
      const r = detectDrawFundamentals(explosionData, { ids: [sel.e] }).byId?.[sel.e];
      ent = entradaVariacao(sel.e, r, sel.variante);
      if (!ent) motivo = r?.motivo || 'variante sem leitura no trecho';
    } else if (!explosionData) motivo = 'dados da análise não informados';
    if (ent) { extras[sel.e] = ent; chaves.push(sel.e); grupoDe[sel.e] = 'external'; labels[sel.e] = `${VARIACAO_LABELS[sel.e]} · ${sel.variante}`; }
    else { semFeedback.push(sel.e); motivos[sel.e] = motivo; }
  }
  // Cópia de cada entrada com o grupo (as do motor são congeladas e compartilhadas)
  const comGrupo = k => Object.freeze({ ...(report.byFundamental[k] ?? extras[k]), grupo: GRUPOS_SORTEIO[grupoDe[k]] });
  return Object.freeze({
    ...report,
    fundamentals: Object.freeze([...chaves]),
    byFundamental: Object.freeze(Object.fromEntries(chaves.map(k => [k, comGrupo(k)]))),
    subtypes: pick(report.subtypes, chaves),
    drawFilter: Object.freeze({ ids: Object.freeze(pedidos), keys: Object.freeze([...chaves]), via: Object.freeze(via),
      semFeedback: Object.freeze(semFeedback), motivos: Object.freeze(motivos), labels: Object.freeze(labels),
      grupos: Object.freeze({ ...grupoDe }) })
  });
}


// ════════════════════════════════════════════════════════════════════════════
// Acréscimos da captura ao vivo (rodada 25)
// ════════════════════════════════════════════════════════════════════════════

// Roll incremental para os indicadores: o mesmo critério de lerRoll (ramo
// CIRCULAR de classifyShape sobre as últimas janelas do histórico de cada
// segmento de ROLL_SEGS), aplicado só às entradas novas desde a última
// leitura. A leitura final usa lerRoll completo (augmentFundamentalsReport).
export class LiveRollTracker {
  constructor(fps) {
    const P = DET.DEFAULTS;
    this.fps = fps;
    this.maxWin = Math.max(DET.secToFrames(P.circleWinSec, fps), DET.secToFrames(P.waveWinSec, fps),
                           DET.secToFrames(P.swingWinSec, fps), DET.secToFrames(P.linearWinSec, fps));
    this.cooldown = DET.secToFrames(P.cooldownSec, fps);
    this.idx = {}; this.last = {}; this.events = {};
    this.ativos = new Set();
  }
  feed(segments) {
    const P = DET.DEFAULTS;
    ROLL_SEGS.forEach(seg => {
      const vh = segments?.[seg]?.velocityHistory;
      if (!Array.isArray(vh)) return;
      let i = this.idx[seg] ?? (this.maxWin - 1);
      for (; i < vh.length; i++) {
        const h = vh.slice(i - this.maxWin + 1, i + 1).map(f => ({ vx: num(f.vx), vy: num(f.vy), vz: num(f.vz), speed: num(f.speed) }));
        const shape = DET.classifyShape(h, seg, this.fps, P, null, null);
        if (shape?.tipo !== 'circulares') continue;
        const k = Math.round(vh[i].time * this.fps);         // índice de quadro aproximado (indicador)
        this.ativos.add(k);
        if (k - (this.last[seg] ?? -Infinity) >= this.cooldown) { this.events[seg] = (this.events[seg] || 0) + 1; this.last[seg] = k; }
      }
      this.idx[seg] = i;
    });
  }
  reading(framesTotal) {
    const n = Math.max(1, framesTotal);
    const density = Math.min(1, this.ativos.size / n);
    return { ok: true, density: r3(density), activeSec: r3(this.ativos.size / this.fps),
             events: Object.values(this.events).reduce((a, b) => a + b, 0), presenca: band(density), parcial: true };
  }
}

// Leitura parcial dos três fundamentos do sorteio durante a captura.
// data = LiveEngine.partial() (mesmo formato de finalize(), relatório leve).
export function readLiveSelection(data, sel, roll) {
  if (!data || !sel) return null;
  const framesTotal = data.meta?.framesUsed || 0;
  const report = data.global.fundamentalsReport;
  const aug = { ...report, drawReadings: { roll: roll ? roll.reading(framesTotal) : undefined } };
  const res = detectDrawFundamentals({ ...data, global: { ...data.global, fundamentalsReport: aug } },
                                     { ids: [sel.p, sel.s, sel.e].filter(Boolean) });
  return res.ok ? { res, sel: readDrawSelection(res, sel) } : null;
}
