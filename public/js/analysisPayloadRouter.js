// analysisPayloadRouter.js
// ============================================================================
// UDX — ROTEAMENTO DE PAYLOADS ANALÍTICOS
// Uma execução do calculator -> dois destinos independentes.
// Não recalcula métricas e não altera o objeto bruto.
// ============================================================================

const pick = (obj, keys) => {
  const out = {};
  for (const key of keys) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, key)) out[key] = obj[key];
  }
  return out;
};

// Qualidade recebe TODO o bloco global produzido pelo calculator.
// Isto preserva tooltips/subtipos presentes e futuros sem reintroduzir
// `segments`. O desacoplamento é por domínio: global != segmentar.

const EXPLOSION_GLOBAL_KEYS = Object.freeze([
  'density',
  'level',
  'fps',
  'frameDuration',
  'range',
  'analysisRange',
  'analysisOffsetTime',
  'duration'
]);

export function buildQualityPayload(analysis) {
  if (!analysis || typeof analysis !== 'object') return null;
  return {
    // Preserva todas as métricas globais usadas por doughnut/feedback/tooltips.
    // `segments` permanece completamente fora deste payload.
    global: { ...(analysis.global ?? {}) },
    __udxPayload: Object.freeze({
      scope: 'quality',
      source: 'calculateExplosionPicos',
      hasSegments: false,
      preservesGlobalMetrics: true
    })
  };
}

export function buildExplosionPayload(analysis) {
  if (!analysis || typeof analysis !== 'object') return null;
  return {
    segments: analysis.segments,
    global: pick(analysis.global, EXPLOSION_GLOBAL_KEYS),
    __udxPayload: Object.freeze({
      scope: 'explosion',
      source: 'calculateExplosionPicos',
      hasQualityGlobal: false
    })
  };
}

export function routeAnalysisPayloads(analysis) {
  return Object.freeze({
    raw: analysis,
    quality: buildQualityPayload(analysis),
    explosion: buildExplosionPayload(analysis)
  });
}

export function assertPayloadIsolation(payloads) {
  const errors = [];
  if (!payloads?.quality?.global) errors.push('quality.global ausente');
  if (payloads?.quality?.segments) errors.push('quality não deve conter segments');
  if (!payloads?.explosion?.segments) errors.push('explosion.segments ausente');
  if (payloads?.explosion?.global?.effortSummary)
    errors.push('explosion não deve conter global.effortSummary');
  if (payloads?.explosion?.global?.overlapSemantic)
    errors.push('explosion não deve conter global.overlapSemantic');
  return errors;
}
