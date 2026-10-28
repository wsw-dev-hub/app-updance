// ============================================================================
// liveLab.js — INTERFACE DA CAPTURA AO VIVO (Movement Lab)
// ============================================================================
// Monta, dentro do elemento recebido (#mlabLive), a opção "Ao vivo":
//   gate      → "Ativar câmera" (só então baixa o MediaPipe e pede a câmera)
//   01 Captura → câmera + esqueleto, contagem regressiva, gravação de DADOS
//                (nunca de imagem), cronômetro e limite de 3 min
//   02 Leitura ao vivo → indicadores dos três fundamentos sorteados
//   03 Relatório da captura → presença no trecho, leitura de cada sorteado
//                (mesmas barras do bloco 03 do vídeo gravado) e feedback nos
//                três modos (Simplificado / Especialista / Dicas de Treino)
// Regra do sorteio (a mesma do vídeo gravado): sem sorteio não há captura;
// cada sorteio vale para UMA captura concluída e é consumido no fim dela.
// Não conversa com o motor do vídeo gravado: recebe o sorteio por
// setDraw() e avisa o fim por eventos no próprio elemento (mlab-live:*).
// ============================================================================

import { CAPTURE, AXIS_LABEL } from './liveConfig.js';
import { criarDetectorDePose, abrirCamera, fecharCamera, FrameLoop, desenharEsqueleto, enquadramento } from './livePose.js';
import { LiveEngine, BodyScaleTracker } from './liveEngine.js';
import { augmentFundamentalsReport, detectDrawFundamentals, readDrawSelection, reportForDraw,
         BASE_PERCENTUAL, LiveRollTracker, readLiveSelection } from './liveReport.js';
import { mountFundamentalsFeedback } from './liveFeedback.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const pct = f => Math.round((Number(f) || 0) * 100) + '%';
const mmss = s => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const segTxt = n => (Number(n) || 0).toFixed(1).replace('.', ',') + ' s';
function comboTitle(d) { return d.p.name + ' + ' + d.s.name + ' · ' + d.e.name + ': ' + d.variante; }
// Rodada 26: tempo de exploração sugerido pelo sorteio (detail.duracao, em s)
// é a duração da gravação; sem ele (sorteio sem o campo), vale o teto CAPTURE.maxSec.
function tempoAlvo(d) {
  const s = Number(d && d.duracao);
  return Number.isFinite(s) && s > 0 ? Math.min(CAPTURE.maxSec, Math.max(CAPTURE.minSec, s)) : CAPTURE.maxSec;
}
const tempoTxt = s => s % 60 === 0 && s >= 60 ? (s / 60) + (s === 60 ? ' minuto' : ' minutos') : s + ' segundos';

// Percentuais inteiros que somam 100 (maiores restos) — mesmo método do bloco 03
function inteiros(frac) {
  const ks = Object.keys(frac || {}); let soma = 0; const out = {};
  ks.forEach(k => { soma += Number(frac[k]) || 0; });
  const alvo = Math.round(soma * 100); let usados = 0;
  const restos = ks.map(k => {
    const bruto = (Number(frac[k]) || 0) * 100 / (soma > 0 ? soma : 1) * (alvo / 100);
    out[k] = Math.floor(bruto); usados += out[k];
    return { k, r: bruto - out[k] };
  }).sort((a, b) => b.r - a.r);
  for (let i = 0; usados < alvo && i < restos.length; i++, usados++) out[restos[i].k]++;
  return out;
}
function predomina(r, variante) {
  if (r.empate) return 'predomínio dividido: ' + r.empate.join(' e ');
  if (!r.dominante) return 'sem predominância';
  return r.dominante === variante ? 'predominante' : 'predomina: ' + r.dominante;
}

const MARKUP = `
<div class="performance-section-head mlab-detector__head">
  <div><span class="performance-section-index">Ao vivo</span><h2 id="mlabLiveTitle">Fundamentos na câmera</h2></div>
  <span class="performance-status-pill">Câmera + Skeleton</span>
</div>
<p class="text-muted mlab-detector__lead">Dance diante da câmera e veja, enquanto se move, como os fundamentos sorteados aparecem no seu corpo. A leitura usa os mesmos critérios da análise do vídeo gravado. Nenhuma imagem é gravada: só os pontos do corpo, em memória, durante a captura.</p>

<div class="mlab-detector__gate lx-gate" data-lx="gate">
  <button type="button" class="btn btn-udx-primary" data-lx="activate" aria-describedby="mlabLiveGateNote">
    <i class="mdi mdi-camera-outline me-1" aria-hidden="true"></i><span data-lx="activateLabel">Ativar câmera</span>
  </button>
  <p class="small text-muted mb-0" id="mlabLiveGateNote" data-lx="gateNote" role="status">A câmera e o detector de pose só são carregados quando você ativa esta opção.</p>
</div>

<p class="mlab-link-status small lx-link" data-lx="link" role="status">Sorteie uma combinação para liberar a captura.</p>

<div class="lx-body" data-lx="body" hidden>
  <section class="card udx-card lx-capture" aria-labelledby="mlabLiveCapTitle">
    <div class="card-body">
      <div class="performance-section-head">
        <div><span class="performance-section-index">01</span><h3 id="mlabLiveCapTitle">Captura</h3></div>
        <span class="performance-status-pill lx-fps" data-lx="fps">— fps</span>
      </div>
      <div class="lx-stage" data-lx="stage">
        <video class="lx-video" data-lx="video" muted playsinline aria-label="Imagem da câmera (espelhada)"></video>
        <canvas class="lx-canvas" data-lx="canvas" aria-hidden="true"></canvas>
        <div class="lx-overlay" data-lx="overlay" aria-hidden="true"></div>
        <div class="lx-rec" data-lx="rec" hidden><span class="lx-rec__dot" aria-hidden="true"></span><span data-lx="recTime">00:00</span><span class="lx-rec__max" data-lx="recMax"> / ${mmss(CAPTURE.maxSec)}</span></div>
      </div>
      <div class="lx-controls">
        <button type="button" class="btn btn-udx-primary" data-lx="start" disabled><i class="mdi mdi-record-circle-outline me-1" aria-hidden="true"></i><span data-lx="startLabel">Iniciar captura</span></button>
        <button type="button" class="btn btn-udx-warning" data-lx="stop" disabled><i class="mdi mdi-stop-circle-outline me-1" aria-hidden="true"></i>Encerrar e analisar</button>
        <button type="button" class="btn btn-udx-info" data-lx="off"><i class="mdi mdi-camera-off-outline me-1" aria-hidden="true"></i>Desligar câmera</button>
      </div>
      <p class="lx-status" data-lx="status" role="status" aria-live="polite"></p>
    </div>
  </section>

  <section class="analysis-result lx-meters" aria-labelledby="mlabLiveMetersTitle">
    <div class="performance-section-head">
      <div><span class="performance-section-index">02</span><h3 id="mlabLiveMetersTitle">Leitura ao vivo</h3></div>
      <span class="performance-status-pill">Parcial</span>
    </div>
    <p class="text-muted small lx-meters__hint" data-lx="metersHint">Os indicadores começam a se mover depois do primeiro meio segundo de captura.</p>
    <div class="lx-meters__grid" data-lx="meters"></div>
  </section>

  <section class="analysis-result lx-result" aria-labelledby="mlabLiveReportTitle">
    <div class="performance-section-head">
      <div><span class="performance-section-index">03</span><h3 id="mlabLiveReportTitle">Relatório da captura</h3></div>
      <span class="performance-status-pill">Conexões de movimento</span>
    </div>
    <p class="text-muted small mlab-dr__hint" data-lx="reportHint" role="status">Encerre uma captura para ver o relatório dos fundamentos sorteados.</p>
    <div data-lx="report" hidden>
      <div class="lx-report__grid">
        <article class="card udx-card lx-chart">
          <div class="card-body">
            <span class="performance-eyebrow">Fundamentos do sorteio</span>
            <h4 class="lx-chart__title">Presença no trecho capturado</h4>
            <div class="lx-chart__bars" data-lx="chart" role="list"></div>
          </div>
        </article>
        <article class="card udx-card lx-feedback">
          <div class="card-body">
            <span class="performance-eyebrow">Feedback dos Fundamentos</span>
            <h4>O que está consolidado e o que desenvolver</h4>
            <div class="udx-mode-switch analysis-mode-switch mt-3" role="group" aria-label="Modo do feedback">
              <button type="button" class="udx-mode-switch__btn" data-live-feedback-mode="simplificado" aria-pressed="false"><i class="mdi mdi-comment-text-outline" aria-hidden="true"></i> Simplificado</button>
              <button type="button" class="udx-mode-switch__btn is-active" data-live-feedback-mode="especialista" aria-pressed="true"><i class="mdi mdi-chart-box-outline" aria-hidden="true"></i> Especialista</button>
              <button type="button" class="udx-mode-switch__btn" data-live-feedback-mode="dicas" aria-pressed="false"><i class="mdi mdi-dumbbell" aria-hidden="true"></i> Dicas de Treino</button>
            </div>
            <p class="mlab-feedback-legend mt-3 mb-0"><strong>Valores de 0 a 100 = nível de aproveitamento</strong> de cada fundamento sorteado na captura, organizado pelos três grupos — Raízes do Groove (Ritmo), Arquitetura do Movimento (Forma) e Alquimia da Expressividade (Nuances &amp; Variações): presença, regularidade, uso do corpo e variedade dos gestos (na variação: presença e predominância da variante sorteada). A nota geral é a média dos sorteados.</p>
            <pre class="lx-summary p-3 mt-3 mb-2 small" id="mlabLiveFeedback"></pre>
            <div class="mlab-feedback-note small text-muted mb-2" data-lx="fbNote" role="note" hidden></div>
            <details class="lx-detail" data-lx="detail">
              <summary class="btn btn-sm btn-udx-modal"><i class="mdi mdi-text-box-search-outline me-1" aria-hidden="true"></i> Ver análise detalhada</summary>
              <div class="lx-detail__body" id="mlabLiveDetailBody"></div>
            </details>
          </div>
        </article>
      </div>
      <div class="mlab-dr lx-dr" aria-label="Fundamentos do sorteio na captura">
        <div class="mlab-dr__combo" data-lx="combo"></div>
      </div>
    </div>
  </section>
</div>`;

/**
 * @param {HTMLElement} root  — contêiner da opção "Ao vivo" (#mlabLive)
 * @returns controlador { setDraw, isBusy, deactivate, getState }
 */
export function mountLiveLab(root) {
  if (!root) throw new Error('mountLiveLab: contêiner ausente');
  root.innerHTML = MARKUP;
  const $ = k => root.querySelector('[data-lx="' + k + '"]');
  const ui = {
    gate: $('gate'), activate: $('activate'), activateLabel: $('activateLabel'), gateNote: $('gateNote'),
    body: $('body'), fps: $('fps'), stage: $('stage'), video: $('video'), canvas: $('canvas'), overlay: $('overlay'),
    rec: $('rec'), recTime: $('recTime'), recMax: $('recMax'), start: $('start'), startLabel: $('startLabel'), stop: $('stop'), off: $('off'),
    status: $('status'), link: $('link'), meters: $('meters'), metersHint: $('metersHint'),
    reportHint: $('reportHint'), report: $('report'), chart: $('chart'), fbNote: $('fbNote'), combo: $('combo'), detail: $('detail')
  };
  const ctx2d = ui.canvas.getContext('2d');

  // ── estado ──
  let fase = 'off';            // off | loading | ready | countdown | recording | finishing
  let draw = null;             // { p, s, e, variante, used }
  let landmarker = null, stream = null, loop = null;
  let lastTs = 0;
  let cd = null;               // contagem regressiva { t0, dts[], scale }
  let previa = [];             // rodada 26: últimos quadros da prévia (aquecimento)
  let rec = null;              // captura { t0, engine, roll, sel, draw, lastMeter }
  let meterTimer = null;
  const emit = (name, detail) => root.dispatchEvent(new CustomEvent(name, { detail, bubbles: true }));
  const busy = () => fase === 'countdown' || fase === 'recording' || fase === 'finishing';

  function setStatus(t) { ui.status.textContent = t || ''; }
  function setOverlay(t, big) { ui.overlay.textContent = t || ''; ui.overlay.classList.toggle('is-big', !!big); ui.overlay.hidden = !t; }

  function sync() {
    const podeIniciar = fase === 'ready' && !!draw && !draw.used;
    ui.start.disabled = !podeIniciar;
    ui.startLabel.textContent = fase === 'countdown' ? 'Preparando…' : 'Iniciar captura';
    ui.stop.disabled = !(fase === 'recording' || fase === 'countdown');
    ui.stop.lastChild.textContent = fase === 'countdown' ? 'Cancelar' : 'Encerrar e analisar';
    ui.off.disabled = busy();
    ui.rec.hidden = fase !== 'recording';
    let msg;
    if (fase === 'recording' || fase === 'countdown') msg = 'Captura em andamento com o sorteio ' + comboTitle(rec ? rec.draw : draw) + '.';
    else if (!draw || draw.used) msg = 'Sorteie uma combinação para liberar a captura.';
    else msg = 'Sorteio vinculado à próxima captura: ' + comboTitle(draw) + ' · tempo de exploração: ' + tempoTxt(tempoAlvo(draw)) + '.';
    ui.link.textContent = msg;
    emit('mlab-live:state', { busy: busy(), fase });
  }

  // ── câmera + pose ──
  function ajustarCanvas() {
    const w = ui.video.videoWidth || 640, h = ui.video.videoHeight || 480;
    if (ui.canvas.width !== w || ui.canvas.height !== h) { ui.canvas.width = w; ui.canvas.height = h; }
    ui.stage.style.setProperty('--lx-aspect', w + ' / ' + h);
  }

  async function ativar() {
    if (fase !== 'off') return;
    fase = 'loading';
    ui.activate.disabled = true; ui.activateLabel.textContent = 'Carregando…';
    ui.gate.classList.add('is-loading'); ui.gate.setAttribute('aria-busy', 'true');
    ui.gateNote.textContent = 'Carregando o detector de pose e abrindo a câmera…';
    try {
      if (!landmarker) landmarker = await criarDetectorDePose();
      ui.body.hidden = false;                       // vídeo nasce com a medida real do layout
      stream = await abrirCamera(ui.video);
      ajustarCanvas();
      loop = new FrameLoop(ui.video, onFrame);
      loop.start();
      fase = 'ready';
      ui.gate.hidden = true;
      setStatus('Posicione-se de corpo inteiro na imagem. Quando o esqueleto aparecer completo, inicie a captura.');
    } catch (err) {
      console.error('[live-lab]', err);
      fecharCamera(stream, ui.video); stream = null;
      ui.body.hidden = true;
      fase = 'off';
      ui.gateNote.textContent = (err && err.code ? err.message : 'Não foi possível carregar o detector. Verifique a conexão e tente de novo.');
      ui.activateLabel.textContent = 'Tentar novamente';
    } finally {
      ui.activate.disabled = false;
      ui.gate.classList.remove('is-loading'); ui.gate.setAttribute('aria-busy', 'false');
      sync();
    }
  }

  function desligar() {
    if (busy()) return;
    if (loop) loop.stop(); loop = null;
    fecharCamera(stream, ui.video); stream = null;
    ctx2d.clearRect(0, 0, ui.canvas.width, ui.canvas.height);
    fase = 'off';
    ui.gate.hidden = false;
    ui.activateLabel.textContent = 'Ativar câmera';
    ui.gateNote.textContent = 'Câmera desligada. Ative de novo quando quiser capturar.';
    ui.body.hidden = !ui.report.hidden ? false : true;   // relatório pronto continua visível
    sync();
  }

  function onFrame(now) {
    if (!landmarker || !ui.video.videoWidth) return;
    ajustarCanvas();
    const ts = Math.max(lastTs + 1, Math.round(now));
    lastTs = ts;
    let res;
    try { res = landmarker.detectForVideo(ui.video, ts); } catch (err) { console.error('[live-lab] detecção', err); return; }
    const kp = res && res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
    desenharEsqueleto(ctx2d, kp, ui.canvas.width, ui.canvas.height);
    const enq = enquadramento(kp);

    if (fase === 'countdown') {
      const t = (now - cd.t0) / 1000;
      cd.times.push(now);
      if (kp) { cd.scale.bootstrap(kp); cd.frames.push({ now, kp }); }
      while (cd.frames.length && now - cd.frames[0].now > CAPTURE.warmupSec * 1000) cd.frames.shift();
      // Rodada 27: a contagem visível é sempre 3-2-1 (CAPTURE.countdownSec);
      // o aquecimento que faltar antes dela (prévia curta) aparece como ajuste
      const falta = Math.ceil(cd.dur - t);
      if (falta > CAPTURE.countdownSec) setOverlay('Ajustando a câmera…', false);
      else setOverlay(falta > 0 ? String(falta) : 'Já!', true);
      if (!enq.ok) setStatus(enq.faltam === 'pernas' ? 'Afaste-se um pouco: pernas e pés precisam aparecer.' : 'Entre no quadro: ombros e quadris precisam aparecer.');
      else setStatus('Prepare-se…');
      if (t >= cd.dur) iniciarGravacao(now);
      return;
    }
    if (fase === 'recording') {
      const t = (now - rec.t0) / 1000;
      if (t > rec.alvo) { encerrar('meta'); return; }       // quadro além do tempo sugerido: fora do trecho
      if (kp) rec.engine.push({ time: t, kp, bodyScale: rec.scale.update(kp) });
      else rec.semPose++;
      ui.recTime.textContent = mmss(t);
      setOverlay(enq.ok ? '' : (enq.faltam === 'pernas' ? 'Pernas fora do quadro' : 'Corpo fora do quadro'), false);
      if (t >= rec.alvo) encerrar('meta');
      return;
    }
    if (fase === 'ready') {
      if (kp) { previa.push({ now, kp }); while (previa.length && now - previa[0].now > CAPTURE.warmupSec * 1000) previa.shift(); }
      setOverlay(kp ? (enq.ok ? '' : (enq.faltam === 'pernas' ? 'Mostre pernas e pés' : 'Entre no quadro')) : 'Nenhuma pessoa detectada', false);
    }
  }

  // ── captura ──
  function iniciarContagem() {
    if (fase !== 'ready' || !draw || draw.used) return;
    const agora = performance.now();
    const previaSec = previa.length ? (agora - previa[0].now) / 1000 : 0;
    // contagem de 3 s; se a prévia tiver menos de warmupSec − 3 s de quadros,
    // o aquecimento se estende antes dela (máx. warmupSec; rodada 27: essa
    // parte mostra "Ajustando a câmera…" e só os 3 s finais contam 3-2-1)
    cd = { t0: agora, dur: Math.min(CAPTURE.warmupSec, Math.max(CAPTURE.countdownSec, CAPTURE.warmupSec - previaSec)),
           times: [], frames: previa.slice(), scale: new BodyScaleTracker() };
    previa = [];
    cd.frames.slice(0, CAPTURE.bootstrapFrames).forEach(f => cd.scale.bootstrap(f.kp));
    rec = { draw };                 // o sorteio fica preso a esta captura
    fase = 'countdown';
    ui.report.hidden = true;
    ui.reportHint.textContent = 'Captura em andamento…';
    renderMeters(null);
    emit('mlab-live:capture-start', { draw: { ...draw } });
    sync();
  }

  function fpsMedido(times) {
    if (times.length < 4) return 0;
    const dts = [];
    for (let i = 1; i < times.length; i++) dts.push(times[i] - times[i - 1]);
    dts.sort((a, b) => a - b);
    const med = dts[Math.floor(dts.length / 2)];
    return med > 0 ? 1000 / med : 0;
  }

  function iniciarGravacao(now) {
    const fpsReal = fpsMedido(cd.times.slice(-Math.max(8, cd.times.length >> 1)));
    if (!(fpsReal >= CAPTURE.fpsMin)) {
      fase = 'ready'; setOverlay('', false);
      setStatus('A câmera entregou ' + (fpsReal ? fpsReal.toFixed(1) : '0') + ' quadros por segundo — abaixo do mínimo de ' + CAPTURE.fpsMin + '. Feche outras abas ou aplicativos e tente de novo. O sorteio continua valendo.');
      emit('mlab-live:capture-end', { consumed: false, motivo: 'fps' });
      rec = null; cd = null; sync(); return;
    }
    const fps = Math.min(CAPTURE.fpsMax, Math.round(fpsReal));
    const scale = cd.scale; scale.seal();
    const engine = new LiveEngine({ fps, videoAspect: (ui.video.videoWidth && ui.video.videoHeight) ? ui.video.videoWidth / ui.video.videoHeight : 1 });
    // Rodada 26: os quadros da contagem aquecem filtros e janelas; nada deles
    // entra no relatório (LiveEngine.warmup → beginRecording)
    engine.warmup(cd.frames.map(f => ({ time: (f.now - now) / 1000, kp: f.kp, bodyScale: scale.update(f.kp) })));
    const alvo = tempoAlvo(rec.draw);
    rec = { ...rec, t0: now, engine, scale, roll: new LiveRollTracker(fps), sel: { p: rec.draw.p.id, s: rec.draw.s.id, e: rec.draw.e.id, variante: rec.draw.variante }, semPose: 0, fps, alvo };
    cd = null;
    fase = 'recording';
    ui.fps.textContent = fps + ' fps';
    ui.recMax.textContent = ' / ' + mmss(alvo);
    setOverlay('', false);
    setStatus('Gravando os movimentos durante o tempo de exploração do sorteio (' + tempoTxt(alvo) + '). A captura termina sozinha; se precisar, encerre antes.');
    clearInterval(meterTimer);
    meterTimer = setInterval(atualizarMedidores, Math.max(500, CAPTURE.meterEveryMs * 2));
    sync();
  }

  function cancelarContagem() {
    fase = 'ready'; cd = null; rec = null;
    setOverlay('', false);
    setStatus('Captura cancelada. O sorteio continua valendo.');
    ui.reportHint.textContent = 'Encerre uma captura para ver o relatório dos fundamentos sorteados.';
    emit('mlab-live:capture-end', { consumed: false, motivo: 'cancelada' });
    sync();
  }

  function encerrar(motivo) {
    if (fase === 'countdown') { cancelarContagem(); return; }
    if (fase !== 'recording') return;
    clearInterval(meterTimer); meterTimer = null;
    fase = 'finishing';
    sync();
    const r = rec;
    r.motivo = motivo;
    // trecho: do início da gravação (0) até o tempo de exploração (encerramento
    // automático) ou até o último quadro (encerramento antecipado)
    r.trecho = { startSec: 0, endSec: motivo === 'meta' ? r.alvo : (r.engine.lastTime ?? 0) };
    const dur = r.trecho.endSec - r.trecho.startSec;
    if (!(dur >= CAPTURE.minSec)) {
      fase = 'ready'; rec = null;
      setStatus('Captura curta demais (' + segTxt(dur) + '): o mínimo é ' + CAPTURE.minSec + ' s com o corpo visível. O sorteio continua valendo.');
      ui.reportHint.textContent = 'Encerre uma captura para ver o relatório dos fundamentos sorteados.';
      emit('mlab-live:capture-end', { consumed: false, motivo: 'curta' });
      sync(); return;
    }
    setStatus(motivo === 'meta' ? 'Tempo de exploração concluído. Analisando a captura…' : motivo === 'oculta' ? 'A aba saiu de foco: a captura foi encerrada. Analisando…' : 'Analisando a captura…');
    // fora do quadro corrente: a leitura percorre a captura inteira
    setTimeout(() => {
      try {
        relatorio(r);
        r.draw.used = true;                       // consumido só com relatório pronto
        fase = 'ready'; rec = null;
        setStatus('Captura analisada. Sorteie uma nova combinação para capturar de novo.');
        emit('mlab-live:capture-end', { consumed: true });
      } catch (err) {
        console.error('[live-lab] relatório', err);
        fase = 'ready'; rec = null;
        setStatus('Não foi possível analisar a captura. O sorteio continua valendo.');
        ui.reportHint.textContent = 'A análise não foi concluída.';
        emit('mlab-live:capture-end', { consumed: false, motivo: 'erro' });
      }
      sync();
    }, 0);
  }

  // ── indicadores ao vivo ──
  function renderMeters(leitura) {
    const d = rec && rec.draw ? rec.draw : draw;
    ui.meters.replaceChildren();
    if (!d) { ui.metersHint.textContent = 'Sorteie uma combinação para ver os indicadores.'; return; }
    [[d.p, 'principal'], [d.s, 'secondary'], [d.e, 'external']].forEach(([it, axis]) => {
      const card = el('article', 'lx-meter mlab-axis--' + axis);
      const head = el('div', 'lx-meter__head');
      head.appendChild(icone(it));
      const t = el('div');
      t.appendChild(el('span', 'mlab-dr__axis', AXIS_LABEL[axis]));
      t.appendChild(el('h4', 'lx-meter__name', axis === 'external' ? it.name + ': ' + d.variante : it.name));
      head.appendChild(t);
      card.appendChild(head);
      const sel = leitura && (axis === 'principal' ? leitura.sel.principal : axis === 'secondary' ? leitura.sel.secundario : leitura.sel.externo);
      const valor = sel && sel.ok ? (axis === 'external' ? sel.fracao : sel.density) : 0;
      const bar = el('div', 'lx-meter__track');
      bar.setAttribute('role', 'meter'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', String(Math.round(valor * 100)));
      bar.setAttribute('aria-label', it.name + ': ' + pct(valor));
      const fill = el('span', 'lx-meter__fill'); fill.style.width = Math.min(100, valor * 100).toFixed(1) + '%';
      bar.appendChild(fill); card.appendChild(bar);
      let txt = '—';
      if (sel && !sel.ok) txt = 'Sem leitura ainda';
      else if (sel && axis === 'external') txt = pct(sel.fracao) + ' ' + (BASE_PERCENTUAL[it.id] || 'do trecho') + ' · ' + (sel.eDominante ? 'predominante' : sel.dominante ? 'predomina: ' + sel.dominante : 'sem predominância');
      else if (sel) txt = pct(sel.density) + ' do trecho · ' + sel.events + (sel.events === 1 ? ' ocorrência' : ' ocorrências') + ' · ' + sel.presenca.rotulo;
      card.appendChild(el('p', 'lx-meter__value', txt));
      ui.meters.appendChild(card);
    });
    ui.metersHint.textContent = leitura ? 'Leitura parcial da captura em andamento — o relatório final recalcula tudo sobre o trecho inteiro.'
                                        : 'Os indicadores começam a se mover depois do primeiro meio segundo de captura.';
  }

  function atualizarMedidores() {
    if (fase !== 'recording' || !rec) return;
    try {
      const parcial = rec.engine.partial();
      rec.roll.feed(parcial.segments);                     // só o histórico da gravação (sem a contagem)
      const leitura = readLiveSelection(parcial, rec.sel, rec.roll);
      if (leitura) renderMeters(leitura);
    } catch (err) { console.error('[live-lab] indicadores', err); }
  }

  // ── relatório final ──
  function relatorio(r) {
    const data = r.engine.finalize(r.trecho);
    data.global.fundamentalsReport = augmentFundamentalsReport(data);
    const d = r.draw, sel = r.sel;
    const res = detectDrawFundamentals(data, { ids: [sel.p, sel.s, sel.e] });
    if (!res.ok) throw new Error(res.motivo || 'leitura indisponível');
    const rd = readDrawSelection(res, sel);
    const sub = reportForDraw(data.global.fundamentalsReport, sel, data);
    ui.report.hidden = false;
    renderChart(sub, d);
    mountFundamentalsFeedback('mlabLiveFeedback', data, { report: sub, modalTargetId: 'mlabLiveDetailBody' });
    notaFeedback(d, sub.drawFilter);
    renderCards(res, rd, d, data.meta, r);
    ui.reportHint.textContent = 'Relatório da última captura concluída.';
    ui.detail.open = false;
  }

  function renderChart(sub, d) {
    ui.chart.replaceChildren();
    const itemDo = { principal: d.p, secondary: d.s, external: d.e };
    sub.drawFilter.keys.forEach(k => {
      const e = sub.byFundamental[k];
      const axis = e.grupo?.id || 'principal';
      const nome = sub.drawFilter.labels[k] || (itemDo[axis] ? itemDo[axis].name : k);
      const row = el('div', 'lx-chart__row mlab-axis--' + axis);
      row.setAttribute('role', 'listitem');
      row.appendChild(el('span', 'lx-chart__label', nome));
      const track = el('span', 'lx-chart__track');
      const fill = el('span', 'lx-chart__fill'); fill.style.width = Math.min(100, (Number(e.density) || 0) * 100).toFixed(1) + '%';
      track.appendChild(fill); row.appendChild(track);
      row.appendChild(el('span', 'lx-chart__value', pct(e.density) + ' · ' + (e.rotulo || '')));
      ui.chart.appendChild(row);
    });
    [d.p, d.s, d.e].forEach(it => {
      if (sub.drawFilter.semFeedback.indexOf(it.id) === -1) return;
      const row = el('p', 'lx-chart__missing small', it.name + ': sem leitura (' + (sub.drawFilter.motivos[it.id] || 'indisponível') + ').');
      ui.chart.appendChild(row);
    });
  }

  function notaFeedback(d, filtro) {
    ui.fbNote.replaceChildren();
    const linhas = [];
    const nomes = [d.p, d.s, d.e].filter(it => filtro.semFeedback.indexOf(it.id) === -1)
      .map(it => it === d.e ? it.name + ' (' + d.variante + ')' : it.name);
    if (nomes.length) linhas.push('Feedback restrito ao sorteio: ' + (nomes.length > 1 ? nomes.slice(0, -1).join(', ') + ' e ' + nomes[nomes.length - 1] : nomes[0]) + '.');
    if (filtro.via.roll) linhas.push('Roll aparece como Circulares: Circulares contém todos os dados do Roll.');
    [d.p, d.s, d.e].forEach(it => { if (filtro.semFeedback.indexOf(it.id) !== -1) linhas.push(it.name + ': sem leitura nesta captura (' + (filtro.motivos[it.id] || 'indisponível') + ').'); });
    linhas.forEach(t => ui.fbNote.appendChild(el('p', 'mb-1', t)));
    ui.fbNote.hidden = !ui.fbNote.children.length;
  }

  function icone(it) {
    const span = el('span', 'mlab-dr__icon'); span.setAttribute('aria-hidden', 'true');
    if (it.badge) { const img = el('img'); img.src = it.badge; img.alt = ''; span.appendChild(img); span.classList.add('has-badge'); }
    else { const svg = document.createElementNS(SVG_NS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24');
      const p = document.createElementNS(SVG_NS, 'path'); p.setAttribute('d', it.iconPath || ''); svg.appendChild(p); span.appendChild(svg); }
    return span;
  }

  function bars(r, destaque, rotulos, empilhado) {
    const ul = el('ul', 'mlab-dr__bars' + (empilhado ? ' mlab-dr__bars--tipos' : ''));
    const ints = inteiros(r.frac);
    Object.keys(r.frac).forEach(v => {
      const li = el('li', 'mlab-dr__bar' + (v === destaque ? ' is-drawn' : '') + (v === r.dominante ? ' is-dominant' : ''));
      if (r.empate && r.empate.indexOf(v) !== -1) li.classList.add('is-dominant');
      if (rotulos && rotulos[v] && rotulos[v] !== v) li.title = rotulos[v];
      li.appendChild(el('span', 'mlab-dr__bar-label', v));
      const track = el('span', 'mlab-dr__bar-track'), fill = el('span', 'mlab-dr__bar-fill');
      fill.style.width = (r.frac[v] * 100).toFixed(1) + '%';
      track.appendChild(fill); li.appendChild(track);
      li.appendChild(el('span', 'mlab-dr__bar-value', ints[v] + '%'));
      ul.appendChild(li);
    });
    return ul;
  }

  function corpo(it, r, variante) {
    const box = el('div', 'mlab-dr__reading');
    if (!r || !r.ok) { box.appendChild(el('p', 'mlab-dr__value is-muted', 'Sem leitura: ' + ((r && r.motivo) || '—') + '.')); return box; }
    if (it.axis === 'external') {
      const p = el('p', 'mlab-dr__value');
      p.appendChild(el('span', 'mlab-dr__band', variante));
      p.appendChild(document.createTextNode(' ' + inteiros(r.frac)[variante] + '% ' + (BASE_PERCENTUAL[it.id] || 'do trecho') + ' · ' + predomina(r, variante)));
      box.appendChild(p);
      if (it.id === 'direcoes' && r.janelas) box.appendChild(el('p', 'mlab-dr__value', 'Sem deslocamento em ' + pct(r.semDeslocamento) + ' do trecho.'));
      box.appendChild(bars(r, variante));
    } else {
      const st = el('p', 'mlab-dr__value');
      st.appendChild(el('span', 'mlab-dr__band', r.presenca.rotulo));
      st.appendChild(document.createTextNode(' ' + pct(r.density) + ' do trecho · ' + r.events + (r.events === 1 ? ' ocorrência' : ' ocorrências') +
        (r.tipos && (r.tipos.dominante || r.tipos.empate) ? ' · ' + predomina(r.tipos, null) : '')));
      box.appendChild(st);
      if (r.tipos) {
        box.appendChild(el('p', 'mlab-dr__bars-title', 'Por ' + r.tiposEixo + ' · % ' + (BASE_PERCENTUAL.tipos || 'das ocorrências')));
        box.appendChild(bars(r.tipos, null, r.tiposRotulos, true));
      }
      if (Array.isArray(r.extras)) r.extras.forEach(x => {
        box.appendChild(el('p', 'mlab-dr__bars-title', x.titulo + ' · % ' + x.base + ' (' + x.dist.total + ')'));
        box.appendChild(bars(x.dist, null, null, true));
      });
      if (r.nota) box.appendChild(el('p', 'mlab-dr__value is-muted mlab-dr__note', r.nota));
    }
    return box;
  }

  function renderCards(res, rd, d, meta, r) {
    ui.combo.replaceChildren();
    const head = el('div', 'mlab-dr__combo-head');
    head.appendChild(el('p', 'mlab-dr__combo-title', 'Combinação sorteada: ' + comboTitle(d)));
    const curta = r.motivo !== 'meta';
    head.appendChild(el('p', 'mlab-dr__combo-meta', 'Captura ao vivo · ' + segTxt(meta.durationSec) + ' de ' + segTxt(r.alvo) + ' sugeridos' +
      (curta ? ' (encerrada antes do tempo de exploração)' : '') + ' · ' + r.fps + ' fps' +
      (r.semPose ? ' · ' + r.semPose + ' quadros sem pessoa detectada' : '')));
    ui.combo.appendChild(head);
    const grid = el('div', 'mlab-dr__combo-grid');
    [[d.p, rd.principal], [d.s, rd.secundario], [d.e, rd.externo]].forEach(([it, s]) => {
      const card = el('article', 'mlab-dr__card mlab-axis--' + it.axis);
      const h = el('div', 'mlab-dr__card-head');
      h.appendChild(icone(it));
      const t = el('div');
      t.appendChild(el('span', 'mlab-dr__axis', AXIS_LABEL[it.axis]));
      t.appendChild(el('h4', 'mlab-dr__name', it.axis === 'external' ? it.name + ': ' + d.variante : it.name));
      h.appendChild(t);
      let verdict;
      if (!s.ok) verdict = el('span', 'mlab-dr__verdict is-unknown', 'Sem leitura');
      else if (it.axis === 'external') verdict = el('span', 'mlab-dr__verdict ' + (s.presente ? 'is-yes' : 'is-no'), s.presente ? (s.eDominante ? 'Predominante' : 'Presente') : 'Ausente');
      else verdict = el('span', 'mlab-dr__verdict ' + (s.presente ? 'is-yes' : 'is-no'), s.presente ? 'Detectado' : 'Não detectado');
      h.appendChild(verdict);
      card.appendChild(h);
      card.appendChild(corpo(it, res.byId[it.id], it.axis === 'external' ? d.variante : null));
      grid.appendChild(card);
    });
    ui.combo.appendChild(grid);
  }

  // ── eventos ──
  ui.activate.addEventListener('click', ativar);
  ui.off.addEventListener('click', desligar);
  ui.start.addEventListener('click', iniciarContagem);
  ui.stop.addEventListener('click', () => encerrar('usuario'));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && fase === 'recording') encerrar('oculta');
    else if (document.hidden && fase === 'countdown') cancelarContagem();
  });
  window.addEventListener('pagehide', () => { if (loop) loop.stop(); fecharCamera(stream, ui.video); });

  sync();
  renderMeters(null);

  return {
    /** Sorteio vigente (detail de 'mlab:draw') ou null. Ignorado durante a captura. */
    setDraw(detail) {
      if (busy()) return false;
      draw = detail ? { ...detail, used: false } : null;
      if (!busy()) renderMeters(null);
      sync();
      return true;
    },
    isBusy: busy,
    getState: () => ({ fase, temSorteio: !!(draw && !draw.used) }),
    /** Sai da opção "Ao vivo": cancela contagem e desliga a câmera. */
    deactivate() {
      if (fase === 'countdown') cancelarContagem();
      if (fase === 'recording' || fase === 'finishing') return false;
      if (fase === 'ready') desligar();
      return true;
    }
  };
}
