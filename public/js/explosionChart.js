// explosionChart.js
// ============================================================================
// 🎨 PALETA OFICIAL — Up Dance Experience
// Tokens centralizados, espelhando blog.css / mediaQuery.css.
// Toda cor usada nos gráficos abaixo referencia este objeto.
// ============================================================================
import { isRelevantOverlap } from './overlapBands.js';
//import { } from '.fundamentalsDetector.js';

export const UDX_PALETTE = {
  // Núcleo da identidade
  bg:           '#02021a',  // azul profundo  — fundo base
  bgMid:        '#110273',  // azul marinho
  primary:      '#BF0449',  // rosa/opaco     — CTA / destaque principal
  primaryHot:   '#FA33A1',  // rosa/choque    — hover / picos
  bloodRed:     '#d60126',  // vermelho       — alto impacto
  red:          '#F20505',  // vermelho puro
  accent:       '#5708A6',  // roxo/médio     — esforço pesado
  accentDeep:   '#8C0783',  // roxo           — densidade
  accentBlue:   '#430ABF',  // azul/médio     — fluxo
  sparkBlue:    '#6f42c1',  // roxo/stars
  orange:       '#F27405',  // laranja        — energia rápida
  orangeLight:  '#FF8442',  // laranja claro
  cyan:         '#66FFFF',  // azul/ciano     — leveza / ar
  text:         '#DFE0F2',  // azul/gelo      — texto principal
  textMuted:    '#b0b3cc',
  gridLine:     'rgba(223, 224, 242, 0.10)',
  gridLineMid:  'rgba(223, 224, 242, 0.18)',

  // Tooltip padrão (todos os charts)
  tooltipBg:     '#02021a',
  tooltipBorder: '#FA33A1',
  tooltipTitle:  '#ffffff',
  tooltipBody:   '#DFE0F2'
};

// Helper: aplica opacidade hex (#RRGGBB + AA) a uma cor da paleta
const _alpha = (hex, aa) => hex + aa;

// ============================================================================
// ✨ ATUALIZAÇÃO VISUAL — PARIDADE ENTRE GRÁFICOS
// O mesmo princípio de feedback do explosionChart foi propagado para:
//   • effortDoughnut: repouso translúcido + cor plena/realce no hover;
//   • fundamentalsChart: preenchimento translúcido + borda tracejada +
//     realce branco/cromático no hover + hit-test individual.
//   • effortDoughnut: bordas corrigidas para usar a cor específica de cada
//     qualidade, evitando o contorno branco uniforme entre as fatias.
// Nenhuma fonte de dados, cálculo ou contrato de evento foi alterado.
// ============================================================================

// ============================================================================
// 📐 RESPONSIVIDADE — espelha os breakpoints de mediaQuery.css
// ============================================================================
// Tiers oficiais do projeto:
//   ≤360  Mobile Pequeno   · ≤480  Mobile          · 481-575 Phablet
//   ≥576  sm (Small)       · ≥768 Tablet Portrait  · ≥842 Tablet Landscape
//   ≥992  Desktop Pequeno  · ≥1024 Desktop         · ≥1200 Wide · ≥1440 XXL
//
// Cada helper devolve um objeto pequeno e composável que é mesclado nas
// options dos charts (font sizes, legenda, padding, ticks, raio dos pontos).
// Todos os render*() chamam estes helpers, portanto basta re-renderizar
// o chart (ou chamar applyResponsiveTo*) após resize para reagir ao viewport.
// ============================================================================
export function getUdxViewport() {
  const w = (typeof window !== 'undefined') ? window.innerWidth : 1280;
  return {
    width:       w,
    isMobileXS:  w <= 360,
    isMobile:    w <= 480,
    isPhablet:   w >= 481  && w <= 575,
    isSm:        w >= 576  && w <= 767,
    isMd:        w >= 768  && w <= 841,
    isTabletL:   w >= 842  && w <= 991,
    isLg:        w >= 992  && w <= 1023,
    isDesktop:   w >= 1024 && w <= 1199,
    isXl:        w >= 1200 && w <= 1439,
    isXxl:       w >= 1440,
    isUntilSm:   w <  576,    // mobile + phablet
    isUntilMd:   w <  768,
    isUntilLg:   w <  992,
    isFromLg:    w >= 992
  };
}

// Tabela de fontes (px) por tier — todas em Poppins (padrão do projeto)
export function getChartFonts() {
  const vp = getUdxViewport();
  if (vp.isMobileXS) return { title: 11, legend:  9, body:  9, tick:  8, axis:  9 };
  if (vp.isMobile)   return { title: 12, legend: 10, body: 10, tick:  9, axis: 10 };
  if (vp.isPhablet)  return { title: 13, legend: 11, body: 11, tick: 10, axis: 10 };
  if (vp.isSm)       return { title: 14, legend: 12, body: 11, tick: 10, axis: 11 };
  if (vp.isMd)       return { title: 15, legend: 12, body: 12, tick: 11, axis: 11 };
  if (vp.isTabletL)  return { title: 15, legend: 13, body: 12, tick: 11, axis: 12 };
  if (vp.isLg)       return { title: 15, legend: 13, body: 12, tick: 11, axis: 12 };
  if (vp.isDesktop)  return { title: 16, legend: 13, body: 12, tick: 12, axis: 12 };
  if (vp.isXl)       return { title: 16, legend: 13, body: 12, tick: 12, axis: 12 };
  /* xxl */          return { title: 18, legend: 14, body: 13, tick: 13, axis: 13 };
}

// Legenda: posição muda para 'bottom' até sm para liberar espaço horizontal,
// e o padding interno encolhe nos tiers menores.
export function getLegendCfg(defaultPosition = 'top') {
  const vp = getUdxViewport();
  const f  = getChartFonts();
  return {
    position: vp.isUntilSm ? 'bottom' : defaultPosition,
    padding:  vp.isMobileXS ? 6 : vp.isMobile ? 8 : vp.isUntilMd ? 12 : vp.isUntilLg ? 16 : 20,
    boxWidth: vp.isUntilSm ? 10 : vp.isUntilLg ? 12 : 14,
    fontSize: f.legend
  };
}

// Padding do título — encolhe abaixo no mobile pra não comprimir o canvas
export function getTitlePadding() {
  const vp = getUdxViewport();
  if (vp.isMobile)  return { top: 4,  bottom: 6  };
  if (vp.isPhablet) return { top: 6,  bottom: 8  };
  if (vp.isUntilLg) return { top: 8,  bottom: 10 };
  return                   { top: 10, bottom: 14 };
}

// Raio dos pontos do radar/oscillation
export function getPointSize() {
  const vp = getUdxViewport();
  if (vp.isMobile)  return { radius: 3, hover: 5 };
  if (vp.isUntilMd) return { radius: 4, hover: 6 };
  if (vp.isUntilLg) return { radius: 4, hover: 7 };
  return                   { radius: 5, hover: 8 };
}

// Limite de ticks no eixo X (line/time scale)
export function getMaxTicks() {
  const vp = getUdxViewport();
  if (vp.isMobileXS) return 5;
  if (vp.isMobile)   return 6;
  if (vp.isPhablet)  return 7;
  if (vp.isUntilMd)  return 8;
  if (vp.isUntilLg)  return 10;
  return 12;
}

// ============================================================================
// 🖱️ INTERAÇÃO — hover / click
// ============================================================================
// Resolução: o Chart.js usa `devicePixelRatio` para sincronizar o buffer
// interno do canvas (canvas.width/height em pixels reais) com o tamanho
// de exibição (style.width/height em CSS px). Forçamos o valor para
// garantir nitidez em telas Retina sem perder precisão de hit-detection.
export function getDpr() {
  return (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
}

// Eventos cobrindo desktop + touch. Sem 'touchstart', o tap em mobile
// não dispara o tooltip nem o onClick.
export const UDX_EVENTS = ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove', 'touchend'];

// Aplica cursor: pointer quando o mouse está sobre um elemento interativo.
// Funciona em qualquer tipo de chart (bar/doughnut/radar/line).
export function udxOnHover(evt, elements, chart) {
  if (!evt?.native?.target) return;
  const tgt = evt.native.target;
  if (elements && elements.length > 0) tgt.classList.add('is-hoverable');
  else                                  tgt.classList.remove('is-hoverable');
}

// Configurações de interação por tipo de chart.
// Cada uma é o resultado de testar o que faz hover/click responderem
// no ponto correto sem "saltos" ou áreas mortas.
export const UDX_INTERACTION = {
  // Doughnut: cada fatia precisa ser identificada individualmente.
  // 'nearest' + intersect:true = só dispara quando o ponteiro está
  // sobre a fatia; evita o "tooltip pulando" entre fatias adjacentes.
  doughnut: { mode: 'nearest', intersect: true },

  // Bar vertical empilhado (explosionChart): hit-test varre o eixo X
  // (categorias dispostas horizontalmente, segmentos empilhados em Y).
  // mode:'index' mostra TODAS as camadas da pilha no mesmo segmento —
  // essencial pra ler densidade por nível de velocidade.
  barVertical: { mode: 'index', intersect: false, axis: 'x' },

  // Bar vertical empilhado — MODO INDIVIDUAL (explosionChart overlap-only):
  // 'nearest' + intersect:true cravam UMA única camada da pilha (a qualidade
  // sob o cursor/toque), em vez de listar todas as camadas do segmento.
  barVerticalSingle: { mode: 'nearest', intersect: true },

  // Bar horizontal (overlapChart com indexAxis:'y'): hit-test deve
  // varrer o eixo Y (categorias empilhadas verticalmente).
  barHorizontal: { mode: 'nearest', intersect: true, axis: 'y' },

  // Line/time (oscillationChart): índice por X — mostra todos os
  // datasets no mesmo timestamp. intersect:false faz o tooltip
  // aparecer mesmo entre pontos da série.
  lineTime: { mode: 'index', intersect: false, axis: 'x' }
};

// ============================================================================
// 🪟 TOOLTIP EXTERNO (HTML overlay)
// ============================================================================
// O tooltip nativo do Chart.js é renderizado DENTRO do canvas, então
// conteúdo longo (subtipos/pares no effortDoughnut, 7 níveis empilhados
// no explosionChart, datasets do oscillation) acaba cortado pela borda.
//
// Aqui criamos um único <div> compartilhado, em position:fixed, ancorado
// ao caret do tooltip via coordenadas. Vantagens:
//   • Pode extrapolar as bordas do canvas sem ser clipped.
//   • Aceita scroll interno (max-height + overflow:auto) pra listas grandes.
//   • Clamp ao viewport: nunca sai da tela em nenhum tier responsivo.
//   • O modelo de tooltip do Chart.js (tooltip.title/body/labelColors)
//     continua sendo computado normalmente — só o desenho no canvas
//     é desligado (enabled:false). Plugins que leem chart.tooltip
//     (ex: centerTextPlugin do effortDoughnut) seguem funcionando.
// ============================================================================
function _getOrCreateUdxTooltipEl() {
  let el = document.getElementById('udx-chart-tooltip');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'udx-chart-tooltip';
  el.className = 'udx-chart-tooltip';
  el.setAttribute('role', 'tooltip');
  document.body.appendChild(el);
  return el;
}

// Escape mínimo p/ evitar HTML inadvertido vindo dos labels
function _esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// Handler externo do tooltip — passado em tooltip.external
export function udxExternalTooltip(context) {
  const { chart, tooltip } = context;
  const el = _getOrCreateUdxTooltipEl();

  // Sumiu: esconde com transição suave
  if (!tooltip || tooltip.opacity === 0) {
    el.classList.remove('is-visible');
    return;
  }
  
  // ── Monta o conteúdo a partir do MODELO do tooltip ────────────────
  // tooltip.title  → array de linhas do título
  // tooltip.body   → array de { before, lines, after }
  // tooltip.labelColors[i] → { backgroundColor, borderColor }
  if (tooltip.body) {
    const titleLines = tooltip.title || [];
    const bodyItems  = tooltip.body  || [];

    let html = '';
    if (titleLines.length) {
      html += '<div class="udx-tt-header">';
      titleLines.forEach(t => html += `<div class="udx-tt-title">${_esc(t)}</div>`);
      html += '</div>';
    }

    if (bodyItems.length) {
      html += '<div class="udx-tt-body">';

      // ── beforeBody (top-level): linhas globais renderizadas ANTES dos itens.
      // Chart.js armazena o retorno da callback tooltip.callbacks.beforeBody
      // aqui, não em body[i].before. Sem swatch (não pertence a nenhum item).
      const beforeBodyLines = tooltip.beforeBody || [];
      beforeBodyLines.forEach(line => {
        html += `<div class="udx-tt-row"><span class="udx-tt-swatch udx-tt-swatch--ghost"></span><span class="udx-tt-text">${_esc(line)}</span></div>`;
      });

      bodyItems.forEach((body, i) => {
        const c   = tooltip.labelColors?.[i] || {};
        const bg  = c.backgroundColor || 'transparent';
        const bc  = c.borderColor     || 'transparent';
        const swatch = `<span class="udx-tt-swatch" style="background:${bg};border-color:${bc}"></span>`;

        const before = body.before || [];
        const lines  = body.lines  || [];
        const after  = body.after  || [];

        [...before, ...lines, ...after].forEach((line, idx) => {
          // swatch só na primeira linha do item (consistente com Chart.js nativo)
          const sw = idx === 0 ? swatch : '<span class="udx-tt-swatch udx-tt-swatch--ghost"></span>';
          html += `<div class="udx-tt-row">${sw}<span class="udx-tt-text">${_esc(line)}</span></div>`;
        });
      });

      // ── afterBody (top-level): linhas globais renderizadas APÓS os itens.
      // Consome o retorno de tooltip.callbacks.afterBody — que em
      // renderFundamentalsChart carrega Densidade / Tempo ativo / Eventos +
      // breakdown "— Influência por subtipo —" (ou "por segmento"). Sem essa
      // leitura, todo o detalhamento fino era descartado pelo renderer.
      const afterBodyLines = tooltip.afterBody || [];
      afterBodyLines.forEach(line => {
        html += `<div class="udx-tt-row"><span class="udx-tt-swatch udx-tt-swatch--ghost"></span><span class="udx-tt-text">${_esc(line)}</span></div>`;
      });

      html += '</div>';
    }

    // Rodapé opcional (tooltip.footer)
    const footerLines = tooltip.footer || [];
    if (footerLines.length) {
      html += '<div class="udx-tt-footer">';
      footerLines.forEach(f => html += `<div>${_esc(f)}</div>`);
      html += '</div>';
    }

    el.innerHTML = html;
  }

  // ── Posicionamento ─────────────────────────────────────────────────
  // Coordenadas absolutas (viewport) do caret + clamp dentro da tela.
  const rect    = chart.canvas.getBoundingClientRect();
  const caretX  = rect.left + tooltip.caretX;
  const caretY  = rect.top  + tooltip.caretY;

  // Torna visível pra poder medir
  el.classList.add('is-visible');
  el.style.left = '0px';
  el.style.top  = '0px';
  el.style.transform = 'translate(-9999px, -9999px)';   // off-screen pra medir

  // Mede dimensão do tooltip pra decidir lado de abertura
  const tw = el.offsetWidth;
  const th = el.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const GAP = 12;

  // Tentativa default: acima e centralizado no caret
  let x = caretX - tw / 2;
  let y = caretY - th - GAP;

  // Se não couber em cima → vai pra baixo
  if (y < 8) y = caretY + GAP;
  // Se transbordar à direita → encosta na borda direita
  if (x + tw > vw - 8) x = vw - tw - 8;
  // Se transbordar à esquerda → encosta na borda esquerda
  if (x < 8) x = 8;
  // Último recurso vertical: se ainda transbordar embaixo, encosta no rodapé
  if (y + th > vh - 8) y = Math.max(8, vh - th - 8);

  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

// Bloco padrão que substitui a configuração do tooltip nativo em cada chart.
// Mantemos `enabled: false` (canvas) + `external` + as callbacks existentes
// continuam válidas — o modelo é construído normalmente.
export const UDX_TOOLTIP_EXTERNAL = {
  enabled: false,         // desliga o desenho no canvas
  external: udxExternalTooltip
};

// ============================================================================
// 🫥 ESCONDE O TOOLTIP (mouse fora do chart / scroll / resize)
// ============================================================================
// Limpa duas camadas:
//   1) Overlay HTML (#udx-chart-tooltip) → remove .is-visible
//   2) Estado interno do Chart.js → setActiveElements([]) em cada instância,
//      para que o próximo redraw NÃO repinte um tooltip "fantasma" (ex:
//      depois de um update() vindo do resize ou do tema, o Chart.js às
//      vezes restaura o último estado de hover; zerar evita isso).
// ============================================================================
export function hideUdxTooltip() {
  const el = document.getElementById('udx-chart-tooltip');
  if (el) el.classList.remove('is-visible');

  for (const chart of _UDX_CHART_REGISTRY) {
    if (!chart || !chart.ctx) continue;
    try {
      // Zera o modelo do tooltip (chart.tooltip pode ser null antes do 1º render)
      chart.tooltip?.setActiveElements?.([], { x: 0, y: 0 });
      // Zera os elementos de hover (highlight do dataset)
      chart.setActiveElements?.([]);
      chart.update('none');
    } catch (_) { /* instância em estado intermediário — ignora */ }
  }
}

// Listener de scroll — em CAPTURE pra pegar scroll de qualquer elemento
// (window, <pre id="output">, etc.) sem listeners individuais. Throttled
// via rAF: scroll dispara dezenas de vezes/segundo, mas só precisamos
// esconder uma vez por frame.
if (typeof window !== 'undefined') {
  let _scrollRaf = null;
  const _onScrollHide = () => {
    if (_scrollRaf) return;
    _scrollRaf = requestAnimationFrame(() => {
      _scrollRaf = null;
      hideUdxTooltip();
    });
  };
  window.addEventListener('scroll', _onScrollHide, { passive: true, capture: true });

  // Wheel também — alguns navegadores disparam wheel sem scroll quando o
  // documento já está no fim/início (over-scroll). Garante o esconde imediato.
  window.addEventListener('wheel', _onScrollHide, { passive: true, capture: true });

  // Tocar fora do canvas em telas touch também esconde
  window.addEventListener('touchmove', _onScrollHide, { passive: true, capture: true });
}

// Registro global de instâncias para aplicar resize em massa
const _UDX_CHART_REGISTRY = new Set();
function _registerChart(instance) {
  if (!instance) return;
  _UDX_CHART_REGISTRY.add(instance);

  // ── Bind único de pointerleave/mouseleave no canvas ─────────────────
  // Quando o ponteiro deixa o <canvas> (não apenas a chartArea interna),
  // escondemos o tooltip imediatamente. Chart.js sozinho não cobre esse
  // caso de forma confiável porque seu hit-test opera na chartArea.
  //
  // pointerleave = evento unificado (mouse/touch/pen), não-bubble,
  // dispara uma vez ao cruzar a borda. mouseleave fica como fallback
  // para WebKit muito antigo. dataset.udxLeaveBound evita rebind se a
  // mesma instância for re-registrada em re-renders.
  const canvas = instance.canvas;
  if (canvas && !canvas.dataset.udxLeaveBound) {
    canvas.dataset.udxLeaveBound = '1';
    canvas.addEventListener('pointerleave', hideUdxTooltip);
    canvas.addEventListener('mouseleave',  hideUdxTooltip);
  }
}
function _purgeDestroyed() {
  for (const c of _UDX_CHART_REGISTRY) {
    if (!c || !c.ctx) _UDX_CHART_REGISTRY.delete(c);
  }
}

// Reaplica opções responsivas a TODAS as instâncias ativas
function _applyResponsiveOptionsToAll() {
  _purgeDestroyed();
  const f   = getChartFonts();
  const lg  = getLegendCfg();
  const pad = getTitlePadding();
  const mt  = getMaxTicks();

  for (const chart of _UDX_CHART_REGISTRY) {
    try {
      const o = chart.options;
      if (!o) continue;

      // Legenda
      if (o.plugins?.legend) {
        o.plugins.legend.position = lg.position;
        o.plugins.legend.labels = {
          ...(o.plugins.legend.labels || {}),
          font: { ...(o.plugins.legend.labels?.font || {}), size: lg.fontSize, family: 'Poppins, sans-serif' },
          padding: lg.padding,
          boxWidth: lg.boxWidth
        };
      }

      // Título
      if (o.plugins?.title) {
        o.plugins.title.font = { ...(o.plugins.title.font || {}), size: f.title, family: 'Poppins, sans-serif' };
        o.plugins.title.padding = pad;
      }

      // Tooltip
      if (o.plugins?.tooltip) {
        o.plugins.tooltip.titleFont = { ...(o.plugins.tooltip.titleFont || {}), size: f.body + 1, family: 'Poppins, sans-serif' };
        o.plugins.tooltip.bodyFont  = { ...(o.plugins.tooltip.bodyFont  || {}), size: f.body,     family: 'Poppins, sans-serif' };
      }

      // DPR — pode mudar quando o usuário arrasta a janela entre monitores
      // com densidades diferentes (ex: laptop @1x → externo Retina @2x).
      // Reaplicar mantém o buffer interno sincronizado com a exibição,
      // que é o que garante o hit-detection do hover/click no ponto certo.
      o.devicePixelRatio = getDpr();

      // Eixos cartesianos
      ['x', 'y', 'y1'].forEach(ax => {
        if (o.scales?.[ax]) {
          if (o.scales[ax].ticks) {
            o.scales[ax].ticks.font = { ...(o.scales[ax].ticks.font || {}), size: f.tick, family: 'Poppins, sans-serif' };
            if (ax === 'x' && o.scales.x.type === 'time') {
              o.scales.x.ticks.maxTicksLimit = mt;
            }
          }
          if (o.scales[ax].title) {
            o.scales[ax].title.font = { ...(o.scales[ax].title.font || {}), size: f.axis, family: 'Poppins, sans-serif' };
          }
        }
      });

      // Radar (eixo r)
      if (o.scales?.r) {
        if (o.scales.r.ticks) {
          o.scales.r.ticks.font = { ...(o.scales.r.ticks.font || {}), size: f.tick, family: 'Poppins, sans-serif' };
        }
        if (o.scales.r.pointLabels) {
          o.scales.r.pointLabels.font = { ...(o.scales.r.pointLabels.font || {}), size: f.legend, family: 'Poppins, sans-serif' };
        }
      }

      chart.update('none');
    } catch (err) {
      console.warn('[UDX responsive] Falha ao atualizar chart:', err);
    }
  }
}

// Listener único — debounced para evitar thrash em drag de janela
let _udxResizeTimer = null;
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    // Esconde o tooltip IMEDIATAMENTE (não esperar o debounce) — sua
    // posição em viewport coords fica inválida assim que a janela muda
    // de tamanho. O update responsivo segue debounced.
    hideUdxTooltip();
    clearTimeout(_udxResizeTimer);
    _udxResizeTimer = setTimeout(_applyResponsiveOptionsToAll, 150);
  });
}

let explosionChartInstance = null; // ✅ instância persistente (escopo do módulo)

// ── FONTE ÚNICA: matriz de esforço POR SEGMENTO ──────────────────────────────
// Consumida por renderExplosionChart (células) E renderEffortDoughnut (Σ colunas).
// effortWeighted já reconstrói arms/legs = laterais (calc l.6068-6079); por isso
// Σ_seg do explosion == anel externo do doughnut por construção — sem exclusões,
// sem depender de effortSummary (que tem o desvio global-vs-lateral em Exp/Ráp).
export const EXPLOSION_DISPLAY_SEGMENTS = ['head', 'torso', 'hips', 'arms', 'legs'];
export const EFFORT_LEVELS = ['Explosivo', 'Rápido', 'Pesado', 'Fluidos', 'Leves', 'Minimalista'];

export function buildSegmentEffortMatrix(data, {
  segments = EXPLOSION_DISPLAY_SEGMENTS,
  levels   = EFFORT_LEVELS
} = {}) {
  const segData = data?.segments ?? {};
  const present = segments.filter(s => segData[s]);
  // effortWeighted quando disponível; fallback para effortCounts (payloads antigos).
  const _read = (seg, lvl) => {
    const w = segData[seg]?.effortWeighted;
    if (w && Object.keys(w).length) return w[lvl] ?? 0;
    return segData[seg]?.effortCounts?.[lvl] ?? 0;
  };
  const perSeg = {};
  present.forEach(seg => { perSeg[seg] = {}; levels.forEach(l => { perSeg[seg][l] = _read(seg, l); }); });
  const globalPerLevel = {};
  levels.forEach(l => { globalPerLevel[l] = present.reduce((s, seg) => s + perSeg[seg][l], 0); });
  return { segments: present, levels, perSeg, globalPerLevel };
}

// ── ANEL INTERNO POR SEGMENTO: convergência/overlap decomposta ───────────────
// Reproduz a leitura do anel interno do doughnut (pares de qualidades que
// coexistem) a partir de data.segments[seg].overlapRaw. arms/legs = laterais
// (mesma convenção do effortWeighted exibido); ignora o global centróide para
// não duplicar. 'index' = convergência total do segmento; 'perLabel'/'share' =
// participação de cada qualidade (análogo à "participação" do anel interno).
export function buildSegmentOverlap(data, { segments = EXPLOSION_DISPLAY_SEGMENTS } = {}) {
  const segData = data?.segments ?? {};
  const RAW_SOURCES = {
    head: ['head'], torso: ['torso'], hips: ['hips'],
    arms: ['arms_left', 'arms_right'],
    legs: ['legs_left', 'legs_right'],
  };
  const out = {};
  segments.forEach(seg => {
    const merged = {};
    (RAW_SOURCES[seg] ?? [seg]).forEach(s => {
      Object.entries(segData[s]?.overlapRaw ?? {}).forEach(([k, v]) => {
        merged[k] = (merged[k] ?? 0) + v;
      });
    });
    const pairs = Object.entries(merged)
      .map(([pair, score]) => ({ pair, score, parts: pair.split('|') }))
      .sort((a, b) => b.score - a.score);
    const index = pairs.reduce((s, p) => s + p.score, 0);
    const perLabel = {}, share = {};
    EFFORT_LEVELS.forEach(lbl => {
      perLabel[lbl] = pairs.filter(p => p.parts.includes(lbl)).reduce((s, p) => s + p.score, 0);
      share[lbl]    = index > 0 ? perLabel[lbl] / index : 0;
    });
    out[seg] = { pairs, index, perLabel, share };
  });
  return out;
}

export function renderExplosionChart(data, canvas) {
  // =============================
  // 🔒 PROTEÇÃO DEFENSIVA
  // =============================
  if (!data || !data.segments) {
    console.warn('⚠️ Dados de explosão inválidos ou inexistentes');
    return null;
  }

  // ── CORREÇÃO: o explosionChart é a decomposição POR SEGMENTO do esforço.
  // Lê a matriz compartilhada — a MESMA fonte que o effortDoughnut agrega.
  // SEM zeragem de arms/legs: o calculator já reconstrói effortWeighted[arms|legs]
  // = laterais (l.6068-6079); zerar aqui reintroduzia o bug de Exp/Ráp.
  const _matrix  = buildSegmentEffortMatrix(data);
  const _segOverlap = buildSegmentOverlap(data);   // anel interno por segmento

  const segments = _matrix.segments;   // ['head','torso','hips','arms','legs'] (presentes)

  if (!segments.length) {
    console.warn('⚠️ Nenhum segmento disponível para renderização');
    return null;
  }

  // =============================
  // 🎯 RESOLUÇÃO SEGURA DO CANVAS
  // =============================
  const ctx = typeof canvas === 'string'
    ? document.getElementById(canvas)
    : canvas;

  if (!ctx) {
    console.warn('⚠️ Canvas de explosão não encontrado');
    return null;
  }

  // =============================
  // 🧹 DESTROY DO GRÁFICO ANTIGO (SE EXISTIR)
  // =============================
  if (explosionChartInstance) {
    explosionChartInstance.destroy();
    explosionChartInstance = null;
  }

  //console.log(data)

  // ── ALTERAÇÃO: alinha o explosionChart à taxonomia qualitativa
  // do renderEffortDoughnut. As 6 categorias abaixo são as MESMAS
  // chaves existentes em data.segments[seg].effortCounts (ver
  // explosionCalculator.js, linhas 795-803). Ordem semântica:
  // do mais intenso (Explosivo) ao mais contido (Minimalista).
  const levels = [
    'Explosivo',
    'Rápido',
    'Pesado',
    'Fluidos',
    'Leves',
    'Minimalista'
  ];

  // Paleta espelhada do renderEffortDoughnut (mesma semântica
  // cor↔categoria), garantindo leitura cruzada entre os dois charts.
  //   Explosivo    → bloodRed    (fogo / impacto)
  //   Rápido       → accentDeep  (roxo profundo)
  //   Pesado       → orange      (peso / metal)
  //   Fluidos      → accent      (roxo médio)
  //   Leves        → accentBlue  (azul médio / água)
  //   Minimalista  → cyan        (ar / leveza extrema)
  const levelColors = {
    'Explosivo':   UDX_PALETTE.bloodRed,
    'Rápido':      UDX_PALETTE.accentDeep,
    'Pesado':      UDX_PALETTE.orange,
    'Fluidos':     UDX_PALETTE.accent,
    'Leves':       UDX_PALETTE.accentBlue,
    'Minimalista': UDX_PALETTE.cyan
  };

  // ── PILHA 1 (esforço): decomposição do ANEL EXTERNO por segmento — eixo y.
  // Σ_seg destas barras == anel externo do doughnut.
  /*const effortDatasets = levels.map(level => ({
    label: level,
    data: segments.map(seg => _matrix.perSeg[seg]?.[level] ?? 0),
    stack: 'esforco',
    yAxisID: 'y',
    backgroundColor: levelColors[level],
    borderColor:     UDX_PALETTE.text,
    borderWidth:     1,
    hoverBorderColor: '#ffffff',
    hoverBorderWidth: 2,
    hoverBackgroundColor: levelColors[level] + 'EE',
    _kind: 'esforco'
  }));*/

  // ── PILHA 2 (convergência): decomposição do ANEL INTERNO por segmento — eixo y1.
  // Barra gêmea, ao lado da de esforço, com os MESMOS 6 rótulos/cores.
  // data = participação de cada qualidade na convergência do segmento
  // (_segOverlap[seg].perLabel[level]). Σ_seg destas barras == anel interno.
  // Fill translúcido + borda tracejada distinguem-na da barra de esforço.
  const overlapDatasets = levels.map(level => ({
    label: `${level} (convergência)`,
    data: segments.map(seg => +(_segOverlap[seg]?.perLabel?.[level] ?? 0).toFixed(4)),
    stack: 'convergencia',
    yAxisID: 'y1',
    backgroundColor: levelColors[level] + '55',   // translúcido
    borderColor:     levelColors[level],
    borderWidth:     1.5,
    borderDash:      [4, 3],
    hoverBackgroundColor: levelColors[level] + '99',
    _kind: 'convergencia'
  }));

  //const datasets = [...effortDatasets, ...overlapDatasets];
  const datasets = [...overlapDatasets];

  //const effortLevels = [ 'Pesado/Denso-Alta Resistência', 'Pose/Pausa-Abrupta', 'Agressivo/Explosivo', 'Fluidos', 'Suaves/Leves' ];
  //const effortLevels = ['Agressivo/Explosivo', 'Pesado/Denso-Alta Resistência', 'Pose/Pausa-Abrupta', 'Fluidos', 'Suaves'];
  /*const effortDatasets = effortLevels.map(lvl => ({
    label: lvl,
    data: segments.map(seg => data.segments[seg]?.effortCounts[lvl] ?? 0),
    stack: 'efforts' // Nova stack para visual separado
  }));
  const datasets = [...levels.map(level => ({
    label: level,
    data: segments.map(seg => data.segments[seg]?.counts[level] ?? 0),
    stack: 'explosions'
  })), ...effortDatasets];*/

  //const chart = new Chart(canvas, {
  // =============================
  // 📊 CRIAÇÃO DO NOVO GRÁFICO
  // =============================
  // === Responsividade UDX ===
  const _f = getChartFonts(), _lg = getLegendCfg('top'), _pad = getTitlePadding();

  explosionChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: segments,
      datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),

      // Bar vertical empilhado: mode:'index' faz o tooltip listar todas
      // as faixas de velocidade (Muito Rápido → Em Pausa) presentes no
      // segmento corporal sob o cursor. intersect:false dispensa cravar
      // a barra específica — basta estar na coluna X do segmento.
      //interaction: UDX_INTERACTION.barVertical,

      // Bar vertical empilhado — TOOLTIP INDIVIDUAL: 'nearest' + intersect:true
      // fazem o hover/toque cravar UMA única camada (a qualidade de overlap sob
      // o ponteiro) e o tooltip exibir só ela — em vez de listar todas as 6
      // qualidades do segmento de uma vez, como antes.
      interaction: UDX_INTERACTION.barVerticalSingle,
      events: UDX_EVENTS,
      onHover: udxOnHover,

      // Click em uma camada → CustomEvent 'udx:bar-click' com segmento
      // corporal (head/torso/hips/arms/legs), nível de velocidade
      // (label do dataset) e contagem. Útil pra filtrar a análise.
      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const ds = chart.data.datasets?.[el.datasetIndex];
        const segment = chart.data.labels?.[el.index];
        const value   = ds?.data?.[el.index];
        chart.canvas.dispatchEvent(new CustomEvent('udx:bar-click', {
          detail: {
            segment,                        // 'arms', 'legs', etc.
            velocityLevel: ds?.label,       // 'Rápido', 'Moderado', etc.
            value,
            datasetIndex: el.datasetIndex,
            index: el.index,
            source: 'explosionChart'
          },
          bubbles: true
        }));
      },

      plugins: {
        legend: {
          position: _lg.position,
          labels: { font: { size: _lg.fontSize, family: 'Poppins, sans-serif' }, padding: _lg.padding, boxWidth: _lg.boxWidth }
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, family: 'Poppins, sans-serif', weight: 'bold' },
          bodyFont:  { size: _f.body,     family: 'Poppins, sans-serif' },
          title: function(tooltipItems) {
            if (!tooltipItems.length) return '';
            const seg = tooltipItems[0].label;  // ex: "arms"
            return [`Segmento: ${seg}`];
          },
          callbacks: {
            /*label: function(context) {
              const seg = context.label;
              const level = context.dataset.label;
              const value = context.raw;
              return [`${level}: ${value}`];
            },*/
            // Com nearest+intersect, `context` é SÓ a qualidade acionada
            // (hover/touch). Uma única linha, com o overlap formatado.
            label: function(context) {
              const level = context.dataset.label;
              const value = +context.raw || 0;
              return [`${level}: ${value.toFixed(3)}`];
            },
            footer: function (items) {
              if (!items.length) return '';
              const seg   = items[0].label;              // segmento sob o ponteiro
              const level = items[0].dataset.label;      // qualidade acionada
              const _ov   = _segOverlap[seg];

              if (!_ov || _ov.index <= 0) {
                return [`── Overlap de "${level}" ──`, `  (segmento sem convergência)`];
              }

              const part  = _ov.perLabel?.[level] ?? 0;
              const share = ((part / _ov.index) * 100).toFixed(1);

              const relatedPairs = _ov.pairs
                .filter(p => p.parts.includes(level))
                .slice(0, 4)
                .map(p => {
                  const other = p.parts[0] === level ? p.parts[1] : p.parts[0];
                  return `  ${level} ↔ ${other}: ${p.score.toFixed(2)}`;
                });

              return [
                `── Overlap de "${level}" ──`,
                `  participação: ${share}% do segmento`,
                `  índice do segmento: ${_ov.index.toFixed(2)}`,
                ...(relatedPairs.length
                  ? relatedPairs
                  : [`  (sem pares com esta qualidade)`])
              ];
            }
          }
        },
        title: {
          display: true,
          // ── ALTERAÇÃO: título alinhado ao novo eixo semântico.
          // Densidade/Nível globais continuam relevantes; a métrica de
          // velocidade é substituída pela leitura de qual categoria de
          // esforço domina globalmente (espelha o centerText do doughnut).
          text: [
            `Distribuição de Esforço Qualitativo por Segmento`,
            `Densidade: ${data.global?.density ?? '0'} • Nível: ${data.global?.level ?? '—'}`
          ],
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        }
      },
      scales: {
        x:  { stacked: true, ticks: { font: { size: _f.tick, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted }, grid: { color: UDX_PALETTE.gridLine } },
        y:  { stacked: true, position: 'left', beginAtZero: true,
              title: { display: true, text: 'Esforço (anel externo)', color: UDX_PALETTE.textMuted, font: { size: _f.tick, family: 'Poppins, sans-serif' } },
              ticks: { font: { size: _f.tick, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted }, grid: { color: UDX_PALETTE.gridLine } },
        y1: { stacked: true, position: 'right', beginAtZero: true,
              title: { display: true, text: 'Convergência (anel interno)', color: UDX_PALETTE.textMuted, font: { size: _f.tick, family: 'Poppins, sans-serif' } },
              ticks: { font: { size: _f.tick, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted }, grid: { drawOnChartArea: false } }
      }
    }
  });

  _registerChart(explosionChartInstance);
  //return chart;
  return explosionChartInstance;
}


// explosionChart_2.js (ou novo arquivo effortDoughnut.js)

let effortDoughnutInstance = null;

export function renderEffortDoughnut(data, canvasId = 'effortDoughnut') {
  // Invalida imediatamente a série publicada. Qualquer retorno antecipado abaixo
  // (canvas ausente, payload vazio) deixaria o painel lendo o vídeo ANTERIOR.
  if (data && data.global) delete data.global.__udxRingSeries;

  if (!data || !data.global || !data.global.effortSummary) {
    console.warn('⚠️ Dados de effort qualitativo não encontrados');
    return null;
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) {
    console.warn(`⚠️ Canvas ${canvasId} não encontrado`);
    return null;
  }

  // Destroy instância anterior (evita vazamento)
  if (effortDoughnutInstance) {
    effortDoughnutInstance.destroy();
    effortDoughnutInstance = null;
  }

  // Labels finais desejadas
  /*const effortLabels = [
      'Explosivo',
      'Rápido',
      'Pesado',
      'Fluidos',
      'Leves',
      'Minimalista'
  ];*/

  // `maps` era declarado e NUNCA lido (código morto) — removido. O vocabulário
  // canônico passa a ser o módulo-nível EFFORT_LEVELS (l.489), fonte única
  // compartilhada com renderExplosionChart e com CANONICAL_EFFORT_LABELS
  // de effortFeedback.js.
  const effortLabels = EFFORT_LEVELS.slice();

  const shortName = (s) => {
    if (!s || typeof s !== 'string') return s;
    if (s === 'Rápido/Explosivo')              return 'Explosivo';
    if (s === 'Pesado/Denso-Alta Resistência') return 'Pesado';
    return s;
  };

  // ── NORMALIZAÇÃO CANÔNICA DO effortSummary ─────────────────────────────────
  // DEFEITO CORRIGIDO: a série era montada iterando Object.keys(effortSummary).
  // Como shortName colapsa 'Rápido/Explosivo' → 'Explosivo', um payload que
  // carregasse a chave combinada legada E a canônica produzia DUAS fatias com
  // o mesmo rótulo — Explosivo saía com 2× o percentual real (medido: 38,0%
  // contra 19,0%), e o doughnut renderizava 7 fatias num vocabulário de 6.
  // O colapso agora ACUMULA (+=) em vez de sobrescrever, e a série é ancorada
  // em EFFORT_LEVELS: número, ordem e unicidade das fatias deixam de depender
  // da forma do payload.
  const _effRaw = data.global.effortSummary ?? {};
  const globalEffort = {};
  EFFORT_LEVELS.forEach(l => { globalEffort[l] = 0; });
  const _chavesForaDoVocabulario = [];
  Object.entries(_effRaw).forEach(([k, v]) => {
    const lbl = shortName(k);
    if (Object.prototype.hasOwnProperty.call(globalEffort, lbl)) {
      globalEffort[lbl] += (Number(v) || 0);
    } else {
      _chavesForaDoVocabulario.push(k);
    }
  });
  if (_chavesForaDoVocabulario.length) {
    console.warn('[effortDoughnut] chaves de effortSummary fora do vocabulário canônico (ignoradas):',
                 _chavesForaDoVocabulario);
  }
  const totalGlobal = EFFORT_LEVELS.reduce((a, l) => a + globalEffort[l], 0) || 1;

  // Publicado para consumo do feedback SEM repetir o colapso (fonte única).
  data.global.effortSummaryCanonico = globalEffort;

  // PEGA AS CHAVES DO OBJETO E TRANSFORMA
  // ── ALTERAÇÃO: mapeamento cor→label EXPLÍCITO, espelhando levelColors
  // do renderExplosionChart. Elimina o acoplamento posicional frágil:
  // se a ordem das chaves de effortSummary mudar no calculator, cores
  // continuam corretas em ambos os charts.
  const LEVEL_COLORS = {
    'Explosivo':   UDX_PALETTE.bloodRed,
    'Rápido':      UDX_PALETTE.accentDeep,
    'Pesado':      UDX_PALETTE.orange,
    'Fluidos':     UDX_PALETTE.accent,
    'Leves':       UDX_PALETTE.accentBlue,
    'Minimalista': UDX_PALETTE.cyan
  };

  // Ordem e cardinalidade agora vêm do vocabulário, não do payload: a leitura
  // cruzada com renderExplosionChart (que já usa `levels` fixo) fica garantida
  // por construção, e LEVEL_COLORS nunca cai no fallback cinza.
  const globalLabels = effortLabels;
  const effortData   = globalEffort;          // já canônico (Patch E1)

  const labels          = globalLabels;
  const values          = effortLabels.map(l => effortData[l] ?? 0);
  const backgroundColor = globalLabels.map(l => LEVEL_COLORS[l] ?? UDX_PALETTE.textMuted);

  // Só renderiza se houver dados
  if (values.every(v => v === 0)) {
    console.warn('⚠️ Nenhum movimento qualitativo detectado');
    return null;
  }

  // ── FONTE DE DADOS DOS DOIS ANÉIS: sobreposição semântica por label ──────────
  // P1 overlapSemantic  → convergência genuína (baseline descontado)
  // P2 overlapRate      → taxa bruta de co-ocorrência
  // P3 effortPercentages→ potencial P(A)×(1−P(A)), sempre disponível
  const _sem  = data.global?.overlapSemantic   ?? {};
  const _rate = data.global?.overlapRate       ?? {};
  const _pcts = data.global?.effortPercentages ?? {};

  // Itera o VOCABULÁRIO, não as chaves do payload: `out[lbl] = …` era
  // atribuição, então duas chaves colapsando no mesmo rótulo faziam a segunda
  // apagar a primeira. Com EFFORT_LEVELS cada rótulo é visitado uma única vez.
  function _pairSumPerLabel(pairMap) {
    const out = {};
    EFFORT_LEVELS.forEach(lbl => {
      out[lbl] = Object.entries(pairMap ?? {})
        .filter(([k]) => typeof k === 'string' && k.split('|').includes(lbl))
        .reduce((s, [, v]) => s + (Number(v) || 0), 0);
    });
    return out;
  }

  // ── D5: anel INTERNO = Σ_seg da convergência por segmento (buildSegmentOverlap),
  // espelhando o anel EXTERNO. Assim inner == Σ das barras de convergência do
  // explosion, por construção. Se não houver overlap por segmento, cai para a
  // cadeia global _sem → _rate → _pcts.
  const _segOv = buildSegmentOverlap(data);
  const _segInner = {};
  // buildSegmentOverlap já devolve perLabel keyed por EFFORT_LEVELS (l.536):
  // iterar as chaves do payload aqui era a mesma armadilha de colisão.
  EFFORT_LEVELS.forEach(lbl => {
    _segInner[lbl] = Object.values(_segOv).reduce((s, o) => s + (o?.perLabel?.[lbl] ?? 0), 0);
  });

  let _innerPerLabel, _innerSource;
  if (Object.values(_segInner).some(v => v > 0)) {
    _innerPerLabel = _segInner;
    _innerSource   = 'Convergência por segmento';
  } else {
    _innerPerLabel = _pairSumPerLabel(_sem);
    _innerSource   = 'Sobreposição';
    if (!Object.values(_innerPerLabel).some(v => v > 0)) {
      _innerPerLabel = _pairSumPerLabel(_rate);
      _innerSource   = 'Taxa de sobreposição';
    }
    if (!Object.values(_innerPerLabel).some(v => v > 0)) {
      // P4: lê effortPercentages tolerando chave legada. Antes usava `_pcts[k]`
      // com a chave ORIGINAL — se effortPercentages já viesse canônico e o
      // effortSummary não (ou vice-versa), pA saía 0 e a fatia sumia do anel.
      EFFORT_LEVELS.forEach(lbl => {
        const bruto = Object.entries(_pcts).reduce(
          (s, [k, v]) => (shortName(k) === lbl ? s + (parseFloat(v) || 0) : s), 0);
        const pA = bruto / 100;
        _innerPerLabel[lbl] = pA * (1 - pA);
      });
      _innerSource = 'Potencial de sobreposição';
    }
  }

  const innerValues  = EFFORT_LEVELS.map(lbl => _innerPerLabel[lbl] ?? 0);
  const innerHasData = innerValues.some(v => v > 0);

  // ── DISTRIBUIÇÃO DE ESFORÇO (classificação) — PRESERVADA e disponível ────────
  // Continua computada a partir da MESMA matriz por segmento que o explosionChart
  // consome (buildSegmentEffortMatrix). NÃO é alterada nem descartada: alimenta o
  // fallback do anel interno e segue acessível ao cálculo/plugins/tooltips.
  const _matrix     = buildSegmentEffortMatrix(data);
  const _effortDist = labels.map(l => _matrix.globalPerLevel[l] ?? 0);

  // ── ANEL INTERNO = sobreposição/convergência por label (semântica mantida).
  // Sem overlap disponível, cai para a distribuição de esforço classificada.
  const innerData  = innerHasData ? innerValues : _effortDist;

  // ── ANEL EXTERNO ESPELHA O ANEL INTERNO ──────────────────────────────────────
  // Princípio: os tipos de esforço se sobrepõem em alguma escala. O anel externo
  // passa a refletir a MESMA distribuição do anel interno (mesmos valores →
  // mesmas proporções → mesmos %). Usa-se .slice() para manter arrays
  // INDEPENDENTES (evita mutação cruzada entre datasets no Chart.js).
  // A classificação de esforço permanece intacta em _effortDist, no effortSummary
  // e nos tooltips por label — apenas a PROPORÇÃO desenhada do anel externo muda.
  const outerData  = innerData.slice();
  const outerLabel = innerHasData ? _innerSource : 'Esforço por categoria (Σ segmentos)';
  const innerLabel = innerHasData ? _innerSource : outerLabel;

  // ── SÉRIE PLOTADA PUBLICADA (fonte única para o painel de feedback) ─────────
  // O painel não pode reimplementar esta cadeia: qualquer divergência de
  // priorização volta a produzir dois números diferentes na mesma tela.
  // `assinatura` identifica a ANÁLISE — permite detectar painel obsoleto.
  // `sourceId` e `familia` acompanham a série: o painel comparava as STRINGS
  // de rótulo, e 'Esforço por categoria (Σ segmentos)' não existe no vocabulário
  // dele — divergência reportada mesmo com valores idênticos. `familia` diz se o
  // que foi plotado é CO-OCORRÊNCIA ou OCUPAÇÃO; sem isso o painel rotulava o
  // fallback de classificação como "sobreposição".
  const _RING_SOURCE_ID = {
    'Convergência por segmento': 'seg_overlap',
    'Sobreposição':              'overlap_semantic',
    'Taxa de sobreposição':      'overlap_rate',
    'Potencial de sobreposição': 'overlap_potential',
    'Esforço por categoria (Σ segmentos)': 'effort_matrix'
  };
  data.global.__udxRingSeries = {
    labels: labels.slice(),
    values: outerData.slice(),
    source: outerLabel,
    sourceId: _RING_SOURCE_ID[outerLabel] ?? 'desconhecido',
    familia: innerHasData ? 'sobreposicao' : 'classificacao',
    assinatura: labels.map((l, i) => `${l}:${(outerData[i] ?? 0).toFixed(4)}`).join('|')
  };
  

  if (!innerHasData) {
    console.warn('[effortDoughnut] Sobreposição vazia — anéis usando effortSummary. v' +
      ((typeof Chart !== 'undefined' && Chart.version) ?? '?'));
  } else {
    console.debug('[effortDoughnut] fonte:', _innerSource, _innerPerLabel);
  }

  // ── Plugin: texto central do doughnut ─────────────────────────────────────
  const centerTextPlugin = {
    id: 'effortDoughnutCenter',
    afterDraw(chart) {
      const { ctx, chartArea } = chart;
      if (!chartArea) return;

      // Lê apenas o anel externo (dataset[0])
      const dataset     = chart.data.datasets?.[0];
      const rawData     = dataset?.data ?? [];
      const chartColors = Array.isArray(dataset?.backgroundColor)
        ? dataset.backgroundColor : [];
      const chartLabels = chart.data.labels ?? [];

      const total = rawData.reduce((a, b) => a + b, 0);
      if (!total) return;

      const percentages = rawData.map(v => (v / total) * 100);

      // ── Detecção de empate (diferença ≤ 1 ponto percentual) ──────────────
      const TIE_THRESHOLD = 1.0;
      const maxPct = Math.max(...percentages.filter(p => p > 0));
      const tiedIndices = percentages
        .map((p, i) => ({ p, i }))
        .filter(({ p }) => p > 0 && maxPct - p <= TIE_THRESHOLD)
        .map(({ i }) => i);

      // ── Abreviações (usadas apenas no caso de empate) ─────────────────────
      const abbrevMap = {
        'Explosivo':   'Exp',
        'Rápido':      'Ráp',
        'Pesado':      'Pes',
        'Fluidos':     'Flu',
        'Leves':       'Lev',
        'Minimalista': 'Min'
      };

      // ── Centro e raio interno real do cutout (Chart.js 4.x) ──────────────
      const cx = (chartArea.left + chartArea.right) / 2;
      const cy = (chartArea.top  + chartArea.bottom) / 2;

      const meta        = chart.getDatasetMeta?.(0);
      const innerRadius = meta?.controller?.innerRadius
        ?? Math.min(chartArea.right - chartArea.left,
                    chartArea.bottom - chartArea.top) * 0.28;

      // Largura máxima segura dentro do círculo interno
      const maxTextWidth = innerRadius * 1.75;

      // Font base proporcional ao raio interno (não ao chartArea.width)
      const baseFont = Math.max(9, Math.min(15, innerRadius * 0.14));

      ctx.save();

      // ── Clipping: confina todo o desenho ao espaço vazio do doughnut ─────
      // Garante que nenhum texto vaze para cima dos anéis coloridos.
      ctx.beginPath();
      ctx.arc(cx, cy, innerRadius - 1, 0, Math.PI * 2);
      ctx.clip();

      // ── Atenua texto central quando tooltip está ativo (hover / click) ────
      // chart.tooltip.getActiveElements() é avaliado a cada frame de render,
      // sem necessidade de eventos externos ou chart.update().
      // ctx.restore() no final do afterDraw restaura globalAlpha automaticamente.
      const _tooltipActive = (chart.tooltip?.getActiveElements?.()?.length ?? 0) > 0;
      ctx.globalAlpha = _tooltipActive ? 0.25 : 1.0;
      // ─────────────────────────────────────────────────────────────────────

      ctx.textBaseline = 'middle';
      ctx.textAlign    = 'center';

      // ── Título: "Percentual Dominante" ────────────────────────────────────
      const titleSize = Math.max(8, baseFont * 0.78);
      ctx.font      = `600 ${titleSize}px 'Segoe UI', sans-serif`;
      ctx.fillStyle = '#777';
      ctx.fillText('Percentual Dominante', cx, cy - baseFont * 2.2);

      if (tiedIndices.length === 1) {
        // ── Dominante único: nome completo em destaque ───────────────────────
        const idx   = tiedIndices[0];
        const label = chartLabels[idx] ?? '';
        const pct   = percentages[idx].toFixed(1);
        const color = chartColors[idx] ?? '#333';

        // Percentual — grande e colorido
        ctx.font      = `bold ${baseFont * 1.55}px 'Segoe UI', sans-serif`;
        ctx.fillStyle = color;
        ctx.fillText(`${pct}%`, cx, cy);

        // Nome completo — bold, mesma cor; reduz fonte se ultrapassar o espaço
        const labelText = `[ ${label} ]`;
        let labelFontSize = baseFont * 1.05;
        ctx.font = `bold ${labelFontSize}px 'Segoe UI', sans-serif`;
        while (ctx.measureText(labelText).width > maxTextWidth && labelFontSize > 7) {
          labelFontSize -= 0.5;
          ctx.font = `bold ${labelFontSize}px 'Segoe UI', sans-serif`;
        }
        ctx.fillStyle = color;
        ctx.fillText(labelText, cx, cy + baseFont * 2.0);

      } else {
        const idx   = tiedIndices[0];
        const label = chartLabels[idx] ?? '';   // nome completo — abbrev não se aplica aqui
        const pct   = percentages[idx].toFixed(1);
        const color = chartColors[idx] ?? '#333';

        // ── Empate: múltiplas categorias ──────────────────────────────────
        const valueFontSize = baseFont * 1.1;

        ctx.font = `bold ${valueFontSize}px 'Segoe UI', sans-serif`;
        ctx.fillStyle = color;               
        ctx.textAlign = 'center';                                  // mesma cor do %
        ctx.fillText(`[ ${label} ]`, cx, cy + baseFont * 2.0);

        /**
         * Desenha segmentos de texto com cores individuais, centralizados em cx.
         * @param {Array<{text:string, color:string}>} parts
         * @param {number} y
         * @param {number} fs  tamanho de fonte a usar
         */
        const drawColoredRow = (parts, y, fs) => {
          ctx.font = `bold ${fs}px 'Segoe UI', sans-serif`;
          const totalWidth = parts.reduce(
            (sum, p) => sum + ctx.measureText(p.text).width, 0
          );
          let x = cx - totalWidth / 2;
          ctx.textAlign = 'left';
          parts.forEach(({ text, color }) => {
            ctx.fillStyle = color;
            ctx.fillText(text, x, y);
            x += ctx.measureText(text).width;
          });
          ctx.textAlign = 'center'; // restaura padrão após a linha
        };

        const SEP = { text: ' / ', color: '#888' };
        const abbrevParts = [];
        const pctParts    = [];

        tiedIndices.forEach((idx, i) => {
          const label  = chartLabels[idx] ?? '';
          const abbrev = abbrevMap[label] || label;
          const pct    = `${percentages[idx].toFixed(1)}%`;
          const color  = chartColors[idx] ?? '#333';

          abbrevParts.push({ text: abbrev, color });
          pctParts.push({ text: pct,    color });

          if (i < tiedIndices.length - 1) {
            abbrevParts.push(SEP);
            pctParts.push(SEP);
          }
        });

        // Escala a fonte proporcionalmente se o conjunto não couber no cutout
        let tieFontSize = baseFont * 1.1;
        ctx.font = `bold ${tieFontSize}px 'Segoe UI', sans-serif`;
        const abbrevTotalWidth = abbrevParts.reduce(
          (sum, p) => sum + ctx.measureText(p.text).width, 0
        );
        if (abbrevTotalWidth > maxTextWidth) {
          tieFontSize = Math.max(7, tieFontSize * (maxTextWidth / abbrevTotalWidth));
        }

        drawColoredRow(abbrevParts, cy - tieFontSize * 0.4, tieFontSize);
        drawColoredRow(pctParts,    cy + tieFontSize * 1.2, tieFontSize);
      }

      ctx.restore(); // libera o clip — demais renderizações do chart não são afetadas
    }
  };
  // ── fim do plugin ──────────────────────────────────────────────────────────

  // === Responsividade UDX ===
  const _f = getChartFonts(), _lg = getLegendCfg('bottom'), _pad = getTitlePadding();

  effortDoughnutInstance = new Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    plugins: [centerTextPlugin],   // ← inserido
    data: {
      labels: labels,
      // dataset[0] = ANEL EXTERNO: sobreposição por label + subtipos no tooltip
      // dataset[1] = ANEL INTERNO: sobreposição por label + pares no tooltip
      // Ambos usam a mesma fonte (ringData). Distinção: largura e opacidade.
      // Opacidade invertida em relação à versão anterior:
      //   externo = plena (anel principal), interno = CC (anel de referência).
      datasets: [
        {
          label: outerLabel + ' (principal)',
          data: outerData,
          // Mesmo princípio visual do explosionChart:
          // estado-base translúcido + destaque mais intenso no hover.
          backgroundColor: backgroundColor.map(c => c + '99'),
          hoverBackgroundColor: backgroundColor,
          borderWidth: 1.5,
          // Cada qualidade usa a própria cor também na borda,
          // espelhando a leitura cromática do explosionChart.
          borderColor: backgroundColor,
          hoverBorderColor: backgroundColor.map(c => c),
          hoverBorderWidth: 2.5,
          hoverOffset: 20,
          weight: 0.65,
        },
        {
          label: innerLabel + ' (referência)',
          data: innerData,
          // Referência visual mais discreta; ao hover aproxima-se da
          // intensidade cromática do gráfico de explosão.
          backgroundColor: backgroundColor.map(c => c + '55'),
          hoverBackgroundColor: backgroundColor.map(c => c + 'CC'),
          borderWidth: 1.5,
          // O anel interno mantém a mesma identidade cromática da qualidade,
          // porém com preenchimento mais suave.
          borderColor: backgroundColor,
          hoverBorderColor: backgroundColor.map(c => c),
          hoverBorderWidth: 2.5,
          hoverOffset: 10,
          weight: 0.35,
        }
      ]

    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),

      // Hit-detection: 'nearest' + intersect:true cravam a fatia exata.
      // hoverOffset nos datasets dá o feedback visual de "afastamento"
      // ao passar o mouse; cutout 60% mantém o anel grosso (área de
      // hover generosa, sem zona morta no centro).
      interaction: UDX_INTERACTION.doughnut,
      events: UDX_EVENTS,
      onHover: udxOnHover,

      // Click em fatia → CustomEvent 'udx:slice-click' no canvas.
      // O app pode escutar para filtrar, navegar, etc.
      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const label = chart.data.labels?.[el.index];
        const value = chart.data.datasets?.[el.datasetIndex]?.data?.[el.index];
        chart.canvas.dispatchEvent(new CustomEvent('udx:slice-click', {
          detail: { label, value, datasetIndex: el.datasetIndex, index: el.index, source: 'effortDoughnut' },
          bubbles: true
        }));
      },

      plugins: {
        legend: {
          position: _lg.position,
          labels: {
            font: { size: _lg.fontSize, family: 'Poppins, sans-serif' }, padding: _lg.padding, boxWidth: _lg.boxWidth,
            filter: (item) => !/\(convergência\)$/.test(item.text)   // oculta as gêmeas (mesmas cores)
          },
          onClick: (e, legendItem, legend) => {
            const chart = legend.chart;
            const base  = legendItem.text;
            chart.data.datasets.forEach((ds, i) => {
              if (ds.label === base || ds.label === `${base} (convergência)`) {
                const meta = chart.getDatasetMeta(i);
                meta.hidden = meta.hidden === null ? !ds.hidden : null;
              }
            });
            chart.update();
          }
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          // Tooltip alinhado à identidade UDX (fundo azul profundo + borda rosa choque)
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor:      UDX_PALETTE.tooltipTitle,
          bodyColor:       UDX_PALETTE.tooltipBody,
          borderColor:     UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          opacity: 1,
          padding: 12,
          cornerRadius: 6,
          displayColors: true,
          boxPadding: 6,
          usePointStyle: true,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
              label: (context) => {
                const label = context.label || '';
                // Reverse lookup: context.label já foi renomeado pelo shortName;
                // effortPresenceRate usa a chave original do dado.
                // Aqui mapeamos de volta para encontrar a chave correta.
                const presenceLookupKey = Object.keys(data.global?.effortSummary ?? {})
                  .find(k => shortName(k) === label) ?? label;
                const value = context.raw || 0;
                const total = context.dataset.data.reduce((a, b) => a + b, 0);
                const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : 0;
                // dataset[0] = EXTERNO (sobreposição + subtipos), dataset[1] = INTERNO (sobreposição + pares)
                /*const ringName = context.datasetIndex === 0
                  ? ` Anel Externo · ${_innerSource}`
                  : ` Anel Interno · ${_innerSource}`;*/
                  const ringName = context.datasetIndex === 0
                  ? `Anel Externo`
                  : `Anel Interno`;
                const base = `${label} [ - ${ringName} - ]: (${percentage}%)`;

                const global = data.global || {};
                const impact = global.impactCounts || {};
                const density = global.densityCounts || {};        // NOVO: deve vir do calculator
                const pause = global.pauseEvents || {};            // NOVO: deve vir do calculator

                // ── Pares de sobreposição para este label ─────────────────────
                const _overlapTipSrc = Object.keys(_sem).length > 0 ? _sem
                                     : Object.keys(_rate).length > 0 ? _rate
                                     : null;

                const convergenceLines = _overlapTipSrc
                  ? Object.entries(_overlapTipSrc)
                      .filter(([k]) => k.split('|').includes(label))
                      .sort(([, a], [, b]) => b - a)
                      .filter(([, r]) => isRelevantOverlap(r))
                      .map(([k, r]) => {
                        const other = k.split('|').find(p => p !== label) ?? '';
                        return `  ${(r * 100).toFixed(1)}%  ${shortName(other)}`;
                      })
                  : [];

                // ── Anel interno (dataset[1]): retorna apenas pares — sem subtipos ───
                if (context.datasetIndex === 1) {
                  const overlapScore = (_innerPerLabel?.[label] ?? 0) * 100;
                  return [
                    base,
                    `── ${_innerSource} ──`,
                    ...(overlapScore > 0 ? [`  participação total: ${overlapScore.toFixed(1)}%`] : []),
                    ...(convergenceLines.length > 0
                      ? convergenceLines
                      : ['  (sem pares detectados)'])
                  ].filter(Boolean);
                }

                // ── Anel externo (dataset[0]): convergências + subtipos ──────────
                const overlapScore = (_innerPerLabel?.[label] ?? 0) * 100;
                /*const convergenceHeader = convergenceLines.length > 0
                  ? [`── ${_innerSource} · ${overlapScore.toFixed(1)}% participação ──`,
                     ...convergenceLines]
                  : [];*/
                  const convergenceHeader = convergenceLines.length > 0
                  ? [`── ${overlapScore.toFixed(1)}% de ${_innerSource} ──`,
                     ...convergenceLines]
                  : [];

                // Detalha subtipos apenas para Alto Impacto
                //if (label === 'Rápido/Explosivo' && data.global?.impactCounts) {
                if (label === 'Explosivo' && data.global?.impactCounts) {
                  const ic = data.global.impactCounts;

                  // Helper unificado de formatação de subtipos. Alinha labels a uma
                  // largura fixa e só exibe o detalhamento (esq/dir/duplo/etc.) quando
                  // ao menos um componente é > 0 — mantém o tooltip limpo.
                  const LABEL_WIDTH = 12;
                  const fmtSub = (lbl, base, parts = []) => {
                    const padded = `  ${lbl}:`.padEnd(LABEL_WIDTH + 3);
                    const detail = parts.filter(([, v]) => v > 0);
                    if (detail.length === 0) return `${padded} ${base ?? 0}`;
                    const inside = detail.map(([n, v]) => `${n}: ${v}`).join('  ');
                    return `${padded} ${base}  (${inside})`;
                  };

                    // ── NOVO: taxa de presença deste label ──
                    const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                    /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;

                  //return presenceLine ? [
                  return [
                    base,
                    fmtSub('socar', ic.punch, [['esq', ic.punchLeft], ['dir', ic.punchRight], ['duplo', ic.punchDouble]]),
                    fmtSub('furar', ic.thrust, [['esq', ic.thrustLeft], ['dir', ic.thrustRight], ['duplo', ic.thrustDouble]]),
                    fmtSub('cotovelada', ic.elbow, [['esq', ic.elbowLeft], ['dir', ic.elbowRight], ['duplo', ic.elbowDouble]]),
                    fmtSub('chutar', ic.kick, [['esq', ic.kickLeft], ['dir', ic.kickRight], ['duplo', ic.kickDouble]]),
                    fmtSub('joelhada', ic.knee, [['esq', ic.kneeLeft], ['dir', ic.kneeRight]]),
                    fmtSub('contração', ic.hit),
                    `                     `,
                    `── trajetória com efeito ──`,
                    fmtSub('chicotear', ic.whip, [['esq', ic.whipLeft], ['dir', ic.whipRight], ['duplo', ic.whipDouble]]),
                    fmtSub('cortar', ic.slash, [['esq', ic.slashLeft], ['dir', ic.slashRight], ['duplo', ic.slashDouble]]),
                    fmtSub('puxar', ic.pull, [['esq', ic.pullLeft], ['dir', ic.pullRight], ['duplo', ic.pullDouble]]),
                    /*fmtSub('furar', ic.thrust, [['esq', ic.thrustLeft], ['dir', ic.thrustRight], ['duplo', ic.thrustDouble]]),*/
                    /*fmtSub('arco', ic.arc, [['esq', ic.arcLeft], ['dir', ic.arcRight]]),*/
                    fmtSub('círculo', ic.circular, [['esq', ic.circularLeft], ['dir', ic.circularRight], ['duplo', ic.circularDouble]]),
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ]  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }
                // ─────────────────────────────────────────────
                // RÁPIDO
                // ─────────────────────────────────────────────
                if (label === 'Rápido') {

                  // ── NOVO: taxa de presença deste label ──
                  const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                  /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;

                  //return presenceLine ? [
                  // Fonte unificada de sub-tipos de Rápido: rapidShapeSummary
                  // (populado a partir de segmentData[seg].rapidShapeCounts, que
                  // é incrementado pelo bloco de sub-tipagem de Rápido no
                  // explosionCalculator, sem gate de jerk explosivo).
                  //
                  // ATENÇÃO: NÃO usar `impact` (impactCounts) aqui — impact é
                  // populado por classificação de Explosivo (isWhip, isSlash,
                  // isArc etc.) e conteria whips/arcs do envelope Explosivo,
                  // não do Rápido. Contaminação cruzada por engano seria
                  // reintroduzida.
                  const rs = data.global?.rapidShapeSummary ?? {};
                  const rapidFrames = global.rapidFlowCount ?? 0;
                  const shapedTotal = (rs.linear            ?? 0)
                                    + (rs.whip              ?? 0)
                                    + (rs.thrust            ?? 0)
                                    + (rs.arco              ?? 0)
                                    + (rs.circular          ?? 0)
                                    + (rs.pull              ?? 0)
                                    + (rs.chainWave         ?? 0)
                                    + (rs.zigzag            ?? 0)
                                    + (rs.chestPopRapid     ?? 0)
                                    + (rs.hipIsolationRapid ?? 0)
                                    // ── NOVOS SUBTIPOS SUSTENTADOS ──
                                    + (rs.swingAlternating  ?? 0)
                                    + (rs.translationRapid  ?? 0)
                                    + (rs.sustainedFlow     ?? 0);
                  // Breakdown por segmento — atribui "não sub-tipados" à origem
                  const segCounts = data.segmentData ?? {};
                  const rapidBySeg = {
                    head:       segCounts.head?.rapidShapeCounts?._framesEnteredRapid       ?? 0,
                    torso:      segCounts.torso?.rapidShapeCounts?._framesEnteredRapid      ?? 0,
                    hips:       segCounts.hips?.rapidShapeCounts?._framesEnteredRapid       ?? 0,
                    arms_left:  segCounts.arms_left?.rapidShapeCounts?._framesEnteredRapid  ?? 0,
                    arms_right: segCounts.arms_right?.rapidShapeCounts?._framesEnteredRapid ?? 0,
                    legs_left:  segCounts.legs_left?.rapidShapeCounts?._framesEnteredRapid  ?? 0,
                    legs_right: segCounts.legs_right?.rapidShapeCounts?._framesEnteredRapid ?? 0,
                  };
                  // Head não é subtipável por design; ele deve aparecer como
                  // "não sub-tipável" (categoria distinta de "não sub-tipado")
                  const nonSubtypableStructural = rapidBySeg.head;
                  const subtypableFrames = Object.entries(rapidBySeg)
                    .filter(([k]) => k !== 'head')
                    .reduce((s, [, v]) => s + v, 0);
                  const nonSubtypedResidual = Math.max(subtypableFrames - shapedTotal, 0);
                  
                  return [
                    base,
                    `  volume ponderado: ${global.effortSummary?.['Rápido'] ?? 0}`,
                    `  frames em fluxo: ${rapidFrames}`,
                    `                     `,
                    `── sub-tipos de membro ──`,
                    /*`  whip rápido:       ${rs.whip      ?? 0}`,
                    `  chainWave:         ${rs.chainWave ?? 0}`,
                    `  pull rápido:       ${rs.pull      ?? 0}`,
                    `  linear rápido:     ${rs.linear    ?? 0}`,
                    `  thrust rápido:     ${rs.thrust    ?? 0}`,
                    `  zigzag:            ${rs.zigzag    ?? 0}`,*/
                    `  arco rápido:       ${rs.arco      ?? 0}`,
                    `  circular rápido:   ${rs.circular  ?? 0}`,
                    `                     `,
                    `── sub-tipos de core ──`,
                    `  chestPop rápido:   ${rs.chestPopRapid     ?? 0}`,
                    `  hipIsolation ráp.: ${rs.hipIsolationRapid ?? 0}`,
                    `                     `,
                    `── sub-tipos sustentados ──`,
                    `  swing alternado:   ${rs.swingAlternating ?? 0}`,
                    `  translação:        ${rs.translationRapid ?? 0}`,
                    `  fluxo sustentado:  ${rs.sustainedFlow    ?? 0}`,
                    ...(rapidFrames > 0
                        ? (() => {
                            const unshaped = Math.max(rapidFrames - shapedTotal, 0);
                            const coverage = ((shapedTotal / rapidFrames) * 100).toFixed(0);
                            return [
                              `  não sub-tipados: ${unshaped} (transicionais)`,
                              `  cobertura gestual: ${coverage}%`
                            ];
                          })()
                        : []),
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ];  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }

                // ─────────────────────────────────────────────
                // PESADO / DENSO
                // ─────────────────────────────────────────────
                //if (label === 'Pesado/Denso-Alta Resistência') {
                if (label === 'Pesado') {
                  // ── NOVO: taxa de presença deste label ──
                  const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                  /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;

                  //return presenceLine ? [
                  // Fontes canônicas para sub-tipos de Pesado, com coalescing seguro
                  // em cada leitura para evitar NaN quando o payload não expõe algum
                  // dos ramos (densityCounts ou heavyShapeSummary).
                  const hs         = data.global?.heavyShapeSummary ?? {};
                  const dc         = density; // já é global.densityCounts || {}
                  const dynSum     = (dc.heavyPush      ?? 0)
                                   + (dc.heavyPull      ?? 0)
                                   + (dc.heavyIsometric ?? 0)
                                   + (dc.heavyDynamic   ?? 0);
                  const forearmSum = (hs.forearm_left_arco      ?? 0)
                                   + (hs.forearm_left_circular  ?? 0)
                                   + (hs.forearm_right_arco     ?? 0)
                                   + (hs.forearm_right_circular ?? 0);
                  const forelegsSum = (hs.forelegs_left_arco      ?? 0)
                                    + (hs.forelegs_left_circular  ?? 0)
                                    + (hs.forelegs_right_arco     ?? 0)
                                    + (hs.forelegs_right_circular ?? 0);
                  const shoulderSum = (hs.shoulder_left_isolation  ?? 0)
                                    + (hs.shoulder_right_isolation ?? 0);

                  return [
                    base,
                    /*`  volume ponderado: ${global.effortSummary?.['Pesado'] ?? 0}`,*/
                    /*`                     `,
                    `── sub-tipos dinâmicos ──`,*/
                    `  empurrar/resistir:            ${dc.heavyPush      ?? 0}`,
                    `  puxar/resistir:               ${dc.heavyPull      ?? 0}`,
                    `  isométrico (alta resistência):${dc.heavyIsometric ?? 0}`,
                    `  denso dinâmico:               ${dc.heavyDynamic   ?? 0}`,
                    /*`  ∑ sub-tipos dinâmicos:        ${dynSum}`,*/
                    `                     `,
                    `── trajetória com peso ──`,
                    `  sinuoso pesado:  ${hs.sinuoso  ?? 0}`,
                    `  circular pesado: ${hs.circular ?? 0}`,
                    `  body waves:     ${hs.bodyWave    ?? 0}`,
                    `  segment waves:  ${hs.segmentWave ?? 0}`,
                    ...((hs.segmentWave ?? 0) > 0
                        ? [
                            `  membros (EbD/DbD): ${hs.segmentWave_armLeft ?? 0}/${hs.segmentWave_armRight ?? 0}`
                            + `  (EpD/DpD): ${hs.segmentWave_legLeft ?? 0}/${hs.segmentWave_legRight ?? 0}`,
                          ]
                        : []),
                    `                     `,
                    `── torção axial (torso ↔ hips) ──`,
                    `  contra-rotação:  ${hs.torso_twistCounter  ?? 0}`,
                    `  rotação isolada: ${hs.torso_twistIsolated ?? 0}`,
                    // Isolamentos de ombro só aparecem se houver ao menos um evento —
                    // reduz ruído visual em vídeos onde não há esse tipo de gesto.
                    ...(shoulderSum > 0
                        ? [
                            `                     `,
                            `── isolamentos de ombro ──`,
                            `  ombros: (esq: ${hs.shoulder_left_isolation  ?? 0} dir: ${hs.shoulder_right_isolation ?? 0 })`
                            /*`  ombros esquerdo: ${hs.shoulder_left_isolation  ?? 0},
                            `  ombro direito:   ${hs.shoulder_right_isolation ?? 0}`,*/
                          ]
                        : []),
                    // Sub-segmento distal antebraço — arcos/circulares localizados,
                    // NÃO somados aos agregados 'arco pesado' / 'circular pesado'
                    // acima (heavyShapeSummary exclui sub-segmentos do agregado
                    // principal por design, para evitar dupla contagem com
                    // arms_left/right que compartilham keypoints).
                    ...(forearmSum > 0
                        ? [
                           /* `                     `,
                            `── distal antebraço ──`,*/
                            `  antebraço E arco/circ: ${hs.forearm_left_arco  ?? 0} / ${hs.forearm_left_circular  ?? 0}`,
                            `  antebraço D arco/circ: ${hs.forearm_right_arco ?? 0} / ${hs.forearm_right_circular ?? 0}`,
                            /*`  ∑ antebraço:           ${forearmSum}`,*/
                          ]
                        : []),
                    // Sub-segmento distal tíbia — mesma exclusão do agregado
                    // principal por compartilhar keypoints com legs_left/right.
                    ...(forelegsSum > 0
                        ? [
                            /*`                     `,
                            `── distal tíbia ──`,*/
                            `  tíbia E arco/circ: ${hs.forelegs_left_arco  ?? 0} / ${hs.forelegs_left_circular  ?? 0}`,
                            `  tíbia D arco/circ: ${hs.forelegs_right_arco ?? 0} / ${hs.forelegs_right_circular ?? 0}`,
                            /*`  ∑ tíbia:           ${forelegsSum}`,*/
                          ]
                        : []),
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ];  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }

                // ─────────────────────────────────────────────
                // FLUIDOS
                // ─────────────────────────────────────────────
                if (label === 'Fluidos') {
                  // ── NOVO: taxa de presença deste label ──
                  const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                  /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;

                  //return presenceLine ? [
                  return [
                    base,
                    //`  ondulações / arcos: ${impact.arc ?? 0}`,
                    `  sinuosos:   ${data.global?.fluidCounts?.sinuoso  ?? 0}`,
                    `  arcos:      ${data.global?.fluidCounts?.arco     ?? 0}`,
                    `  circulares: ${data.global?.fluidCounts?.circular ?? 0}`,
                    /*`  ∑ sin+arco+circ: ${(data.global?.fluidCounts?.sinuoso  ?? 0)
                                        + (data.global?.fluidCounts?.arco     ?? 0)
                                        + (data.global?.fluidCounts?.circular ?? 0)}`,*/
                    // body waves: ondulações corporais propagantes (eventos discretos,
                    // não duração) — distingue onda coordenada de ondulação local isolada.
                    // Body waves com breakdown por região quando há propagação em membros.
                    ...((() => {
                      const bw = data.global?.motionShapeSummary?.bodyWave ?? 0;
                      const bc = data.global?.motionShapeSummary?.bodyWaveByChain;
                      if (!bc || bw === 0) return [ `  body waves: ${bw}` ];
                      const limbs = (bc.armLeft ?? 0) + (bc.armRight ?? 0)
                                  + (bc.legLeft ?? 0) + (bc.legRight ?? 0);
                      return limbs > 0
                        ? [ `  body waves: ${bc.spine}  (corpo: ${bc.spine ?? 0})` ]
                        : [ `  body waves: ${bc.spine}` ];
                    })()),
                    ...((() => {
                    const bw = data.global?.motionShapeSummary?.bodyWave ?? 0;
                    const bc = data.global?.motionShapeSummary?.bodyWaveByChain;
                    if (!bc || bw === 0) return [ `  segments waves: ${bc}` ];
                    const limbs_ = (bc.armLeft ?? 0) + (bc.armRight ?? 0)
                                  + (bc.legLeft ?? 0) + (bc.legRight ?? 0);
                      return limbs_ > 0
                        ? [ `  segments waves: ${limbs_}  (membros: ${limbs_})` ]
                        : [ `  segments waves: ${limbs_}` ];
                    })()),
                    `                     `,
                    `── trajetória fluidas ──`,
                    `  chicotadas fluidas: ${impact.whip ?? 0}`,
                    `  fluxo encadeado: ${global.fluidFlowCount ?? 0}`,           // opcional
                    `  transições suaves: ${global.effortSummary?.['Fluidos'] ?? 0}`,
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ]  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }

                // ─────────────────────────────────────────────
                // LEVES
                // ─────────────────────────────────────────────
                if (label === 'Leves') {
                  // ── NOVO: taxa de presença deste label ──
                  const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                  /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;

                  //return presenceLine ? [
                  return [
                    base,
                    `  micro impulsos: ${global.effortSummary?.['Leves'] ?? 0}`,
                    `  deslocamentos suaves: ${impact.pull ?? 0}`,
                    `  suspensões leves: ${pause.micro ?? 0}`,
                    `  leveza com articulação: ${global.lightArticulationCount ?? 0}`,
                    `                     `,
                    `── trajetória leve ──`,
                    `  sinuoso leve:  ${data.global?.lightShapeSummary?.sinuoso  ?? 0}`,
                    `  arco leve:     ${data.global?.lightShapeSummary?.arco     ?? 0}`,
                    `  circular leve: ${data.global?.lightShapeSummary?.circular ?? 0}`,
                    `  ∑ sin+arco+circ:${(data.global?.lightShapeSummary?.sinuoso  ?? 0)
                                       + (data.global?.lightShapeSummary?.arco     ?? 0)
                                       + (data.global?.lightShapeSummary?.circular ?? 0)}`,
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ]  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }

                // ─────────────────────────────────────────────
                // MINIMALISTA
                // ─────────────────────────────────────────────
                if (label === 'Minimalista') {
                  // ── NOVO: taxa de presença deste label ──
                  const presenceRate = data.global?.effortPresenceRate?.[presenceLookupKey];
                  /*const presenceLine = presenceRate != null
                      ? `  Presença: ${presenceRate}% dos frames`
                      : null;*/
                      const presenceLine = presenceRate != null
                      ? `                                     `
                      : null;
                  
                  //return presenceLine ? [
                  return [
                    base,
                    `  micro articulações: ${global.effortSummary?.['Minimalista'] ?? 0}`,
                    `  pausas sutis: ${pause.micro ?? 0}`,
                    `  baixa amplitude sustentada: ${density.heavyIsometric ?? 0}`,
                    `  contenção expressiva: ${global.minimalistControlCount ?? 0}`,
                    ...(presenceLine != null ? [presenceLine] : [])];
                    //...convergenceHeader ]  // ← única linha adicionada por bloco de label ]
                    /*...(presenceLine ? [presenceLine] : []),
                    //...convergenceHeader      // ← novo
                  ] : base;*/
                }
                return base;
            }
          }
        },
        title: {
          display: true,
          text: [
            'Distribuição de Esforço Qualitativo',
            'externo: sobreposição + subtipos · interno: sobreposição + pares'
          ],
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        }
      },
      cutout: '60%' // Tamanho do buraco central (ajuste visual)
    }
  });

  _registerChart(effortDoughnutInstance);
  return effortDoughnutInstance;
}

// =============================================
// GRÁFICO DE OSCILAÇÕES COREOGRÁFICAS (RITMO)
// =============================================
let oscillationChartInstance = null;

export function renderOscillationChart(data, canvasId = 'oscillationChart') {
  if (!data?.oscillationData) {
    console.warn('⚠️ Dados de oscilação (ritmo) não encontrados');
    return null;
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (oscillationChartInstance) {
    oscillationChartInstance.destroy();
    oscillationChartInstance = null;
  }

  // Segmentos exibidos no gráfico de ritmo — cores da paleta UDX.
  // Convenção: braços em rosa/vermelho (calor), pernas em azul/roxo,
  // tronco/quadril em laranja/ciano (eixo), cabeça em laranja claro.
  const segmentConfig = [
    { key: 'arms',       label: 'Braços',     color: UDX_PALETTE.bloodRed                  },
    { key: 'arms_left',  label: 'Braço Esq.', color: UDX_PALETTE.primaryHot, hidden: true  },
    { key: 'arms_right', label: 'Braço Dir.', color: UDX_PALETTE.primary,    hidden: true  },
    { key: 'legs',       label: 'Pernas',     color: UDX_PALETTE.accentBlue                },
    { key: 'legs_left',  label: 'Perna Esq',  color: UDX_PALETTE.accent,     hidden: true  },
    { key: 'legs_right', label: 'Perna Dir',  color: UDX_PALETTE.bgMid,      hidden: true  },
    { key: 'torso',      label: 'Tronco',     color: UDX_PALETTE.cyan                      },
    { key: 'hips',       label: 'Quadril',    color: UDX_PALETTE.orange                    },
    { key: 'head',       label: 'Cabeça',     color: UDX_PALETTE.orangeLight, hidden: true }
  ];

  const datasets = [];
  let maxTime = 0;

  segmentConfig.forEach(({ key, label, color, hidden }) => {
    const segData = data.oscillationData[key];
    if (!segData?.oscillationSeries?.length) return;

    const points = segData.oscillationSeries.map(p => ({
      x:           p.time,
      y:           p.oscillationScore,
      impulse:     p.impulse,
      decay:       p.decay,
      articulation:p.articulation
    }));
    const segMax = Math.max(...points.map(p => p.x));
    if (segMax > maxTime) maxTime = segMax;

    datasets.push({
      label,
      data: points,
      borderColor: color,
      backgroundColor: color + '18',
      tension: 0.3,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      fill: false,
      hidden: hidden ?? false
    });
  });

  // Série de velocidade global como referência de ritmo (eixo y secundário)
  if (data.intensitySeries?.timestamp?.length) {
    const velocityPoints = data.intensitySeries.timestamp.map((t, i) => ({
      x: parseFloat(t.toFixed(3)),
      y: parseFloat((data.intensitySeries.smoothedGlobal[i] ?? 0).toFixed(4))
    }));

    datasets.push({
      label: 'Velocidade Global (referência)',
      data: velocityPoints,
      borderColor: UDX_PALETTE.primaryHot,
      backgroundColor: _alpha(UDX_PALETTE.primaryHot, '14'),
      tension: 0.4,
      borderWidth: 1.5,
      borderDash: [4, 3],
      pointRadius: 0,
      fill: false,
      yAxisID: 'y1',
      hidden: false
    });
  }

  // Converte segundos para milissegundos (epoch base arbitrária) compatível com time scale
  // O Chart.js 'time' scale requer valores numéricos em ms ou objetos Date
  const toMs = (sec) => sec * 1000;

  // Re-mapeia todos os datasets para usar x em milissegundos
  /*datasets.forEach(ds => {
    ds.data = ds.data.map(p => ({ x: toMs(p.x), y: p.y }));
  });*/
  datasets.forEach(ds => {
    ds.data = ds.data.map(p => ({
      x:            toMs(p.x),
      y:            p.y,
      impulse:      p.impulse,
      decay:        p.decay,
      articulation: p.articulation
    }));
  });

  // === Responsividade UDX ===
  const _f = getChartFonts(), _lg = getLegendCfg('top'), _pad = getTitlePadding(), _mt = getMaxTicks();

  oscillationChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),

      // Time series: mode:'index' + axis:'x' faz uma linha vertical
      // varrer o tempo e mostrar TODOS os datasets no mesmo timestamp.
      // intersect:false elimina o requisito de cravar o ponto — o
      // tooltip aparece em qualquer posição X dentro do canvas.
      interaction: UDX_INTERACTION.lineTime,
      events: UDX_EVENTS,
      onHover: udxOnHover,

      // Click em um ponto → CustomEvent 'udx:point-click' com timestamp
      // em segundos (já desconvertido de ms → s). Útil para "seek" no
      // vídeo, alinhando o playhead à oscilação clicada.
      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const ds = chart.data.datasets?.[el.datasetIndex];
        const pt = ds?.data?.[el.index];
        const timeSec = pt?.x != null ? pt.x / 1000 : null;  // x está em ms
        chart.canvas.dispatchEvent(new CustomEvent('udx:point-click', {
          detail: {
            datasetLabel: ds?.label,
            timeSec,
            score: pt?.y,
            impulse: pt?.impulse,
            decay: pt?.decay,
            articulation: pt?.articulation,
            source: 'oscillationChart'
          },
          bubbles: true
        }));
      },

      // Cruz vertical (Chart.js usa nativo via interaction.mode:'index')
      hover: { mode: 'index', intersect: false, axis: 'x' },

      plugins: {
        title: {
          display: true,
          text: 'Score de Frase Coreográfica',
          font: { size: _f.title, weight: 'bold', family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        },
        legend: {
          position: _lg.position,
          labels: { font: { size: _lg.fontSize, family: 'Poppins, sans-serif' }, padding: _lg.padding, boxWidth: _lg.boxWidth }
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          mode: 'index',
          intersect: false,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
            title: (items) => {
              if (!items.length) return '';
              //const sec = (items[0].parsed.x / 1000).toFixed(2);
              //return `Tempo: ${sec}s`;
              const relSec  = items[0].parsed.x / 1000;
              const offset  = data.analysisOffsetTime ?? 0;
              const absSec  = relSec + offset;
              // Se há offset (trecho selecionado), mostra ambos os tempos.
              // Se o vídeo foi processado completo (offset=0), mostra só o absoluto.
              return offset > 0
                ? `Tempo: ${relSec.toFixed(2)}s (vídeo: ${absSec.toFixed(2)}s)`
                : `Tempo: ${relSec.toFixed(2)}s`;
            },
            label: (ctx) => {
              if (ctx.dataset.yAxisID === 'y1') {
                return `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(3)} u/s`;
              }
              // Decompõe o score de frase no tooltip para leitura coreográfica
              const raw = ctx.raw;
              const impulseVal      = raw?.impulse      != null ? (raw.impulse * 100).toFixed(0)      + '%' : '—';
              const decayVal        = raw?.decay        != null ? raw.decay.toFixed(3)                      : '—';
              const articulationVal = raw?.articulation != null ? (raw.articulation * 100).toFixed(1) + '%' : '—';
              return [
                `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(3)}`,
                `  Ataque: ${impulseVal}  Decaimento: ${decayVal}  Articulação: ${articulationVal}`
              ];
            }
          }
        }
      },
      scales: {
        x: {
          type: 'time',
          time: {
            unit: 'second',
            // Exibe no formato "Xs" — ex: "3.5s"
            displayFormats: { second: 's.S[s]' },
            tooltipFormat: 's.S[s]'
          },
          adapters: {
            date: {} // usa o adapter padrão (chartjs-adapter-date-fns ou luxon se disponível)
          },
          title: { display: true, text: 'Tempo (s)', font: { size: _f.axis, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted },
          min: 0,
          max: maxTime > 0 ? toMs(parseFloat(maxTime.toFixed(2))) : undefined,
          grid: { color: UDX_PALETTE.gridLine },
          ticks: {
            maxTicksLimit: _mt,
            font: { size: _f.tick, family: 'Poppins, sans-serif' },
            color: UDX_PALETTE.textMuted,
            // Formata os ticks como "Xs" independente do adapter
            callback: function(value) {
              const sec = value / 1000;
              return sec.toFixed(1) + 's';
            }
          }
        },
        y: {
          title: { display: true, text: 'Score de Oscilação (Ritmo)', font: { size: _f.axis, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted },
          min: 0,
          position: 'left',
          grid: { color: UDX_PALETTE.gridLine },
          ticks: { font: { size: _f.tick, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted }
        },
        y1: {
          title: { display: true, text: 'Velocidade (u/s)', font: { size: _f.axis, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted },
          min: 0,
          position: 'right',
          grid: { drawOnChartArea: false },
          ticks: { font: { size: _f.tick, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted }
        }
      }
    }
  });

  _registerChart(oscillationChartInstance);
  return oscillationChartInstance;
}


// ────────────────────────────────────────────────
// GRÁFICO RADAR: ESFORÇO QUALITATIVO EM PERCENTUAL (VERSÃO CORRIGIDA)
// ────────────────────────────────────────────────
let effortRadarInstance = null;

export function renderEffortRadar(data, canvasId = 'effortRadarChart') {
  if (!data.global.effortSummary || !data.segments) {
    console.warn('Dados insuficientes para o radar');
    console.log(data.global.effortSummary +' '+data.segments)
    return null;
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (effortRadarInstance) {
    effortRadarInstance.destroy();
    effortRadarInstance = null;
  }

  // Labels finais desejadas
  const effortLabels = [
      'Explosivo',
      'Rápido',
      'Pesado',
      'Fluidos',
      'Leves',
      'Minimalista'
  ];

  // ── FONTE DE DADOS: mesma cascata do anel externo de effortDoughnutChart ────
  // P1 overlapSemantic  → convergência genuína (baseline descontado)
  // P2 overlapRate      → taxa bruta de co-ocorrência
  // P3 effortPercentages→ potencial P(A)×(1−P(A)), sempre disponível
  // A normalização percentual (÷ soma × 100) garante a mesma proporção visual
  // exibida pelas fatias do anel externo.
  const _sem_r  = data.global?.overlapSemantic   ?? {};
  const _rate_r = data.global?.overlapRate       ?? {};
  const _pcts_r = data.global?.effortPercentages ?? {};

  function _pairSum(pairMap, lbl) {
    return Object.entries(pairMap)
      .filter(([k]) => k.split('|').includes(lbl))
      .reduce((s, [, v]) => s + v, 0);
  }

  // Mapeia chaves originais do effortSummary para labels simplificados —
  // mesmo mapeamento do effortDoughnutChart, necessário para o lookup do P3.
  function _shortNameR(s) {
    if (!s || typeof s !== 'string') return s;
    if (s === 'Rápido/Explosivo')              return 'Explosivo';
    if (s === 'Pesado/Denso-Alta Resistência') return 'Pesado';
    return s;
  }

  // Total de frames classificados — denominador para P3 via effortSummary
  const _effTotal = Object.values(data.global.effortSummary ?? {})
                      .reduce((a, b) => a + b, 0) || 1;

  // Cascata por label — cada label resolve independentemente P1→P2→P3.
  // A lógica anterior era tudo-ou-nada: se qualquer label tinha valor em P1,
  // todos ficavam em P1, inclusive os com valor 0 (ex: Fluidos sem pares de overlap).
  // Isso colocava o ponto de Fluidos no centro do radar, impossibilitando o hover.
  let _overlapPerLabel = {};
  let _sourcesUsed     = new Set();

  effortLabels.forEach(lbl => {
    const p1 = _pairSum(_sem_r, lbl);
    if (p1 > 0) {
      _overlapPerLabel[lbl] = p1;
      _sourcesUsed.add('semântica');
      return;
    }
    const p2 = _pairSum(_rate_r, lbl);
    if (p2 > 0) {
      _overlapPerLabel[lbl] = p2;
      _sourcesUsed.add('taxa');
      return;
    }
    
    // `.find` devolvia só a PRIMEIRA chave colapsante: com 'Rápido/Explosivo'
    // e 'Explosivo' coexistindo, metade da massa era descartada. Soma todas.
    const _rawCount    = Object.entries(data.global.effortSummary ?? {})
                           .reduce((s, [k, v]) => (_shortNameR(k) === lbl ? s + (Number(v) || 0) : s), 0);
    const pA           = _rawCount / _effTotal;
    _overlapPerLabel[lbl] = pA * (1 - pA);
    _sourcesUsed.add('potencial');
  });

  // Label do título reflete a(s) fonte(s) efetivamente usadas
  const _radarSource = _sourcesUsed.has('semântica') ? ' Taxa Percentual '
                     : _sourcesUsed.has('taxa')      ? 'Taxa de sobreposição'
                     :                                 'Potencial de sobreposição';

  // Normaliza para percentual proporcional — mesma escala das fatias do anel externo
  const _overlapTotal = Object.values(_overlapPerLabel).reduce((s, v) => s + v, 0) || 1;
  const globalPercent = effortLabels.map(lbl =>
    (_overlapPerLabel[lbl] / _overlapTotal) * 100
  );

  // Cálculo do máximo percentual (para ajustar a escala)
  const maxPercent = Math.max(...globalPercent, 5); // mínimo 5% para não ficar muito apertado

  // Cores do radar — versão "cheia" e versão atenuada (quando subtipos aparecem).
  // Mesma ordem semântica do effortDoughnut: Explosivo, Pesado, Rápido,
  // Pose/Explosivo intenso, Fluidos, Leves.
  const backgroundColors = [
    _alpha(UDX_PALETTE.bloodRed,   '30'),
    _alpha(UDX_PALETTE.accentDeep, '30'),
    _alpha(UDX_PALETTE.orange,     '30'),
    _alpha(UDX_PALETTE.accent,     '30'),
    _alpha(UDX_PALETTE.accentBlue, '30'),
    _alpha(UDX_PALETTE.cyan,       '30')
  ];
  // Versão atenuada — ativada quando qualquer subtipo se torna visível
  const backgroundColorsLight = [
    _alpha(UDX_PALETTE.bloodRed,   '10'),
    _alpha(UDX_PALETTE.accentDeep, '10'),
    _alpha(UDX_PALETTE.orange,     '10'),
    _alpha(UDX_PALETTE.accent,     '10'),
    _alpha(UDX_PALETTE.accentBlue, '10'),
    _alpha(UDX_PALETTE.cyan,       '10')
  ];
  const borderColors = [
    UDX_PALETTE.bloodRed,
    UDX_PALETTE.accentDeep,
    UDX_PALETTE.orange,
    UDX_PALETTE.accent,
    UDX_PALETTE.accentBlue,
    UDX_PALETTE.cyan
  ];

  // Datasets principais — fonte: mesma do anel externo do effortDoughnutChart
  const datasets = [{
    label: `${_radarSource} (%)`,
    data: globalPercent,
    backgroundColor: backgroundColors,
    borderColor: borderColors,
    borderWidth: 3.5,
    pointBackgroundColor: borderColors,
    pointBorderColor: '#ffffff',
    pointRadius: 5,
    pointHoverRadius: 8,
    fill: true
  }];

  // Datasets por segmento (também em percentual) — paleta UDX por segmento corporal
  const segmentOrder = ['head', 'torso', 'hips', 'arms', 'legs'];
  const segmentPalette = {
    head:  UDX_PALETTE.bloodRed,
    torso: UDX_PALETTE.cyan,
    hips:  UDX_PALETTE.orange,
    arms:  UDX_PALETTE.primaryHot,
    legs:  UDX_PALETTE.accentBlue
  };

  segmentOrder.forEach(seg => {
    const counts = data.segments[seg]?.effortCounts || {};
    const totalSeg = Object.values(counts).reduce((a, b) => a + b, 0) || 1;

    const segPercent = effortLabels.map(label => {
      return ((counts[label] || 0) / totalSeg) * 100;
    });

    if (segPercent.some(v => v > 0)) {
      datasets.push({
        label: seg.charAt(0).toUpperCase() + seg.slice(1) + ' (%)',
        data: segPercent,
        backgroundColor: segmentPalette[seg] + '20',
        borderColor: segmentPalette[seg] + 'CC',
        borderWidth: 2,
        pointRadius: 3,
        pointHoverRadius: 6,
        hidden: true
      });
    }
  });

  // === Responsividade UDX ===
  const _f  = getChartFonts(), _lg = getLegendCfg('top'), _pad = getTitlePadding();
  const _pt = getPointSize();

  // Aplica raio responsivo aos datasets já construídos
  datasets.forEach((ds, idx) => {
    if (idx === 0) {
      ds.borderWidth      = _f.title >= 15 ? 3.5 : 2.5;
      ds.pointRadius      = _pt.radius;
      ds.pointHoverRadius = _pt.hover;
    } else {
      ds.pointRadius      = Math.max(2, _pt.radius - 2);
      ds.pointHoverRadius = Math.max(4, _pt.hover - 2);
    }
  });

  // Criação do gráfico
  effortRadarInstance = new Chart(canvas.getContext('2d'), {
    type: 'radar',
    data: {
      labels: effortLabels,
      datasets: datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'point',   // encontra o ponto mais próximo independente da posição no canvas
        intersect: false   // dispara hover mesmo fora do polígono preenchido
      },
      plugins: {
        // DEPOIS:
        legend: {
          position: _lg.position,
          labels: {
            font: { size: _lg.fontSize, family: 'Poppins, sans-serif' },
            padding: _lg.padding,
            boxWidth: _lg.boxWidth
            // filtro removido: subtipos agora aparecem na legenda e podem ser alternados
          },
          onClick(e, legendItem, legend) {
            // Comportamento padrão do Chart.js (toggle de visibilidade do dataset)
            Chart.defaults.plugins.legend.onClick.call(this, e, legendItem, legend);

            const chart = legend.chart;

            // Verifica o estado real de visibilidade após o toggle (via metadata)
            const anySubtypeVisible = chart.data.datasets
              .slice(1)                             // ignora dataset global (índice 0)
              .some((_, relIdx) => !chart.getDatasetMeta(relIdx + 1).hidden);

            // Reduz opacidade do global quando subtipos aparecem; restaura quando somem
            chart.data.datasets[0].backgroundColor = anySubtypeVisible
              ? backgroundColorsLight
              : backgroundColors;

            chart.update('none'); // refresh sem animação
          }
        },
        title: {
          display: true,
          text: [
            'Esforço Qualitativo – Distribuição Proporcional',
            `fonte: ${_radarSource} · alinhado ao anel externo do doughnut`
          ],
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          mode: 'index',
          intersect: false,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
            label: function(context) {
              const level = context.dataset.label;   // inclui "(convergência)" nas gêmeas
              const value = context.raw;
              if (!value) return null;                // esconde zeros — reduz ruído com 12 datasets
              return [`${level}: ${value}`];
            },
          }
        }
      },
      scales: {
        r: {
          angleLines: { color: UDX_PALETTE.gridLineMid },
          grid:       { color: UDX_PALETTE.gridLine    },
          suggestedMin: 0,
          max: Math.ceil(maxPercent * 1.10 / 5) * 5, // escala arredondada
          ticks: {
            stepSize: 10,
            callback: value => value + '%',
            font: { size: _f.tick, family: 'Poppins, sans-serif' },
            backdropColor: 'transparent',
            color: UDX_PALETTE.textMuted
          },
          pointLabels: {
            font: { size: _f.legend, family: 'Poppins, sans-serif' },
            padding: _lg.padding,
            color: UDX_PALETTE.text
          }
        }
      }
    }
  });

  _registerChart(effortRadarInstance);
  return effortRadarInstance;
}

// =============================================
// GRÁFICO DE SOBREPOSIÇÕES DE ESFORÇO
// =============================================
let overlapChartInstance = null;

export function renderOverlapChart(data, canvasId = 'overlapChart') {
  console.log(data)
  
  //console.log(data.global.overlapRate +' '+data.segments)
  const shapeSummary = data?.global?.motionShapeSummary;
  if (!shapeSummary) {
    console.warn('Dados de forma/espaço (motionShapeSummary) não encontrados');
    return null;
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (overlapChartInstance) {
    overlapChartInstance.destroy();
    overlapChartInstance = null;
  }
const categoryLabels = [
    'Sinuosos', 'Estacados', 'Circulares', 'Lineares',
    'Expansivos', 'Comprimidos', 'Multi-nível',
    'Suaves', 'Fortes', 'Denso'
  ];
  const categoryKeys = [
    'sinuoso', 'estacado', 'circular', 'linear',
    'expansivo', 'comprimido', 'multiNivel',
    'suave', 'forte', 'denso'
  ];
  const values = categoryKeys.map(k => shapeSummary[k] ?? 0);
  const maxVal = Math.max(...values, 5);
  //const xAxisMax = Math.ceil(maxVal * 1.12 / 5) * 5;
  //DEPOIS  
  const xAxisMax = Math.ceil(maxVal * 1.10 / 5) * 5 || 5; // arredonda para múltiplo de 5s


  // === Responsividade UDX ===
  const _f = getChartFonts(), _lg = getLegendCfg('top'), _pad = getTitlePadding();

  overlapChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: categoryLabels,
      datasets: [{
        label: 'Duração estimada (s)',
        data: values,
        backgroundColor: _alpha(UDX_PALETTE.accent, '44'),
        borderColor:     UDX_PALETTE.accent,
        borderWidth: 2,
        borderRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),
      indexAxis: 'y',

      // Bar horizontal: o eixo de categoria é Y. axis:'y' garante que o
      // Chart.js procure a barra pela coordenada Y do mouse (varrendo
      // linhas), em vez do default 'x' que daria falsa-detecção.
      interaction: UDX_INTERACTION.barHorizontal,
      events: UDX_EVENTS,
      onHover: udxOnHover,

      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const label = chart.data.labels?.[el.index];
        const value = chart.data.datasets?.[el.datasetIndex]?.data?.[el.index];
        chart.canvas.dispatchEvent(new CustomEvent('udx:bar-click', {
          detail: { label, value, index: el.index, source: 'overlapChart' },
          bubbles: true
        }));
      },

      plugins: {
        legend: { position: _lg.position, labels: { font: { size: _lg.fontSize, family: 'Poppins, sans-serif' }, padding: _lg.padding, boxWidth: _lg.boxWidth } },
        title: {
          display: true,
          text: 'Perfil de Forma e Qualidade do Movimento (tempo em segundos)',
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
            label: (ctx) => `  ${ctx.raw.toFixed(1)}s`
          }
        }
      },
      scales: {
        x: {
          min: 0, max: xAxisMax,
          title: { display: true, text: 'Duração (s)', font: { size: _f.axis, family: 'Poppins, sans-serif' }, color: UDX_PALETTE.textMuted },
          grid: { color: UDX_PALETTE.gridLine },
          ticks: { color: UDX_PALETTE.textMuted, font: { size: _f.tick, family: 'Poppins, sans-serif' } }
        },
        y: {
          grid: { color: UDX_PALETTE.gridLine },
          ticks: { color: UDX_PALETTE.text, font: { size: _f.tick, family: 'Poppins, sans-serif' } }
        }
      }
    }
  });

  _registerChart(overlapChartInstance);
  return overlapChartInstance;

}

// =============================================
// GRÁFICO DE FUNDAMENTOS — PRESENÇA NO TRECHO
// =============================================
// Consome data.global.fundamentalsReport — o objeto retornado por
// FundamentalsDetector.getReport() (módulo fundamentalsDetector.js).
// Também aceita, no lugar de `data`, um report já obtido (chave inequívoca:
// `byFundamental`) — útil para atualizar o gráfico sob um sub-range obtido
// por data.global.fundamentalsDetector.getReport({startSec, endSec}).
//
// Renderiza bar horizontal simples: 6 fundamentos no eixo Y, uma barra
// por fundamento colorida pela faixa de presença (dominante/frequente/
// ocasional/esporádico/ausente) resolvida pela densidade temporal.
//
// Terceiro argumento `metric` — escolhe o que a barra mede:
//   'density'   (default) — fração do trecho em que o fundamento está ativo (0..1)
//   'activeSec'           — segundos ativos
//   'events'              — contagem de eventos discretos (com cooldown)
//
// Não altera renderOverlapChart nem qualquer estado pré-existente.
let fundamentalsChartInstance = null;

export function renderFundamentalsChart(dataOrReport, canvasId = 'fundamentalsChart', metric = 'density') {
  // Aceita tanto o payload completo (data.global.fundamentalsReport) quanto
  // o report puro. `byFundamental` é a chave inequívoca do report.
  const report = dataOrReport?.byFundamental
    ? dataOrReport
    : dataOrReport?.global?.fundamentalsReport;

  if (!report || !report.byFundamental) {
    console.warn('renderFundamentalsChart: report de fundamentos não encontrado (esperado data.global.fundamentalsReport ou report direto).');
    return null;
  }
  const validMetrics = new Set(['density', 'activeSec', 'events']);
  if (!validMetrics.has(metric)) {
    console.warn(`renderFundamentalsChart: metric inválido "${metric}" — usando "density".`);
    metric = 'density';
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (fundamentalsChartInstance) {
    fundamentalsChartInstance.destroy();
    fundamentalsChartInstance = null;
  }

  // ── Rótulos, chaves e cores ──────────────────────────────────────────────
  // Rodada 5.1 — 'linear' incluído (Rodada 3 do detector: dominance ≥
  // linearDominance E ZCR ≤ linearZcrMax, opera em SEGS_LINEAR). Sem esta
  // entrada, report.byFundamental.linear era gerado mas nunca plotado.
  const fundamentalsKeys = [
  'pulsos', 'balancos', 'circulares', 'ondulacoes', 'isolacoes', 'caminhadas', 'linear', 'torcoes'
  ];
  const fundamentalsLabels = [
    'Pulsos', 'Balanços', 'Circulares', 'Ondulações', 'Isolações', 'Caminhadas', 'Lineares', 'Torções'
  ];

  // Paleta própria das faixas de PRESENÇA — NÃO reutiliza levelColors do
  // sistema de esforço (autonomia do detector). Gradação da mais forte
  // (dominante) para a mais fraca (ausente), preservando semântica visual.
  const presenceColors = {
    dominante:  UDX_PALETTE.bloodRed,
    frequente:  UDX_PALETTE.orange,
    ocasional:  UDX_PALETTE.accent,
    esporadico: UDX_PALETTE.accentBlue,
    ausente:    UDX_PALETTE.textMuted
  };

  // ── Extração de valores por fundamento ──────────────────────────────────
  const rows = fundamentalsKeys.map((f, i) => {
    const entry = report.byFundamental[f] ?? null;
    let value = 0;
    if (entry) {
      if      (metric === 'density')   value = Number(entry.density)   || 0;
      else if (metric === 'activeSec') value = Number(entry.activeSec) || 0;
      else                             value = Number(entry.events)    || 0;
    }
        return {
      key: f,
      label: fundamentalsLabels[i],
      value,
      presence: entry?.presence ?? 'ausente',
      rotulo:   entry?.rotulo   ?? 'ausente',
      density:  Number(entry?.density) || 0,
      activeSec: Number(entry?.activeSec) || 0,
      events:   Number(entry?.events) || 0,
      bySegment: entry?.bySegment ?? null,
      // Rodada 5.1 — bySubtype e hasSubtypes propagados: o afterBody consumia
      // row.bySubtype (l. ~2714) que nunca era populado, invalidando o
      // breakdown percentual por subtipo de pulsos/caminhadas/isolações/
      // ondulações. Agora o tooltip enxerga o breakdown fino do detector.
      hasSubtypes: Boolean(entry?.hasSubtypes),
      bySubtype:   entry?.bySubtype ?? null
    };
  });

  // Formatação e teto do eixo por metric
  let unitLong, formatValue, xAxisMax;
  if (metric === 'density') {
    unitLong    = 'Densidade no trecho (fração de 0 a 1)';
    formatValue = v => `${(v * 100).toFixed(1)}%`;
    xAxisMax    = 1;
  } else if (metric === 'activeSec') {
    unitLong    = 'Tempo ativo (s)';
    formatValue = v => `${v.toFixed(1)}s`;
    const maxV  = Math.max(...rows.map(r => r.value), 1);
    xAxisMax    = Math.ceil(maxV * 1.10 / 5) * 5 || 5;
  } else {
    unitLong    = 'Eventos (contagem)';
    formatValue = v => `${Math.round(v)}`;
    const maxV  = Math.max(...rows.map(r => r.value), 1);
    xAxisMax    = Math.max(1, Math.ceil(maxV * 1.10));
  }

  // ── Dataset único: barras coloridas por faixa de presença ────────────────
  const dataset = {
    label: 'Presença',
    data: rows.map(r => r.value),

    // Linguagem visual espelhada do explosionChart:
    // base translúcida, contorno cromático e preenchimento mais forte no hover.
    backgroundColor: rows.map(r => (presenceColors[r.presence] || presenceColors.ausente) + '55'),
    hoverBackgroundColor: rows.map(r => (presenceColors[r.presence] || presenceColors.ausente) + '99'),
    borderColor: rows.map(r => (presenceColors[r.presence] || presenceColors.ausente)),
    hoverBorderColor: '#ffffff',
    borderWidth: 1.5,
    hoverBorderWidth: 2,
    borderDash: [4, 3],
    borderRadius: 3,
    borderSkipped: false
  };

  // ── Responsividade UDX ───────────────────────────────────────────────────
  const _f = getChartFonts(), _lg = getLegendCfg('top'), _pad = getTitlePadding();

  // Título espelha o range efetivamente relatado pelo detector.
  const rng = report.meta?.range;
  const rangeTag = rng
    ? ` — trecho ${rng.startSec.toFixed(2)}s → ${rng.endSec.toFixed(2)}s (${rng.durationSec.toFixed(2)}s)`
    : '';
  const titleByMetric = {
    density:   'Fundamentos de Movimento — Densidade de Presença',
    activeSec: 'Fundamentos de Movimento — Tempo Ativo',
    events:    'Fundamentos de Movimento — Eventos Discretos'
  };

  fundamentalsChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: { labels: fundamentalsLabels, datasets: [dataset] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),
      indexAxis: 'y',
      // Mesmo feedback de interação do explosionChart:
      // hover/touch atua sobre a barra efetivamente apontada.
      interaction: { mode: 'nearest', intersect: true, axis: 'y' },
      events: UDX_EVENTS,
      onHover: udxOnHover,

      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const row = rows[el.index];
        chart.canvas.dispatchEvent(new CustomEvent('udx:bar-click', {
          detail: {
            label: row.label, presence: row.presence, value: row.value,
            metric, index: el.index, source: 'fundamentalsChart'
          },
          bubbles: true
        }));
      },

      plugins: {
        // Legenda customizada: mostra a paleta de faixas de PRESENÇA, não o
        // dataset (que é único). Cada item é informativo, sem toggle de série.
        legend: {
          position: _lg.position,
          labels: {
            font: { size: _lg.fontSize, family: 'Poppins, sans-serif' },
            padding: _lg.padding,
            boxWidth: _lg.boxWidth,
            color: UDX_PALETTE.text,
            // fontColor explícito em cada item — evita queda para o default preto
            // do Chart.js quando labels.color não é herdado dentro de generateLabels.
            // Labels ('dominante'…'ausente') permanecem inalterados (paleta original
            // dos swatches preservada em presenceColors).
            generateLabels: () => (
              ['dominante', 'frequente', 'ocasional', 'esporadico', 'ausente'].map(id => ({
                text: id,
                fillStyle:   presenceColors[id] + '55',
                strokeStyle: presenceColors[id],
                fontColor:   UDX_PALETTE.text,
                lineWidth: 1.5,
                hidden: false
              }))
            )
          },
          onClick: () => {}   // legenda informativa — sem toggle
        },
        title: {
          display: true,
          text: (titleByMetric[metric] || titleByMetric.density) + rangeTag,
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        },
        tooltip: {
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
            title: (items) => items?.[0]?.label ?? '',
            label: (ctx) => {
              const row = rows[ctx.dataIndex];
              return `  ${formatValue(row.value)}  (${row.rotulo})`;
            },
                        // Sincronização com fundamentalsDetector — cobre os 48 subtipos
            // atuais (rodadas B4–B10). Linguagem simplificada para usuários
            // sem vocabulário técnico. Agrupamentos:
            //   • isolações: 5 categorias (axial / membros sustentados / hit /
            //     angular / base estável) — 30 subtipos agregados.
            //   • ondulações: 3 linhas SEM lateralidade — body wave axial,
            //     cadeia sequencial em membro (esq+dir agrupados), segmentos.
            //   • balanços: aterrado / suspenso (subtipos B5).
            //   • demais: pulsos/caminhadas/torções simplificados; circulares
            //     e linear seguem por segmento (não têm subtipos).
            afterBody: (items) => {
              const row = rows[items[0].dataIndex];
              const parts = [
                `Presença no trecho: ${(row.density * 100).toFixed(1)}%`,
                `Tempo ativo: ${row.activeSec.toFixed(1)}s`,
                `Ocorrências: ${row.events}`
              ];
              
              const fmtPct = v => `${(Number(v) || 0).toFixed(1)}%`;

              // Deriva shares a partir de pares [nome, valor].
              // Ordena decrescente por percentual para leitura imediata do dominante.
              // Omite entradas com 0% quando pelo menos uma > 0, mantendo o tooltip enxuto.
              const derive = pairs => {
                const total = pairs.reduce((s, [, v]) => s + (Number(v) || 0), 0);
                const shares = pairs.map(([nome, v]) => [
                  nome,
                  total > 0 ? ((Number(v) || 0) / total) * 100 : 0
                ]);
                const anyPositive = shares.some(([, p]) => p > 0);
                return (anyPositive ? shares.filter(([, p]) => p > 0) : shares)
                  .sort((a, b) => b[1] - a[1]);
              };

              // Sub-fundamento (subtipo) — precedência sobre bySegment.
              const bySub = row.bySubtype;
              let breakdown = null;
              const breakdownTitle = '— Detalhamento —';

              // Helper: soma activeSec de uma LISTA de subtipos (agregação por
              // categoria). Subtipos ausentes ou zerados retornam 0. Usado nos
              // grupos de isolações (5 categorias) e ondulações (3 grupos).
              const sumOf = (subList) => {
                if (!bySub) return 0;
                let s = 0;
                for (const sub of subList) s += Number(bySub[sub]?.activeSec) || 0;
                return s;
              };

              if (bySub) {
                const secOf = sub => Number(bySub[sub]?.activeSec) || 0;
                switch (row.key) {
                  case 'pulsos':
                    // Rodada B4 — bounces urbanos.
                    breakdown = derive([
                      ['pulso aterrado (para baixo)', secOf('pulso_aterrado')],
                      ['pulso suspenso (para cima)',   secOf('pulso_suspenso')]
                    ]);
                    break;

                    case 'balancos':
                    // Rodada B5 → B14 → B14.2. Três subtipos axiais canônicos
                    // (hips/torso) + linha AGREGADA cobrindo os segmentos
                    // NÃO-AXIAIS de SEGS_BALANCOS (head/shoulder_*/hand_*),
                    // que por design nunca recebem subtipo (isAxialAnchor
                    // externa em classifyShape). Sem esta 4ª linha, os eventos
                    // desses segmentos eram invisíveis no detalhamento — bug
                    // observado em B14.1: total 'balancos' 58.2% podia coexistir
                    // com aterrado 0.0% + suspenso 0.0% quando todos os eventos
                    // vinham de head/shoulders/hands (que estão em SEGS_BALANCOS
                    // mas nunca populam bySubtype). Fonte agregada: bySegment
                    // (denominador conjunto com os subtipos preservado no derive).
                    {
                      const segMap = row.bySegment?.activeSecBySegment || {};
                      const nonAxialSec =
                        (Number(segMap.head)           || 0) +
                        (Number(segMap.shoulder_left)  || 0) +
                        (Number(segMap.shoulder_right) || 0) +
                        (Number(segMap.hand_left)      || 0) +
                        (Number(segMap.hand_right)     || 0);
                      breakdown = derive([
                        ['balanço aterrado ( ∩ )',              secOf('balanco_aterrado')],
                        ['balanço suspenso ( ∪ )',              secOf('balanco_suspenso')],
                        ['balanço linear (retilíneo)',          secOf('balanco_linear')],
                        ['balanço sem forma definida (cabeça, ombros, mãos)',
                                                                nonAxialSec]
                      ]);
                    }
                    break;

                  case 'caminhadas':
                    breakdown = derive([
                      ['lenta',    secOf('walk_lenta')],
                      ['moderada', secOf('walk_moderada')],
                      ['rápida',   secOf('walk_rapida')]
                    ]);
                    break;

                    case 'isolacoes':
                    // Rodadas B6 → B10 — 30 subtipos canônicos.
                    // Granularidade da L1 (axiais) refinada: os 3 subtipos
                    // emitidos por detectIsolationAxial (isol_cefalica /
                    // isol_escapular / isol_pelvica) agora são reportados
                    // individualmente, cada um com seu percentual próprio no
                    // denominador comum (soma de todas as entries deste derive).
                    // Semântica de cada rótulo (ver detectIsolationAxial
                    // em fundamentalsDetector.js L2088-2130):
                    //   • cabeça  — headSpd ≥ isoMinSpeed E torsoSpd < isolSpeedFloor
                    //   • peito   — torsoSpd ≥ isoMinSpeed E hipsSpd  < isolSpeedFloor
                    //   • quadril — hipsSpd  ≥ isoMinSpeed E torsoSpd < isolSpeedFloor
                    // As demais 4 categorias (membros/hits/angulares/base)
                    // permanecem agregadas conforme decisão D-CHART-1.b.
                    breakdown = derive([
                      ['movimento isolado da cabeça',  secOf('isol_cefalica')],
                      ['movimento isolado do peito',   secOf('isol_escapular')],
                      ['movimento isolado do quadril', secOf('isol_pelvica')],
                              
                      ['batidas curtas e rápidas',
                        sumOf(['iso_hit_head', 'iso_hit_torso', 'iso_hit_hips',
                               'iso_hit_shoulder_left', 'iso_hit_shoulder_right',
                               'iso_hit_arm_left',      'iso_hit_arm_right',
                               'iso_hit_hand_left',     'iso_hit_hand_right',
                               'iso_hit_leg_left',      'iso_hit_leg_right'])],
                      ['isolações de ombros', sumOf(['iso_ang_shoulder_left', 'iso_ang_shoulder_right'])],
                      ['isolações de cotovelos', sumOf(['iso_ang_elbow_left', 'iso_ang_elbow_right'])],
                      
                      ['isolações de punhos', sumOf(['iso_ang_wrist_left',  'iso_ang_wrist_right'])],
                      ['isolações das mãos',  sumOf(['iso_hand_left',       'iso_hand_right'])],
                      ['isolações de pernas', sumOf(['iso_leg_left',      'iso_leg_right'])], 
                      ['postura firme com uma parte do corpo parada',
                        sumOf(['iso_base_estavel_superior', 'iso_base_estavel_inferior'])]
                    ]);
                    break;

                    case 'ondulacoes':
                    // Rodada B12+ — 7 subtipos canônicos agregados em 3 linhas SEM
                    // lateralidade (decisão D-CHART-2.b + adendo B12). Grupos:
                    //   (a) propagante corporal — sagital{,_seq} + coronal{,_seq}
                    //       (4 subtipos, MUTEX inter-plano resolvido no detector);
                    //   (b) cadeia de membro — esq + dir (bilateral coexistente);
                    //   (c) intra-segmento — wave_temporal (11 segs elegíveis:
                    //       SEGMENTS \ EXCLUDE_BY_FUND.ondulacoes).
                    // ATENÇÃO downstream (auditoria pós-B12): os nomes
                    // 'wave_propagante' / 'wave_propagante_seq' foram removidos
                    // do detector; qualquer referência a eles retorna 0.
                    breakdown = derive([
                      ['ondulação pelo corpo (cabeça ↔ tronco ↔ quadril)',
                        sumOf(['wave_propagante_sagital', 'wave_propagante_sagital_seq',
                               'wave_propagante_coronal', 'wave_propagante_coronal_seq'])],
                      ['ondulação em cadeia (mão → braço → ombro → tronco → quadril)',
                        sumOf(['wave_cadeia_esq', 'wave_cadeia_dir'])],
                      ['ondulação em segmentos isolados',
                        secOf('wave_temporal')]
                    ]);
                    break;

                  case 'torcoes':
                    breakdown = derive([
                      ['torção escapular (quadril parado)',
                        secOf('torc_escapular')],
                      ['torção pélvica (ombros parados)',
                        secOf('torc_pelvica')],
                      ['torção cervical (ombros e quadril parados)',
                        secOf('torc_cervical')],
                      ['torção sincronizada (ombros + quadril)',
                        secOf('torc_bloco')],
                      ['torção sincronizada (cabeça + ombros)',
                        secOf('torc_bloco_cefalico')],
                      ['giro do corpo inteiro',
                        secOf('torc_bloco_axial')]
                    ]);
                    break;
                }
              } else if (row.bySegment?.activeSecBySegment) {
                // Fundamentos sem subtipos (circulares, linear) — breakdown
                // segue por segmento anatômico. Balanços foi migrado para o
                // switch acima (D-CHART-3.a) — a partida antiga em bySegment
                // não é mais alcançada e foi removida deste bloco.
                const seg = row.bySegment.activeSecBySegment;
                const secOf = k => Number(seg[k]) || 0;
                const pair = (a, b) => secOf(a) + secOf(b);

                if (row.key === 'circulares') {
                  breakdown = derive([
                    ['cabeça',  secOf('head')],
                    ['tronco',  secOf('torso')],
                    ['quadril', secOf('hips')],
                    ['ombros',  pair('shoulder_left', 'shoulder_right')],
                    ['mãos',    pair('hand_left', 'hand_right')],
                    ['braços',  pair('arms_left', 'arms_right')],
                    ['pernas',  pair('legs_left', 'legs_right')]
                  ]);
                } else if (row.key === 'linear') {
                  breakdown = derive([
                    ['mãos',    secOf('hands')],
                    ['braços',  secOf('arms')],
                    ['tronco',  secOf('torso')],
                    ['quadril', secOf('hips')],
                    ['pernas',  secOf('legs')]
                  ]);
                }
              }

              if (breakdown && breakdown.length) {
                parts.push(breakdownTitle);
                for (const [nome, pct] of breakdown) {
                  parts.push(`  ${nome}: ${fmtPct(pct)}`);
                }
              }
              return parts;
            }
          }
        }
      },
      scales: {
        x: {
          min: 0, max: xAxisMax,
          title: {
            display: true, text: unitLong,
            font: { size: _f.axis, family: 'Poppins, sans-serif' },
            color: UDX_PALETTE.textMuted
          },
          grid:  { color: UDX_PALETTE.gridLine },
          ticks: {
            color: UDX_PALETTE.textMuted,
            font: { size: _f.tick, family: 'Poppins, sans-serif' },
            callback: (v) => metric === 'density' ? `${(v * 100).toFixed(0)}%` : v
          }
        },
        y: {
          grid:  { color: UDX_PALETTE.gridLine },
          ticks: { color: UDX_PALETTE.text, font: { size: _f.tick, family: 'Poppins, sans-serif' } }
        }
      }
    }
  });

  _registerChart(fundamentalsChartInstance);
  return fundamentalsChartInstance;
}

// =============================================
// GRÁFICO DE INTENSIDADE COM OSCILAÇÕES
// =============================================
/*let intensityChartInstance = null;

export function renderIntensityChart(data, canvasId = 'intensityChart') {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !data?.intensitySeries) return null;

  if (intensityChartInstance) intensityChartInstance.destroy();

  const series = data.intensitySeries;

  intensityChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: series.timestamp,
      datasets: [
        {
          label: 'Velocidade Global (suavizada)',
          data: series.smoothedGlobal,
          borderColor: '#00ff9d',
          backgroundColor: 'rgba(0, 255, 157, 0.15)',
          tension: 0.4,
          fill: true,
          borderWidth: 3
        },
        {
          label: 'Oscilação (Jerk)',
          data: series.globalJerk,
          borderColor: '#ff2d55',
          borderDash: [5, 2],
          tension: 0.2,
          yAxisID: 'y1',
          borderWidth: 2
        },
        {
          label: 'Braços',
          data: series.arms,
          borderColor: '#ff9500',
          tension: 0.25,
          hidden: true
        },
        {
          label: 'Pernas',
          data: series.legs,
          borderColor: '#4d79ff',
          tension: 0.25,
          hidden: true
        },
        {
          label: 'Core (Tronco + Quadril)',
          data: series.core,
          borderColor: '#ffd700',
          tension: 0.3,
          hidden: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        title: { 
          display: true, 
          text: 'Oscilações de Intensidade dos Movimentos',
          font: { size: 16 }
        },
        legend: { position: 'top' },
        tooltip: { mode: 'index' }
      },
      scales: {
        x: { 
          title: { display: true, text: 'Tempo (s)' } 
        },
        y: { 
          title: { display: true, text: 'Velocidade (u/s)' },
          min: 0
        },
        y1: { 
          position: 'right',
          title: { display: true, text: 'Jerk (Oscilação)' },
          grid: { drawOnChartArea: false },
          min: 0
        }
      }
    }
  });

  return intensityChartInstance;
}*/

// =============================================
// NOVO GRÁFICO: POSTURA 4 NÍVEIS (SALTOS / GIROS)
// =============================================
let postureChartInstance = null;

export function renderPostureEventChart(data, canvasId = 'postureEventChart') {
  if (!data?.postureAnalysis) {
    console.warn('⚠️ Dados de postura/eventos não encontrados');
    return null;
  }

  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (postureChartInstance) {
    postureChartInstance.destroy();
    postureChartInstance = null;
  }

  const pa = data.postureAnalysis;

  const postureLabels = ['Em Pé', 'Inclinado', 'Agachado', 'No Chão'];
  const postureValues = [
    parseFloat(pa.timeDistribution.standing || 0),
    parseFloat(pa.timeDistribution.inclined || 0),
    parseFloat(pa.timeDistribution.crouched || 0),
    parseFloat(pa.timeDistribution.ground || 0)
  ];

  // === Responsividade UDX ===
  const _f = getChartFonts(), _lg = getLegendCfg('bottom'), _pad = getTitlePadding();

  postureChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels: postureLabels,
      datasets: [{
        data: postureValues,
        // ciano → laranja claro → laranja → vermelho sangue
        // (em pé = leveza, no chão = impacto)
        backgroundColor: [
          UDX_PALETTE.cyan,
          UDX_PALETTE.orangeLight,
          UDX_PALETTE.orange,
          UDX_PALETTE.bloodRed
        ],
        // Linhas luminosas claras separando as fatias — mesmo padrão do
        // effortDoughnut. Em vez do antigo borderColor escuro (que fundia
        // as fatias no fundo do card), usamos o azul/gelo oficial
        // (#DFE0F2) com leve glow em hover via hoverBorderColor branco.
        borderColor: UDX_PALETTE.text,                       // #DFE0F2
        borderWidth: 2,
        borderAlign: 'inner',                                // bordas internas mantêm o arco limpo
        hoverOffset: 14,           // expande a fatia ao hover (feedback visual)
        hoverBorderColor: '#ffffff',
        hoverBorderWidth: 3
      }],
      // dataset adicional: hoverOffset dá o feedback de "afastamento" da
      // fatia ao passar o mouse, espelhando o comportamento do effortDoughnut.
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),

      // Doughnut com 4 fatias largas: 'nearest' + intersect:true cravam
      // a fatia exata sob o ponteiro sem ambiguidade.
      interaction: UDX_INTERACTION.doughnut,
      events: UDX_EVENTS,
      onHover: udxOnHover,

      onClick: (evt, elements, chart) => {
        if (!elements?.length) return;
        const el = elements[0];
        const label = chart.data.labels?.[el.index];
        const value = chart.data.datasets?.[el.datasetIndex]?.data?.[el.index];
        chart.canvas.dispatchEvent(new CustomEvent('udx:slice-click', {
          detail: { label, value, index: el.index, source: 'postureEventChart' },
          bubbles: true
        }));
      },

      // cutout 50% mantém o anel grosso para hover generoso
      cutout: '50%',

      plugins: {
        title: {
          display: true,
          text: `Postura • Saltos: ${pa.metrics.totalJumps} (${pa.metrics.jumpFrequencyPerMin}/min) • Giros: ${pa.metrics.totalSpins} (${pa.metrics.spinFrequencyPerMin}/min)`,
          font: { size: _f.title, family: 'Poppins, sans-serif' },
          padding: _pad,
          color: UDX_PALETTE.text
        },
        legend: {
          position: _lg.position,
          labels: { font: { size: _lg.fontSize, family: 'Poppins, sans-serif' }, padding: _lg.padding, boxWidth: _lg.boxWidth }
        },
        tooltip: {
          // Tooltip externo (HTML overlay) — contorna o clip do canvas
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor:  UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          titleFont: { size: _f.body + 1, weight: 'bold', family: 'Poppins, sans-serif' },
          bodyFont:  { size: _f.body,                     family: 'Poppins, sans-serif' },
          callbacks: {
            label: ctx => `${ctx.label}: ${ctx.raw}%`
          }
        }
      }
    }
  });

  _registerChart(postureChartInstance);
  return postureChartInstance;
}