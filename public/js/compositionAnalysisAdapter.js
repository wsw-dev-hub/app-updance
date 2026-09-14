// compositionAnalysisAdapter.js
// -----------------------------------------------------------------------------
// Projeção SOMENTE para Composição Coreográfica.
// Recebe a remessa bruta de calculateExplosionPicos() e os mesmos processedFrames.
// Não recalcula nem altera os acumuladores do Performer Analyzer.
// -----------------------------------------------------------------------------

const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, Number(v) || 0));
const mean = a => a?.length ? a.reduce((s, v) => s + (Number(v) || 0), 0) / a.length : 0;
const sd = a => {
  if (!a?.length || a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(mean(a.map(v => ((Number(v) || 0) - m) ** 2)));
};
const pct = (n, d) => d > 0 ? n / d * 100 : 0;

function median(a) {
  const v = (a || []).filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!v.length) return 0;
  const i = Math.floor(v.length / 2);
  return v.length % 2 ? v[i] : (v[i - 1] + v[i]) / 2;
}

function visible(p) {
  return !!p && (p.visibility ?? 0) >= 0.42;
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z ?? 0) + (b.z ?? 0)) / 2 };
}

function dist(a, b) {
  if (!a || !b) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
}

function deriveLevels(processedFrames, analysisOffsetTime = 0) {
  const valid = [];
  for (const f of processedFrames || []) {
    const kp = f?.stabilized;
    if (!kp) continue;
    const shL = kp[11], shR = kp[12], hipL = kp[23], hipR = kp[24], ankL = kp[27], ankR = kp[28];
    if (![shL, shR, hipL, hipR, ankL, ankR].every(visible)) continue;
    const shoulder = midpoint(shL, shR);
    const hip = midpoint(hipL, hipR);
    const ankle = midpoint(ankL, ankR);
    const bodyH = Math.max(0.10, dist(shoulder, ankle));
    valid.push({ time: Math.max(0, (Number(f.time) || 0) - analysisOffsetTime), hipY: hip.y, bodyH });
  }

  if (!valid.length) {
    return {
      shares: { baixo: 0, medio: 0, alto: 0 },
      score: 0,
      series: []
    };
  }

  const baseline = median(valid.map(v => v.hipY));
  const series = valid.map(v => {
    const dy = (v.hipY - baseline) / v.bodyH;
    const level = dy > 0.10 ? 0 : dy < -0.075 ? 2 : 1;
    return { time: v.time, level };
  });

  const counts = [0, 0, 0];
  series.forEach(x => counts[x.level]++);
  const used = counts.filter(c => c >= Math.max(2, series.length * 0.04)).length;
  let changes = 0;
  for (let i = 1; i < series.length; i++) if (series[i].level !== series[i - 1].level) changes++;

  return {
    shares: {
      baixo: pct(counts[0], series.length),
      medio: pct(counts[1], series.length),
      alto: pct(counts[2], series.length)
    },
    score: clamp((used / 3) * 68 + clamp(changes / Math.max(1, series.length - 1) * 230) * 0.32),
    series
  };
}

function extractFundamentalRichness(report) {
  if (!report) return 0;

  // O calculator documenta { meta, byFundamental, fundamentals[], presenceBands[] }.
  // Mantemos leitura tolerante a versões sem fixar schema interno.
  let values = [];
  if (report.byFundamental && typeof report.byFundamental === 'object') {
    values = Object.values(report.byFundamental).map(v => {
      if (typeof v === 'number') return v;
      return Number(v?.total ?? v?.count ?? v?.events ?? v?.score ?? 0) || 0;
    });
  }
  if (!values.length && Array.isArray(report.fundamentals)) {
    values = report.fundamentals.map(v =>
      Number(v?.total ?? v?.count ?? v?.events ?? v?.score ?? v?.value ?? 0) || 0
    );
  }

  if (!values.length) return 0;
  const active = values.filter(v => v > 0).length;
  const balance = values.reduce((s, v) => s + Math.sqrt(Math.max(0, v)), 0);
  return clamp((active / values.length) * 70 + clamp(balance / Math.max(1, values.length) * 12) * 0.30);
}

function deriveSpatial(postureAnalysis) {
  const instant = postureAnalysis?.spatialSeriesInstant ?? [];
  const history = postureAnalysis?.spatialHistory ?? [];

  const volumes = instant.map(x => Number(x?.volume)).filter(Number.isFinite);
  const volumeVariation = volumes.length
    ? clamp((sd(volumes) / Math.max(0.05, mean(volumes))) * 70)
    : 0;

  const qualities = new Set(
    history.map(x => x?.spatialQuality).filter(Boolean)
  );
  const qualityVariety = clamp((qualities.size / 4) * 100);

  return clamp(volumeVariation * 0.60 + qualityVariety * 0.40);
}

function deriveShapeDiversity(globalData) {
  const shape = globalData?.motionShapeSummary ?? {};
  const ignored = new Set(['bodyWaveByChain']);
  const vals = Object.entries(shape)
    .filter(([k, v]) => !ignored.has(k) && Number.isFinite(Number(v)))
    .map(([, v]) => Number(v));

  if (!vals.length) return 0;
  const active = vals.filter(v => v > 0).length;
  const dominance = Math.max(...vals, 0) / Math.max(1e-6, vals.reduce((a, b) => a + b, 0));
  return clamp((active / vals.length) * 72 + (1 - dominance) * 28);
}

function derivePhrases(intensitySeries, frameDuration, analysisOffsetTime = 0, analysisRangeEndTime = null) {
  const values = (intensitySeries?.smoothedGlobal?.length
    ? intensitySeries.smoothedGlobal
    : intensitySeries?.global) ?? [];
  const rawTs = intensitySeries?.timestamp ?? values.map((_, i) => i * frameDuration);

  const rangeDuration = Number.isFinite(analysisRangeEndTime)
    ? Math.max(0, analysisRangeEndTime - analysisOffsetTime)
    : null;
  const looksAbsolute = rawTs.length &&
    analysisOffsetTime > 0 &&
    Number(rawTs[0]) >= Math.max(0, analysisOffsetTime - frameDuration * 2);

  const ts = rawTs.map(t => {
    const n = Number(t) || 0;
    const rel = looksAbsolute ? n - analysisOffsetTime : n;
    return rangeDuration === null
      ? Math.max(0, rel)
      : Math.max(0, Math.min(rangeDuration, rel));
  });

  if (values.length < 5) {
    return { score: 0, phrases: [], boundaries: [], timelineDensity: [] };
  }

  const med = median(values);
  const threshold = Math.max(0.0001, med * 0.38);
  const minRun = Math.max(2, Math.round(0.18 / Math.max(frameDuration, 1 / 60)));

  const boundaries = [0];
  let run = null;
  values.forEach((v, i) => {
    if (v < threshold && run === null) run = i;
    if ((v >= threshold || i === values.length - 1) && run !== null) {
      const end = i;
      if (end - run >= minRun) {
        const center = Math.round((run + end) / 2);
        if (center > 1 && center < values.length - 2) boundaries.push(center);
      }
      run = null;
    }
  });
  boundaries.push(values.length - 1);

  // Remove separadores quase coincidentes.
  const dedup = boundaries.filter((v, i, a) => i === 0 || v - a[i - 1] >= Math.max(2, minRun));
  if (dedup.at(-1) !== values.length - 1) dedup.push(values.length - 1);

  const phrases = [];
  for (let i = 0; i < dedup.length - 1; i++) {
    const a = dedup[i], b = dedup[i + 1];
    phrases.push({
      index: i + 1,
      start: Number(ts[a] ?? a * frameDuration),
      end: Number(ts[b] ?? b * frameDuration)
    });
  }

  const contrast = clamp((sd(values) / Math.max(1e-6, mean(values))) * 55);
  const phraseVariety = clamp(Math.min(8, phrases.length) / 8 * 100);
  const score = clamp(phraseVariety * 0.55 + contrast * 0.45);

  // densidade temporal normalizada em 0..100
  const maxV = Math.max(...values, 1e-6);
  const timelineDensity = values.map((v, i) => ({
    time: Number(ts[i] ?? i * frameDuration),
    density: clamp(v / maxV * 100)
  }));

  return { score, phrases, boundaries: dedup, timelineDensity, contrast };
}

function mergeTimeline(levelSeries, densitySeries) {
  if (!densitySeries.length) return levelSeries.map(x => ({ ...x, density: 0 }));
  return densitySeries.map(d => {
    let nearest = null, best = Infinity;
    for (const l of levelSeries) {
      const gap = Math.abs((l.time ?? 0) - d.time);
      if (gap < best) { best = gap; nearest = l; }
    }
    return { time: d.time, density: d.density, level: nearest?.level ?? 1 };
  });
}

// -----------------------------------------------------------------------------
// TIMELINE DO MAPA DE COMPOSIÇÃO
// Calculada exclusivamente na camada de Composição. Não altera o calculator.
// Cada ponto resume uma pequena janela temporal dentro do range selecionado.
// -----------------------------------------------------------------------------
function frameDescriptor(frame, prev, analysisOffsetTime, frameDuration) {
  const kp = frame?.stabilized;
  if (!kp) return null;

  const ids = [0,11,12,13,14,15,16,23,24,25,26,27,28,31,32];
  const visibleIds = ids.filter(i => visible(kp[i]));
  if (visibleIds.length < 6) return null;

  const shL = kp[11], shR = kp[12], hipL = kp[23], hipR = kp[24], ankL = kp[27], ankR = kp[28];
  if (![shL,shR,hipL,hipR,ankL,ankR].every(visible)) return null;

  const shoulder = midpoint(shL, shR);
  const hip = midpoint(hipL, hipR);
  const ankle = midpoint(ankL, ankR);
  const bodyH = Math.max(.10, dist(shoulder, ankle));

  const centroid = {
    x: mean(visibleIds.map(i => kp[i].x)),
    y: mean(visibleIds.map(i => kp[i].y))
  };

  const xs = visibleIds.map(i => kp[i].x);
  const ys = visibleIds.map(i => kp[i].y);
  const spread = ((Math.max(...xs)-Math.min(...xs)) + (Math.max(...ys)-Math.min(...ys))) / (2 * bodyH);

  let motion = 0;
  if (prev?.stabilized) {
    const common = visibleIds.filter(i => visible(prev.stabilized[i]));
    if (common.length) {
      motion = mean(common.map(i => dist(kp[i], prev.stabilized[i]))) /
        (bodyH * Math.max(frameDuration, 1/120));
    }
  }

  const wristSpan = visible(kp[15]) && visible(kp[16]) ? dist(kp[15],kp[16])/bodyH : 0;
  const footSpan = visible(kp[31]) && visible(kp[32]) ? dist(kp[31],kp[32])/bodyH : 0;
  const asym = visible(kp[15]) && visible(kp[16])
    ? Math.abs((kp[15].y-shoulder.y) - (kp[16].y-shoulder.y))/bodyH : 0;

  return {
    time: Math.max(0, (Number(frame.time)||0) - analysisOffsetTime),
    centroidX: centroid.x,
    centroidY: centroid.y,
    hipY: hip.y,
    bodyH,
    spread,
    wristSpan,
    footSpan,
    asym,
    motion
  };
}

function localMapSeries(processedFrames, baseTimeline, analysisOffsetTime, frameDuration) {
  const desc = [];
  let prev = null;
  for (const f of processedFrames || []) {
    const d = frameDescriptor(f, prev, analysisOffsetTime, frameDuration);
    if (d) desc.push(d);
    prev = f;
  }
  if (!desc.length || !baseTimeline.length) return [];

  const hipBaseline = median(desc.map(d => d.hipY));
  const levelOf = d => {
    const dy = (d.hipY - hipBaseline) / d.bodyH;
    return dy > .10 ? 0 : dy < -.075 ? 2 : 1;
  };

  const windowSec = Math.max(.8, Math.min(1.8, frameDuration * 45));
  const maxPoints = 220;
  const step = Math.max(1, Math.ceil(baseTimeline.length / maxPoints));
  const output = [];

  let left = 0, right = 0;
  for (let bi = 0; bi < baseTimeline.length; bi += step) {
    const t = Number(baseTimeline[bi].time) || 0;
    const a = t - windowSec/2;
    const b = t + windowSec/2;

    while (left < desc.length && desc[left].time < a) left++;
    if (right < left) right = left;
    while (right < desc.length && desc[right].time <= b) right++;

    const w = desc.slice(left, right);
    if (w.length < 3) continue;

    const motions = w.map(x=>x.motion);
    const spreads = w.map(x=>x.spread);
    const wrist = w.map(x=>x.wristSpan);
    const foot = w.map(x=>x.footSpan);
    const asym = w.map(x=>x.asym);
    const cx = w.map(x=>x.centroidX);
    const cy = w.map(x=>x.centroidY);
    const lvls = w.map(levelOf);

    // Diversidade = mudança de assinatura corporal na janela.
    const diversity = clamp(
      sd(spreads)*95 +
      sd(wrist)*55 +
      sd(foot)*45 +
      sd(asym)*70 +
      (sd(motions)/Math.max(.05,mean(motions)))*22
    );

    // Níveis = quantidade de níveis presentes + alternâncias.
    const used = new Set(lvls).size;
    let levelChanges = 0;
    for (let i=1;i<lvls.length;i++) if (lvls[i] !== lvls[i-1]) levelChanges++;
    const levelsScore = clamp(
      (used/3)*68 +
      clamp(levelChanges/Math.max(1,lvls.length-1)*240)*.32
    );

    // Espaço = deslocamento do centro + variação de expansão corporal.
    const spatial = clamp(
      (Math.max(...cx)-Math.min(...cx))*150 +
      (Math.max(...cy)-Math.min(...cy))*120 +
      sd(spreads)*85
    );

    const localDensity = Number(baseTimeline[bi].density) || 0;

    // Contraste = alternância de atividade e amplitude dentro da janela.
    const contrast = clamp(
      (sd(motions)/Math.max(.04,mean(motions)))*42 +
      (sd(spreads)/Math.max(.05,mean(spreads)))*34
    );

    // Fraseado local = presença de mudança entre ação/baixa atividade +
    // mudança de assinatura. É um proxy temporal de articulação, não um novo detector.
    const medM = median(motions);
    const pauseTh = Math.max(.04, medM*.42);
    const active = motions.map(v => v > pauseTh ? 1 : 0);
    let stateChanges = 0;
    for (let i=1;i<active.length;i++) if (active[i] !== active[i-1]) stateChanges++;
    const phrase = clamp(
      clamp(stateChanges/Math.max(1,active.length-1)*260)*.55 +
      contrast*.25 +
      diversity*.20
    );

    output.push(Object.freeze({
      time: t,
      level: Number(baseTimeline[bi].level ?? 1),
      diversidade: diversity,
      niveis: levelsScore,
      espaco: spatial,
      frases: phrase,
      densidade: localDensity,
      contraste: contrast
    }));
  }

  return output;
}

function scoreBand(score) {
  const s = clamp(score);
  if (s >= 85) return { id:'ampla', rotulo:'Exploração ampla', resumo:'O trecho combina vários recursos compositivos com forte variação.' };
  if (s >= 70) return { id:'consistente', rotulo:'Exploração consistente', resumo:'Há boa presença e articulação de recursos, com espaço para refinamento.' };
  if (s >= 55) return { id:'moderada', rotulo:'Exploração moderada', resumo:'O trecho já apresenta variedade, mas alguns recursos ainda aparecem de forma seletiva.' };
  if (s >= 40) return { id:'seletiva', rotulo:'Exploração seletiva', resumo:'A composição concentra suas escolhas em alguns recursos específicos.' };
  return { id:'concentrada', rotulo:'Exploração concentrada', resumo:'O trecho trabalha poucos recursos de forma predominante; isso pode ser intencional e estilisticamente válido.' };
}


function classifyComposition(metrics, topics) {
  const ranked = Object.entries({
    diversidade: metrics.diversidade, niveis: metrics.niveis, espaco: metrics.espaco,
    frases: metrics.frases, densidade: metrics.densidade, contraste: metrics.contraste
  }).sort((a,b)=>(Number(b[1])||0)-(Number(a[1])||0));

  const [first, second] = ranked;
  const k1 = first?.[0], v1 = Number(first?.[1]) || 0;
  const k2 = second?.[0], v2 = Number(second?.[1]) || 0;

  const titles = {
    diversidade:['Composição de Vocabulário Amplo','O trecho se destaca pela variedade de soluções corporais e pela mudança de vocabulário ao longo da sequência.'],
    niveis:['Composição Multinível','A construção explora mudanças de altura corporal como recurso importante de organização e impacto visual.'],
    espaco:['Composição de Expansão Espacial','O trecho usa deslocamento, ocupação de espaço e mudança de amplitude como parte central da construção.'],
    frases:['Composição Fraseada','A leitura mostra blocos e transições relativamente claros, com sensação de organização entre partes da sequência.'],
    densidade:['Composição de Alta Atividade','O trecho concentra bastante informação corporal no tempo, criando sensação de fluxo contínuo ou alta atividade.'],
    contraste:['Composição Contrastante','A construção cria oposição perceptível entre momentos por dinâmica, tamanho, nível ou quantidade de ação.']
  };

  if (metrics.complexidade < 40) {
    return Object.freeze({
      titulo:'Composição Essencial',
      subtitulo:'Foco seletivo de recursos',
      descricao:'O trecho concentra sua identidade em poucos recursos compositivos. Isso pode favorecer clareza, groove, repetição intencional e assinatura estilística.',
      dominante:k1, secundario:k2
    });
  }

  if (v1 >= 55 && v2 >= 55 && Math.abs(v1-v2) <= 8) {
    return Object.freeze({
      titulo:`Composição ${topics?.[k1]?.nome ?? k1} + ${topics?.[k2]?.nome ?? k2}`,
      subtitulo:'Perfil híbrido',
      descricao:`O trecho combina com força ${String(topics?.[k1]?.nome ?? k1).toLowerCase()} e ${String(topics?.[k2]?.nome ?? k2).toLowerCase()}, criando uma assinatura menos dependente de um único recurso.`,
      dominante:k1, secundario:k2
    });
  }

  const [titulo, descricao] = titles[k1] ?? ['Composição Equilibrada','O trecho apresenta distribuição relativamente equilibrada entre os principais recursos compositivos.'];
  return Object.freeze({
    titulo, subtitulo:`Ênfase em ${topics?.[k1]?.nome ?? k1}`, descricao,
    dominante:k1, secundario:k2
  });
}

function buildStrengths(metrics, topics) {
  const ranked = Object.entries({
    diversidade: metrics.diversidade, niveis: metrics.niveis, espaco: metrics.espaco,
    frases: metrics.frases, densidade: metrics.densidade, contraste: metrics.contraste
  }).sort((a,b)=>(Number(b[1])||0)-(Number(a[1])||0));

  const copy = {
    diversidade:'Há variedade de soluções corporais suficiente para gerar interesse e ampliar a sensação de repertório.',
    niveis:'As mudanças de altura dão profundidade visual e ajudam a diferenciar momentos da coreografia.',
    espaco:'A ocupação espacial contribui para trajetórias, amplitude e presença cênica.',
    frases:'A organização em blocos facilita leitura musical, memorização e percepção de começo, desenvolvimento e fechamento.',
    densidade:'A quantidade de ação mantém o trecho ativo e pode reforçar energia, musicalidade e presença.',
    contraste:'As diferenças entre momentos ajudam a criar surpresa, leitura e memória visual.'
  };

  return Object.freeze(ranked.slice(0,3).map(([key,score],i)=>Object.freeze({
    key,
    nome:topics?.[key]?.nome ?? key,
    score:Number(score)||0,
    destaque:i===0?'Ponto forte principal':i===1?'Ponto forte complementar':'Recurso de apoio',
    descricao:copy[key] ?? 'Este recurso aparece com presença relevante no trecho.',
    preservar:topics?.[key]?.treino
      ? `Ao modificar a coreografia, preserve este recurso e use como referência: ${topics[key].treino}`
      : 'Ao modificar o trecho, observe se este recurso continua presente.'
  })));
}

function buildEvaluation(metrics, topics) {
  const weights = Object.freeze({
    diversidade: 24,
    niveis: 16,
    espaco: 16,
    frases: 18,
    densidade: 14,
    contraste: 12
  });

  const criteria = Object.entries(weights).map(([key, weight]) => {
    const score = clamp(metrics[key]);
    const band = scoreBand(score);
    return Object.freeze({
      key,
      nome: topics?.[key]?.nome ?? key,
      peso: weight,
      score,
      contribuicao: score * weight / 100,
      faixa: band.rotulo,
      resumo: band.resumo
    });
  });

  const total = clamp(criteria.reduce((s,c)=>s+c.contribuicao,0));
  const band = scoreBand(total);

  const classificacao = classifyComposition(metrics, topics);
  const pontosFortes = buildStrengths(metrics, topics);

  return Object.freeze({
    score: total,
    faixa: band.rotulo,
    faixaId: band.id,
    resumo: band.resumo,
    classificacao,
    pontosFortes,
    escala: Object.freeze([
      Object.freeze({ min:85, max:100, rotulo:'Exploração ampla' }),
      Object.freeze({ min:70, max:84.9, rotulo:'Exploração consistente' }),
      Object.freeze({ min:55, max:69.9, rotulo:'Exploração moderada' }),
      Object.freeze({ min:40, max:54.9, rotulo:'Exploração seletiva' }),
      Object.freeze({ min:0, max:39.9, rotulo:'Exploração concentrada' })
    ]),
    criteria: Object.freeze(criteria)
  });
}

export function buildCompositionPayload(rawAnalysis, processedFrames, {
  fps = 30,
  frameDuration = 1 / 30,
  analysisOffsetTime = 0,
  analysisRangeEndTime = null
} = {}) {
  if (!rawAnalysis?.global) return null;

  const global = rawAnalysis.global;
  const posture = rawAnalysis.postureAnalysis ?? {};
  const levels = deriveLevels(processedFrames, analysisOffsetTime);
  const spatial = deriveSpatial(posture);
  const fundamentals = extractFundamentalRichness(global.fundamentalsReport);
  const shapes = deriveShapeDiversity(global);
  const phraseData = derivePhrases(rawAnalysis.intensitySeries, frameDuration, analysisOffsetTime, analysisRangeEndTime);

  const diversity = clamp(fundamentals * 0.48 + shapes * 0.52);
  const densityRaw = Number(global.density) || 0;
  // O calculator define density = totalPeaks / processedFrames.length.
  // 0.05 já corresponde ao limiar de nível "Alta"; 0.08 satura o indicador visual.
  const density = clamp(densityRaw / 0.08 * 100);
  const contrast = clamp(
    (phraseData.contrast ?? 0) * 0.72 +
    clamp(sd((rawAnalysis.intensitySeries?.global ?? [])) * 120) * 0.28
  );
  const articulation = phraseData.score;
  const levelVariation = levels.score;
  const spatialVariation = spatial;

  const complexity = clamp(
    diversity * 0.24 +
    levelVariation * 0.16 +
    spatialVariation * 0.16 +
    articulation * 0.18 +
    density * 0.14 +
    contrast * 0.12
  );

  const metrics = Object.freeze({
    diversidade: diversity,
    niveis: levelVariation,
    espaco: spatialVariation,
    frases: articulation,
    densidade: density,
    contraste: contrast,
    complexidade: complexity
  });

  const timeline = mergeTimeline(levels.series, phraseData.timelineDensity);

  const range = Object.freeze({
    start: analysisOffsetTime,
    end: Number.isFinite(analysisRangeEndTime)
      ? analysisRangeEndTime
      : analysisOffsetTime + Math.max(0, ...timeline.map(x => Number(x.time) || 0)),
    duration: Number.isFinite(analysisRangeEndTime)
      ? Math.max(0, analysisRangeEndTime - analysisOffsetTime)
      : Math.max(0, ...timeline.map(x => Number(x.time) || 0))
  });

  const topics = Object.freeze({
    diversidade: Object.freeze({
      nome: 'Diversidade de movimentos',
      significado: 'Mostra o quanto o trecho varia o vocabulário corporal em vez de repetir sempre a mesma solução.',
      treino: 'Crie 3 versões da mesma frase mudando direção, amplitude ou família de movimento.'
    }),
    niveis: Object.freeze({
      nome: 'Variação de níveis',
      significado: 'Mostra como o corpo alterna entre alturas baixa, média e alta.',
      treino: 'Refaça uma frase no nível baixo, médio e alto; depois combine pelo menos duas alturas.'
    }),
    espaco: Object.freeze({
      nome: 'Variação espacial',
      significado: 'Indica quanto o trecho ocupa regiões diferentes do espaço e muda sua expansão corporal.',
      treino: 'Execute a mesma frase em trajetórias frontal, diagonal e lateral.'
    }),
    frases: Object.freeze({
      nome: 'Articulação de frases',
      significado: 'Mostra se existem blocos claros de movimento e transições perceptíveis entre eles.',
      treino: 'Organize duas frases com começo, desenvolvimento e fechamento; teste uma transição fluida e outra seca.'
    }),
    densidade: Object.freeze({
      nome: 'Densidade coreográfica',
      significado: 'Representa quanto movimento acontece no tempo: mais ação contínua ou mais espaço para respiro.',
      treino: 'Monte 8 tempos muito ativos e depois 8 tempos com pausas, sustain e menos ações; compare a sensação.'
    }),
    contraste: Object.freeze({
      nome: 'Contraste',
      significado: 'Aponta oposição entre momentos por ritmo, tamanho, nível ou intensidade.',
      treino: 'Crie dois blocos opostos: rápido × sustentado, grande × pequeno, pesado × leve ou cheio × vazio.'
    })
  });

  const timelineMap = Object.freeze(
    localMapSeries(processedFrames, timeline, analysisOffsetTime, frameDuration)
      .map(x => Object.freeze({ ...x }))
  );
  const evaluation = buildEvaluation(metrics, topics);

  return Object.freeze({
    metrics,
    range,
    topics,
    evaluation,
    timelineMap,
    levels: Object.freeze({ ...levels.shares }),
    phrases: Object.freeze(phraseData.phrases.map(p => Object.freeze({
      ...p,
      duration: Math.max(0, p.end - p.start)
    }))),
    timeline: Object.freeze(timeline.map(x => Object.freeze({ ...x }))),
    evidence: Object.freeze({
      densityRaw,
      fundamentalsReport: global.fundamentalsReport ?? null,
      motionShapeSummary: global.motionShapeSummary ?? null,
      spatialProxy: global.spatialProxy ?? null,
      postureTimeDistribution: posture.timeDistribution ?? null,
      sampleCount: processedFrames?.length ?? 0,
      fps,
      frameDuration,
      analysisOffsetTime,
      analysisRangeEndTime
    }),
    __udxPayload: Object.freeze({
      scope: 'composition',
      source: 'calculateExplosionPicos',
      mutatesRawAnalysis: false,
      usesPerformerChartsSemantics: false
    })
  });
}

export function assertCompositionIsolation(payload) {
  const errors = [];
  if (!payload?.metrics) errors.push('metrics ausente');
  if (!payload?.timeline) errors.push('timeline ausente');
  if (!payload?.timelineMap) errors.push('timelineMap ausente');
  if (!payload?.evaluation) errors.push('evaluation ausente');
  if (payload?.segments) errors.push('payload de composição não deve expor segments');
  if (payload?.global) errors.push('payload de composição não deve expor global bruto');
  return errors;
}
