// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// liveEngine.js — MOTOR CINEMÁTICO DA CAPTURA AO VIVO
// ============================================================================
// Recebe, quadro a quadro, os 33 pontos do MediaPipe vindos da câmera e
// reproduz o laço temporal do motor do vídeo gravado (explosionCalculator.js,
// rodada 19) nas partes que alimentam os fundamentos do sorteio:
//   • camada espacial (SpatialProxyLayer) [cópia]
//   • payload postural dos pulsos (torsoMidY, joelhos, tronco↔joelhos,
//     centros de quadril e ombros)
//   • referencial dos ombros (cabeça) e dos pés (footVel)
//   • por segmento: centróide relativo às âncoras, Kalman 6D de velocidade
//     constante (mesmas matrizes, por eixo — sem math.js), ramo de pausa,
//     velocidade normalizada pela escala corporal, aceleração, jerk,
//     amortecimento do core, picos de jerk (faixas LEVELS) e esforço por
//     quadro (liveEffort.js)
//   • postura (níveis) e trajetória (direções, percurso da fragmentação)
//   • detector de fundamentos (liveDetectors.js)
// finalize() devolve um objeto com o MESMO formato lido pelos módulos de
// sorteio/feedback (segments, postureAnalysis, global.*), para que
// liveReport.js aplique as mesmas leituras do vídeo gravado.
// Independente: importa só arquivos de /js/live-lab/.
// ============================================================================

import { SEGMENTS, HEAVY_SUBSEG_SEGS, ENGINE, LEVELS, EFFORT_NAMES, SEGMENT_WEIGHTS, BODY_SCALE, engineConfig } from './liveConfig.js';
import { LiveFundamentalsDetector } from './liveDetectors.js';
import { createEffortLevels } from './liveEffort.js';

// ── SpatialProxyLayer [cópia integral de spatialProxyLayer.js] ──
// spatialProxyLayer.js
// Camada complementar de proxies espaciais derivados de proporções corporais.
// NÃO substitui kalman6D — opera em paralelo, lendo posições XY estabilizadas.
// Emite sinais qualitativos para reforçar detecção de ondas sagitais e torções
// transversais assimétricas.
//
// Rodada B13 — Guard de postura passa a descartar APENAS horizontalidade
// inequívoca (deitado, ratio ≤ postureHorizontalThreshold, default 1.2).
// Agachamentos, inclinações e ground moves parciais deixam de ser descartados.

class SpatialProxyLayer {
  // postureThreshold: fronteira operacional do guard de postura (l. 15–20 abaixo).
  // Default 1.5 = razão altura/largura mínima do tronco para considerar o dançarino
  // ereto. Substituível pelo consumidor via new SpatialProxyLayer({ postureThreshold: X }).
  constructor({
    windowFrames = 60,
    percentile = 90,
    // Rodada B13 — semântica invertida: agora é o LIMITE SUPERIOR da faixa
    // horizontal (deitado). Frames com ratio ABAIXO OU IGUAL são descartados;
    // frames ACIMA são válidos. Default 1.2 = topo empírico do "deitado"
    // documentado no comentário abaixo. Aceita `postureThreshold` como alias
    // para não quebrar chamadores legados da Rodada 2.
    postureHorizontalThreshold,
    postureThreshold  // DEPRECATED — alias legado; será removido em rodada futura.
  } = {}) {
    this.windowFrames = windowFrames;   // baseline sobre ~2s a 30fps
    this.percentile   = percentile;
    // Buffers circulares de distâncias projetadas normalizadas.
    // Rodada B12 — buffers dx_ht/dx_th adicionados para o canal coronal
    // (body wave lateral). Semântica análoga a d_ht/d_th, mas exclusivamente
    // sobre o eixo X (deslocamento lateral relativo entre pares de segmentos).
    // Consumidos por detectWavePropaganteCoronal via z_dev_lat_ht/z_dev_lat_th.
    this._buf = { d_ht: [], d_th: [], w_sh: [], w_hp: [], w_ce: [],
                  dx_ht: [], dx_th: [] };
    // Piso de ruído XY esperado (normalizado por bodyScale) — calibrado empiricamente
    this.xyNoiseFloor = 0.005;
        // ── GUARD DE POSTURA (Rodada B13 — semântica invertida) ──────────────────
    // Razão altura/largura MÁXIMA da bounding box do tronco para o frame ser
    // considerado HORIZONTAL (deitado). Frames com ratio ≤ limiar são marcados
    // como não-verticais (posture_vertical=false) e o consumidor os pula na
    // detecção de fundamentos. Frames com ratio > limiar são preservados —
    // inclui agachamentos, inclinações profundas, tilts e ground moves parciais
    // (zona intermediária ratio ≈ 1.2–3.0), que antes eram descartados
    // agressivamente pelo threshold 1.5 da Rodada 2.
    //
    // Faixas empíricas:
    //   Deitado inequívoco (descartar): ratio ≈ 0.3 – 1.2
    //   Zona intermediária (preservar): ratio ≈ 1.2 – 3.0
    //   Ereto típico       (preservar): ratio ≈ 3.0 – 5.0
    //
    // Default 1.2 = topo empírico do "deitado" — descarta apenas o range de
    // horizontalidade inequívoca. Aceita `postureThreshold` como alias legado.
    this.postureHorizontalThreshold =
      (postureHorizontalThreshold !== undefined) ? postureHorizontalThreshold
      : (postureThreshold          !== undefined) ? postureThreshold
      : 1.2;
    // Mantém o nome legado como espelho read-only para eventuais leituras
    // externas (diagnóstico). NÃO usar internamente — a fonte da verdade é
    // postureHorizontalThreshold.
    this.postureThreshold = this.postureHorizontalThreshold;
  }

  _push(key, value) {
    const b = this._buf[key];
    b.push(value);
    if (b.length > this.windowFrames) b.shift();
  }

  _percentileP90(key) {
    const b = this._buf[key];
    if (b.length === 0) return 0;
    const sorted = [...b].sort((a, b) => a - b);
    const idx = Math.floor(sorted.length * this.percentile / 100);
    return sorted[Math.min(idx, sorted.length - 1)];
  }

  /**
   * Chamado uma vez por frame, após o Kalman produzir posições estabilizadas.
   * @param {Object} kp  Objeto com posições XY estabilizadas dos landmarks-chave.
   *   Formato esperado: { head, torso, hips, shoulderL, shoulderR, hipL, hipR, earL?, earR? }
   *   earL/earR são OPCIONAIS — usados exclusivamente para computar rot_mag_ce
   *   (rotação axial cervical). Quando ausentes ou null, w_ce=0 e rot_mag_ce/
   *   conf_rot_ce são forçados a 0 (detectTorcao trata como cervical parada).
   *   Cada valor é { x, y } — Z do Kalman NÃO é usado aqui (é o sinal ruidoso).
   * @param {number} bodyScale  Escala corporal do frame atual (do preprocessing).
   * @returns {Object}  Proxies computados.
   */
  update(kp, bodyScale = 1.0) {
    const bs = Math.max(bodyScale, 1e-6);

    // ── DISTÂNCIAS PROJETADAS NORMALIZADAS ──
    const d_ht = Math.hypot(kp.head.x  - kp.torso.x, kp.head.y  - kp.torso.y) / bs;
    const d_th = Math.hypot(kp.torso.x - kp.hips.x,  kp.torso.y - kp.hips.y)  / bs;
    const w_sh = Math.hypot(kp.shoulderR.x - kp.shoulderL.x,
                            kp.shoulderR.y - kp.shoulderL.y) / bs;
    const w_hp = Math.hypot(kp.hipR.x - kp.hipL.x,
                            kp.hipR.y - kp.hipL.y) / bs;
    // Largura da linha das orelhas — proxy da rotação axial do cíngulo cefálico.
    // Ausência de earL/earR (par não visível ou não injetado pelo consumidor)
    // resulta em w_ce=0; rot_mag_ce/conf_rot_ce são zerados pelo guard adiante.
    const w_ce = (kp.earL && kp.earR)
      ? Math.hypot(kp.earR.x - kp.earL.x, kp.earR.y - kp.earL.y) / bs
      : 0;

    this._push('d_ht', d_ht); this._push('d_th', d_th);
    this._push('w_sh', w_sh); this._push('w_hp', w_hp);

    // ── EIXO CORONAL (Rodada B12) ─────────────────────────────────────────
    // Deslocamento lateral RELATIVO entre pares de segmentos, normalizado por
    // bodyScale. Módulo (|Δx|) para tratar body roll lateral esquerda↔direita
    // como o mesmo evento. Semântica homóloga a d_ht/d_th: em body wave coronal,
    // o segmento superior desloca-se lateralmente enquanto o inferior fica em
    // fase oposta → dx_ht e dx_th oscilam entre pico (fase desalinhada) e ≈0
    // (fase realinhada). P90 rolling captura o pico; z_dev_lat_* marca fase
    // de realinhamento.
    const dx_ht = Math.abs(kp.head.x  - kp.torso.x) / bs;
    const dx_th = Math.abs(kp.torso.x - kp.hips.x)  / bs;
    this._push('dx_ht', dx_ht); this._push('dx_th', dx_th);
    // w_ce só entra no buffer quando earL/earR estão disponíveis; pushs de
    // w_ce=0 (ausência) contaminariam a P90 cervical, subestimando base_ce e
    // gerando falsos positivos de rot_mag_ce nos frames seguintes.
    if (w_ce > 0) this._push('w_ce', w_ce);

    // ── BASELINES ADAPTATIVAS ──
    const base_ht = this._percentileP90('d_ht') || d_ht;
    const base_th = this._percentileP90('d_th') || d_th;
    const base_sh = this._percentileP90('w_sh') || w_sh;
    const base_hp = this._percentileP90('w_hp') || w_hp;
    const base_ce = this._percentileP90('w_ce') || w_ce;
    // Rodada B12 — baselines rolantes P90 dos módulos laterais para o canal
    // coronal. Fallback para o valor atual em janela ainda não populada
    // (mesma convenção dos verticais).
    const base_ht_lat = this._percentileP90('dx_ht') || dx_ht;
    const base_th_lat = this._percentileP90('dx_th') || dx_th;

    // Razões clampadas em [0, 1.05] (leve overshoot admitido para ruído)
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const r_ht = clamp(d_ht / (base_ht + 1e-9), 0, 1.05);
    const r_th = clamp(d_th / (base_th + 1e-9), 0, 1.05);
    const r_sh = clamp(w_sh / (base_sh + 1e-9), 0, 1.05);
    const r_hp = clamp(w_hp / (base_hp + 1e-9), 0, 1.05);
    const r_ce = clamp(w_ce / (base_ce + 1e-9), 0, 1.05);
    // Rodada B12 — razões laterais para o canal coronal.
    const r_ht_lat = clamp(dx_ht / (base_ht_lat + 1e-9), 0, 1.05);
    const r_th_lat = clamp(dx_th / (base_th_lat + 1e-9), 0, 1.05);

    // ── MAGNITUDES (proxies principais) ──
    const z_dev_ht     = Math.max(0, 1 - r_ht);
    const z_dev_th     = Math.max(0, 1 - r_th);
    const rot_mag_sh   = Math.max(0, 1 - r_sh);
    const rot_mag_hp   = Math.max(0, 1 - r_hp);
    // rot_mag_ce — magnitude de rotação axial da cabeça (encurtamento da linha
    // earL↔earR normalizada pela P90 histórica). Mesma semântica de rot_mag_sh/
    // rot_mag_hp. GUARD DE AUSÊNCIA obrigatório: sem earL/earR, w_ce=0 e base_ce
    // também zera → 1 - 0/(0+1e-9) ≈ 1.0 (máximo!) provocaria falso positivo
    // permanente de torc_cervical. Forçando 0 quando w_ce===0 elimina a patologia.
    const rot_mag_ce   = w_ce > 0 ? Math.max(0, 1 - r_ce) : 0;

    // ── MAGNITUDES CORONAIS (Rodada B12) ─────────────────────────────────
    // z_dev_lat_ht/z_dev_lat_th — encurtamento normalizado da distância lateral
    // relativa entre head↔torso e torso↔hips. Consumidos por
    // detectWavePropaganteCoronal em fundamentalsDetector.js. Semântica idêntica
    // aos verticais (z_dev_ht/z_dev_th), plano trocado.
    const z_dev_lat_ht = Math.max(0, 1 - r_ht_lat);
    const z_dev_lat_th = Math.max(0, 1 - r_th_lat);

    // ── TWIST ASSIMÉTRICO (canal derivado robusto) ──
    // Positivo: ombros giram mais que quadris (samba shoulders).
    // Negativo: quadris giram mais que ombros (isolação de quadril).
    // Zero em rotação em bloco OU em contrarotação (ambiguidade monocular).
    const twist_asymmetry = rot_mag_sh - rot_mag_hp;

    // ── CONFIANÇAS ──
    const noiseRatio = (base) => 3 * Math.SQRT2 * this.xyNoiseFloor / (base + 1e-9);
    const conf_z_ht  = clamp(z_dev_ht   / (noiseRatio(base_ht) + 1e-9), 0, 1);
    const conf_z_th  = clamp(z_dev_th   / (noiseRatio(base_th) + 1e-9), 0, 1);
    const conf_rot_sh= clamp(rot_mag_sh / (noiseRatio(base_sh) + 1e-9), 0, 1);
    const conf_rot_hp= clamp(rot_mag_hp / (noiseRatio(base_hp) + 1e-9), 0, 1);
    // Confiança 0 quando o próprio rot_mag_ce foi zerado pelo guard de ausência.
    const conf_rot_ce= w_ce > 0
      ? clamp(rot_mag_ce / (noiseRatio(base_ce) + 1e-9), 0, 1)
      : 0;
    // Rodada B12 — confianças coronais. Mesma fórmula ruído/magnitude dos
    // verticais, aplicada aos baselines laterais.
    const conf_z_lat_ht = clamp(z_dev_lat_ht / (noiseRatio(base_ht_lat) + 1e-9), 0, 1);
    const conf_z_lat_th = clamp(z_dev_lat_th / (noiseRatio(base_th_lat) + 1e-9), 0, 1);
    // Sinal de DIFERENÇA: confiança = do cíngulo que EFETIVAMENTE gira (max, não min).
    // min() zerava o giro isolado (samba shoulders / isolação de quadril) — o caso-alvo.
    // Bloco/contrarotação já dão twist_asymmetry≈0, então passar no gate é inócuo.
    const conf_twist = Math.max(conf_rot_sh, conf_rot_hp);

    // ── GUARD DE POSTURA (bounding box do tronco — Rodada B13) ───────────────
    // Altura: span vertical head↔hips (proxy do tronco, já que não temos pés no kp).
    // Largura: máximo entre largura de ombros e largura de quadris (o cíngulo mais
    // largo domina — evita subestimar largura quando um dos cíngulos está encurtado
    // por rotação axial). Bodyscale cancela-se na razão (grandezas dimensionais iguais).
    //
    // Semântica invertida (B13): posture_vertical=false SÓ quando o dançarino está
    // inequivocamente HORIZONTAL (ratio ≤ postureHorizontalThreshold, default 1.2).
    // Agachamentos, inclinações profundas e ground moves parciais (zona 1.2–3.0)
    // agora passam como frames válidos.
    //   Ereto típico:       ratio ≈ 3.0–5.0  → posture_vertical=true  (válido)
    //   Zona intermediária: ratio ≈ 1.2–3.0  → posture_vertical=true  (válido)
    //   Deitado inequívoco: ratio ≈ 0.3–1.2  → posture_vertical=false (descartado)
    const posture_h = Math.abs(kp.head.y - kp.hips.y);
    const posture_w = Math.max(
      Math.hypot(kp.shoulderR.x - kp.shoulderL.x, kp.shoulderR.y - kp.shoulderL.y),
      Math.hypot(kp.hipR.x - kp.hipL.x, kp.hipR.y - kp.hipL.y)
    );
    const posture_ratio = posture_h / Math.max(posture_w, 1e-9);
    const posture_vertical = posture_ratio > this.postureHorizontalThreshold;

    
    // ── SINAL BILATERAL ORIENTADO (Rodada B11) ───────────────────────────────
    // Preserva a INFORMAÇÃO DE FASE que rot_mag_sh/rot_mag_hp/rot_mag_ce perdem
    // por serem derivados do módulo da largura bilateral (função periódica de
    // período 180°: frontal 0°, dorsal 180° e pós-giro 360° produzem o mesmo
    // rot_mag ≈ 0 — indistinguíveis).
    //
    // Convenção MediaPipe: shoulder_left / hip_left são anatômicos do dançarino.
    // Frontal:  shoulder_left aparece à direita da tela → shoulder_left.x >
    //           shoulder_right.x → sign > 0.
    // Dorsal:   após 180° de rotação axial, shoulder_left aparece à esquerda da
    //           tela → sign < 0.
    // Cada inversão de sign corresponde a ~180° de rotação axial acumulada.
    // Duas inversões consecutivas no mesmo sentido = revolução completa (360°).
    //
    // Confiança: perto de 90°/270° (cíngulo perpendicular à câmera), w_X ≈ 0 e
    // o sign fica ruidoso. bilateral_conf_X = w_X / base_X age como gate de
    // validade — consumidor (detectGiro) só considera inversões quando conf
    // ≥ giroSignConfMin do frame anterior E do posterior.
    const dx_sh = kp.shoulderL.x - kp.shoulderR.x;
    const dx_hp = kp.hipL.x - kp.hipR.x;
    const bilateral_sign_sh = dx_sh > 0 ? 1 : (dx_sh < 0 ? -1 : 0);
    const bilateral_sign_hp = dx_hp > 0 ? 1 : (dx_hp < 0 ? -1 : 0);
    // Reusa base_sh/base_hp já computadas acima (P90 rolantes das larguras).
    // Sem clamp adicional — 0 em cíngulo perpendicular, ~1 em frontal/dorsal.
    const bilateral_conf_sh = w_sh / (base_sh + 1e-9);
    const bilateral_conf_hp = w_hp / (base_hp + 1e-9);

    return {
      z_dev_ht, z_dev_th,
      rot_mag_sh, rot_mag_hp,
      // Rotação axial cervical (Rodada 8) — consumida por detectTorcao para
      // torc_cervical (D.5(b): isolamento estrito — sh/hp abaixo do piso) e
      // torc_bloco_cefalico/torc_bloco_axial (D.6(b+c)).
      rot_mag_ce, conf_rot_ce,
      twist_asymmetry,
      conf_z_ht, conf_z_th,
      conf_rot_sh, conf_rot_hp, conf_twist,
      // Rodada B11 — canais orientados consumidos por detectGiro (interno ao
      // fundamentalsDetector) para desambiguar giros de torções em bloco.
      bilateral_sign_sh, bilateral_sign_hp,
      bilateral_conf_sh, bilateral_conf_hp,
      // Rodada B12 — canais coronais consumidos por detectWavePropaganteCoronal
      // (interno ao fundamentalsDetector) para body wave lateral. Simetria total
      // com o par sagital z_dev_ht/z_dev_th, conf_z_ht/conf_z_th.
      z_dev_lat_ht, z_dev_lat_th,
      conf_z_lat_ht, conf_z_lat_th,
      // ── Guard de postura (Rodada 2) ────────────────────────────────────────
      // Consumidor deve pular a detecção de fundamentos quando posture_vertical=false.
      // posture_ratio exposto para tooltips / diagnóstico / metadado de report.
      posture_ratio, posture_vertical,
    };
  }
}

// ── Kalman 6D de velocidade constante, por eixo ─────────────────────────────
// Equivalente a Kalman6DVariableDT (kalman6D.js): F, Q, H e R do original são
// separáveis por eixo (blocos 2×2 [posição, velocidade] sem termos cruzados
// entre x, y e z), e P parte de 1e-3·I — logo o filtro 6D é exatamente três
// filtros 2D independentes. Mesmos parâmetros: measNoise, procNoise,
// stationaryThreshold, zNoiseFactor; R escalado por visibilidade^-2 e
// presença^-1.5; sem correção abaixo de visibilidade 0,15.
class AxisKF {
  constructor() { this.p = 0; this.v = 0; this.a = 1e-3; this.b = 0; this.c = 1e-3; }
  predict(dt, q) {
    this.p += this.v * dt;
    const a = this.a + 2 * this.b * dt + this.c * dt * dt + q * dt * dt;
    const b = this.b + this.c * dt + q * dt;
    const c = this.c + q;
    this.a = a; this.b = b; this.c = c;
  }
  update(z, r) {
    const S = this.a + r, ka = this.a / S, kb = this.b / S, y = z - this.p;
    this.p += ka * y; this.v += kb * y;
    const a = (1 - ka) * this.a, b = (1 - ka) * this.b, c = this.c - kb * this.b;
    this.a = a; this.b = b; this.c = c;
  }
}
export class LiveKalman6D {
  constructor({ measNoise = 0.008, procNoise = 0.002, stationaryThreshold = 0.0005, zNoiseFactor = 6 } = {}) {
    Object.assign(this, { measNoise, procNoise, stationaryThreshold, zNoiseFactor });
    this.ax = [new AxisKF(), new AxisKF(), new AxisKF()];
    this.lastTimestamp = null;
  }
  apply({ px, py, pz, visibility, presence, timestamp }) {
    if (this.lastTimestamp === null) { this.lastTimestamp = timestamp; return this.output(visibility); }
    const dt = Math.max(timestamp - this.lastTimestamp, 1e-6);
    this.lastTimestamp = timestamp;
    const q = this.procNoise, qz = this.procNoise * this.zNoiseFactor;
    this.ax[0].predict(dt, q); this.ax[1].predict(dt, q); this.ax[2].predict(dt, qz);
    if (visibility < 0.15) return this.output(visibility, dt);
    const vf = Math.pow(Math.max(visibility, 0.05), -2);
    const pf = presence !== undefined ? Math.pow(Math.max(presence, 0.05), -1.5) : 1.0;
    const m = this.measNoise * vf * pf, mz = m * this.zNoiseFactor;
    this.ax[0].update(px, m); this.ax[1].update(py, m); this.ax[2].update(pz, mz);
    return this.output(visibility, dt);
  }
  output(visibility, dt = 0) {
    const vx = this.ax[0].v, vy = this.ax[1].v, vz = this.ax[2].v;
    return { x: this.ax[0].p, y: this.ax[1].p, z: this.ax[2].p, vx, vy, vz, visibility, dt,
             isStationary: Math.hypot(vx, vy, vz) < this.stationaryThreshold };
  }
}

// ── Escala corporal [espelho de calcBodyScale + bootstrap] ──────────────────
export class BodyScaleTracker {
  constructor() { this.ema = 1.0; this.samples = []; }
  static sample(kp) {
    const l = kp?.[11], r = kp?.[12];
    if (!l || !r || l.visibility < BODY_SCALE.minVis || r.visibility < BODY_SCALE.minVis) return null;
    const dist = Math.hypot(r.x - l.x, r.y - l.y, (r.z ?? 0) - (l.z ?? 0));
    if (dist < BODY_SCALE.minDist) return null;
    return Math.min(Math.max(dist / BODY_SCALE.ref, BODY_SCALE.min), BODY_SCALE.max);
  }
  // bootstrap: mediana dos primeiros quadros válidos (contagem regressiva)
  bootstrap(kp) { const s = BodyScaleTracker.sample(kp); if (s !== null) this.samples.push(s); }
  seal() {
    if (this.samples.length) { const s = [...this.samples].sort((a, b) => a - b); this.ema = s[Math.floor(s.length / 2)]; }
    return this.ema;
  }
  update(kp) {
    const s = BodyScaleTracker.sample(kp);
    if (s === null) return this.ema;
    this.ema = BODY_SCALE.alpha * s + (1 - BODY_SCALE.alpha) * this.ema;
    return this.ema;
  }
}

const SEG_KEYS = Object.keys(SEGMENTS);
const LEVEL_NAMES = LEVELS.map(l => l.name);

export class LiveEngine {
  /** @param {{fps:number, videoAspect?:number}} opts */
  constructor({ fps, videoAspect = 1 }) {
    this.cfg = engineConfig(fps);
    this.fps = fps;
    this.frameDuration = 1 / fps;
    this.fpsFactor = fps / 30;
    this.videoAspect = videoAspect;
    this.smoothFrames = Math.max(2, Math.round(0.1 * fps));
    this.clampMin = this.cfg.isVFR ? 0.25 : 0.5;
    this.clampMax = this.cfg.isVFR ? 4.0 : 2.0;
    this.pauseMicroLimit = this.cfg.pauseMicroLimit || 0.35;

    this.segmentData = {};
    this.kalmans = {}; this.lastSpeed = {}; this.lastAccel = {}; this.lastJerk = {};
    this.inactiveTime = {}; this.lastPos = {}; this.isPausing = {};
    SEG_KEYS.forEach(seg => {
      this.segmentData[seg] = {
        peaks: [], counts: Object.fromEntries(LEVEL_NAMES.map(n => [n, 0])),
        effortCounts: Object.fromEntries(EFFORT_NAMES.map(n => [n, 0])),
        velocityHistory: [], detectBuffer: [], frames: 0,
        motionShapeCounts: { linear: 0, sinuoso: 0 },
        _rapidConsecFrames: 0, _lightDirSignX: 0, _lightDirSignY: 0,
        _lightDirConsecX: 0, _lightDirConsecY: 0, _lightDirConsec: 0
      };
      this.kalmans[seg] = new LiveKalman6D({
        measNoise: this.cfg.measNoise || 0.008, procNoise: this.cfg.procNoise || 0.002,
        stationaryThreshold: this.cfg.stationaryThreshold || 0.0005, zNoiseFactor: this.cfg.zNoiseFactor || 6
      });
      this.lastSpeed[seg] = 0; this.lastAccel[seg] = 0; this.lastJerk[seg] = 0;
      this.inactiveTime[seg] = 0; this.lastPos[seg] = null; this.isPausing[seg] = false;
    });

    const fx = createEffortLevels({ segmentData: this.segmentData, fps, fpsFactor: this.fpsFactor,
      config: this.cfg, verySlowThreshold: this.cfg.verySlowThreshold });
    this.EFFORT_LEVELS = fx.EFFORT_LEVELS;
    this.speedXYZ = fx.speedXYZ;
    this.VZ = fx.VZ_SPEED_WEIGHT;
    this.whipBufferSize = Math.max(fx.WHIP_WINDOW * 2, Math.round(0.500 * fps));

    this.detector = new LiveFundamentalsDetector({ fps });
    this.spatialProxy = new SpatialProxyLayer({ windowFrames: Math.max(30, Math.max(1, Math.round(2.0 * fps))) });
    this.lastProxies = null;
    this._shoulderRefBuffer = []; this._shoulderRefMissStreak = 0;
    this.lastFootRef = null; this.lastFootRefTime = null;

    this.postureAnalysis = { timeDistribution: { standing: 0, inclined: 0, crouched: 0, ground: 0 },
                             history: [], trajectory: [], _smooth: null };
    this.currentPosture = null;
    this.frames = 0;          // quadros recebidos
    this.prev = null;
    this.startTime = null;    // tempo do 1º quadro recebido (início do trecho)
    this.lastTime = null;
    this.analysisStartTime = null;
  }

  /** Quadro da câmera: { time (s), kp (33 pontos), bodyScale } */
  push(frame) {
    if (!frame || !Array.isArray(frame.kp)) return;
    const curr = { time: frame.time, stabilized: frame.kp, bodyScale: frame.bodyScale };
    if (this.startTime === null) { this.startTime = curr.time; this.analysisStartTime = curr.time; }
    this.lastTime = curr.time;
    const i = this.frames++;
    // Aquecimento [espelho]: o laço do motor começa em i = WARMUP_FRAMES + 1
    // com prev = quadro WARMUP_FRAMES (o laço de aquecimento do motor não
    // altera estado — ver relatório da rodada 25).
    if (i >= ENGINE.warmupFrames + 1 && this.prev) this._step(this.prev, curr);
    this.prev = curr;
  }

  _step(prev, curr) {
    const dt = curr.time - prev.time || this.frameDuration;
    const kp = curr.stabilized;
    const snap = { timestamp: curr.time, segments: {}, proxies: null };

    // ── camada espacial ──
    {
      const nose = kp[0], earL = kp[7], earR = kp[8], shL = kp[11], shR = kp[12], hpL = kp[23], hpR = kp[24];
      const minVis = 0.5;
      const ok = nose?.visibility > minVis && shL?.visibility > minVis && shR?.visibility > minVis
              && hpL?.visibility > minVis && hpR?.visibility > minVis;
      const earsOk = earL?.visibility > minVis && earR?.visibility > minVis;
      if (ok) {
        const torsoMid = { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 };
        const hipsMid  = { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 };
        this.lastProxies = this.spatialProxy.update({ head: nose, torso: torsoMid, hips: hipsMid,
          shoulderL: shL, shoulderR: shR, hipL: hpL, hipR: hpR,
          earL: earsOk ? earL : null, earR: earsOk ? earR : null }, curr.bodyScale || 1);
      } else this.lastProxies = null;
    }
    snap.proxies = this.lastProxies;

    // ── payload postural (pulsos) ──
    {
      const minVis = 0.5;
      const shL = kp[11], shR = kp[12], hpL = kp[23], hpR = kp[24], knL = kp[25], knR = kp[26], anL = kp[27], anR = kp[28];
      const visShL = shL?.visibility > minVis, visShR = shR?.visibility > minVis;
      const visHpL = hpL?.visibility > minVis, visHpR = hpR?.visibility > minVis;
      const visKnL = knL?.visibility > minVis, visKnR = knR?.visibility > minVis;
      const visAnL = anL?.visibility > minVis, visAnR = anR?.visibility > minVis;
      const torsoMidY = (visShL && visShR && visHpL && visHpR) ? (shL.y + shR.y + hpL.y + hpR.y) / 4 : null;
      const kneeAng = (hip, knee, ankle, vh, vk, va) => {
        if (!(vh && vk && va)) return null;
        const ux = hip.x - knee.x, uy = hip.y - knee.y, vx = ankle.x - knee.x, vy = ankle.y - knee.y;
        const nu = Math.hypot(ux, uy), nv = Math.hypot(vx, vy);
        if (nu < 1e-9 || nv < 1e-9) return null;
        let cos = (ux * vx + uy * vy) / (nu * nv);
        if (cos > 1) cos = 1; if (cos < -1) cos = -1;
        return Math.acos(cos) * 180 / Math.PI;
      };
      const kneeAngleL = kneeAng(hpL, knL, anL, visHpL, visKnL, visAnL);
      const kneeAngleR = kneeAng(hpR, knR, anR, visHpR, visKnR, visAnR);
      let torsoToKneeDist = null;
      if (torsoMidY !== null && (visKnL || visKnR)) {
        const torsoMidX = (shL.x + shR.x + hpL.x + hpR.x) / 4;
        let kx, ky;
        if (visKnL && visKnR) { kx = (knL.x + knR.x) / 2; ky = (knL.y + knR.y) / 2; }
        else if (visKnL) { kx = knL.x; ky = knL.y; } else { kx = knR.x; ky = knR.y; }
        torsoToKneeDist = Math.hypot(torsoMidX - kx, torsoMidY - ky);
      }
      const hipCenter = (visHpL && visHpR) ? { x: (hpL.x + hpR.x) / 2, y: (hpL.y + hpR.y) / 2 } : null;
      const shoulderCenter = (visShL && visShR) ? { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 } : null;
      snap.postural = { torsoMidY, kneeAngleL, kneeAngleR, torsoToKneeDist, hipCenter, shoulderCenter,
        visibility: { shoulders: visShL && visShR, hips: visHpL && visHpR, kneeL: visKnL, kneeR: visKnR, ankleL: visAnL, ankleR: visAnR } };
    }

    // ── referencial dos ombros (cabeça) ──
    let shoulderRef = null;
    {
      let sx = 0, sy = 0, sz = 0, c = 0;
      [11, 12].forEach(idx => { const p = kp[idx]; if (p?.visibility > 0.5) { sx += p.x; sy += p.y; sz += (p.z ?? 0); c++; } });
      const raw = c > 0 ? { x: sx / c, y: sy / c, z: sz / c } : null;
      if (raw) { this._shoulderRefMissStreak = 0; this._shoulderRefBuffer.push(raw); if (this._shoulderRefBuffer.length > 5) this._shoulderRefBuffer.shift(); }
      else if (++this._shoulderRefMissStreak > 5) this._shoulderRefBuffer.length = 0;
      const b = this._shoulderRefBuffer, n = b.length;
      if (n > 0) shoulderRef = { x: b.reduce((s, e) => s + e.x, 0) / n, y: b.reduce((s, e) => s + e.y, 0) / n, z: b.reduce((s, e) => s + e.z, 0) / n };
    }

    // ── referencial dos pés (footVel) ──
    let footVel = null;
    {
      let fx = 0, fy = 0, fz = 0, c = 0;
      [27, 28].forEach(idx => { const p = kp[idx]; if (p?.visibility > 0.5) { fx += p.x; fy += p.y; fz += (p.z ?? 0); c++; } });
      const footRef = c > 0 ? { x: fx / c, y: fy / c, z: fz / c } : null;
      if (footRef && this.lastFootRef && this.lastFootRefTime !== null) {
        const dtF = Math.max(curr.time - this.lastFootRefTime, 1e-6);
        footVel = { vx: (footRef.x - this.lastFootRef.x) / dtF, vy: (footRef.y - this.lastFootRef.y) / dtF, vz: (footRef.z - this.lastFootRef.z) / dtF };
      }
      if (footRef) { this.lastFootRef = footRef; this.lastFootRefTime = curr.time; }
    }
    snap.footVel = footVel;

    // ── velocidade do quadril no quadro (guardas de esforço) ──
    let currentFrameHipSpeed = 0;
    {
      let hx = 0, hy = 0, hc = 0;
      SEGMENTS.hips.forEach(k => { const p0 = prev.stabilized[k], p1 = kp[k]; if (p0?.visibility > 0.5 && p1?.visibility > 0.5) { hx += p1.x; hy += p1.y; hc++; } });
      if (hc > 0) {
        const hh = this.segmentData.hips.velocityHistory;
        if (hh.length > 0) {
          const lastH = hh[hh.length - 1];
          const ph = SEGMENTS.hips.reduce((acc, k) => { const p = prev.stabilized[k]; if (p?.visibility > 0.5) { acc.x += p.x; acc.y += p.y; acc.n++; } return acc; }, { x: 0, y: 0, n: 0 });
          if (ph.n > 0) currentFrameHipSpeed = Math.hypot(hx / hc - ph.x / ph.n, hy / hc - ph.y / ph.n) / (dt || this.frameDuration);
          else currentFrameHipSpeed = lastH.speed;
        }
      }
    }

    // ── laço por segmento ──
    const fd = this.frameDuration, ff = this.fpsFactor, VZ = this.VZ;
    for (const seg of SEG_KEYS) {
      const sd = this.segmentData[seg];
      let sumX = 0, sumY = 0, sumZ = 0, count = 0;
      SEGMENTS[seg].forEach(k => { const p0 = prev.stabilized[k], p1 = kp[k];
        if (p0?.visibility > 0.5 && p1?.visibility > 0.5) { sumX += p1.x; sumY += p1.y; sumZ += (p1.z ?? 0); count++; } });
      if (!count) { this.inactiveTime[seg] += dt; continue; }
      sd.frames++;
      let cx = sumX / count, cy = sumY / count, cz = sumZ / count;
      let ax = 0, ay = 0, az = 0, ac = 0;
      [11, 12, 23, 24].forEach(k => { const p = kp[k]; if (p?.visibility > ENGINE.anchorMinVis) { ax += p.x; ay += p.y; az += (p.z ?? 0); ac++; } });
      if (ac >= 3 && seg !== 'torso' && seg !== 'hips' && seg !== 'head') { cx -= ax / ac; cy -= ay / ac; cz -= az / ac; }
      else if (seg === 'head' && shoulderRef) { cx -= shoulderRef.x; cy -= shoulderRef.y; cz -= shoulderRef.z; }

      const bodyScale = curr.bodyScale || 1;
      let sv = 0, sp = 0, sc = 0;
      SEGMENTS[seg].forEach(k => { const p = kp[k]; if (p) { sv += p.visibility ?? 0; sp += p.presence ?? p.visibility ?? 0; sc++; } });
      const state = this.kalmans[seg].apply({ px: cx, py: cy, pz: cz,
        visibility: sc > 0 ? sv / sc : 0, presence: sc > 0 ? sp / sc : 0, timestamp: curr.time, bodyScale });
      const scaleAdj = Math.min(Math.max(bodyScale, 0.5), 2.0);

      // ── ramo de pausa por inatividade [espelho] ──
      if (this.lastPos[seg]) {
        const lp = this.lastPos[seg];
        const motionRate = Math.hypot(cx - lp.x, cy - lp.y, cz - lp.z) / (dt || fd);
        const speedInner = Math.hypot(state.vx, state.vy, state.vz);
        if (state.isStationary || (speedInner < this.cfg.speedThreshold * scaleAdj && motionRate < ENGINE.motionRateThreshold * scaleAdj)) {
          this.inactiveTime[seg] += dt;
          if (this.inactiveTime[seg] >= ENGINE.pauseMidLimit) sd.counts['Em Pausa']++;
          this.isPausing[seg] = true;
          this.lastPos[seg] = { x: cx, y: cy, z: cz };
          continue;                      // sem entrada no histórico (mesmo efeito do motor)
        } else {
          this.inactiveTime[seg] = 0;
          this.isPausing[seg] = false;
          sd._lightDirSignX = 0; sd._lightDirSignY = 0; sd._lightDirConsec = 0;
        }
      }
      this.lastPos[seg] = { x: cx, y: cy, z: cz };

      const speed = this.speedXYZ(state.vx, state.vy, state.vz) / scaleAdj;
      const vx = state.vx / scaleAdj, vy = state.vy / scaleAdj, vz = state.vz / scaleAdj, vzAtt = vz * VZ;
      const absVx = Math.abs(vx), absVy = Math.abs(vy), xySpeed = Math.hypot(vx, vy);
      const entry = { time: curr.time, speed, vx, vy, vz, vzAtt };
      if (seg === 'head') entry.relSpeed = speed;
      else if ((seg === 'torso' || seg === 'hips') && footVel) {
        const rvx = vx - footVel.vx, rvy = vy - footVel.vy, rvz = vz - footVel.vz;
        Object.assign(entry, { relVx: rvx, relVy: rvy, relVz: rvz, relVzAtt: rvz * VZ, relSpeed: this.speedXYZ(rvx, rvy, rvz) });
      } else if (seg === 'torso' || seg === 'hips') Object.assign(entry, { relSpeed: speed, relVx: vx, relVy: vy, relVz: vz, relVzAtt: vzAtt });
      sd.velocityHistory.push(entry);
      sd.detectBuffer.push(entry);
      if (sd.detectBuffer.length > this.whipBufferSize) sd.detectBuffer.shift();

      const dtc = Math.min(Math.max(dt, fd * this.clampMin), fd * this.clampMax);
      const accel = (speed - this.lastSpeed[seg]) / dtc;
      const jerk = (accel - this.lastAccel[seg]) / dtc;
      const jerkNorm = jerk * (fd / dtc);
      const prevJerk = this.lastJerk[seg];
      const isHighJerk = Math.abs(jerkNorm) >= 0.5 * ff;
      const CORE_DAMPING = (seg === 'torso' || seg === 'hips') ? (isHighJerk ? 0.82 : 0.65)
                         : (seg === 'head') ? (isHighJerk ? 0.85 : 0.70) : 1;
      const jerkNormDamped = jerkNorm * CORE_DAMPING, accelDamped = accel * CORE_DAMPING;
      this.lastJerk[seg] = jerkNormDamped; this.lastSpeed[seg] = speed; this.lastAccel[seg] = accelDamped;
      if (Math.abs(jerkNormDamped) >= 0.5 * ff) sd.peaks.push(Math.abs(jerkNormDamped));

      const hh = this.segmentData.hips.velocityHistory;
      const lastHipSpeed = hh.length > 0 ? hh[hh.length - 1].speed : 0;
      const legHipRatio = lastHipSpeed > 0.01 ? Math.min(speed / lastHipSpeed, 15) : (speed > 0.35 ? 4.0 : 0);
      const vHist = sd.detectBuffer;
      const absVz = Math.abs(vzAtt);

      // consistência direcional (Leves) e continuidade de fluxo (Rápido) [espelho]
      const sgx = vx > 0 ? 1 : (vx < 0 ? -1 : 0), sgy = vy > 0 ? 1 : (vy < 0 ? -1 : 0);
      if (sgx !== 0) { if (sd._lightDirSignX === sgx) sd._lightDirConsecX++; else { sd._lightDirConsecX = 1; sd._lightDirSignX = sgx; } }
      if (sgy !== 0) { if (sd._lightDirSignY === sgy) sd._lightDirConsecY++; else { sd._lightDirConsecY = 1; sd._lightDirSignY = sgy; } }
      sd._lightDirConsec = Math.max(sd._lightDirConsecX, sd._lightDirConsecY);
      sd._rapidConsecFrames = speed >= 0.18 * 0.65 ? sd._rapidConsecFrames + 1 : 0;

      const matched = this.EFFORT_LEVELS.find(l => {
        const jerkForEval = (l.name === 'Fluidos' || l.name === 'Rápido') ? jerkNorm : jerkNormDamped;
        return l.conditions(jerkForEval, speed, accelDamped, prevJerk, seg, vHist, absVx, absVy, xySpeed, legHipRatio, absVz, currentFrameHipSpeed);
      });
      snap.segments[seg] = { vx, vy, vz, speed };
      if (matched) sd.effortCounts[matched.name]++;
    }

    // ── detector de fundamentos ──
    this.detector.processFrame(snap);

    // ── postura (níveis) e trajetória (direções / fragmentos) [espelho] ──
    {
      let hipX = 0, hipY = 0, hipCount = 0, shX = 0, shY = 0, shCount = 0;
      [23, 24].forEach(k => { const p = kp[k]; if (p && p.visibility > 0.5) { hipX += p.x; hipY += p.y; hipCount++; } });
      [11, 12].forEach(k => { const p = kp[k]; if (p && p.visibility > 0.5) { shX += p.x; shY += p.y; shCount++; } });
      if (hipCount > 0 && shCount > 0) {
        const avgHipY = hipY / hipCount, avgShY = shY / shCount, deltaY = avgShY - avgHipY;
        const torsoCompressed = Math.abs(deltaY) < 0.05;
        let posture = 'standing';
        if (avgHipY >= 0.85 || torsoCompressed) posture = 'ground';
        else if (avgHipY >= 0.72 || deltaY >= -0.08) posture = 'crouched';
        else if (avgHipY >= 0.58 || deltaY >= -0.10) posture = 'inclined';
        const pa = this.postureAnalysis;
        if (!pa._smooth) pa._smooth = { lastPosture: posture, counter: 0 };
        const sm = pa._smooth;
        if (posture !== sm.lastPosture) {
          sm.counter++;
          if (sm.counter < this.smoothFrames) posture = sm.lastPosture; else { sm.lastPosture = posture; sm.counter = 0; }
        } else sm.counter = 0;
        this.currentPosture = posture;
        pa.timeDistribution[posture] += dt;
        pa.history.push({ time: curr.time - this.analysisStartTime, posture });
        const sL = kp[11], sR = kp[12];
        const facing = (sL && sR && sL.visibility > 0.5 && sR.visibility > 0.5) ? Math.sign(sL.x - sR.x) : 0;
        const axr = (Number.isFinite(this.videoAspect) && this.videoAspect > 0) ? this.videoAspect : 1;
        const hcx = hipX / hipCount, hcy = hipY / hipCount, scx = shX / shCount, scy = shY / shCount;
        const tcx = (hcx + scx) / 2, tcy = (hcy + scy) / 2;
        const limbDist = idx => { const q = kp[idx]; return (q && q.visibility > 0.5) ? Math.hypot((q.x - tcx) * axr, q.y - tcy) : null; };
        pa.trajectory.push({ time: curr.time - this.analysisStartTime, hipX: hcx, bodyScale: curr.bodyScale ?? null,
          torsoLen: Math.abs(deltaY), facing, timeAbs: curr.time, torsoLen2: Math.hypot((scx - hcx) * axr, scy - hcy),
          limbs: { wl: limbDist(15), wr: limbDist(16), al: limbDist(27), ar: limbDist(28) } });
      }
    }
  }

  // ── leitura parcial para os indicadores (sem fechar a captura) ──
  // Relatório leve a partir dos contadores incrementais do detector (mesma
  // regra de densidade de getReport: quadros ativos ÷ quadros usados).
  partial() {
    const L = this.detector.live, nU = L.framesUsed;
    const byFundamental = {};
    Object.keys(L.active).forEach(f => {
      byFundamental[f] = { events: L.events[f], activeSec: L.active[f] / this.fps,
                           density: nU > 0 ? L.active[f] / nU : 0, bySubtype: null };
    });
    const startSec = this.startTime ?? 0, endSec = this.lastTime ?? 0;
    return {
      segments: this._segmentsOut(),
      postureAnalysis: { timeDistribution: { ...this.postureAnalysis.timeDistribution }, trajectory: this.postureAnalysis.trajectory },
      global: { fundamentalsReport: { meta: { fps: this.fps, range: { durationSec: Math.max(0, endSec - startSec) } }, byFundamental },
                effortSummary: this._effortSummary() },
      meta: { fps: this.fps, framesUsed: nU, startSec, endSec, durationSec: Math.max(0, endSec - startSec) }
    };
  }

  // Classificação dos picos em LEVELS e soma de esforço [espelho] — sem
  // alterar o estado (pode ser chamada mais de uma vez).
  _segmentsOut() {
    const out = {};
    SEG_KEYS.forEach(seg => {
      const sd = this.segmentData[seg];
      const counts = { ...sd.counts };
      LEVEL_NAMES.forEach(nm => { if (nm !== 'Em Pausa') counts[nm] = 0; });
      sd.peaks.forEach(p => { const lvl = LEVELS.find(l => p >= l.min)?.name || 'Em Pausa'; counts[lvl]++; });
      out[seg] = { velocityHistory: sd.velocityHistory, counts, effortCounts: { ...sd.effortCounts }, frames: sd.frames };
    });
    // [espelho] arms/legs globais: esforço = esquerdo + direito (L6865-6879),
    // depois da soma de effortSummary (que já os ignora)
    ['arms', 'legs'].forEach(agg => {
      const l = out[agg + '_left'], r = out[agg + '_right'];
      if (!l || !r || !out[agg]) return;
      Object.keys(out[agg].effortCounts).forEach(lvl => { out[agg].effortCounts[lvl] = (l.effortCounts[lvl] || 0) + (r.effortCounts[lvl] || 0); });
    });
    return out;
  }
  // [espelho] distribuição de postura em % com décimos e maiores restos
  // (L6184-6202) — o vídeo gravado entrega timeDistribution assim.
  static _pctPostura(td) {
    const out = { ...td };
    const totalTime = Object.values(out).reduce((a, b) => a + b, 0) || 1;
    const keys = Object.keys(out), floors = {}, remainders = [];
    keys.forEach(k => { const scaled = (out[k] / totalTime) * 1000; floors[k] = Math.floor(scaled); remainders.push({ k, r: scaled - Math.floor(scaled) }); });
    const deficit = 1000 - keys.reduce((s, k) => s + floors[k], 0);
    remainders.sort((a, b) => b.r - a.r);
    for (let i = 0; i < deficit && i < remainders.length; i++) floors[remainders[i].k]++;
    keys.forEach(k => { out[k] = (floors[k] / 10).toFixed(1); });
    return out;
  }
  _effortSummary() {
    const total = Object.fromEntries(EFFORT_NAMES.map(n => [n, 0]));
    SEG_KEYS.forEach(seg => {
      if (HEAVY_SUBSEG_SEGS.has(seg)) return;
      const skipTotal = (seg === 'arms' || seg === 'legs');
      Object.entries(this.segmentData[seg].effortCounts).forEach(([lvl, count]) => {
        if (total[lvl] === undefined || skipTotal) return;
        total[lvl] += count * ((SEGMENT_WEIGHTS[lvl]?.[seg]) ?? 1.0);
      });
    });
    return total;
  }

  /** Fecha a leitura: mesmo formato consumido pelas leituras do sorteio. */
  finalize() {
    const startSec = this.startTime ?? 0, endSec = this.lastTime ?? 0;
    const report = this.detector.getReport({ startSec, endSec });
    return {
      segments: this._segmentsOut(),
      postureAnalysis: { timeDistribution: LiveEngine._pctPostura(this.postureAnalysis.timeDistribution),
                         history: this.postureAnalysis.history, trajectory: this.postureAnalysis.trajectory },
      global: { fundamentalsReport: report, effortSummary: this._effortSummary(), fundamentalsDetector: this.detector },
      meta: { fps: this.fps, framesReceived: this.frames, startSec, endSec, durationSec: Math.max(0, endSec - startSec) }
    };
  }
}
