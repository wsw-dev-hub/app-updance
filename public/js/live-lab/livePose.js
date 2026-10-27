// ============================================================================
// livePose.js — CÂMERA + MEDIAPIPE POSE (CAPTURA AO VIVO)
// ============================================================================
// Independente do motor do vídeo gravado: importa o Tasks Vision por conta
// própria (mesma versão, mesmo modelo e mesmo modo VIDEO de fpsCalculate.js)
// e não lê nem escreve window.FilesetResolver / PoseLandmarker / DrawingUtils.
// Nada é gravado: os quadros da câmera só passam pelo detector de pose; o
// que fica em memória são os 33 pontos de cada quadro, durante a captura.
// ============================================================================

import { MEDIAPIPE, CAPTURE, POSE_EDGES, LEFT_POINTS } from './liveConfig.js';

let _modulo = null;
function carregarModulo() {
  if (!_modulo) _modulo = import(/* @vite-ignore */ MEDIAPIPE.module).catch(err => { _modulo = null; throw err; });
  return _modulo;
}

export class PoseErro extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Cria o PoseLandmarker (VIDEO, 1 pessoa). */
export async function criarDetectorDePose() {
  const m = await carregarModulo();
  const vision = await m.FilesetResolver.forVisionTasks(MEDIAPIPE.wasm);
  return m.PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MEDIAPIPE.model },
    runningMode: 'VIDEO',
    numPoses: MEDIAPIPE.numPoses
  });
}

/** Abre a câmera no <video>. Erros traduzidos em PoseErro com código. */
export async function abrirCamera(video) {
  if (!window.isSecureContext) throw new PoseErro('insecure', 'A câmera só funciona em página segura (https).');
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new PoseErro('unsupported', 'Este navegador não oferece acesso à câmera.');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: CAPTURE.video, audio: false });
  } catch (err) {
    const nome = err && err.name;
    if (nome === 'NotAllowedError' || nome === 'SecurityError') throw new PoseErro('denied', 'O acesso à câmera foi negado. Libere a câmera nas permissões do navegador e tente de novo.');
    if (nome === 'NotFoundError' || nome === 'OverconstrainedError') throw new PoseErro('notfound', 'Nenhuma câmera disponível foi encontrada.');
    if (nome === 'NotReadableError' || nome === 'AbortError') throw new PoseErro('busy', 'A câmera está em uso por outro aplicativo ou aba.');
    throw new PoseErro('unknown', 'Não foi possível abrir a câmera.');
  }
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.srcObject = stream;
  try { await video.play(); } catch (_) { /* autoplay mudo é permitido; se falhar, o loop espera */ }
  if (!video.videoWidth) {
    await new Promise(res => {
      const ok = () => { video.removeEventListener('loadedmetadata', ok); res(); };
      video.addEventListener('loadedmetadata', ok);
      setTimeout(ok, 3000);
    });
  }
  return stream;
}

export function fecharCamera(stream, video) {
  try { (stream?.getTracks?.() || []).forEach(t => t.stop()); } catch (_) { /* já encerrada */ }
  if (video) { try { video.pause(); } catch (_) { /* */ } video.srcObject = null; }
}

/**
 * Laço de quadros: um callback por quadro NOVO da câmera.
 * requestVideoFrameCallback quando existe; senão requestAnimationFrame com
 * conferência de currentTime (não processa o mesmo quadro duas vezes).
 * onFrame(nowMs) recebe um carimbo monotônico em ms.
 */
export class FrameLoop {
  constructor(video, onFrame) {
    this.video = video; this.onFrame = onFrame; this.ativo = false; this._id = null; this._ultimo = -1;
    this._rvfc = typeof video.requestVideoFrameCallback === 'function';
  }
  start() {
    if (this.ativo) return;
    this.ativo = true;
    const tick = (now, meta) => {
      if (!this.ativo) return;
      const t = meta && Number.isFinite(meta.mediaTime) ? meta.mediaTime : this.video.currentTime;
      if (t !== this._ultimo && this.video.readyState >= 2) {
        this._ultimo = t;
        try { this.onFrame(performance.now()); } catch (err) { console.error('[live-lab] quadro', err); }
      }
      this._agendar(tick);
    };
    this._agendar(tick);
  }
  _agendar(tick) {
    this._id = this._rvfc ? this.video.requestVideoFrameCallback(tick) : requestAnimationFrame(now => tick(now, null));
  }
  stop() {
    this.ativo = false;
    if (this._id !== null) {
      if (this._rvfc && typeof this.video.cancelVideoFrameCallback === 'function') this.video.cancelVideoFrameCallback(this._id);
      else cancelAnimationFrame(this._id);
    }
    this._id = null;
  }
}

/** Desenha o esqueleto no canvas sobreposto (coordenadas normalizadas). */
export function desenharEsqueleto(ctx, kp, w, h, { lados = true } = {}) {
  ctx.clearRect(0, 0, w, h);
  if (!kp) return;
  ctx.lineWidth = Math.max(2, Math.round(w / 320));
  ctx.lineCap = 'round';
  for (const [a, b] of POSE_EDGES) {
    const p = kp[a], q = kp[b];
    if (!p || !q || p.visibility < 0.5 || q.visibility < 0.5) continue;
    ctx.strokeStyle = lados ? (LEFT_POINTS.has(a) && LEFT_POINTS.has(b) ? '#66FFFF' : (!LEFT_POINTS.has(a) && !LEFT_POINTS.has(b) && a > 10 ? '#FA33A1' : '#DFE0F2')) : '#DFE0F2';
    ctx.beginPath(); ctx.moveTo(p.x * w, p.y * h); ctx.lineTo(q.x * w, q.y * h); ctx.stroke();
  }
  ctx.fillStyle = '#ffffff';
  const r = Math.max(2.5, w / 260);
  kp.forEach((p, i) => {
    if (!p || p.visibility < 0.5 || (i > 0 && i < 11)) return;
    ctx.beginPath(); ctx.arc(p.x * w, p.y * h, r, 0, Math.PI * 2); ctx.fill();
  });
}

/** Quantos pontos-chave do corpo inteiro estão visíveis (enquadramento). */
export function enquadramento(kp) {
  if (!kp) return { ok: false, faltam: 'corpo' };
  const vis = i => kp[i] && kp[i].visibility > 0.5;
  const ombros = vis(11) && vis(12), quadris = vis(23) && vis(24), joelhos = vis(25) || vis(26), tornozelos = vis(27) || vis(28);
  if (!ombros || !quadris) return { ok: false, faltam: 'tronco' };
  if (!joelhos || !tornozelos) return { ok: false, faltam: 'pernas' };
  return { ok: true, faltam: null };
}
