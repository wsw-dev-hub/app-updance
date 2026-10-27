// Gerado pela rodada 25 (build.py) — não editar à mão os blocos [cópia].
// ============================================================================
// liveFeedback.js — cópia adaptada de /js/fundamentalsFeedback.js (rodada 19):
// seletor [data-live-feedback-mode], chave udx:liveFeedbackMode, classes lx-report*/lx-fund-block*,
// detalhado em #mlabLiveDetailBody. Mesmos textos, notas e modos.
// (original:) fundamentalsFeedback.js — MOUNTER DOM DAS NOTAS E FEEDBACK DOS FUNDAMENTOS
// ============================================================================
// Consome liveScoring.js :: scoreReport() e injeta:
//   • um resumo textual compacto em <pre id="fundamentalsFeedback"> —
//     conteúdo do MODO CORRENTE (especialista OU simplificado).
//   • um relatório detalhado em <div id="mlabLiveDetailBody"> —
//     conteúdo do MODO CORRENTE.
//
// PARIDADE ARQUITETURAL:
//   Mirror direto de effortFeedback.js :: mountEffortFeedback e
//   explosionFeedback.js :: mountExplosionFeedback. Mesmo padrão de:
//     - MODOS + MODO_PADRAO + normalizarModo()
//     - _estado interno { scoring, alvo, modo }
//     - _sincronizarBotoes() atualiza .is-active/aria-pressed em TODAS
//       instâncias de [data-live-feedback-mode] da página
//     - definirModo() persiste em localStorage e re-pinta
//     - vincularSeletorDeModo() registra UM único listener em `document`,
//       com guarda de re-vinculação (__liveFeedbackModeBound)
//     - auto-vincula no load do módulo
//
// EVOLUÇÃO HISTÓRICA:
//   N1  · scoring dual (byFundamental + ranking + notas globais).
//   N2  · mount inicial de resumo + modal (D3=modo único).
//   N2b · scoring passou a emitir feedback.simplificado + rotuloBanda-
//         Simplificado + warnings_simplificado + rotuloOverallSimplificado
//         (aditivos, sem quebra de contrato); feedback passou a EMPILHAR
//         especialista + simplificado no <pre> e a usar ABAS Bootstrap no
//         modal (revogava D3 mas exigia dobrar o conteúdo do <pre> e
//         introduzia .nav-tabs sem estilização própria).
//   N2c · revoga o empilhamento e as abas do N2b (F7). Adota o padrão do
//         projeto (mode-switch pílula) — .chart-section ganha uma instância
//         do seletor acima do <pre>, e o modal-footer ganha uma segunda
//         instância (paridade absoluta com effort/explosion). O <pre> e o
//         modal voltam a exibir UM modo por vez, alternado pelo switch.
//         O scoring N2b permanece inalterado — apenas o dispatch de qual
//         render pipeline invocar muda.
//
// ── RODADA N2c (revogação parcial de N2b + adoção de padrão) ────────────────
//   REMOVIDO (era F7 de N2b): composeStackedSummary, composeTabbedModal.
//   MANTIDO (N2b F1–F6 e F8): TRAINING_TIPS_SIMPLIFICADO, generate*Simplificado,
//                             renderSummarySimplificado, renderSubtypesBlock-
//                             Simplificado, renderFundamentalBlockSimplificado,
//                             renderDetailedReportSimplificado, _internals.
//   ADICIONADO (novo): MODOS, MODO_PADRAO, normalizarModo, _CHAVE_MODO,
//                      _estado, _sincronizarBotoes, definirModo, obterModo,
//                      vincularSeletorDeModo, _pintar, auto-bind on-load,
//                      fachadas de API.
//
// CONTRATO PÚBLICO PRESERVADO:
//   mountFundamentalsFeedback(targetId, explosionData, params) — assinatura
//   intacta desde N2. `params` ganhou opcionalmente `params.modo`.
// ============================================================================

import { scoreReport, classifyScore } from './liveScoring.js';

// ── Utilitários ─────────────────────────────────────────────────────────────

// Escape HTML mínimo — para strings dinâmicas (rótulos, labels de subtipo)
// interpoladas em innerHTML. Cobre XSS trivial mesmo que rótulos venham de
// fonte confiável hoje (defesa em profundidade; custo negligenciável).
function escHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Padding à direita para tabela ASCII do <pre>. Truncamento defensivo.
function padRight(s, n, ch = ' ') {
  const str = String(s ?? '');
  if (str.length >= n) return str.slice(0, n);
  return str + ch.repeat(n - str.length);
}
function padLeft(s, n, ch = ' ') {
  const str = String(s ?? '');
  if (str.length >= n) return str.slice(0, n);
  return ch.repeat(n - str.length) + str;
}

// Rótulos legíveis dos fundamentos — inferidos DIRETO das chaves canônicas
// (mesma convenção usada pelo detector em SUBTYPE_LABELS). Sem hardcode
// externo: se FUNDAMENTALS mudar, basta acrescentar entrada aqui.
const FUND_LABELS = Object.freeze({
  pulsos:     'Pulsos',
  balancos:   'Balanços',
  circulares: 'Circulares',
  ondulacoes: 'Ondulações',
  isolacoes:  'Isolações',
  caminhadas: 'Caminhadas',
  linear:     'Lineares',
  torcoes:    'Torções',
  fragmentacao: 'Fragmentação',   // rodada 12
  // Rodada 17 — variações do sorteio (só Movement Lab)
  niveis:      'Níveis',
  direcoes:    'Direções',
  velocidade:  'Velocidade',
  intensidade: 'Intensidade'
});
function fundLabel(f) {
  return FUND_LABELS[f] ?? f;
}
// Rodada 17: rótulo com a variante sorteada (entradas de variação); demais
// fundamentos: o mesmo fundLabel de sempre.
function _rotulo(f, entry) {
  return fundLabel(f) + (entry && entry.variacao ? ` · ${entry.variacao.variante}` : '');
}
// Rodada 18: feedback organizado pelos grupos do sorteio. Ativo só quando
// TODAS as entradas trazem `grupo` (relatório restrito do Movement Lab);
// devolve as chaves na ordem dos grupos. Outros apps: null (ranking de sempre).
function _ordemGrupos(scoring) {
  const bf = (scoring && scoring.byFundamental) || {};
  const ks = ((scoring && scoring.ranking) || []).map(r => r.fundamento);
  if (!ks.length || !ks.every(f => bf[f] && bf[f].grupo)) return null;
  return ks.slice().sort((a, b) => (bf[a].grupo.ordem || 0) - (bf[b].grupo.ordem || 0));
}
// Linhas do resumo por grupo (especialista e simplificado)
function _linhasPorGrupo(scoring, ordem, simplificado) {
  const bf = scoring.byFundamental || {};
  const nameW = Math.max(12, ...ordem.map(f => _rotulo(f, bf[f]).length));
  const lines = [simplificado ? 'Seus fundamentos por grupo:' : 'FUNDAMENTOS POR GRUPO:'];
  ordem.forEach(f => {
    const e = bf[f];
    lines.push(simplificado ? `  ${e.grupo.titulo}` : `  ${e.grupo.titulo.toUpperCase()}`);
    const rot = simplificado ? (e.rotuloBandaSimplificado ?? e.banda) : e.banda;
    lines.push(`     ${padRight(_rotulo(f, e), nameW)} ${padLeft(Number(e.score).toFixed(1), 5)}  (${rot})`);
  });
  return lines;
}

// Classes Bootstrap por banda de score — mapeamento estático, sem CSS novo.
// Compartilhado entre os DOIS modos (mesma banda.id em ambos; N2b mudou só
// o rotulo, não o mapeamento de cor).
function bandBadgeClass(bandaId) {
  switch (bandaId) {
    case 'excelente': return 'bg-success';
    case 'adequado':  return 'bg-primary';
    case 'modesto':   return 'bg-warning text-dark';
    case 'pobre':     return 'bg-danger';
    case 'nulo':
    default:          return 'bg-secondary';
  }
}

// ── MODOS + normalizador (paridade com effortFeedback.js §MODOS) ────────────
// O terceiro modo `dicas` de effort/explosion NÃO existe para fundamentos —
// as dicas já são incorporadas dentro de cada modo (via generateTrainingTips
// e generateTrainingTipsSimplificado). Fica só o par especialista/simplificado.
export const MODOS = Object.freeze({
  especialista: { id: 'especialista', nome: 'Especialista', descricao: 'Notas, sub-scores e subtipos técnicos.' },
  simplificado: { id: 'simplificado', nome: 'Simplificado', descricao: 'Leitura acessível para dançarinos.' },
  dicas:        { id: 'dicas',        nome: 'Dicas de Treino', descricao: 'Prioridades práticas derivadas dos mesmos subscores.' }
});
export const MODO_PADRAO = 'especialista';
export function normalizarModo(m) {
  const raw = (m && typeof m === 'object') ? (m.modo ?? m.mode ?? m.id) : m;
  const k = String(raw ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODOS, k) ? k : MODO_PADRAO;
}

// ── DICAS DE TREINO — ESPECIALISTA (D4) ─────────────────────────────────────
// Regras: cada dica é DERIVADA de um subscore baixo (verificável em
// components). Vocabulário restrito ao que o detector já declara em
// SUBTYPE_LABELS / FUNDAMENTAL_SUBTYPES — sem inferência semântica fora do
// projeto. Todas as strings /* CALIBRAR-N2 */.
//
// Chaves do template (mesmas para todos os fundamentos):
//   presenca_baixa     — components.presenca  < 45
//   frequencia_baixa   — components.frequencia < 45 (só se não-null)
//   distribuicao_baixa — components.distribuicao < 45 (só se não-null)
//   variedade_baixa    — components.variedade < 50 (só se não-null)
//   solido             — score >= 60 (nenhuma fraqueza dominante)
const TRAINING_TIPS = Object.freeze({
  pulsos: Object.freeze({
    presenca_baixa:     'Introduza mais passagens com acentos verticais sustentados ao longo do trecho.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Aumente a taxa de acentos: mais pulsos por segundo dentro das passagens já pulsadas.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Distribua os pulsos entre tronco, quadril e cabeça, em vez de concentrar num único segmento.', /* CALIBRAR-N2 */
    variedade_baixa:    'Alterne pulso aterrado (down-bounce, peso carrega no chão) e pulso suspenso (up-bounce, peso descarrega) numa mesma sequência.', /* CALIBRAR-N2 */
    solido:             'Refine a coerência entre os subtipos aterrado e suspenso para transições mais limpas.' /* CALIBRAR-N2 */
  }),
  balancos: Object.freeze({
    presenca_baixa:     'Amplie o espaço para arcos oscilatórios de tronco e quadril ao longo do trecho.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie mais gestos oscilatórios em sequência, reduzindo pausas entre balanços.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Distribua balanços entre eixos anatômicos distintos (não só quadril, também tronco e membros).', /* CALIBRAR-N2 */
    variedade_baixa:    'Explore os três modos: aterrado (∩, extremidades baixas, quadril sobe no meio), suspenso (∪, extremidades altas, quadril desce no meio) e linear (vai-e-vem axial retilíneo, sem curvatura de arco).', /* CALIBRAR-N2 · B14.2 */
    solido:             'Trabalhe a amplitude das inversões direcionais para reforçar a assinatura de balanço.' /* CALIBRAR-N2 */
  }),
  circulares: Object.freeze({
    presenca_baixa:     'Insira mais trajetórias curvilíneas fechadas ao longo do trecho.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie círculos consecutivos em vez de círculos isolados por muito tempo de pausa.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Alterne círculos executados por diferentes membros e segmentos, evitando repetir sempre o mesmo.', /* CALIBRAR-N2 */
    variedade_baixa:    null, // fundamento sem subtipos
    solido:             'Trabalhe a variação de plano (frontal, sagital, transverso) para enriquecer os círculos.' /* CALIBRAR-N2 */
  }),
  ondulacoes: Object.freeze({
    presenca_baixa:     'Introduza mais passagens de wave/sinuoso ao longo do trecho.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie ondulações em sequência para elevar a densidade do fundamento.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Envolva mais segmentos nas ondulações (não apenas tronco: cabeça, ombros e membros também).', /* CALIBRAR-N2 */
    variedade_baixa:    'Explore os diferentes tipos: temporal (intra-segmento), propagante sagital, propagante coronal e cadeias de membros.', /* CALIBRAR-N2 */
    solido:             'Refine o lag temporal entre segmentos para diferenciar wave sequencial de wave simultânea.' /* CALIBRAR-N2 */
  }),
  isolacoes: Object.freeze({
    presenca_baixa:     'Introduza mais momentos em que UM segmento se move enquanto os demais permanecem em silêncio.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Aumente a taxa de isolações no trecho, encadeando gestos isolados sem transições longas.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Explore isolações em segmentos diferentes: cabeça, tronco, quadril, ombros, braços, mãos e pernas.', /* CALIBRAR-N2 */
    variedade_baixa:    'Diversifique entre isolações axiais, de membros, hits/pops, isolações angulares e base estável.', /* CALIBRAR-N2 */
    solido:             'Refine a nitidez do silêncio dos segmentos não-isolados para reforçar o contraste.' /* CALIBRAR-N2 */
  }),
  caminhadas: Object.freeze({
    presenca_baixa:     'Inclua mais passagens de translação corporal com alternância bilateral de pernas.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie caminhadas mais longas no trecho, evitando trocas frequentes de fundamento.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Distribua as caminhadas ao longo do trecho, evitando concentrá-las num único bloco.', /* CALIBRAR-N2 */
    variedade_baixa:    'Alterne caminhadas lentas, moderadas e rápidas para explorar as três gradações.', /* CALIBRAR-N2 */
    solido:             'Refine as transições entre as três velocidades para explicitar mudanças de dinâmica.' /* CALIBRAR-N2 */
  }),
  linear: Object.freeze({
    presenca_baixa:     'Insira mais deslocamentos retilíneos limpos de braços e pernas.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie mais gestos lineares em sequência no trecho.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Alterne linearidades entre braços e pernas, direita e esquerda.', /* CALIBRAR-N2 */
    variedade_baixa:    null, // fundamento sem subtipos
    solido:             'Trabalhe a nitidez do início e fim de cada linha para reforçar a assinatura retilínea.' /* CALIBRAR-N2 */
  }),
  torcoes: Object.freeze({
    presenca_baixa:     'Introduza mais rotações transversais (escapular, pélvica, cervical) no trecho.', /* CALIBRAR-N2 */
    frequencia_baixa:   'Encadeie mais torções consecutivas para elevar a densidade do fundamento.', /* CALIBRAR-N2 */
    distribuicao_baixa: 'Explore torções em regiões diferentes: escapular (ombros), pélvica (quadris), cervical (cabeça).', /* CALIBRAR-N2 */
    variedade_baixa:    'Alterne torções isoladas (escapular, pélvica, cervical) e sincronizadas (bloco, bloco cefálico, bloco axial).', /* CALIBRAR-N2 */
    solido:             'Refine a diferenciação entre torção isolada e sincronizada para explicitar a intenção do gesto.' /* CALIBRAR-N2 */
  }),
  // Rodada 12 (rodada 15: dicas de 'rolls' removidas — dados contidos em circulares)
  fragmentacao: Object.freeze({
    presenca_baixa:     'Insira mais pausas curtas do gesto inteiro (braços, cabeça e tronco juntos) para recortar a frase em fragmentos.', /* CALIBRAR-R12 */
    frequencia_baixa:   'Aumente a taxa de cortes: mais pausas curtas ao longo do trecho.', /* CALIBRAR-R12 */
    distribuicao_baixa: null, // pausa do gesto inteiro: distribuição por segmento não se aplica
    variedade_baixa:    'Alterne pausas curtas (até 2 s) e médias (2 a 5 s) para variar o recorte da frase.', /* CALIBRAR-R12 */
    solido:             'Varie o percurso entre as pausas — fragmentos para o centro do corpo, para as extremidades e com ida e volta, usando braços e pernas.' /* CALIBRAR-R12 */
  }),
  // Rodada 17 — variações do sorteio (só Movement Lab). Dicas por variante
  // (porVariante); {variante} e {dominante} são preenchidos com a leitura.
  niveis: Object.freeze({
    predominancia_baixa: 'O nível "{dominante}" predominou sobre o "{variante}": reorganize a frase para que o nível sorteado ocupe a maior parte do trecho.', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'baixo': { presenca_baixa: 'Amplie o tempo em nível baixo: agachamentos, transições para o chão e deslocamentos com o quadril abaixo dos joelhos.', solido: 'Refine as entradas e saídas do nível baixo — descida e subida controladas, sem perder o fluxo da frase.' }, /* CALIBRAR-R17 */
      'médio': { presenca_baixa: 'Sustente mais passagens em nível médio: tronco inclinado, pliés e bases flexionadas sem descer ao chão.', solido: 'Explore variações de inclinação no nível médio (frontal, lateral, em torção) mantendo o eixo organizado.' }, /* CALIBRAR-R17 */
      'alto':  { presenca_baixa: 'Traga mais momentos em nível alto: base estendida, relevés, elevações de braços e impulsos verticais.', solido: 'Dê mais projeção ao nível alto: alongue o eixo e finalize as elevações com controle.' } /* CALIBRAR-R17 */
    })
  }),
  direcoes: Object.freeze({
    predominancia_baixa: 'A direção "{dominante}" predominou entre os deslocamentos: organize a frase para que "{variante}" seja a trajetória principal.', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'à frente':    { presenca_baixa: 'Inclua mais deslocamentos à frente (em direção à câmera), com avanços claros e progressivos.', solido: 'Varie a dinâmica dos avanços: passos longos, curtos e com suspensões.' }, /* CALIBRAR-R17 */
      'para trás':   { presenca_baixa: 'Inclua mais recuos (afastando-se da câmera), mantendo a orientação do corpo legível.', solido: 'Controle os recuos: peso bem transferido e trajetória clara.' }, /* CALIBRAR-R17 */
      'à esquerda':  { presenca_baixa: 'Desloque-se mais para a sua esquerda: passos laterais, cruzados e deslizes.', solido: 'Combine os deslocamentos à esquerda com mudanças de nível ou de frente.' }, /* CALIBRAR-R17 */
      'à direita':   { presenca_baixa: 'Desloque-se mais para a sua direita: passos laterais, cruzados e deslizes.', solido: 'Combine os deslocamentos à direita com mudanças de nível ou de frente.' }, /* CALIBRAR-R17 */
      'em diagonal': { presenca_baixa: 'Explore trajetórias em diagonal: combine avanço ou recuo com deslocamento lateral.', solido: 'Defina melhor o ângulo das diagonais e sustente a trajetória até o fim.' } /* CALIBRAR-R17 */
    })
  }),
  velocidade: Object.freeze({
    predominancia_baixa: 'A velocidade "{dominante}" predominou nos picos: aumente a proporção de gestos em velocidade "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'lenta':    { presenca_baixa: 'Sustente mais passagens lentas: prolongue os gestos e reduza a velocidade sem perder a continuidade.', solido: 'Explore a qualidade do movimento lento: tensão, peso e fluxo constantes.' }, /* CALIBRAR-R17 */
      'moderada': { presenca_baixa: 'Traga mais gestos em velocidade moderada, entre o sustentado e o rápido, para dar respiração à frase.', solido: 'Use a velocidade moderada como base para contrastes pontuais.' }, /* CALIBRAR-R17 */
      'rápida':   { presenca_baixa: 'Inclua mais acelerações: gestos rápidos, ataques curtos e mudanças de direção ágeis.', solido: 'Refine a precisão nas passagens rápidas — início e fim nítidos de cada gesto.' } /* CALIBRAR-R17 */
    })
  }),
  intensidade: Object.freeze({
    predominancia_baixa: 'A intensidade "{dominante}" predominou: aumente a proporção de gestos com intensidade "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'suave':    { presenca_baixa: 'Amplie as passagens de esforço suave: gestos leves e fluidos, com pouca tensão muscular.', solido: 'Mantenha a leveza com controle: suavidade sem perda de forma.' }, /* CALIBRAR-R17 */
      'moderada': { presenca_baixa: 'Inclua mais gestos de intensidade moderada (rápidos ou minimalistas), sem chegar ao explosivo.', solido: 'Use a intensidade moderada para conectar os momentos suaves e os fortes.' }, /* CALIBRAR-R17 */
      'forte':    { presenca_baixa: 'Traga mais esforço forte: gestos explosivos e com peso, com impulso e frenagem claros.', solido: 'Controle a força: acentos fortes com recuperação rápida para o próximo gesto.' } /* CALIBRAR-R17 */
    })
  })
});

// ── DICAS DE TREINO — SIMPLIFICADO (N2b/N2c) ────────────────────────────────
// Dicionário paralelo com mesmas chaves de TRAINING_TIPS. Vocab acessível a
// dançarinos/aspirantes: mantém termos que já são jargão comum de estúdio
// (pulso, balanço, wave, isolação, giro) e descreve o restante em linguagem
// coloquial. NULL preserva a mesma semântica (fundamento sem subtipos).
// Aprovado por Wellington na rodada N2b.
const TRAINING_TIPS_SIMPLIFICADO = Object.freeze({
  pulsos: Object.freeze({
    presenca_baixa:     'Traga mais momentos com marcação vertical (o corpo subindo e descendo no tempo).', /* CALIBRAR-N2b */
    frequencia_baixa:   'Aumente a cadência dos pulsos — mais marcações no mesmo tempo.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Não fique só pulsando o quadril: alterne tronco, cabeça e quadril.', /* CALIBRAR-N2b */
    variedade_baixa:    "Experimente pulsar 'pra baixo' (peso descendo no chão) e 'pra cima' (peso subindo, corpo leve) — não fique só num tipo.", /* CALIBRAR-N2b */
    solido:             "Refine a transição entre pulso 'pra baixo' e 'pra cima' pra deixar mais limpa." /* CALIBRAR-N2b */
  }),
  balancos: Object.freeze({
    presenca_baixa:     'Traga mais movimentos de vai-e-vem do tronco e do quadril.', /* CALIBRAR-N2b */
    frequencia_baixa:   'Emende os balanços em sequência, sem pausar tanto entre um e outro.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Balance também braços e tronco, não só o quadril.', /* CALIBRAR-N2b */
    variedade_baixa:    'Alterne os três modos: em arco pra baixo (∩, peso no meio), em arco pra cima (∪, alívio no meio) e retilíneo (vai-e-vem reto, sem arco).', /* CALIBRAR-N2b · B14.2 */
    solido:             'Aumente a amplitude das inversões pra o balanço ficar mais claro.' /* CALIBRAR-N2b */
  }),
  circulares: Object.freeze({
    presenca_baixa:     'Traga mais trajetos em curva que fechem em círculo.', /* CALIBRAR-N2b */
    frequencia_baixa:   'Emende os círculos em sequência, sem esperar tanto entre um e outro.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Faça círculos com partes diferentes do corpo, não sempre a mesma.', /* CALIBRAR-N2b */
    variedade_baixa:    null, // fundamento sem subtipos
    solido:             'Explore círculos em planos diferentes (na sua frente, do seu lado, girando por cima) pra enriquecer.' /* CALIBRAR-N2b */
  }),
  ondulacoes: Object.freeze({
    presenca_baixa:     'Traga mais momentos de wave/ondulação ao longo do trecho.', /* CALIBRAR-N2b */
    frequencia_baixa:   'Emende ondulações em sequência pra elas aparecerem mais.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Ondule também com cabeça, ombros e braços — não só com o tronco.', /* CALIBRAR-N2b */
    variedade_baixa:    'Explore tipos diferentes: wave dentro de um segmento só, wave passando pelo corpo de frente pra trás, wave passando de um lado pro outro, e wave pelos braços/pernas.', /* CALIBRAR-N2b */
    solido:             'Refine o atraso entre as partes do corpo pra distinguir uma wave sequencial de uma simultânea.' /* CALIBRAR-N2b */
  }),
  isolacoes: Object.freeze({
    presenca_baixa:     'Traga mais momentos em que UMA parte do corpo se move enquanto o resto fica parado.', /* CALIBRAR-N2b */
    frequencia_baixa:   'Aumente a quantidade de isolações no trecho, sem pausas longas entre elas.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Isole partes diferentes: cabeça, ombros, tronco, quadril, braços, mãos, pernas.', /* CALIBRAR-N2b */
    variedade_baixa:    'Diversifique: isolações do tronco/quadril/cabeça, dos braços e pernas, hits e pops, isolações com ângulos marcados e momentos de base firme.', /* CALIBRAR-N2b */
    solido:             "Deixe as partes 'em silêncio' realmente paradas — o contraste faz a isolação aparecer." /* CALIBRAR-N2b */
  }),
  caminhadas: Object.freeze({
    presenca_baixa:     'Inclua mais deslocamentos alternando as pernas (caminhando pelo espaço).', /* CALIBRAR-N2b */
    frequencia_baixa:   'Faça caminhadas mais longas, sem trocar de fundamento tão rápido.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Espalhe as caminhadas ao longo do trecho, em vez de concentrar tudo num pedaço só.', /* CALIBRAR-N2b */
    variedade_baixa:    'Alterne caminhadas lentas, médias e rápidas pra explorar as três velocidades.', /* CALIBRAR-N2b */
    solido:             'Deixe claras as mudanças de velocidade pra explicitar a dinâmica.' /* CALIBRAR-N2b */
  }),
  linear: Object.freeze({
    presenca_baixa:     'Traga mais gestos retos e limpos com braços e pernas.', /* CALIBRAR-N2b */
    frequencia_baixa:   'Emende mais gestos retos em sequência no trecho.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Alterne gestos retos entre braços e pernas, e entre lado direito e esquerdo.', /* CALIBRAR-N2b */
    variedade_baixa:    null, // fundamento sem subtipos
    solido:             'Marque bem o início e o fim de cada linha pra deixar o gesto reto mais nítido.' /* CALIBRAR-N2b */
  }),
  torcoes: Object.freeze({
    presenca_baixa:     'Traga mais rotações do corpo (ombros, quadris, cabeça girando em torno do próprio eixo).', /* CALIBRAR-N2b */
    frequencia_baixa:   'Emende mais torções em sequência pra elas aparecerem mais.', /* CALIBRAR-N2b */
    distribuicao_baixa: 'Torça em regiões diferentes: ombros, quadril e cabeça — não só uma.', /* CALIBRAR-N2b */
    variedade_baixa:    'Alterne torções em uma região só (só ombros, só quadril, só cabeça) e torções em bloco (ombros+cabeça juntos, corpo inteiro girando junto).', /* CALIBRAR-N2b */
    solido:             'Deixe clara a diferença entre torcer só uma parte e torcer em bloco pra reforçar a intenção.' /* CALIBRAR-N2b */
  }),
  // Rodada 12 (rodada 15: dicas de 'rolls' removidas — dados contidos em circulares)
  fragmentacao: Object.freeze({
    presenca_baixa:     'Pare o corpo todo por instantes entre os gestos — esses cortes criam os fragmentos.', /* CALIBRAR-R12 */
    frequencia_baixa:   'Faça mais cortes ao longo do trecho: gesto, pausa, gesto.', /* CALIBRAR-R12 */
    distribuicao_baixa: null, // pausa do gesto inteiro: distribuição por segmento não se aplica
    variedade_baixa:    'Varie o tamanho das pausas: umas curtinhas, outras um pouco mais longas.', /* CALIBRAR-R12 */
    solido:             'Entre as pausas, leve braços e pernas para perto do corpo, para longe e em ida e volta.' /* CALIBRAR-R12 */
  }),
  // Rodada 17 — variações do sorteio (só Movement Lab)
  niveis: Object.freeze({
    predominancia_baixa: 'Você ficou mais no nível "{dominante}" — passe mais tempo no "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'baixo': { presenca_baixa: 'Fique mais tempo perto do chão: agache, desça e se desloque baixo.', solido: 'Capriche na descida e na subida do nível baixo, sem travar o movimento.' }, /* CALIBRAR-R17 */
      'médio': { presenca_baixa: 'Dance mais com os joelhos dobrados e o tronco inclinado, sem ir ao chão.', solido: 'Varie as inclinações do tronco no nível médio.' }, /* CALIBRAR-R17 */
      'alto':  { presenca_baixa: 'Dance mais "para cima": em pé, na ponta dos pés, braços no alto.', solido: 'Cresça ainda mais no nível alto e termine as subidas com controle.' } /* CALIBRAR-R17 */
    })
  }),
  direcoes: Object.freeze({
    predominancia_baixa: 'Você foi mais "{dominante}" — use mais "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'à frente':    { presenca_baixa: 'Ande mais para a frente, em direção à câmera.', solido: 'Varie o tamanho dos passos para a frente.' }, /* CALIBRAR-R17 */
      'para trás':   { presenca_baixa: 'Ande mais para trás, afastando-se da câmera.', solido: 'Recue passando bem o peso de um pé para o outro.' }, /* CALIBRAR-R17 */
      'à esquerda':  { presenca_baixa: 'Vá mais para a sua esquerda: passos de lado e cruzados.', solido: 'Misture os passos para a esquerda com subidas e descidas.' }, /* CALIBRAR-R17 */
      'à direita':   { presenca_baixa: 'Vá mais para a sua direita: passos de lado e cruzados.', solido: 'Misture os passos para a direita com subidas e descidas.' }, /* CALIBRAR-R17 */
      'em diagonal': { presenca_baixa: 'Faça mais caminhos na diagonal: para a frente ou para trás e para o lado ao mesmo tempo.', solido: 'Deixe a diagonal bem clara, do começo ao fim.' } /* CALIBRAR-R17 */
    })
  }),
  velocidade: Object.freeze({
    predominancia_baixa: 'Seus movimentos foram mais "{dominante}" — use mais a velocidade "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'lenta':    { presenca_baixa: 'Faça mais movimentos devagar, sem pressa e sem parar.', solido: 'Capriche no devagar: movimento contínuo do começo ao fim.' }, /* CALIBRAR-R17 */
      'moderada': { presenca_baixa: 'Faça mais movimentos num ritmo médio, nem lento nem rápido.', solido: 'Use o ritmo médio como base e brinque com contrastes.' }, /* CALIBRAR-R17 */
      'rápida':   { presenca_baixa: 'Faça mais movimentos rápidos, com começo e fim bem marcados.', solido: 'Deixe os movimentos rápidos ainda mais precisos.' } /* CALIBRAR-R17 */
    })
  }),
  intensidade: Object.freeze({
    predominancia_baixa: 'Seus movimentos foram mais "{dominante}" — use mais a intensidade "{variante}".', /* CALIBRAR-R17 */
    porVariante: Object.freeze({
      'suave':    { presenca_baixa: 'Faça mais movimentos leves e soltos.', solido: 'Seja leve sem perder o desenho do movimento.' }, /* CALIBRAR-R17 */
      'moderada': { presenca_baixa: 'Faça mais movimentos com força média, sem exagerar.', solido: 'Use a força média para ligar os momentos leves e os fortes.' }, /* CALIBRAR-R17 */
      'forte':    { presenca_baixa: 'Faça mais movimentos fortes e com peso, com começo marcado.', solido: 'Controle a força: marque forte e já prepare o próximo movimento.' } /* CALIBRAR-R17 */
    })
  })
});

// Rodada 17: modelo de dicas do fundamento. Para as variações do sorteio
// (entry.variacao), usa as dicas da variante sorteada (porVariante) e preenche
// {variante}/{dominante}. Demais fundamentos: o próprio dicionário, como antes.
function _tplDe(dic, fundamento, entry) {
  const base = dic[fundamento];
  if (!base) return null;
  const va = entry && entry.variacao;
  if (!va || !base.porVariante) return base;
  const esp = base.porVariante[va.variante] || {};
  const preencher = s => (typeof s === 'string')
    ? s.replace(/\{variante\}/g, va.variante).replace(/\{dominante\}/g, va.dominanteTexto || '')
    : (s ?? null);
  const out = {};
  ['presenca_baixa', 'frequencia_baixa', 'distribuicao_baixa', 'variedade_baixa', 'predominancia_baixa', 'solido']
    .forEach(k => { out[k] = preencher(esp[k] ?? base[k] ?? null); });
  return out;
}

// Gera até `maxTips` dicas de treino para um fundamento (ESPECIALISTA),
// priorizando fraquezas detectáveis nos subscores. Se nenhuma fraqueza clara,
// devolve a dica 'solido'.
function generateTrainingTips(fundamento, entry, maxTips = 3) {
  const tpl = _tplDe(TRAINING_TIPS, fundamento, entry);   // rodada 17
  if (!tpl) return [];
  const tips = [];
  const c = entry.components || {};

  if (Number.isFinite(c.presenca) && c.presenca < 45 && tpl.presenca_baixa) {
    tips.push(tpl.presenca_baixa);
  }
  if (c.frequencia !== null && Number.isFinite(c.frequencia) && c.frequencia < 45 && tpl.frequencia_baixa) {
    tips.push(tpl.frequencia_baixa);
  }
  if (c.distribuicao !== null && Number.isFinite(c.distribuicao) && c.distribuicao < 45 && tpl.distribuicao_baixa) {
    tips.push(tpl.distribuicao_baixa);
  }
  if (c.variedade !== null && Number.isFinite(c.variedade) && c.variedade < 50 && tpl.variedade_baixa) {
    tips.push(tpl.variedade_baixa);
  }
  // Rodada 17: variação do sorteio — a variante sorteada não foi a mais usada
  if (Number.isFinite(c.predominancia) && c.predominancia < 100 && tpl.predominancia_baixa) {
    tips.push(tpl.predominancia_baixa);
  }

  if (tips.length === 0 && tpl.solido) tips.push(tpl.solido);
  return tips.slice(0, maxTips);
}

// Idem, SIMPLIFICADO. Mesma lógica de generateTrainingTips (mesmos thresholds,
// mesma ordem de prioridade), com dicionário TRAINING_TIPS_SIMPLIFICADO.
// Isomorfismo garantido: para os mesmos components, a QUANTIDADE e a NATUREZA
// das dicas é idêntica; muda só o texto emitido.
function generateTrainingTipsSimplificado(fundamento, entry, maxTips = 3) {
  const tpl = _tplDe(TRAINING_TIPS_SIMPLIFICADO, fundamento, entry);   // rodada 17
  if (!tpl) return [];
  const tips = [];
  const c = entry.components || {};

  if (Number.isFinite(c.presenca) && c.presenca < 45 && tpl.presenca_baixa) {
    tips.push(tpl.presenca_baixa);
  }
  if (c.frequencia !== null && Number.isFinite(c.frequencia) && c.frequencia < 45 && tpl.frequencia_baixa) {
    tips.push(tpl.frequencia_baixa);
  }
  if (c.distribuicao !== null && Number.isFinite(c.distribuicao) && c.distribuicao < 45 && tpl.distribuicao_baixa) {
    tips.push(tpl.distribuicao_baixa);
  }
  if (c.variedade !== null && Number.isFinite(c.variedade) && c.variedade < 50 && tpl.variedade_baixa) {
    tips.push(tpl.variedade_baixa);
  }
  // Rodada 17: variação do sorteio — a variante sorteada não foi a mais usada
  if (Number.isFinite(c.predominancia) && c.predominancia < 100 && tpl.predominancia_baixa) {
    tips.push(tpl.predominancia_baixa);
  }

  if (tips.length === 0 && tpl.solido) tips.push(tpl.solido);
  return tips.slice(0, maxTips);
}

// ── Renderização: painel resumido (<pre>) — ESPECIALISTA ────────────────────

function renderSummary(scoring) {
  const lines = [];
  const overall = scoring.scoreOverall;
  const banda   = scoring.rotuloOverall;
  const cover   = scoring.richnessCount;

  lines.push(`NOTA GERAL: ${overall.toFixed(1)} (${banda})`);
  lines.push(`COBERTURA:  ${cover} fundamentos com presença ≥ ocasional`);

  const meta = scoring.meta || {};
  if (Array.isArray(meta.warnings) && meta.warnings.length > 0) {
    lines.push('');
    lines.push('⚠ Ressalvas:');
    for (const w of meta.warnings) lines.push(`  • ${w}`);
  }

  lines.push('');
  const grupos = _ordemGrupos(scoring);   // rodada 18
  if (grupos) return lines.concat(_linhasPorGrupo(scoring, grupos, false)).join('\n');
  lines.push('RANKING DOS FUNDAMENTOS:');
  const ranking = scoring.ranking || [];
  // Rodada 17: coluna cresce com o rótulo mais longo (variação com a variante);
  // sem variações, o maior rótulo tem 12 caracteres e a coluna fica como antes.
  const nameW = Math.max(12, ...(scoring.ranking || []).map(r => _rotulo(r.fundamento, (scoring.byFundamental || {})[r.fundamento]).length));
  const scoreW = 5;
  ranking.forEach((r, i) => {
    const idx  = padLeft(String(i + 1), 2);
    const name = padRight(_rotulo(r.fundamento, (scoring.byFundamental || {})[r.fundamento]), nameW);   // rodada 17
    const sc   = padLeft(r.score.toFixed(1), scoreW);
    lines.push(`  ${idx}. ${name} ${sc}  (${r.banda})`);
  });

  return lines.join('\n');
}

// ── Renderização: painel resumido (<pre>) — SIMPLIFICADO ────────────────────
// Consome os campos aditivos de N2b: scoring.rotuloOverallSimplificado,
// scoring.byFundamental[f].rotuloBandaSimplificado (via ranking), e
// scoring.meta.warnings_simplificado (paralelo 1:1 a meta.warnings).
// Estrutura visual permanece isomorfa à do especialista (nota geral +
// cobertura + ressalvas opcionais + ranking tabular) — só o vocabulário
// muda, o que permite ao leitor cruzar as duas visões facilmente.
function renderSummarySimplificado(scoring) {
  const lines = [];
  const overall  = scoring.scoreOverall;
  const bandaSimp = scoring.rotuloOverallSimplificado ?? scoring.rotuloOverall;

  // richnessCount vem no formato "hits/total" (ex.: "5/8"). Parse defensivo.
  const parts = String(scoring.richnessCount ?? '').split('/');
  const hits  = Number(parts[0]) || 0;
  const total = Number(parts[1]) || 0;

  lines.push(`Nota geral: ${overall.toFixed(1)} — ${bandaSimp}`);
  lines.push(`Você usou ${hits} dos ${total} fundamentos de forma perceptível.`);

  const meta = scoring.meta || {};
  const wSimp = Array.isArray(meta.warnings_simplificado) ? meta.warnings_simplificado : [];
  if (wSimp.length > 0) {
    lines.push('');
    lines.push('⚠ Atenção:');
    for (const w of wSimp) lines.push(`  • ${w}`);
  }

  lines.push('');
  const grupos = _ordemGrupos(scoring);   // rodada 18
  if (grupos) return lines.concat(_linhasPorGrupo(scoring, grupos, true)).join('\n');
  lines.push('Ordem dos fundamentos (do mais forte ao mais fraco):');
  const ranking = scoring.ranking || [];
  const byFund  = scoring.byFundamental || {};
  const nameW  = Math.max(12, ...(scoring.ranking || []).map(r => _rotulo(r.fundamento, (scoring.byFundamental || {})[r.fundamento]).length));   // rodada 17 (ver renderSummary)
  const scoreW = 5;
  ranking.forEach((r, i) => {
    const idx  = padLeft(String(i + 1), 2);
    const name = padRight(_rotulo(r.fundamento, (scoring.byFundamental || {})[r.fundamento]), nameW);   // rodada 17
    const sc   = padLeft(r.score.toFixed(1), scoreW);
    const entry = byFund[r.fundamento];
    const rot   = (entry && entry.rotuloBandaSimplificado) ? entry.rotuloBandaSimplificado : r.banda;
    lines.push(`  ${idx}. ${name} ${sc}  (${rot})`);
  });

  return lines.join('\n');
}

// ── Helpers de emissão canônica .lx-report* (N3) ─────────────────────────
// Espelham a assinatura de effortFeedback.js / explosionFeedback.js.
// _bloco não é usado no envelope colapsável (<details class="lx-fund-block">
// permanece envolvente dos 8 fundamentos — ver format_modal-trilhas.css,
// seção "envelope colapsável para #fundamentalsFeedbackModal"), somente nas
// peças planas: veredito (overview) e ressalvas.
// _li aceita `texto` já-HTML (não reescapa): quem chama deve escHtml o que
// vier de fonte externa antes de compor.
function _bloco(id, fam, titulo, icone, corpoHtml) {
  const head = `<div class="lx-report__head">` +
    `<span class="lx-report__chip" aria-hidden="true"><i class="mdi ${escHtml(icone)}"></i></span>` +
    `<h4 class="lx-report__title">${titulo}</h4></div>`;
  return `<section class="lx-report__block" data-bloco="${escHtml(fam)}" data-id="${escHtml(id)}">${head}${corpoHtml}</section>`;
}
function _li(texto, marca = '•', tom = '') {
  const dtom = tom ? ` data-tom="${escHtml(tom)}"` : '';
  const m = marca ? `<span class="lx-report__marker" aria-hidden="true">${escHtml(marca)}</span>` : '';
  return `<li class="lx-report__item"${dtom}>${m}<span class="lx-report__text">${texto}</span></li>`;
}
function _lista(itens) {
  return itens.length ? `<ul class="lx-report__list">${itens.join('')}</ul>` : '';
}
function _prose(paragrafosHtml) {
  const arr = Array.isArray(paragrafosHtml) ? paragrafosHtml : [paragrafosHtml];
  return `<div class="lx-report__prose">${arr.map(p => `<p class="lx-report__para">${p}</p>`).join('')}</div>`;
}

// ── Renderização: relatório detalhado (<div>, HTML) ────────────────────────

// Rodada 12: leituras complementares (ex.: percurso e membros dos fragmentos
// da Fragmentação). Mesmo texto nos dois modos — já em linguagem direta.
function renderComplementos(entry) {
  if (!Array.isArray(entry.complementos) || entry.complementos.length === 0) return '';
  return entry.complementos.map(c =>
    _prose(`<strong>${escHtml(c.titulo)}</strong>`) +
    _lista((c.itens || []).map(t => _li(escHtml(t), '•', 'nota')))
  ).join('');
}

function renderComponentRow(components) {
  const fmt = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(1));
  // Rodada 17: variação do sorteio — componentes próprios
  if (components.predominancia !== undefined) {
    return _prose(`<strong>Presença:</strong> ${fmt(components.presenca)} · <strong>Predominância:</strong> ${fmt(components.predominancia)}`);
  }
  // N3: linha compacta de metadados como .lx-report__prose (um parágrafo)
  // — 4 bullets .lx-report__item ficariam verbose para uma linha de header.
  const linha =
    `<strong>Presença:</strong> ${fmt(components.presenca)} · ` +
    `<strong>Frequência:</strong> ${fmt(components.frequencia)} · ` +
    `<strong>Distribuição:</strong> ${fmt(components.distribuicao)} · ` +
    `<strong>Variedade:</strong> ${fmt(components.variedade)}`;
  return _prose(linha);
}

function renderSubtypesBlock(entry) {
  if (!entry.bySubtype) return '';
  const actives = Object.entries(entry.bySubtype)
    .filter(([, s]) => s && Number(s.events) > 0)
    .sort((a, b) => (b[1].score || 0) - (a[1].score || 0));
  if (actives.length === 0) {
    return _prose(`<em>Nenhum subtipo foi acionado.</em>`);
  }
  const items = actives.map(([sub, s]) => {
    const badgeCls = bandBadgeClass(s.banda);
    // texto composto (rótulo escapado + badge Bootstrap) — passa para _li
    // como já-HTML: _li NÃO reescapa (contrato do helper, ver N3-34).
    const texto =
      `${escHtml(s.rotuloSubtipo ?? sub)} — ${Number(s.events)} eventos ` +
      `<span class="badge ${badgeCls} ms-1">${Number(s.score).toFixed(1)}</span>`;
    return _li(texto, '•', 'nota');
  });
  return _prose(`<strong>Subtipos acionados</strong>`) + _lista(items);
}

// Subtipos — SIMPLIFICADO. Contagem apenas, sem listar nomes técnicos.
// Fundamento sem subtipos (circulares, linear) → omite bloco (retorna vazio).
// Fundamento COM subtipos e count=0 → frase neutra. Frase pluralizada 1 vs N.
function renderSubtypesBlockSimplificado(entry, fund) {
  if (!entry.bySubtype) return ''; // fundamento sem subtipos
  const activeCount = Object.values(entry.bySubtype)
    .filter(s => s && Number(s.events) > 0).length;
  if (activeCount === 0) {
    return _prose(`<em>Nenhum tipo específico foi acionado.</em>`); /* CALIBRAR-N2b */
  }
  const label = fundLabel(fund).toLowerCase();
  const frase = (activeCount === 1)
    ? `1 tipo de ${escHtml(label)} foi usado no trecho.`     /* CALIBRAR-N2b */
    : `${activeCount} tipos de ${escHtml(label)} foram usados no trecho.`; /* CALIBRAR-N2b */
  return _prose(frase);
}

function renderFundamentalBlock(fund, entry, position) {
  const badgeCls = bandBadgeClass(entry.banda);
  const label    = escHtml(_rotulo(fund, entry));   // rodada 17
  const rot      = escHtml(entry.rotuloBanda ?? entry.banda ?? '');
  const scoreStr = Number(entry.score).toFixed(1);

  const parts = [];

  // Notas: linha de componentes (N3: emitida como .lx-report__prose)
  parts.push(renderComponentRow(entry.components || {}));

  // Feedback: diagnóstico + pontos fortes + sugestões (N3: markup canônico)
  const fb = entry.feedback || {};
  if (fb.diagnostico) {
    parts.push(_prose(`<em>${escHtml(fb.diagnostico)}</em>`));
  }
  if (Array.isArray(fb.pontosFortes) && fb.pontosFortes.length > 0) {
    const itens = fb.pontosFortes.map(t => _li(escHtml(t), '✓', 'ok'));
    parts.push(_prose(`<strong>Pontos fortes</strong>`) + _lista(itens));
  }
  if (Array.isArray(fb.sugestoes) && fb.sugestoes.length > 0) {
    const itens = fb.sugestoes.map(t => _li(escHtml(t), '↑', 'subir'));
    parts.push(_prose(`<strong>Sugestões</strong>`) + _lista(itens));
  }

  // Dicas de treino (D4 do domínio N2 — não confundir com D4 desta rodada N3)
  const tips = generateTrainingTips(fund, entry, 3);
  if (tips.length > 0) {
    const itens = tips.map(t => _li(escHtml(t), '•', 'nota'));
    parts.push(_prose(`<strong>Dicas de treino</strong>`) + _lista(itens));
  }

  // Subtipos ativos (quando houver)
  parts.push(renderSubtypesBlock(entry));
  parts.push(renderComplementos(entry));   // rodada 12

  // N3 (D2=a): <details> preservado como envelope — CSS de layout/spacing/cor
  // migrada para format_modal-trilhas.css (seção "envelope colapsável para
  // #fundamentalsFeedbackModal"). Removidas as utilitárias Bootstrap
  // (mb-2, d-flex align-items-center, me-2, small, text-muted, ps-3, pt-2)
  // pois duplicam o que a CSS escopada agora fornece.
  const openAttr = (position === 1) ? ' open' : '';
  return `
<details class="lx-fund-block"${openAttr}>
  <summary class="lx-fund-block__summary">
    <span class="lx-fund-block__chevron mdi mdi-chevron-right" aria-hidden="true"></span>
    ${entry.grupo ? `<span class="lx-fund-block__grupo">${escHtml(entry.grupo.titulo)}</span>` : ''}<span class="lx-fund-block__title"><strong>${position}. ${label}</strong></span>
    <span class="badge ${badgeCls}">${scoreStr} — ${rot}</span>
    <span class="lx-fund-block__meta">${entry.variacao
      ? `variante sorteada: ${escHtml(entry.variacao.variante)} · ${(Number(entry.density) * 100).toFixed(1)}% ${escHtml(entry.variacao.base || '')}`
      : `${Number(entry.events)} eventos · ${(Number(entry.density) * 100).toFixed(1)}% de densidade`}</span>
  </summary>
  <div class="lx-fund-block-body">
    ${parts.join('\n    ')}
  </div>
</details>`.trim();
}

// Bloco de fundamento — SIMPLIFICADO. Mirror com 5 diferenças (P5, P6, P7):
//   • usa entry.feedback.simplificado.{diagnostico, pontosFortes, sugestoes}
//   • usa entry.rotuloBandaSimplificado no badge
//   • usa generateTrainingTipsSimplificado
//   • usa renderSubtypesBlockSimplificado
//   • OMITE meta técnica no summary ("N eventos · X% de densidade")
//   • MANTÉM renderComponentRow como está (P5: labels e números iguais)
function renderFundamentalBlockSimplificado(fund, entry, position) {
  const badgeCls = bandBadgeClass(entry.banda);
  const label    = escHtml(_rotulo(fund, entry));   // rodada 17
  const rotSimp  = escHtml(entry.rotuloBandaSimplificado ?? entry.rotuloBanda ?? entry.banda ?? '');
  const scoreStr = Number(entry.score).toFixed(1);

  const parts = [];

  // Notas: linha de componentes (P5 — labels e valores idênticos ao especialista)
  parts.push(renderComponentRow(entry.components || {}));

  // Feedback simplificado (aninhado em entry.feedback.simplificado por scoring N2b)
  const fbAll  = entry.feedback || {};
  const fbSimp = fbAll.simplificado || {};
  if (fbSimp.diagnostico) {
    parts.push(_prose(`<em>${escHtml(fbSimp.diagnostico)}</em>`));
  }
  if (Array.isArray(fbSimp.pontosFortes) && fbSimp.pontosFortes.length > 0) {
    const itens = fbSimp.pontosFortes.map(t => _li(escHtml(t), '✓', 'ok'));
    parts.push(_prose(`<strong>O que está bom</strong>`) + _lista(itens)); /* CALIBRAR-N2b */
  }
  if (Array.isArray(fbSimp.sugestoes) && fbSimp.sugestoes.length > 0) {
    const itens = fbSimp.sugestoes.map(t => _li(escHtml(t), '↑', 'subir'));
    parts.push(_prose(`<strong>O que dá pra melhorar</strong>`) + _lista(itens)); /* CALIBRAR-N2b */
  }

  // Dicas de treino simplificadas
  const tips = generateTrainingTipsSimplificado(fund, entry, 3);
  if (tips.length > 0) {
    const itens = tips.map(t => _li(escHtml(t), '•', 'nota'));
    parts.push(_prose(`<strong>Como treinar</strong>`) + _lista(itens)); /* CALIBRAR-N2b */
  }

  // Subtipos (contagem apenas, sem nomes técnicos)
  parts.push(renderSubtypesBlockSimplificado(entry, fund));
  parts.push(renderComplementos(entry));   // rodada 12

  // Summary SEM meta técnica (P7 — preservado do N2b).
  const openAttr = (position === 1) ? ' open' : '';
  return `
<details class="lx-fund-block"${openAttr}>
  <summary class="lx-fund-block__summary">
    <span class="lx-fund-block__chevron mdi mdi-chevron-right" aria-hidden="true"></span>
    ${entry.grupo ? `<span class="lx-fund-block__grupo">${escHtml(entry.grupo.titulo)}</span>` : ''}<span class="lx-fund-block__title"><strong>${position}. ${label}</strong></span>
    <span class="badge ${badgeCls}">${scoreStr} — ${rotSimp}</span>
  </summary>
  <div class="lx-fund-block-body">
    ${parts.join('\n    ')}
  </div>
</details>`.trim();
}

function renderDetailedReport(scoring) {
  const overall = scoring.scoreOverall;
  const banda   = escHtml(scoring.rotuloOverall);
  const cls     = bandBadgeClass(scoring.bandaOverall);
  const cover   = scoring.richnessCount;

  const meta = scoring.meta || {};
  const metaLine = `Trecho analisado: ${meta.effectiveDurationSec ?? '—'}s efetivos, ${meta.framesUsed ?? '—'} frames usados` +
                   (meta.replayUsed ? ' <span class="badge bg-info ms-1">replay ativo</span>' : '');

  // N3 (D3=a): overview como bloco-veredito. Paridade com
  // .lx-report__block[data-bloco="veredito"] de effort/explosion —
  // ganha superfície índigo, fio superior e accent rosa via CSS global.
  const overviewCorpo = _prose([
    `Nota geral: <span class="badge ${cls}">${Number(overall).toFixed(1)} — ${banda}</span>`,
    `Cobertura: ${escHtml(String(cover))} fundamentos com presença ≥ ocasional.`,
    metaLine
  ]);
  const overviewHtml = _bloco('overview', 'veredito', 'Nota geral do trecho', 'mdi-chart-line', overviewCorpo);

  // N3 (D4=b): ressalvas como bloco próprio [data-bloco="ressalvas"]
  // — tratamento visual definido em format_modal-trilhas.css (accent alerta,
  // ver seção "envelope colapsável para #fundamentalsFeedbackModal").
  let warningsHtml = '';
  if (Array.isArray(meta.warnings) && meta.warnings.length > 0) {
    const itens = meta.warnings.map(w => _li(escHtml(w), '⚠', 'alerta'));
    warningsHtml = _bloco('warnings', 'ressalvas', 'Ressalvas', 'mdi-alert-outline', _lista(itens));
  }

  // Ordena por score DESC — mesmo critério do ranking.
  const ordered = _ordemGrupos(scoring) || (scoring.ranking || []).map(r => r.fundamento);   // rodada 18
  const blocks = ordered.map((f, i) => {
    const entry = scoring.byFundamental[f];
    if (!entry) return '';
    return renderFundamentalBlock(f, entry, i + 1);
  }).join('\n');

  // N3: wrapper .lx-report canônico. Grid/gap/tokens resolvidos pela CSS
  // agrupada (#effortFeedbackModal, #explosionFeedbackModal,
  // #fundamentalsFeedbackModal — ver N3-01 em format_modal-trilhas.css).
  return `
<div class="lx-report lx-report--especialista" data-mode="especialista">
  ${overviewHtml}
  ${warningsHtml}
${blocks}
</div>`.trim();
}

// Relatório detalhado — SIMPLIFICADO. Mirror com diferenças (P7, P8):
//   • usa scoring.rotuloOverallSimplificado no badge overall
//   • usa scoring.meta.warnings_simplificado (paralelo 1:1)
//   • OMITE metaLine técnica (effectiveDurationSec, framesUsed, replayUsed)
//   • frase de cobertura em vocabulário acessível
//   • blocos por fundamento via renderFundamentalBlockSimplificado
function renderDetailedReportSimplificado(scoring) {
  const overall  = scoring.scoreOverall;
  const bandaSim = escHtml(scoring.rotuloOverallSimplificado ?? scoring.rotuloOverall);
  const cls      = bandBadgeClass(scoring.bandaOverall);

  // richnessCount → parse para texto acessível
  const parts = String(scoring.richnessCount ?? '').split('/');
  const hits  = Number(parts[0]) || 0;
  const total = Number(parts[1]) || 0;
  const coverText = `Você usou ${hits} dos ${total} fundamentos de forma perceptível.`; /* CALIBRAR-N2b */

  const meta = scoring.meta || {};
  const wSimp = Array.isArray(meta.warnings_simplificado) ? meta.warnings_simplificado : [];

  // N3 (D3=a): overview como bloco-veredito. P7 mantido — metaLine
  // técnica (effectiveDurationSec, framesUsed, replayUsed) permanece
  // omitida no simplificado.
  const overviewCorpo = _prose([
    `Nota geral: <span class="badge ${cls}">${Number(overall).toFixed(1)} — ${bandaSim}</span>`,
    escHtml(coverText)
  ]);
  const overviewHtml = _bloco('overview', 'veredito', 'Nota geral do trecho', 'mdi-chart-line', overviewCorpo);

  // N3 (D4=b): ressalvas simplificadas como bloco próprio (rótulo "Atenção"
  // preservado do N2b — vocabulário acessível).
  let warningsHtml = '';
  if (wSimp.length > 0) {
    const itens = wSimp.map(w => _li(escHtml(w), '⚠', 'alerta'));
    warningsHtml = _bloco('warnings', 'ressalvas', 'Atenção', 'mdi-alert-outline', _lista(itens)); /* CALIBRAR-N2b */
  }

  const ordered = _ordemGrupos(scoring) || (scoring.ranking || []).map(r => r.fundamento);   // rodada 18
  const blocks = ordered.map((f, i) => {
    const entry = scoring.byFundamental[f];
    if (!entry) return '';
    return renderFundamentalBlockSimplificado(f, entry, i + 1);
  }).join('\n');

  return `
<div class="lx-report lx-report--simplificado" data-mode="simplificado">
  ${overviewHtml}
  ${warningsHtml}
${blocks}
</div>`.trim();
}


// ── Renderização: DICAS DE TREINO ───────────────────────────────────────────
// A prioridade vem do próprio ranking/score e as dicas vêm dos mesmos
// components usados nos modos especialista/simplificado.
// Rodada 18: dicas por grupo (uma por grupo, na ordem do sorteio)
function _renderSummaryDicasGrupos(scoring, ordem) {
  const bf = scoring.byFundamental || {};
  const lines = ['DICAS DE TREINO — POR GRUPO'];
  ordem.forEach(f => {
    const e = bf[f];
    const tips = generateTrainingTipsSimplificado(f, e, 1);
    lines.push(`${e.grupo.titulo} · ${_rotulo(f, e)} — ${tips[0] || 'Refine a execução e varie o uso deste fundamento.'}`);
  });
  const menor = ordem.slice().sort((a, b) => bf[a].score - bf[b].score)[0];
  lines.push('');
  lines.push(`Comece pelo grupo com a menor nota: ${bf[menor].grupo.titulo} (${_rotulo(menor, bf[menor])}). Treine uma prioridade por bloco e reavalie com uma nova captura.`);
  return lines.join('\n');
}
function _renderDetailedReportDicasGrupos(scoring, ordem) {
  const bf = scoring.byFundamental || {};
  const menor = ordem.slice().sort((a, b) => bf[a].score - bf[b].score)[0];
  const intro = _bloco('treino_intro', 'veredito', 'Plano de treino por grupo', 'mdi-run-fast',
    _prose('As dicas seguem os três grupos do sorteio — Ritmo, Forma e Nuances &amp; Variações — e usam os mesmos subscores da avaliação. Comece pelo grupo com a menor nota.'));
  const blocks = ordem.map(f => {
    const e = bf[f];
    const tips = generateTrainingTipsSimplificado(f, e, 3);
    const itens = tips.length
      ? tips.map((t, idx) => _li(escHtml(t), `${idx + 1}.`, idx === 0 ? 'subir' : 'nota'))
      : [_li('Mantenha o trabalho atual e busque novas variações deste fundamento.', '✓', 'ok')];
    return _bloco(`treino_${f}`, 'sugestoes', escHtml(`${e.grupo.titulo} · ${_rotulo(f, e)}`), 'mdi-dumbbell',
      _prose([`Nota atual: <strong>${Number(e.score).toFixed(1)}</strong>.`,
        f === menor ? 'É o grupo menos consolidado do sorteio — comece por ele.' : 'Continue desenvolvendo este grupo junto com os demais.']) + _lista(itens));
  }).join('\n');
  return `<div class="lx-report lx-report--dicas" data-mode="dicas">
    ${intro}
    ${blocks}
    <p class="lx-report__footer">Treine em blocos curtos, capture novamente e compare a evolução antes de aumentar a carga.</p>
  </div>`;
}

function renderSummaryDicas(scoring) {
  const _g = _ordemGrupos(scoring);   // rodada 18
  if (_g) return _renderSummaryDicasGrupos(scoring, _g);
  const ranking = (scoring.ranking || []).slice().sort((a, b) => a.score - b.score);
  const byFund = scoring.byFundamental || {};
  const top = ranking.slice(0, 3);

  const lines = ['DICAS DE TREINO — PRIORIDADES'];
  top.forEach((r, i) => {
    const entry = byFund[r.fundamento];
    const tips = entry ? generateTrainingTipsSimplificado(r.fundamento, entry, 1) : [];
    lines.push(`${i + 1}. ${_rotulo(r.fundamento, entry)} — ${tips[0] || 'Refine a execução e varie o uso deste fundamento.'}`);
  });
  lines.push('');
  lines.push('Treine uma prioridade por bloco e reavalie com uma nova captura.');
  return lines.join('\n');
}

function renderDetailedReportDicas(scoring) {
  const _g = _ordemGrupos(scoring);   // rodada 18
  if (_g) return _renderDetailedReportDicasGrupos(scoring, _g);
  const ranking = (scoring.ranking || []).slice().sort((a, b) => a.score - b.score);
  const byFund = scoring.byFundamental || {};

  const intro = _bloco(
    'treino_intro',
    'veredito',
    'Plano de treino por fundamentos',
    'mdi-run-fast',
    _prose('As prioridades abaixo são ordenadas do fundamento menos consolidado para o mais consolidado e usam os mesmos subscores da avaliação.')
  );

  const blocks = ranking.map((r, i) => {
    const entry = byFund[r.fundamento];
    if (!entry) return '';

    const tips = generateTrainingTipsSimplificado(r.fundamento, entry, 3);
    const itens = tips.length
      ? tips.map((t, idx) => _li(escHtml(t), `${idx + 1}.`, idx === 0 ? 'subir' : 'nota'))
      : [_li('Mantenha o trabalho atual e busque novas variações deste fundamento.', '✓', 'ok')];

    return _bloco(
      `treino_${r.fundamento}`,
      'sugestoes',
      `${i + 1}. ${_rotulo(r.fundamento, entry)}`,
      'mdi-dumbbell',
      _prose([
        `Nota atual: <strong>${Number(r.score).toFixed(1)}</strong>.`,
        i < 3
          ? 'Este fundamento está entre as prioridades da captura analisada.'
          : 'Preserve este fundamento enquanto trabalha as prioridades acima.'
      ]) + _lista(itens)
    );
  }).join('\n');

  return `<div class="lx-report lx-report--dicas" data-mode="dicas">
    ${intro}
    ${blocks}
    <p class="lx-report__footer">Treine em blocos curtos, capture novamente e compare a evolução antes de aumentar a carga.</p>
  </div>`;
}

// ── Estado interno + máquina de modo (paridade com explosionFeedback.js) ────

// Chave de persistência (paralelo a 'udx.feedbackMode' e 'udx:explosionFeedbackMode').
const _CHAVE_MODO = 'udx:liveFeedbackMode';

const _estado = {
  scoring: null,
  alvo: null,       // string (id) OU element
  modalId: 'mlabLiveDetailBody',
  modo: (() => {
    try { return normalizarModo(globalThis.localStorage?.getItem(_CHAVE_MODO)); }
    catch { return MODO_PADRAO; }
  })()
};

// Sincroniza os botões do seletor DESTE painel: alterna .is-active e
// aria-pressed em TODAS as instâncias de [data-live-feedback-mode]
// da página (chart-section + modal-footer). Não toca nos seletores de effort/
// explosion (que usam atributos distintos).
function _sincronizarBotoes(m) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-live-feedback-mode]').forEach(b => {
    const ativo = b.getAttribute('data-live-feedback-mode') === m;
    b.classList.toggle('is-active', ativo);
    b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
  });
}

// Escreve nos dois destinos DOM (resumo <pre> + relatório <div> do modal)
// APENAS o conteúdo do modo `m`. Fonte única: `scoring` (imutável).
function _pintar(scoring, alvo, modalId, m) {
  const doc = (typeof document !== 'undefined') ? document : null;
  if (!doc) return;

  // Resumo (<pre>): textContent puro.
  let preEl = null;
  if (alvo && typeof alvo === 'object' && 'textContent' in alvo) preEl = alvo;
  else if (typeof alvo === 'string') preEl = doc.getElementById(alvo);
  if (preEl) {
    preEl.textContent = (m === 'dicas')
      ? renderSummaryDicas(scoring)
      : (m === 'simplificado')
        ? renderSummarySimplificado(scoring)
        : renderSummary(scoring);
    if (preEl.dataset) preEl.dataset.mode = m;
  }

  // Modal (<div>): innerHTML.
  const modalEl = doc.getElementById(modalId);
  if (modalEl) {
    modalEl.innerHTML = (m === 'dicas')
      ? renderDetailedReportDicas(scoring)
      : (m === 'simplificado')
        ? renderDetailedReportSimplificado(scoring)
        : renderDetailedReport(scoring);
    if (modalEl.dataset) modalEl.dataset.mode = m;
  }

  _sincronizarBotoes(m);
}

// Setter público: troca o modo, persiste, sincroniza botões e re-pinta se
// já houver scoring carregado. Retorna true se re-pintou; false caso ainda
// não haja scoring (só sincroniza aria/is-active nos botões).
export function definirModo(modo) {
  const m = normalizarModo(modo);
  _estado.modo = m;
  try { globalThis.localStorage?.setItem(_CHAVE_MODO, m); } catch { /* modo privado */ }
  _sincronizarBotoes(m);
  if (!_estado.scoring) return false;
  _pintar(_estado.scoring, _estado.alvo, _estado.modalId, m);
  return true;
}
export const obterModo = () => _estado.modo;

// Registra UM único listener (delegado) em `document` — só reage a cliques
// dentro de [data-live-feedback-mode]. Idempotente: chamadas
// subsequentes só re-sincronizam os botões, não re-registram o handler.
export function vincularSeletorDeModo(raiz) {
  if (typeof document === 'undefined') return false;
  const host = raiz || document;
  if (host.__liveFeedbackModeBound) {
    _sincronizarBotoes(_estado.modo);
    return true;
  }
  host.addEventListener('click', ev => {
    const alvo = ev.target?.closest?.('[data-live-feedback-mode]');
    if (!alvo) return;
    ev.preventDefault();
    definirModo(alvo.getAttribute('data-live-feedback-mode'));
  });
  host.__liveFeedbackModeBound = true;
  _sincronizarBotoes(_estado.modo);
  return true;
}

// Auto-bind: garante que mesmo antes da primeira chamada de mount, cliques
// nos botões da chart-section já respondam (persistindo o modo em storage).
// Paralelo a effortFeedback.js L945 e explosionFeedback.js L718.
if (typeof document !== 'undefined') vincularSeletorDeModo();

// ── API pública ─────────────────────────────────────────────────────────────

/**
 * Monta o painel resumido + relatório modal dos fundamentos.
 *
 * A partir da rodada N2c, escreve UM modo por vez (o corrente em _estado.modo)
 * em cada destino DOM. A alternância acontece via .udx-mode-switch buttons
 * ([data-live-feedback-mode]) através do listener global.
 *
 * @param {string|HTMLElement} targetId — id do <pre> onde o RESUMO será escrito
 *                            (convencionado: 'fundamentalsFeedback').
 *                            Também aceita elemento DOM direto.
 * @param {object} explosionData — objeto produzido por calculateExplosionPicos().
 *                                 Espera-se explosionData.global.fundamentalsReport
 *                                 (produzido por FundamentalsDetector.getReport()).
 * @param {object} [params]
 * @param {object} [params.report] — sobrepõe fundamentalsReport (D5: sub-range).
 * @param {string} [params.modalTargetId] — override do id do container do modal
 *                                          (default: 'mlabLiveDetailBody').
 * @param {string} [params.modo] — força um modo específico ('especialista' |
 *                                 'simplificado'). Se omitido, usa _estado.modo
 *                                 (persistido em localStorage).
 * @param {object} [params.scoringParams] — params encaminhados a scoreReport()
 *                                          (frequencyTargets, componentWeights,
 *                                          overallWeights, minEffectiveDurationSec).
 */
export function mountFundamentalsFeedback(targetId, explosionData, params = {}) {
  const doc = (typeof document !== 'undefined') ? document : null;
  if (!doc) {
    // eslint-disable-next-line no-console
    console.warn('[fundamentalsFeedback] document indisponível — abortando mount.');
    return;
  }

  const preEl = (targetId && typeof targetId === 'object' && 'textContent' in targetId)
    ? targetId
    : doc.getElementById(targetId);
  if (!preEl) {
    // eslint-disable-next-line no-console
    console.warn(`[fundamentalsFeedback] elemento #${targetId} não encontrado no DOM — abortando mount.`);
    return;
  }
  const modalId = params.modalTargetId || 'mlabLiveDetailBody';
  const modalEl = doc.getElementById(modalId);
  // modalEl é OPCIONAL — se ausente, só o resumo é escrito (degrada silencioso).

  // D5: params.report tem precedência; senão, lê de global.fundamentalsReport.
  const report =
    (params.report && typeof params.report === 'object')
      ? params.report
      : (explosionData && explosionData.global && explosionData.global.fundamentalsReport) || null;

  if (!report) {
    preEl.textContent = 'Sem dados de fundamentos para exibir. Faça uma captura primeiro.';
    if (modalEl) {
      modalEl.innerHTML = '<p class="lx-report__empty">Faça uma captura para gerar a análise dos fundamentos.</p>';
    }
    // Ainda vale re-sincronizar botões (o load pode ter chegado antes desta chamada).
    _sincronizarBotoes(_estado.modo);
    return;
  }

  let scoring;
  try {
    scoring = scoreReport(report, params.scoringParams || {});
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[fundamentalsFeedback] scoreReport falhou:', err);
    preEl.textContent = `Falha ao pontuar fundamentos: ${err && err.message ? err.message : String(err)}`;
    if (modalEl) {
      modalEl.innerHTML = `<p class="lx-report__empty">Falha ao gerar análise: ${escHtml(err && err.message ? err.message : String(err))}</p>`;
    }
    return;
  }

  // Modo efetivo desta montagem: params.modo (se enviado) > _estado.modo
  // (persistido em storage) > MODO_PADRAO. Atualiza o estado para permitir
  // que o switch re-pinte com a mesma fonte depois.
  const modo = normalizarModo(params.modo ?? _estado.modo);
  Object.assign(_estado, {
    scoring,
    alvo: targetId,       // guardamos o ID/elemento original (não o preEl resolvido)
    modalId,
    modo
  });

  _pintar(scoring, targetId, modalId, modo);
  vincularSeletorDeModo();
}

// ── Fachadas paralelas às de effortFeedback.js / explosionFeedback.js ───────
export const setFundamentalsFeedbackMode        = definirModo;
export const getFundamentalsFeedbackMode        = obterModo;
export const attachFundamentalsFeedbackModeSwitch = vincularSeletorDeModo;
export const FUNDAMENTALS_FEEDBACK_MODES        = MODOS;
export const FUNDAMENTALS_FEEDBACK_MODE_DEFAULT = MODO_PADRAO;
export const normalizeFundamentalsFeedbackMode  = normalizarModo;

// ── Internals — testabilidade / reuso controlado ────────────────────────────
export const _internals = Object.freeze({
  // Rendering ESPECIALISTA (herdado de N2)
  renderSummary,
  renderDetailedReport,
  renderFundamentalBlock,
  renderSubtypesBlock,
  generateTrainingTips,
  // Rendering SIMPLIFICADO (herdado de N2b)
  renderSummarySimplificado,
  renderDetailedReportSimplificado,
  renderFundamentalBlockSimplificado,
  renderSubtypesBlockSimplificado,
  generateTrainingTipsSimplificado,
  // Utilitários compartilhados
  escHtml,
  bandBadgeClass,
  fundLabel,
  FUND_LABELS,
  TRAINING_TIPS,
  TRAINING_TIPS_SIMPLIFICADO,
  // Máquina de modo (novo em N2c)
  _pintar,
  _sincronizarBotoes,
  _estado,
  _CHAVE_MODO
});