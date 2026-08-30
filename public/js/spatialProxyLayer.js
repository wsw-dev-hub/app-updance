// spatialProxyLayer.js
// Camada complementar de proxies espaciais derivados de proporções corporais.
// NÃO substitui kalman6D — opera em paralelo, lendo posições XY estabilizadas.
// Emite sinais qualitativos para reforçar detecção de ondas sagitais e torções
// transversais assimétricas.
//
// Rodada B13 — Guard de postura passa a descartar APENAS horizontalidade
// inequívoca (deitado, ratio ≤ postureHorizontalThreshold, default 1.2).
// Agachamentos, inclinações e ground moves parciais deixam de ser descartados.

export class SpatialProxyLayer {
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