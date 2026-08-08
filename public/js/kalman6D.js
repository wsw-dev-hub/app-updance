// kalman6D.js
if (!window.math) {
  throw new Error("math.js não foi carregado!");
}
const math = window.math;

export class Kalman6DVariableDT {
  // Fator multiplicador do ruído de medição para o eixo Z.
  // Z do MediaPipe monocular é estimado por shape-from-silhouette,
  // não por sensor real — ruído empiricamente 4-10x maior que X/Y.
  // Valor 6 é conservador e calibrável via setNoiseLevels.
  static Z_NOISE_FACTOR = 6;

  constructor({
    measNoise = 0.008,
    procNoise = 0.002,
    stationaryThreshold = 0.0005,   // ← valor padrão que estava comentado na linha original
    zNoiseFactor = Kalman6DVariableDT.Z_NOISE_FACTOR  // ← novo parâmetro
  } = {}) {
    this.measNoise = measNoise;
    this.procNoise = procNoise;
    //Adicionais
    this.stationaryThreshold = stationaryThreshold;
    this.zNoiseFactor = zNoiseFactor;

    this.x = math.zeros(6, 1); // [x,y,z,vx,vy,vz]
    this.P = math.multiply(1e-3, math.identity(6));

    this.H = math.matrix([
      [1, 0, 0, 0, 0, 0],
      [0, 1, 0, 0, 0, 0],
      [0, 0, 1, 0, 0, 0]
    ]);

    // CORREÇÃO PRINCIPAL: R anisotrópica.
    this.R = this.buildR(); // R base — será sobrescrito por frame em apply()

    this.Qbase = null; // Q passa a ser construído dinamicamente em buildQ()
    this.lastTimestamp = null;

  }

    buildR(visibilityFactor = 1.0, presenceFactor = 1.0) {
    // R dinâmico por frame: incerteza cresce com queda de visibility/presence
    // Z recebe penalidade adicional via zNoiseFactor
    const combined = visibilityFactor * presenceFactor;
    const m  = this.measNoise * combined;
    const mz = this.measNoise * combined * this.zNoiseFactor;

    return math.matrix([
      [m,  0,  0 ],
      [0,  m,  0 ],
      [0,  0,  mz]
    ]);
  }

  // SUBSTITUIR POR:
  setNoiseLevels({measNoise, procNoise, stationaryThreshold, zNoiseFactor /* NOVO */}) {
    this.measNoise = measNoise ?? this.measNoise;
    this.procNoise = procNoise ?? this.procNoise;
    this.stationaryThreshold = stationaryThreshold ?? this.stationaryThreshold;
    this.zNoiseFactor       = zNoiseFactor       ?? this.zNoiseFactor; // ← Novo
    this.R = this.buildR(); // sem argumentos — usa defaults 1.0, 1.0
  }

  // buildF, apply e output permanecem idênticos — nenhuma outra mudança necessária
  // O efeito é automático: o ganho K será menor para o eixo Z,
  // fazendo o filtro confiar mais na predição do que na medição Z ruidosa.
  buildF(dt) {
    return math.matrix([
      [1, 0, 0, dt, 0,  0],
      [0, 1, 0, 0,  dt, 0],
      [0, 0, 1, 0,  0,  dt],
      [0, 0, 0, 1,  0,  0],
      [0, 0, 0, 0,  1,  0],
      [0, 0, 0, 0,  0,  1]
    ]);
  }

  buildQ(dt) {
    // Q anisotrópico: Z e vz recebem ruído de processo maior
    // reflete menor confiabilidade do eixo de profundidade monocular
    const q  = this.procNoise;
    const qz = this.procNoise * this.zNoiseFactor;

    return math.matrix([
      [q  * dt*dt, 0,          0,           q  * dt, 0,        0      ],
      [0,          q  * dt*dt, 0,           0,        q  * dt,  0      ],
      [0,          0,          qz * dt*dt,  0,        0,        qz * dt],
      [q  * dt,    0,          0,           q,        0,        0      ],
      [0,          q  * dt,    0,           0,        q,        0      ],
      [0,          0,          qz * dt,     0,        0,        qz     ]
    ]);
  }
  apply({ px, py, pz, visibility, presence, timestamp, bodyScale = 1 }) {

    // ==============================
    // NORMALIZAÇÃO POR ESCALA CORPORAL
    // ==============================
    
    // NORMALIZAÇÃO POR ESCALA CORPORAL — REMOVIDA INTENCIONALMENTE (P4 corrigido).
    // Dividir px/py/pz aqui faz o Kalman estimar vx/vy/vz em espaço comprimido,
    // tornando as velocidades incompatíveis com os limiares de explosionCalculator.
    // A compensação de escala é feita a jusante, em explosionCalculator, via scaleAdj.
    // O parâmetro bodyScale é mantido na assinatura para compatibilidade de chamada.

    if (this.lastTimestamp === null) {
      this.lastTimestamp = timestamp;
      return this.output(visibility);
    }

    // SUBSTITUIR POR:
    const dt = Math.max(timestamp - this.lastTimestamp, 1e-6);   // ← já em segundos
    this.lastTimestamp = timestamp;

    const F = this.buildF(dt);
    const Q = this.buildQ(dt); // ← Q anisotrópico real por dt

    // PREDIÇÃO
    this.x = math.multiply(F, this.x);
    this.P = math.add(
      math.multiply(math.multiply(F, this.P), math.transpose(F)),
      Q
    );

    // VISIBILIDADE BAIXA → só prediz
    if (visibility < 0.15) {
      return this.output(visibility, dt);
    }

    // CORREÇÃO
    // R dinâmico por frame — penaliza frames de baixa visibilidade/presence
    const visibilityFactor = Math.pow(Math.max(visibility, 0.05), -2);
    const presenceFactor   = presence !== undefined
      ? Math.pow(Math.max(presence, 0.05), -1.5)
      : 1.0;
    const R_frame = this.buildR(visibilityFactor, presenceFactor);

    // CORREÇÃO
    const z = math.matrix([[px], [py], [pz]]);
    const y = math.subtract(z, math.multiply(this.H, this.x));
    const S = math.add(
      math.multiply(this.H, math.multiply(this.P, math.transpose(this.H))),
      R_frame  // ← R variável por frame, não mais this.R estático
    );
    const K = math.multiply(
      math.multiply(this.P, math.transpose(this.H)),
      math.inv(S)
    );

    this.x = math.add(this.x, math.multiply(K, y));
    this.P = math.multiply(
      math.subtract(math.identity(6), math.multiply(K, this.H)),
      this.P
    );
    
    return this.output(visibility, dt);
  }

  output(visibility, dt = 0) {
    const vx = this.x.get([3, 0]);
    const vy = this.x.get([4, 0]);
    const vz = this.x.get([5, 0]);
    return {
      x: this.x.get([0, 0]),
      y: this.x.get([1, 0]),
      z: this.x.get([2, 0]),
      vx,
      vy,
      vz,
      visibility,
      dt,
      // SUBSTITUIR POR:
      isStationary: Math.hypot(vx, vy, vz) < this.stationaryThreshold
    };
  }
}