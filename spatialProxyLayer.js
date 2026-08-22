// spatialProxyLayer.js
// Camada complementar de proxies espaciais derivados de proporções corporais.
// NÃO substitui kalman6D — opera em paralelo, lendo posições XY estabilizadas.
// Emite sinais qualitativos para reforçar detecção de ondas sagitais e torções
// transversais assimétricas.

export class SpatialProxyLayer {
  // postureThreshold: fronteira operacional do guard de postura (l. 15–20 abaixo).
  // Default 1.5 = razão altura/largura mínima do tronco para considerar o dançarino
  // ereto. Substituível pelo consumidor via new SpatialProxyLayer({ postureThreshold: X }).
  constructor({ windowFrames = 60, percentile = 90, postureThreshold = 1.5 } = {}) {
    this.windowFrames = windowFrames;   // baseline sobre ~2s a 30fps
    this.percentile   = percentile;
    // Buffers circulares de distâncias projetadas normalizadas
    this._buf = { d_ht: [], d_th: [], w_sh: [], w_hp: [], w_ce: [] };
    // Piso de ruído XY esperado (normalizado por bodyScale) — calibrado empiricamente
    this.xyNoiseFloor = 0.005;
    // ── GUARD DE POSTURA ──────────────────────────────────────────────────────
    // Razão altura/largura mínima da bounding box do tronco para o frame ser
    // considerado ereto. Frames abaixo do limiar são marcados como não-verticais
    // (posture_vertical=false) e o consumidor deve puláos na detecção de fundamentos.
    // Ereto típico: ratio ≈ 3.0 a 5.0. Deitado: ratio ≈ 0.3 a 1.2.
    // Default 1.5 escolhido como fronteira operacional: acima disso, o dançarino
    // está inequivocamente em pé; abaixo, está em ground move / freeze horizontal.
    this.postureThreshold = postureThreshold;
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

    // Razões clampadas em [0, 1.05] (leve overshoot admitido para ruído)
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const r_ht = clamp(d_ht / (base_ht + 1e-9), 0, 1.05);
    const r_th = clamp(d_th / (base_th + 1e-9), 0, 1.05);
    const r_sh = clamp(w_sh / (base_sh + 1e-9), 0, 1.05);
    const r_hp = clamp(w_hp / (base_hp + 1e-9), 0, 1.05);
    const r_ce = clamp(w_ce / (base_ce + 1e-9), 0, 1.05);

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
    // Sinal de DIFERENÇA: confiança = do cíngulo que EFETIVAMENTE gira (max, não min).
    // min() zerava o giro isolado (samba shoulders / isolação de quadril) — o caso-alvo.
    // Bloco/contrarotação já dão twist_asymmetry≈0, então passar no gate é inócuo.
    const conf_twist = Math.max(conf_rot_sh, conf_rot_hp);

    // ── GUARD DE POSTURA (bounding box do tronco) ────────────────────────────
    // Altura: span vertical head↔hips (proxy do tronco, já que não temos pés no kp).
    // Largura: máximo entre largura de ombros e largura de quadris (o cíngulo mais
    // largo domina — evita subestimar largura quando um dos cíngulos está encurtado
    // por rotação axial). Bodyscale cancela-se na razão (grandezas dimensionais iguais).
    // Ereto típico: ratio ≈ 3.0–5.0. Deitado: ratio ≈ 0.3–1.2.
    const posture_h = Math.abs(kp.head.y - kp.hips.y);
    const posture_w = Math.max(
      Math.hypot(kp.shoulderR.x - kp.shoulderL.x, kp.shoulderR.y - kp.shoulderL.y),
      Math.hypot(kp.hipR.x - kp.hipL.x, kp.hipR.y - kp.hipL.y)
    );
    const posture_ratio = posture_h / Math.max(posture_w, 1e-9);
    const posture_vertical = posture_ratio >= this.postureThreshold;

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
      // ── Guard de postura (Rodada 2) ────────────────────────────────────────
      // Consumidor deve pular a detecção de fundamentos quando posture_vertical=false.
      // posture_ratio exposto para tooltips / diagnóstico / metadado de report.
      posture_ratio, posture_vertical,
    };
  }
}