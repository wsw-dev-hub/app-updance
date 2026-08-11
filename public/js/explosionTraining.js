// explosionTraining.js
// ============================================================================
// PLANO DE TREINO — modo 'dicas' do painel do renderExplosionChart.
// ----------------------------------------------------------------------------
// PAPEL vs. explosionFeedback.js:
//   explosionFeedback.js consome `data` → `leitura` (influência, notas,
//   aderência, dicas curtas via DICA_ESCOPO, desempenho) e renderiza os
//   modos 'especialista' e 'simplificado'.
//
//   ESTE módulo consome a MESMA `leitura` (recebida pronta — NUNCA recomputa
//   nada a partir de `data`) e a converte em um PLANO DE TREINO expandido.
//   É o terceiro modo do mesmo aparato, disparado pelo botão "Dicas de Treino".
//
// FONTE ÚNICA DE VERDADE:
//   Dimensões priorizadas, direção (aumentar/reduzir), segmentos-alvo,
//   percentuais atuais e faixas-alvo vêm de `leitura.dicas.lista[]` e
//   `leitura.aderencia`, montados por explosionFeedback.js. Este módulo
//   apenas MAPEIA (dimensão × direção) → conteúdo de treino via
//   TREINO_ESCOPO. Nenhuma métrica é recalculada aqui.
//
// CONTRATO DE FORMATAÇÃO:
//   Reusa as classes udx-report* já definidas em format_modal-trilhas.css.
//   Nenhuma classe/token/ícone/variável CSS nova é introduzida.
// ============================================================================

// ── CATÁLOGO NATIVO DE TREINO (dimensão × direção) ───────────────────────────
// Chaves = mesmos rótulos usados por DICA_ESCOPO em explosionFeedback.js
// (Impacto, Agilidade, Densidade, Fluidez, Leveza, Detalhamento), garantindo
// casamento 1:1 com `leitura.dicas.lista[].dimensao`.
// Sub-chaves = 'aumentar' | 'reduzir', casando com `.direcao`.
export const TREINO_ESCOPO = Object.freeze({
  Impacto: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'ativação de quadris, core e cadeia posterior com saltos curtos e agachamentos com pausa no fundo',
      exercicios: Object.freeze([
        'frases de 4 tempos com um acento marcado por tempo, cravando freio ao final de cada acento',
        'sequência hit-and-hold: chegada explosiva ao pico, sustentar 1 tempo, soltar; repetir 8×',
        'saltos com aterrissagem travada (drop-jumps controlados) integrados à frase coreográfica'
      ]),
      progressao: 'começar com 4 acentos por frase; a cada sessão, dobrar a densidade de acentos até saturar a frase',
      frequencia: '3× por semana, blocos de 10–15 min ao final do aquecimento',
      atencao: 'não colapsar joelhos nas chegadas; o freio deve vir do core, não de trancar cervical'
    }),
    reduzir: Object.freeze({
      preparacao: 'mobilidade de tornozelo e escápula para permitir que os acentos escoem em vez de travarem',
      exercicios: Object.freeze([
        'refazer a frase deixando cada segundo acento chegar sem travar (fluir em vez de cravar)',
        'variar velocidade dentro do acento: entrar rápido, sair lento — quebra o padrão percussivo',
        'improvisação guiada trocando cada hit por uma curva contínua'
      ]),
      progressao: 'reduzir 25% dos acentos por sessão até que só os estruturais permaneçam',
      frequencia: '2× por semana, blocos de 10 min no meio da aula',
      atencao: 'evitar substituir acento por rigidez; o gesto precisa continuar respirando'
    })
  }),

  Agilidade: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'aquecimento de coordenação com trocas rápidas de apoio (skater, quick-feet) e mobilidade de quadril',
      exercicios: Object.freeze([
        'sequência de 8 tempos com uma mudança de direção por tempo, cortando o tempo de execução a cada rodada',
        'drill em cruz: 4 direções, 4 tempos, sem repetir sentido consecutivo',
        'shadow-choreo: replicar a frase em velocidade progressiva (60% → 80% → 100% → 120%)'
      ]),
      progressao: 'a cada 2 sessões, encurtar em 10–15% o tempo de execução da frase-base',
      frequencia: '3× por semana, blocos de 8–12 min no início da aula',
      atencao: 'agilidade não é pressa — manter linha do olhar e centro estáveis a cada mudança de direção'
    }),
    reduzir: Object.freeze({
      preparacao: 'trabalho de respiração diafragmática e alongamento ativo para desacelerar o sistema',
      exercicios: Object.freeze([
        'refazer a frase inserindo suspensão de 1 tempo antes de cada mudança de direção',
        'metronomizar a frase em BPM 30% menor que o original, sem cortar movimento',
        'improvisação com peso: mover como se estivesse na água, resistindo a cada transição'
      ]),
      progressao: 'reduzir 10 BPM por sessão até chegar ao tempo mais lento suportado pela frase',
      frequencia: '2× por semana, blocos de 10 min ao final da aula',
      atencao: 'lentidão precisa manter direção clara — não deixar cair em movimentação difusa'
    })
  }),

  Densidade: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'ativação de cadeia posterior (glúteo, paravertebrais) e core profundo com pranchas e pontes com pausa',
      exercicios: Object.freeze([
        'refazer a frase empurrando resistência imaginária constante (como em piscina cheia)',
        'inserir apoios sustentados de 2 tempos em transições, mantendo tônus alto',
        'trabalho com elástico de baixa carga preso ao quadril durante trechos da frase'
      ]),
      progressao: 'aumentar gradualmente o tempo de sustentação dos apoios: 1 tempo → 2 → 4',
      frequencia: '2–3× por semana, blocos de 12–15 min no meio da aula',
      atencao: 'densidade não é rigidez — manter respiração fluente e articulações desbloqueadas'
    }),
    reduzir: Object.freeze({
      preparacao: 'liberação miofascial curta (rolo/bola) e balanceios passivos para soltar tônus',
      exercicios: Object.freeze([
        'refazer a frase permitindo que trechos caiam pela gravidade, sem sustentar',
        'improvisação com peso solto: movimentos iniciados por uma parte que "cai" e leva o resto',
        'reduzir 30% do tônus de base e observar quais gestos ainda se mantêm claros'
      ]),
      progressao: 'a cada sessão, retirar sustentação de um apoio adicional da frase',
      frequencia: '2× por semana, blocos de 10 min ao final da aula',
      atencao: 'perder peso ativo não é perder presença — manter intenção e direção do gesto'
    })
  }),

  Fluidez: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'mobilidade de coluna em todas as direções (cat-cow, ondulações) e aquecimento de escápulas',
      exercicios: Object.freeze([
        'encadear duas frases sem qualquer parada, tratando-as como um só desenho no espaço',
        'ondulações da coluna atravessando toda a frase, do sacro ao topo da cabeça',
        'improvisação com fio imaginário: cada gesto puxa o próximo pela extremidade que terminou'
      ]),
      progressao: 'aumentar o tamanho do bloco encadeado: 8 tempos → 16 → 32 sem cortes',
      frequencia: '3× por semana, blocos de 12 min ao longo da aula',
      atencao: 'continuidade não é lentidão — manter dinâmica e mudanças de velocidade DENTRO do fluxo'
    }),
    reduzir: Object.freeze({
      preparacao: 'aquecimento de força isométrica (planchas, apoios travados) para preparar cortes precisos',
      exercicios: Object.freeze([
        'dividir a frase em 3 blocos com paradas nítidas de 1 tempo entre eles',
        'staccato guiado: cada gesto começa e termina em posição definida, sem transição visível',
        'trabalho de silhueta: congelar em pose a cada final de gesto e conferir a forma'
      ]),
      progressao: 'a cada sessão, aumentar 1 corte na frase até chegar a 1 corte por gesto',
      frequencia: '2× por semana, blocos de 10 min no meio da aula',
      atencao: 'cortes devem ser INTENCIONAIS — não confundir corte com hesitação'
    })
  }),

  Leveza: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'meias-pontas e trabalho de propriocepção nos pés; aquecimento de mãos e dedos',
      exercicios: Object.freeze([
        'executar a frase inteira nas meias-pontas, conduzindo pelas extremidades',
        'imaginar a frase em água rasa: cada apoio deixa apenas um traço na superfície',
        'trabalho em espelho conduzindo o movimento pelas pontas dos dedos, com o resto do corpo respondendo'
      ]),
      progressao: 'reduzir progressivamente o tempo de contato com o chão em cada transição',
      frequencia: '3× por semana, blocos de 8–10 min no início da aula',
      atencao: 'leveza não é ausência de força — as extremidades precisam do centro ativo para se sustentar'
    }),
    reduzir: Object.freeze({
      preparacao: 'aquecimento de plantar-flexão e apoios plenos com carga; core preparado para receber peso',
      exercicios: Object.freeze([
        'refazer a frase com os pés inteiros no solo, buscando o peso a cada apoio',
        'inserir quedas guiadas ao chão (roll-downs) em trechos que tendiam a subir',
        'trabalho de improvisação com foco em centro baixo e apoios amplos'
      ]),
      progressao: 'aumentar o número de gestos ancorados no solo a cada sessão',
      frequencia: '2× por semana, blocos de 10 min no meio da aula',
      atencao: 'ancorar não é travar — o peso precisa passar pelos apoios de forma organizada'
    })
  }),

  Detalhamento: Object.freeze({
    aumentar: Object.freeze({
      preparacao: 'isolamentos articulares (cervical, ombros, pulsos, quadril) em amplitude mínima',
      exercicios: Object.freeze([
        'refazer a frase reduzindo a amplitude à metade, mantendo a mesma intenção',
        'trabalho por camadas: uma articulação por vez até compor a frase completa',
        'micro-frase: 8 tempos usando apenas cabeça e mãos, sem locomoção'
      ]),
      progressao: 'reduzir 20% da amplitude a cada sessão até encontrar o mínimo expressivo',
      frequencia: '3× por semana, blocos de 10–12 min no início da aula',
      atencao: 'detalhe não é apatia — a intenção precisa preencher o pequeno gesto'
    }),
    reduzir: Object.freeze({
      preparacao: 'aquecimento de amplitude máxima com balanceios e alongamento ativo',
      exercicios: Object.freeze([
        'ampliar cada gesto ao alcance máximo, projetando-o para fora do corpo',
        'ocupação de espaço: refazer a frase percorrendo toda a diagonal do estúdio',
        'improvisação com foco em membros esticados ao limite do alcance articular'
      ]),
      progressao: 'aumentar a distância percorrida em 25% a cada sessão',
      frequencia: '2× por semana, blocos de 10 min no meio da aula',
      atencao: 'amplitude não é tensão — as extremidades chegam ao limite sem travar articulações'
    })
  })
});

// ── Utilitários de formatação (locais — puramente apresentacionais) ──────────
function _esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function _bloco(id, fam, titulo, icone, corpoHtml) {
  const head = `<div class="udx-report__head">` +
    `<span class="udx-report__chip" aria-hidden="true"><i class="mdi ${_esc(icone)}"></i></span>` +
    `<h4 class="udx-report__title">${_esc(titulo)}</h4></div>`;
  return `<section class="udx-report__block" data-bloco="${_esc(fam)}" data-id="${_esc(id)}">${head}${corpoHtml}</section>`;
}
function _li(texto, marca = '•', tom = '') {
  const dtom = tom ? ` data-tom="${_esc(tom)}"` : '';
  const m = marca ? `<span class="udx-report__marker" aria-hidden="true">${_esc(marca)}</span>` : '';
  return `<li class="udx-report__item"${dtom}>${m}<span class="udx-report__text">${_esc(texto)}</span></li>`;
}

// ── Constrói o plano de treino a partir da leitura (sem recomputar) ──────────
function _planosDeTreino(dicasLista) {
  return dicasLista.map(d => {
    const cat = TREINO_ESCOPO[d.dimensao] ?? {};
    const dir = cat[d.direcao] ?? {};
    return {
      dimensao: d.dimensao,
      direcao: d.direcao,
      segmentosTexto: d.segmentosTexto,
      atual: d.atual,
      alvo: d.alvo,
      foco: d.foco,
      preparacao: dir.preparacao ?? '',
      exercicios: Array.isArray(dir.exercicios) ? dir.exercicios.slice() : [],
      progressao: dir.progressao ?? '',
      frequencia: dir.frequencia ?? '',
      atencao: dir.atencao ?? ''
    };
  });
}

// ── HTML — modo DICAS ────────────────────────────────────────────────────────
export function paraHtmlTreino(leitura) {
  if (!leitura?.ok) {
    return `<p class="udx-report__empty">${_esc(leitura?.motivo ?? 'Sem dados para o plano de treino.')}</p>`;
  }
  const { aderencia, dicas } = leitura;

  const cab = aderencia?.ok
    ? `<p class="udx-report__para">Perfil desejado: <strong>${_esc(aderencia.nome)}</strong> — ${_esc(aderencia.descricao)}</p>`
    : `<p class="udx-report__para">Perfil desejado indisponível: ${_esc(aderencia?.motivo ?? '—')}.</p>`;

  const rodape = `Plano derivado das dimensões priorizadas na análise do gráfico "Explosão Coreográfica". ` +
    `Os segmentos-alvo (onde treinar) vêm da matriz do chart; o conteúdo do plano (o quê e como treinar) ` +
    `vem do catálogo TREINO_ESCOPO deste módulo.`;

  if (!dicas?.ok) {
    const b = _bloco('treino', 'sugestoes', 'Plano de treino', 'mdi-dumbbell',
      `<div class="udx-report__prose">${cab}</div>` +
      `<p class="udx-report__empty">Plano indisponível: ${_esc(dicas?.motivo ?? '—')}. ` +
      `Selecione um perfil implementado em OBJETIVOS (effortFeedback.js) para gerar o plano.</p>`);
    return `<div class="udx-report udx-report--dicas" data-mode="dicas">${b}` +
      `<p class="udx-report__footer">${_esc(rodape)}</p></div>`;
  }

  if (!dicas.lista.length) {
    const emDia = dicas.emDia?.length
      ? `<p class="udx-report__para">Já no alvo: ${_esc(dicas.emDia.join(', '))}.</p>` : '';
    const b = _bloco('treino', 'sugestoes', 'Plano de treino', 'mdi-dumbbell',
      `<div class="udx-report__prose">${cab}${emDia}</div>` +
      `<p class="udx-report__empty">Todas as dimensões já estão dentro da faixa-alvo. Manter o trabalho atual.</p>`);
    return `<div class="udx-report udx-report--dicas" data-mode="dicas">${b}` +
      `<p class="udx-report__footer">${_esc(rodape)}</p></div>`;
  }

  const planos = _planosDeTreino(dicas.lista);
  const blocos = planos.map((p, idx) => {
    const verbo = p.direcao === 'aumentar' ? 'Aumentar' : 'Reduzir';
    const titulo = `${verbo} ${p.dimensao} — foco em ${p.segmentosTexto}`;
    const meta = `<p class="udx-report__para"><strong>Foco qualitativo:</strong> ${_esc(p.foco)}. ` +
      `<strong>Situação atual:</strong> ${p.atual.toFixed(1)}% → <strong>alvo:</strong> ${_esc(p.alvo)}.</p>`;
    const prep = p.preparacao
      ? `<p class="udx-report__para"><strong>Preparação:</strong> ${_esc(p.preparacao)}.</p>` : '';
    const exsItens = p.exercicios.length
      ? p.exercicios.map(e => _li(e, '›', 'nota')).join('')
      : _li('Sem exercícios cadastrados para esta combinação.', '—', 'ok');
    const ex = `<p class="udx-report__para"><strong>Exercícios técnicos:</strong></p>` +
      `<ul class="udx-report__list">${exsItens}</ul>`;
    const prog = p.progressao
      ? `<p class="udx-report__para"><strong>Progressão:</strong> ${_esc(p.progressao)}.</p>` : '';
    const freq = p.frequencia
      ? `<p class="udx-report__para"><strong>Frequência sugerida:</strong> ${_esc(p.frequencia)}.</p>` : '';
    const at = p.atencao
      ? `<p class="udx-report__para"><strong>Atenção:</strong> ${_esc(p.atencao)}.</p>` : '';
    return _bloco(`treino-${idx + 1}`, 'sugestoes', titulo, 'mdi-dumbbell',
      `<div class="udx-report__prose">${meta}${prep}</div>${ex}` +
      `<div class="udx-report__prose">${prog}${freq}${at}</div>`);
  }).join('');

  const cabecalhoBloco = _bloco('treino-perfil', 'caracteristicas', 'Perfil desejado', 'mdi-target',
    `<div class="udx-report__prose">${cab}</div>`);

  return `<div class="udx-report udx-report--dicas" data-mode="dicas">` +
    cabecalhoBloco + blocos +
    `<p class="udx-report__footer">${_esc(rodape)}</p></div>`;
}

// ── TEXTO plano (paralelo a paraTexto de explosionFeedback.js) ───────────────
export function paraTextoTreino(leitura) {
  if (!leitura?.ok) return leitura?.motivo ?? 'Sem dados.';
  const { aderencia, dicas } = leitura;
  const L = [];
  L.push('■ Plano de treino');
  L.push(`  Perfil desejado: ${aderencia?.ok ? aderencia.nome : '—'}`);
  if (!dicas?.ok) { L.push(`  Indisponível: ${dicas?.motivo ?? '—'}`); return L.join('\n'); }
  if (!dicas.lista.length) { L.push('  Tudo dentro do alvo — manter o trabalho atual.'); return L.join('\n'); }
  const planos = _planosDeTreino(dicas.lista);
  planos.forEach((p, idx) => {
    const verbo = p.direcao === 'aumentar' ? 'Aumentar' : 'Reduzir';
    L.push('');
    L.push(`  ${idx + 1}. ${verbo} ${p.dimensao} em ${p.segmentosTexto} (atual ${p.atual.toFixed(1)}% → alvo ${p.alvo}).`);
    if (p.preparacao) L.push(`     Preparação: ${p.preparacao}.`);
    if (p.exercicios.length) {
      L.push('     Exercícios:');
      p.exercicios.forEach(e => L.push(`       - ${e}`));
    }
    if (p.progressao) L.push(`     Progressão: ${p.progressao}.`);
    if (p.frequencia) L.push(`     Frequência: ${p.frequencia}.`);
    if (p.atencao)    L.push(`     Atenção: ${p.atencao}.`);
  });
  return L.join('\n');
}

// ── RESUMO curto (para o <pre> inline) ───────────────────────────────────────
export function resumoTreino(leitura) {
  if (!leitura?.ok) return leitura?.motivo ?? 'Sem dados.';
  const { aderencia, dicas } = leitura;
  if (!dicas?.ok) return `Plano indisponível: ${dicas?.motivo ?? '—'}.`;
  if (!dicas.lista.length) return `Perfil ${aderencia?.nome ?? '—'}: material no alvo — manter.`;
  const foco = dicas.lista.slice(0, 2)
    .map(d => `${d.direcao === 'aumentar' ? 'reforçar' : 'aliviar'} ${d.dimensao.toLowerCase()} em ${d.segmentosTexto}`)
    .join('; ');
  return `Plano para ${aderencia?.nome ?? '—'}: ${foco}.`;
}