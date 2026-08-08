// ============================================================================
// overlapBands.js — FONTE-DE-VERDADE ÚNICA DAS FAIXAS DE SOBREPOSIÇÃO
// ============================================================================
// Módulo NEUTRO e SEM EFEITOS COLATERAIS: não toca DOM, não importa nada.
// Consumido por explosionCalculator.js (corte de construção), explosionChart.js
// (filtro de exibição do tooltip) e effortFeedback.js (bandas de narração).
//
// Por que um módulo próprio, e não `export` a partir de effortFeedback.js:
// aquele arquivo executa `attachFeedbackModeSwitch()` no topo (efeito colateral
// de DOM). Importá-lo a partir do gráfico registraria um listener global em
// páginas que só desenham gráficos, além de inverter a direção da dependência
// (camada de gráfico ← painel de feedback) e abrir risco de ciclo.
// ============================================================================

// Piso de relevância. Abaixo dele o par não é considerado convergência:
//   - calculator: não entra em overlapSemantic
//   - chart:      não entra no tooltip
//   - feedback:   não entra na narração
export const OVERLAP_FLOOR = 0.001;

export const OVERLAP_BANDS = Object.freeze({
  piso: OVERLAP_FLOOR,
  faixas: Object.freeze([
    Object.freeze({ id: 'forte',    min: 0.50, rotulo: 'forte',    leigo: 'andam quase sempre juntas' }),
    Object.freeze({ id: 'moderada', min: 0.25, rotulo: 'moderada', leigo: 'se cruzam com frequência' }),
    Object.freeze({ id: 'leve',     min: 0.00, rotulo: 'leve',     leigo: 'se tocam de vez em quando' })
  ])
});

// true se o valor está acima do piso de relevância. Usado nos três consumidores
// no lugar de qualquer comparação literal.
export function isRelevantOverlap(v) {
  const n = Number(v);
  return isFinite(n) && n >= OVERLAP_BANDS.piso;
}

export function classifyOverlapBand(v) {
  if (!isRelevantOverlap(v)) return null;
  const n = Number(v);
  return OVERLAP_BANDS.faixas.find(f => n >= f.min)
      ?? OVERLAP_BANDS.faixas[OVERLAP_BANDS.faixas.length - 1];
}