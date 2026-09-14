// compositionCharts.js
// -----------------------------------------------------------------------------
// Motor gráfico compartilhado com Performer Analyzer.
// Reutiliza PALETA, DPR, breakpoints, interação, eventos e tooltip externo
// exportados por explosionChart.js, sem alterar o arquivo original.
// -----------------------------------------------------------------------------

import {
  UDX_PALETTE,
  getChartFonts,
  getLegendCfg,
  getTitlePadding,
  getDpr,
  getMaxTicks,
  UDX_EVENTS,
  UDX_INTERACTION,
  udxOnHover,
  UDX_TOOLTIP_EXTERNAL,
  hideUdxTooltip
} from './explosionChart.js';


let profileChart = null;
let timelineChart = null;
let resizeTimer = null;

function ChartCtor() {
  const C = globalThis.Chart;
  if (!C) throw new Error('Chart.js não está disponível.');
  return C;
}

function commonPlugins() {
  const f = getChartFonts();
  const lg = getLegendCfg('bottom');
  const pad = getTitlePadding();
  return {
    legend: {
      position: lg.position,
      labels: {
        color: UDX_PALETTE.text,
        font: { size: lg.fontSize, family: 'Poppins, sans-serif' },
        padding: lg.padding,
        boxWidth: lg.boxWidth
      }
    },
    title: {
      display: false,
      color: UDX_PALETTE.text,
      font: { size: f.title, family: 'Poppins, sans-serif', weight: '600' },
      padding: pad
    }
  };
}

function registerResize() {
  if (registerResize.bound) return;
  registerResize.bound = true;
  window.addEventListener('resize', () => {
    hideUdxTooltip();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      // Recriar opções não é necessário: Chart.js redimensiona o canvas e
      // os helpers são reaplicados no próximo render. Mantemos update leve.
      profileChart?.resize();
      timelineChart?.resize();
    }, 150);
  });
}

export function destroyCompositionCharts() {
  hideUdxTooltip();
  profileChart?.destroy();
  timelineChart?.destroy();
  profileChart = null;
  timelineChart = null;
}

export function renderCompositionProfile(payload, canvasId = 'compositionProfileChart') {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !payload?.metrics) return null;

  profileChart?.destroy();

  const C = ChartCtor();
  const f = getChartFonts();
  const M = payload.metrics;

  const labels = [
    'Diversidade de movimentos',
    'Variação de níveis',
    'Variação espacial',
    'Articulação de frases',
    'Densidade coreográfica',
    'Contraste'
  ];
  const values = [M.diversidade, M.niveis, M.espaco, M.frases, M.densidade, M.contraste];

  profileChart = new C(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Presença',
        data: values,
        backgroundColor: values.map(() => UDX_PALETTE.sparkBlue + '55'),
        hoverBackgroundColor: values.map(() => UDX_PALETTE.primaryHot + '99'),
        borderColor: values.map(() => UDX_PALETTE.primaryHot),
        hoverBorderColor: '#ffffff',
        borderWidth: 1.5,
        hoverBorderWidth: 2,
        borderRadius: 5,
        borderSkipped: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      devicePixelRatio: getDpr(),
      indexAxis: 'y',
      interaction: UDX_INTERACTION.barHorizontal,
      events: UDX_EVENTS,
      onHover: udxOnHover,
      scales: {
        x: {
          min: 0,
          max: 100,
          grid: { color: UDX_PALETTE.gridLine },
          ticks: {
            color: UDX_PALETTE.textMuted,
            font: { size: f.tick, family: 'Poppins, sans-serif' },
            callback: v => `${v}`
          },
          title: {
            display: true,
            text: 'Índice compositivo (0–100)',
            color: UDX_PALETTE.textMuted,
            font: { size: f.axis, family: 'Poppins, sans-serif' }
          }
        },
        y: {
          grid: { display: false },
          ticks: {
            color: UDX_PALETTE.text,
            font: { size: f.tick, family: 'Poppins, sans-serif' }
          }
        }
      },
      plugins: {
        ...commonPlugins(),
        legend: { display: false },
        tooltip: {
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor: UDX_PALETTE.tooltipBg,
          titleColor: UDX_PALETTE.tooltipTitle,
          bodyColor: UDX_PALETTE.tooltipBody,
          borderColor: UDX_PALETTE.tooltipBorder,
          borderWidth: 1,
          callbacks: {
            title: items => items.length ? items[0].label : '',
            beforeBody: items => {
              if (!items.length) return [];
              const keys = ['diversidade','niveis','espaco','frases','densidade','contraste'];
              const topic = payload.topics?.[keys[items[0].dataIndex]];
              const r = payload.range;
              return [
                r ? `Trecho analisado: ${r.start.toFixed(2)}s–${r.end.toFixed(2)}s` : '',
                topic?.significado ?? ''
              ].filter(Boolean);
            },
            label: c => ` Presença no trecho: ${(Number(c.raw) || 0).toFixed(1)} / 100`,
            afterLabel: c => {
              const v = Number(c.raw) || 0;
              if (v >= 70) return ' Leitura: recurso muito presente no trecho selecionado';
              if (v >= 45) return ' Leitura: presença moderada no trecho selecionado';
              return ' Leitura: pouco explorado neste trecho';
            },
            footer: items => {
              if (!items.length) return '';
              const keys = ['diversidade','niveis','espaco','frases','densidade','contraste'];
              const topic = payload.topics?.[keys[items[0].dataIndex]];
              return topic?.treino ? [`Treino sugerido: ${topic.treino}`] : '';
            }
          }
        }
      }
    }
  });

  registerResize();
  return profileChart;
}

export function renderCompositionTimeline(payload, canvasId = 'compositionTimelineChart') {
  const canvas = document.getElementById(canvasId);
  const series = payload?.timelineMap?.length ? payload.timelineMap : payload?.timeline;
  if (!canvas || !series?.length) return null;

  timelineChart?.destroy();

  const C = ChartCtor();
  const f = getChartFonts();
  const maxTicks = getMaxTicks();

  const mapDatasets = [
    {
      key:'diversidade', label:'Diversidade', color:UDX_PALETTE.primaryHot,
      dash:[]
    },
    {
      key:'niveis', label:'Variação de níveis', color:UDX_PALETTE.orangeLight,
      dash:[5,3]
    },
    {
      key:'espaco', label:'Variação espacial', color:UDX_PALETTE.cyan,
      dash:[]
    },
    {
      key:'frases', label:'Articulação de frases', color:UDX_PALETTE.accentBlue,
      dash:[6,3]
    },
    {
      key:'densidade', label:'Densidade', color:UDX_PALETTE.sparkBlue,
      dash:[]
    },
    {
      key:'contraste', label:'Contraste', color:UDX_PALETTE.orange,
      dash:[4,3]
    }
  ].map(spec => ({
    label: spec.label,
    data: series.map(p => Number(p[spec.key]) || 0),
    borderColor: spec.color,
    backgroundColor: spec.color + '18',
    pointBackgroundColor: spec.color,
    borderWidth: 1.7,
    borderDash: spec.dash,
    pointRadius: 0,
    pointHoverRadius: 4,
    tension: .28,
    yAxisID: 'yMap',
    compositionKey: spec.key
  }));

  const bodyLevel = {
    label:'Nível corporal',
    data: series.map(p => Number(p.level ?? 1)),
    borderColor: UDX_PALETTE.text,
    backgroundColor: UDX_PALETTE.text + '12',
    pointBackgroundColor: UDX_PALETTE.text,
    borderWidth: 1.2,
    pointRadius: 0,
    pointHoverRadius: 4,
    stepped: true,
    tension: 0,
    yAxisID: 'yLevel',
    compositionKey: 'nivelCorporal'
  };

  timelineChart = new C(canvas.getContext('2d'), {
    type:'line',
    data:{
      labels: series.map(p => Number(p.time).toFixed(2)),
      datasets:[...mapDatasets, bodyLevel]
    },
    options:{
      responsive:true,
      maintainAspectRatio:false,
      devicePixelRatio:getDpr(),
      interaction:UDX_INTERACTION.lineTime,
      events:UDX_EVENTS,
      onHover:udxOnHover,
      scales:{
        x:{
          grid:{ color:UDX_PALETTE.gridLine },
          ticks:{
            color:UDX_PALETTE.textMuted,
            maxTicksLimit:maxTicks,
            font:{ size:f.tick, family:'Poppins, sans-serif' },
            callback:(_,i)=>`${Number(series[i]?.time ?? 0).toFixed(1)}s`
          },
          title:{
            display:true,
            text:'Tempo dentro do trecho selecionado',
            color:UDX_PALETTE.textMuted,
            font:{ size:f.axis, family:'Poppins, sans-serif' }
          }
        },
        yMap:{
          min:0,
          max:100,
          position:'left',
          grid:{ color:UDX_PALETTE.gridLine },
          ticks:{
            color:UDX_PALETTE.textMuted,
            font:{ size:f.tick, family:'Poppins, sans-serif' },
            callback:v=>`${v}`
          },
          title:{
            display:true,
            text:'Mapa de composição (0–100)',
            color:UDX_PALETTE.textMuted,
            font:{ size:f.axis, family:'Poppins, sans-serif' }
          }
        },
        yLevel:{
          min:0,
          max:2,
          position:'right',
          grid:{ drawOnChartArea:false },
          ticks:{
            stepSize:1,
            color:UDX_PALETTE.textMuted,
            font:{ size:f.tick, family:'Poppins, sans-serif' },
            callback:v=>['Baixo','Médio','Alto'][v] ?? ''
          },
          title:{
            display:true,
            text:'Altura corporal',
            color:UDX_PALETTE.textMuted,
            font:{ size:f.axis, family:'Poppins, sans-serif' }
          }
        }
      },
      plugins:{
        ...commonPlugins(),
        legend:{
          ...commonPlugins().legend,
          labels:{
            ...commonPlugins().legend.labels,
            usePointStyle:true,
            pointStyle:'line'
          }
        },
        tooltip:{
          ...UDX_TOOLTIP_EXTERNAL,
          backgroundColor:UDX_PALETTE.tooltipBg,
          titleColor:UDX_PALETTE.tooltipTitle,
          bodyColor:UDX_PALETTE.tooltipBody,
          borderColor:UDX_PALETTE.tooltipBorder,
          borderWidth:1,
          callbacks:{
            title:items=>{
              if(!items.length) return '';
              const i=items[0].dataIndex;
              const rel=Number(series[i]?.time ?? 0);
              const abs=(payload.range?.start ?? 0)+rel;
              return [`Dentro do trecho: ${rel.toFixed(2)}s`,`No vídeo: ${abs.toFixed(2)}s`];
            },
            beforeBody:items=>{
              if(!items.length) return [];
              return [
                'As linhas coloridas mostram como cada item do Mapa de Composição varia ao longo do trecho.',
                'A linha clara mostra a altura corporal: baixo, médio ou alto.'
              ];
            },
            label:c=>{
              const key=c.dataset.compositionKey;
              if(key==='nivelCorporal'){
                return ` Nível corporal: ${['Baixo','Médio','Alto'][Number(c.raw)] ?? 'Médio'}`;
              }
              const topic=payload.topics?.[key];
              return ` ${topic?.nome ?? c.dataset.label}: ${(Number(c.raw)||0).toFixed(1)} / 100`;
            },
            afterLabel:c=>{
              const key=c.dataset.compositionKey;
              if(key==='nivelCorporal') return '';
              const topic=payload.topics?.[key];
              return topic?.significado ? ` ${topic.significado}` : '';
            },
            footer:items=>{
              if(!items.length) return '';
              const candidates=items
                .filter(i=>i.dataset.compositionKey && i.dataset.compositionKey!=='nivelCorporal')
                .map(i=>({ key:i.dataset.compositionKey, value:Number(i.raw)||0 }))
                .sort((a,b)=>a.value-b.value);
              if(!candidates.length) return '';
              const low=candidates[0];
              const topic=payload.topics?.[low.key];
              return topic?.treino
                ? [`Treino para o recurso menos presente neste momento:`, topic.treino]
                : '';
            }
          }
        }
      }
    }
  });

  registerResize();
  return timelineChart;
}

