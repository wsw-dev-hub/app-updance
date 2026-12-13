/**
 * Worker do Apps Up Dance.
 *
 * MEMBROS (login principal: e-mail + senha; alternativa: magic link):
 *   POST /api/member/register   → cria conta (email, senha, telefone? nome?) e envia confirmação
 *   GET  /api/member/confirm    → confirma a conta por e-mail
 *   POST /api/member/login      → login com e-mail e senha (cria sessão de MEMBRO)
 *   POST /api/member/logout     → encerra a sessão de membro
 *   POST /api/auth/request       → (alternativa) envia magic link
 *   GET  /api/auth/verify        → (alternativa) valida magic link e cria sessão de membro
 *   GET  /api/me                 → membro logado (ou 401)
 *
 * ADMIN (login SEPARADO: e-mail + senha):
 *   POST /api/admin/setup        → cria/redefine admin (exige ADMIN_SETUP_KEY)
 *   POST /api/admin/login        → login de admin (cria sessão de ADMIN)
 *   POST /api/admin/logout       → encerra a sessão de admin
 *   GET  /api/admin/data         → dados do painel (exige sessão de admin)
 *
 * NEWSLETTER (e-mail + telefone opcional, double opt-in):
 *   POST /api/newsletter/subscribe / GET /api/newsletter/confirm
 *
 * Páginas protegidas (sessão de membro): / e /index.html (vitrine), /membros/*,
 * /apps/*, /src/performer-analyzer/*, /src/rhythm-analyzer/*, /src/ritmo/*,
 * /src/rhythm-pedagogico/* e /src/movement-lab/*; /admin/* (admin).
 * Sessões e cookies SEPARADOS: m_session (membro) e a_session (admin).
 *
 * SSO DO ECOSSISTEMA (rodada 22) — este worker é o ambiente "app":
 *   GET /api/session/adopt?t=<tok> → recebe a sessão entregue pela bridge do hub.
 *   GET /entrar/                   → login deste ambiente = login do hub
 *                                    (academy) com next = vitrine; repassa ?sair=1.
 *   Registro dos ambientes: bloco ECOSSISTEMA UDX (idêntico no worker academy).
 *
 * Bindings: KV, DB (D1), ASSETS. Vars: GMAIL_USER. Secrets: GMAIL_APP_PASSWORD, ADMIN_SETUP_KEY.
 * ESTE ARQUIVO RODA NO SERVIDOR — não use document/window.
 */

import { WorkerMailer } from 'worker-mailer';
//import { produtosList, produtosSave, produtosDelete, produtosVinculosSave } from '../public/js/worker_produtos';

const SESSION_TTL  = 60 * 60 * 24 * 7;
const MAGIC_TTL    = 60 * 15;
const COOLDOWN_TTL = 60;
const RESET_TTL    = 60 * 30;   // 30 minutos para o link de redefinição
/* ═════════════════════════════════════════════════════════════
   ECOSSISTEMA UDX — registro único dos ambientes (rodada 22)
   Bloco IDÊNTICO nos workers academy-updance e app-updance
   (o harness da rodada confere os dois byte a byte).
   • Base comum: os workers usam os MESMOS bindings DB (D1) e KV,
     então a sessão msess:<sid> é uma só e vale em qualquer ambiente.
   • Cookies continuam host-only (m_session em cada host). O 1º acesso
     a um ambiente sem cookie passa pela bridge do hub, que copia o
     MESMO sid para o host pedido (handoff de uso único, 60 s).
   • Logout em qualquer ambiente apaga msess:<sid> → saída global.
   • Hub = único ambiente com formulário de login e bridge.
   • sso:false → ambiente ainda sem /api/session/adopt: a bridge não
     entrega sessão para ele (club e blog, nesta rodada).
   • home/login null → ainda não definidos (ambiente futuro).
═════════════════════════════════════════════════════════════ */
const UDX_ENVS = {
  academy: { origin: 'https://academy.updance.workers.dev', home: '/membros/', login: '/entrar/', sso: true  },
  app:     { origin: 'https://app.updance.workers.dev',     home: '/membros/', login: '/entrar/', sso: true  },
  club:    { origin: 'https://club.updance.workers.dev',    home: null,        login: null,       sso: false },
  blog:    { origin: 'https://blog.updance.workers.dev',    home: null,        login: null,       sso: false },
};
const UDX_HUB     = 'academy';
const HANDOFF_TTL = 60;   // segundos — janela do adopt (uso único)

/* Ambiente (sso:true) dono da URL absoluta recebida, ou null.
   Compara a ORIGEM exata (protocolo + host + porta), não um prefixo de
   texto: "https://app.updance.workers.dev.evil.com/" não passa. */
function udxAmbienteDe(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { return null; }
  for (const chave of Object.keys(UDX_ENVS)) {
    const amb = UDX_ENVS[chave];
    if (amb.sso && u.origin === amb.origin) return { chave, amb, url: u };
  }
  return null;
}
/* ═════════════════ fim do bloco ECOSSISTEMA UDX ═════════════════ */
const UDX_SELF = 'app';   // chave deste worker em UDX_ENVS
//const MEMBER_TYPES = ['Premium','Professor(a)','Monitor(a)','Assistente','Estagiário(a)','Intermediário','Iniciante','Aluno','Free'];
//const MEMBER_TYPES = ['Premium','Professor(a)','Assistente','Monitor(a)','Estagiário(a)','Intermediário','Básico','Iniciante','Free'];

const MEMBER_TYPES = ['Free','Iniciante','Intermediário','Técnico','Estagiário(a)','Monitor(a)','Assistente','Professor(a)','Premium'];

// [ Premium, Professor, Assistnte, Monitor, Estagiário, Intermediário, Básico, Iniciante, Free ]
// ============================ [ Para Implementar - Cursos & Treinamentos ] ===================================== //
// [ 'Cursos & Treinamentos', 'Aprimoramento Técnico', 'Os Sgredos da Arte Performática' ]

// Nível do card (Opção 2): o tipo MAIS BAIXO da escada que consta no access_rules.
// LEVEL_ORDER espelha MEMBER_TYPES invertido (base → topo) p/ garantir strings idênticas.
const LEVEL_ORDER = [...MEMBER_TYPES].reverse();
const LEVEL_SLUG = {
  'Free':'free', 'Iniciante':'iniciante', 'Intermediário':'intermediario', 'Técnico':'tecnico',
  'Estagiário(a)':'estagiario', 'Monitor(a)':'monitor', 'Assistente':'assistente',
  'Professor(a)':'professor', 'Premium':'premium',
};
function nivelDoRecurso(typeSet){
  if (!typeSet || !typeSet.size) return null;
  for (const t of LEVEL_ORDER){          // base → topo: 1º que bate é o tier de entrada
    if (typeSet.has(t)) return LEVEL_SLUG[t] || null;
  }
  return null;
}

// chave de cache KV para o mapa de regras de acesso
const ACCESS_CACHE_KEY = 'access:rules';
const ACCESS_CACHE_TTL = 300; // 5 min

// Carrega o mapa { resource_key: Set<type> } com cache no KV
async function carregarRegrasAcesso(env) {
  const cached = await env.KV.get(ACCESS_CACHE_KEY, 'json');
  if (cached) {
    // reconstrói Sets a partir do JSON
    const map = {};
    for (const k of Object.keys(cached)) map[k] = new Set(cached[k]);
    return map;
  }
  const rows = await env.DB.prepare(
    'SELECT resource_key, member_type FROM access_rules'
  ).all();
  const map = {};
  for (const r of (rows.results || [])) {
    (map[r.resource_key] ||= new Set()).add(r.member_type);
  }
  // grava versão serializável
  const serial = {};
  for (const k of Object.keys(map)) serial[k] = [...map[k]];
  await env.KV.put(ACCESS_CACHE_KEY, JSON.stringify(serial), { expirationTtl: ACCESS_CACHE_TTL });
  return map;
}

// membro tem acesso a um recurso?
// carrega TODOS os tipos de um membro (retorna array; sempre inclui algo)
async function tiposDoMembro(env, email) {
  const rows = await env.DB.prepare(
    'SELECT type FROM member_types WHERE email = ?'
  ).bind(email).all();
  const tipos = (rows.results || []).map(r => r.type);
  return tipos.length ? tipos : ['Free'];  // fallback defensivo
}

// membro tem acesso a um recurso? aceita UM tipo OU um array de tipos.
async function podeAcessar(env, memberTypes, resourceKey) {
  const map = await carregarRegrasAcesso(env);
  const set = map[resourceKey];
  if (!set) return false;
  const arr = Array.isArray(memberTypes) ? memberTypes : [memberTypes];
  return arr.some(t => set.has(t));  // cumulativo: basta 1 tipo autorizar
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    // A cópia conserva os registros originais; o painel não os usa em QA.
    if (homologacao(env) && (pathname === '/admin' || pathname.startsWith('/admin/') ||
        ((pathname === '/api/admin' || pathname.startsWith('/api/admin/')) &&
         !['/api/admin/login','/api/admin/logout'].includes(pathname))))
      return json({ ok: false, erro: 'Painel indisponível nesta homologação.' }, 403);

    try {
      // ---- MEMBROS ----
      if (pathname === '/api/member/register' && request.method === 'POST') return memberRegister(request, url, env);
      if (pathname === '/api/member/confirm')                               return memberConfirm(request, url, env);
      if (pathname === '/api/member/login'    && request.method === 'POST') return memberLogin(request, env);
      if (pathname === '/api/member/logout'   && request.method === 'POST') return logoutCookie('m_session', 'msess', request, env);
      if (pathname === '/api/member/forgot'   && request.method === 'POST') return memberForgot(request, url, env);
      if (pathname === '/api/member/reset'    && request.method === 'POST') return memberReset(request, env);
      if (pathname === '/reset-senha'         || pathname === '/reset-senha/') return paginaReset(request, url, env);
      if (pathname === '/api/auth/request'    && request.method === 'POST') return pedirLink(request, url, env);
      if (pathname === '/api/auth/verify')                                  return verificarLink(request, url, env);
      if (pathname === '/api/me')                                           return quemSouEu(request, env);
      if (pathname === '/api/me/access')                                    return meusAcessos(request, env);

      // ---- MUSICALITY DRILLS: catálogo compartilhado de referências rítmicas ----
      // Ambas as rotas exigem sessão de membro. O catálogo é GLOBAL (dedup por
      // fingerprint SHA-256), portanto não filtra por email. Handlers definidos
      // abaixo (após meusAcessos).
      if (pathname === '/api/music-tracks' && request.method === 'GET') {
        const m = await getMember(request, env);
        return m ? musicTracksList(env) : json({ erro: 'não autorizado' }, 401);
      }
      if (pathname === '/api/music-tracks' && request.method === 'POST') {
        const m = await getMember(request, env);
        return m ? musicTracksSave(request, env, m) : json({ erro: 'não autorizado' }, 401);
      }

      if (pathname === '/api/session/adopt')                                return sessionAdopt(request, url, env);
      // ---- rodada 22: login/saída deste ambiente → login do hub (academy) ----
      if (pathname === '/entrar' || pathname === '/entrar/')                return env.AMBIENTE === 'homologacao' ? env.ASSETS.fetch(new Request(new URL('/entrar/',url),request)) : loginDoHub(url);

      // ---- ÁRVORE DE TALENTOS (membro) ----
      if (pathname === '/api/talentos/estado')                                return talentosEstado(request, env);
      if (pathname === '/api/talentos/plano'   && request.method === 'POST')  return talentosSalvarPlano(request, env);
      if (pathname === '/api/talentos/desafio' && request.method === 'POST')  return talentosEnviarDesafio(request, env);
 
      // ---- TEMPORADA FREE · Fundamentos (membro) ----   ◀── INSERIR
      /*if (pathname === '/api/temporada/estado')                                return temporadaEstado(request, env);
      if (pathname === '/api/temporada/desafio' && request.method === 'POST')  return temporadaEnviarDesafio(request, env);*/

      // ---- TRILHAS DE NÍVEL (Free / Iniciante / Intermediário) ----
      if (pathname === '/api/trilha/estado')                                 return trilhaEstado(request, env, url);
      if (pathname === '/api/reputacao/estado')                              return reputacaoEstado(request, env);
      if (pathname === '/api/trilha/desafio' && request.method === 'POST')   return trilhaEnviarDesafio(request, env);

      // ---- ÁRVORE DE TALENTOS (admin) ----
      if (pathname === '/api/admin/talentos/fila') {
        const a = await getAdmin(request, env);
        return a ? talentosFila(env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/talentos/avaliar' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? talentosAvaliar(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/talentos/reavaliar' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? talentosReavaliar(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }

      // ---- ADMIN ----
      if (pathname === '/api/admin/setup'  && request.method === 'POST') return adminSetup(request, env);
      if (pathname === '/api/admin/login'  && request.method === 'POST') return adminLogin(request, env);
      if (pathname === '/api/admin/logout' && request.method === 'POST') return logoutCookie('a_session', 'asess', request, env);
      
      // ── produtos ──
      /*if (pathname === '/api/admin/produtos/list')                                    return produtosList(request, env);
      if (pathname === '/api/admin/produtos/save'          && request.method === 'POST') return produtosSave(request, env);
      if (pathname === '/api/admin/produtos/delete'        && request.method === 'POST') return produtosDelete(request, env);
      if (pathname === '/api/admin/produtos/vinculos/save' && request.method === 'POST') return produtosVinculosSave(request, env);*/

      // ---- ADMIN: produtos ----
      if (pathname === '/api/admin/produtos/list') {
        const a = await getAdmin(request, env);
        return a ? produtosList(request, env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/produtos/save' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? produtosSave(request, env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/produtos/delete' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? produtosDelete(request, env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/produtos/vinculos/save' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? produtosVinculosSave(request, env) : json({ erro: 'não autorizado' }, 403);
      }

      /* DEPOIS */
      if (pathname === '/api/admin/data') {
        const a = await getAdmin(request, env);
        return a ? dadosAdmin(env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/events') {                       // <-- nova rota
        const a = await getAdmin(request, env);
        return a ? dadosAdminEventos(env) : json({ erro: 'não autorizado' }, 403);
      }

      // ---- ADMIN: gestão de "type" do membro ----
      if (pathname === '/api/admin/member/update-type' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? adminMemberUpdateType(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }

      if (pathname === '/api/admin/access/list') {
        const a = await getAdmin(request, env);
        return a ? adminAccessList(env) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/access/save' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? adminAccessSave(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/resources/save' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? adminResourceSave(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }
      if (pathname === '/api/admin/resources/delete' && request.method === 'POST') {
        const a = await getAdmin(request, env);
        return a ? adminResourceDelete(request, env, a) : json({ erro: 'não autorizado' }, 403);
      }

      // ---- NEWSLETTER ----
      if (pathname === '/api/newsletter/subscribe' && request.method === 'POST') return inscrever(request, url, env);
      if (pathname === '/api/newsletter/confirm')                                return confirmar(request, url, env);

      // ---- páginas protegidas ----
      if (pathname === '/admin' || pathname.startsWith('/admin/')) {
        if (!await getAdmin(request, env)) return Response.redirect(url.origin + '/admin-login/', 302);
      }

      if (pathname === '/membros' || pathname.startsWith('/membros/')) {
        const m = await getMember(request, env);
        if (!m) return Response.redirect(url.origin + '/entrar/', 302);

        // Comparação de prefixo LITERAL (sem LIKE) — imune a coringas embutidos
        // em path_prefix (`%`, `_`) e ao limite "LIKE pattern too complex" do
        // SQLite/D1. Também filtra path_prefix NULL/vazio, que antes poderiam
        // gerar match universal.
        const recurso = await env.DB.prepare(
          'SELECT key FROM resources ' +
          ' WHERE path_prefix IS NOT NULL ' +
          '   AND path_prefix <> \'\' ' +
          '   AND substr(?1, 1, length(path_prefix)) = path_prefix ' +
          ' ORDER BY length(path_prefix) DESC ' +
          ' LIMIT 1'
        ).bind(pathname).first();

        if (recurso) {
          // usa o array completo de tipos da sessão (fallback para sessões antigas)
          const types = Array.isArray(m.types) && m.types.length
            ? m.types
            : [m.type || 'Free'];
          const ok = await podeAcessar(env, types, recurso.key);
          if (!ok) return Response.redirect(url.origin + '/membros/?erro=sem_acesso', 302);
        }
      }

      // ---- páginas protegidas: APPS ----
      // Cobertura server-side espelhando /membros do blog: raiz sem barra,
      // raiz com barra, index.html e qualquer sub-caminho, mais o legado
      // /src/performer-analyzer/. A ausência de exclusões garante que o
      // acesso direto à vitrine /apps/ por usuário sem sessão seja
      // barrado ANTES de qualquer HTML ser servido.
      //
      // Redirect vai para a BRIDGE no blog (não direto para /entrar/):
      // • se o usuário já tem m_session em blog.*, a bridge minta handoff
      //   e devolve para app.*/api/session/adopt, evitando re-login;
      // • se não tem, a bridge segue para blog.*/entrar/, atendendo ao
      //   requisito de "redirecionar para a página de acesso, em membros".
      // ---- páginas protegidas: APPS / ANALISADORES ----
      // Proteção real é server-side. O guard no HTML apenas complementa a UX.
      // Inclui o Ritmo Pedagógico e mantém compatibilidade com rotas legadas.
      const isProtectedAppPath =
        pathname === '/' ||                       // rodada 22: vitrine (home do ambiente)
        pathname === '/index.html' ||
        pathname === '/apps' ||
        pathname.startsWith('/apps/') ||
        pathname.startsWith('/src/performer-analyzer/') ||
        pathname.startsWith('/src/rhythm-analyzer/') ||
        pathname.startsWith('/src/ritmo/') ||
        pathname.startsWith('/src/rhythm-pedagogico/') ||
        pathname === '/src/movement-lab' ||
        pathname.startsWith('/src/movement-lab/');

      if (isProtectedAppPath) {
        const m = await getMember(request, env);

        if (!m) {
          // Sem sessão neste host → bridge do hub (login automático se o hub
          // tiver sessão; senão, formulário do hub com retorno a este ambiente).
          return Response.redirect(
            env.AMBIENTE === 'homologacao' ? url.origin + '/entrar/'
              : UDX_ENVS[UDX_HUB].origin + '/api/session/bridge?next=' + encodeURIComponent(url.toString()),
            302
          );
        }

        // Se houver um recurso cadastrado para este path_prefix,
        // aplica também a regra de acesso por tipo de membro.
        const recurso = await env.DB.prepare(
          'SELECT key FROM resources ' +
          ' WHERE path_prefix IS NOT NULL ' +
          '   AND path_prefix <> \'\' ' +
          '   AND substr(?1, 1, length(path_prefix)) = path_prefix ' +
          ' ORDER BY length(path_prefix) DESC ' +
          ' LIMIT 1'
        ).bind(pathname).first();

        if (recurso) {
          const types = Array.isArray(m.types) && m.types.length
            ? m.types
            : [m.type || 'Free'];

          const ok = await podeAcessar(env, types, recurso.key);
          if (!ok) {
            // Rodada 22: sem acesso → área de membros DESTE ambiente (vitrine).
            // Se a própria vitrine for o recurso negado, vai à área do hub
            // (evita laço de redirecionamento).
            const home   = UDX_ENVS[UDX_SELF].home;
            const ehHome = pathname === home || pathname === '/index.html';
            return Response.redirect(
              (ehHome ? UDX_ENVS[UDX_HUB].origin + UDX_ENVS[UDX_HUB].home : url.origin + home) + '?erro=sem_acesso',
              302
            );
          }
        }
      }
    } catch (err) {
      return new Response('Erro interno: ' + err.message, { status: 500 });
    }

    return env.ASSETS.fetch(request);
  },
};

/* ───────────────────────── utilidades ───────────────────────── */

function randomToken(bytes = 32) {
  const a = new Uint8Array(bytes); crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}
function bytesToHex(b) { return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); }
function hexToBytes(h) { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
function timingSafeEqual(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function cookie(name, value, maxAge) {
  const p = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax'];
  if (maxAge !== undefined) p.push(`Max-Age=${maxAge}`);
  return p.join('; ');
}
function readCookie(request, name) {
  const m = (request.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
function json(obj, status = 200, extraHeaders) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...(extraHeaders || {}) } });
}
function emailValido(e) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e); }

/* DEPOIS */
const ERR_TYPES = new Set([
  'member_confirma_erro', 'magic_erro', 'news_confirma_erro', 'reset_erro',
  'talento_plano_erro', 'talento_desafio_erro', 'talento_avaliar_erro'
]);

async function logEvent(env, email, type, detail) {
  try {
    const stmts = [
      env.DB.prepare('INSERT INTO events (email, type, detail, created_at) VALUES (?, ?, ?, ?)')
        .bind(email || null, type, detail || null, new Date().toISOString())
    ];
    if (ERR_TYPES.has(type)) {
      stmts.push(env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'erros'"));
    }
    await env.DB.batch(stmts);   // 1 round-trip para as 1–2 escritas
  } catch (e) { console.error('logEvent:', e.message); }
}

/* ───────────────────────── senhas (PBKDF2) ───────────────────────── */

async function derivar(password, saltBytes) {
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' }, km, 256);
  return bytesToHex(new Uint8Array(bits));
}
function homologacao(env) { return env.AMBIENTE === 'homologacao'; }
const HOMO_HASH_PREFIX = 'homo-v1:';
function homoIdentity(email) {
  return typeof email === 'string' && /^qa-[a-z0-9][a-z0-9._-]{0,47}@example\.invalid$/.test(email);
}
function homoHash(hash) {
  return typeof hash === 'string' && /^homo-v1:[0-9a-f]{64}$/.test(hash);
}
function issueAuthToken(env, purpose, bytes) {
  const token = randomToken(bytes);
  return homologacao(env) ? 'homo-v1-' + purpose + '-' + token : token;
}
function homoToken(token, purpose, bytes) {
  const prefix = 'homo-v1-' + purpose + '-';
  if (typeof token !== 'string' || !token.startsWith(prefix)) return false;
  const suffix = token.slice(prefix.length);
  return suffix.length === bytes * 2 && /^[0-9a-f]+$/.test(suffix);
}
async function hashSenha(password, env) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivar(password, salt);
  return { hash: homologacao(env) ? HOMO_HASH_PREFIX + hash : hash, salt: bytesToHex(salt) };
}
async function conferirSenha(password, saltHex, hashHex, env) {
  if (homologacao(env)) {
    if (!homoHash(hashHex)) return false;
    hashHex = hashHex.slice(HOMO_HASH_PREFIX.length);
  }
  const h = await derivar(password, hexToBytes(saltHex));
  return timingSafeEqual(h, hashHex);
}

/* ───────────────────────── sessões (separadas) ───────────────────────── */

async function criarSessao(env, prefixo, dados) {
  const sid = randomToken(32);
  await env.KV.put(prefixo + ':' + sid, JSON.stringify(dados), { expirationTtl: SESSION_TTL });
  return sid;
}
async function lerSessao(env, prefixo, sid) {
  if (!sid) return null;
  const raw = await env.KV.get(prefixo + ':' + sid);
  const session = raw ? JSON.parse(raw) : null;
  if (homologacao(env) && !homoIdentity(session?.email)) return null;
  return session;
}
function getMember(request, env) { return lerSessao(env, 'msess', readCookie(request, 'm_session')); }
function getAdmin(request, env)  { return lerSessao(env, 'asess', readCookie(request, 'a_session')); }

async function logoutCookie(cookieName, prefixo, request, env) {
  const sid = readCookie(request, cookieName);
  if (sid) await env.KV.delete(prefixo + ':' + sid);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie(cookieName, '', 0) });
}
async function quemSouEu(request, env) {
  const m = await getMember(request, env);
  return m ? json(m) : json(null, 401);
}
/* ─────────────────────────────────────────────────────────────
   loginDoHub — GET /entrar/ (rodada 22)
   O formulário de login existe só no hub. Este ambiente expõe a
   própria URL de login e a redireciona para o hub com next = home
   deste ambiente (o next recebido é ignorado: sem open-redirect).
   Os demais parâmetros seguem intactos (sair=1, status=…).
───────────────────────────────────────────────────────────── */
function loginDoHub(url) {
  const hub  = UDX_ENVS[UDX_HUB];
  const alvo = new URL(hub.origin + hub.login);
  url.searchParams.forEach((v, k) => { if (k !== 'next') alvo.searchParams.append(k, v); });
  alvo.searchParams.set('next', url.origin + UDX_ENVS[UDX_SELF].home);
  return Response.redirect(alvo.toString(), 302);
}
/* ─────────────────────────────────────────────────────────────
   sessionAdopt — GET /api/session/adopt?t=<token>
   Consumido após o 302 emitido pela bridge do hub (academy).
   Semântica:
     1) Lê `t` da URL. Ausente → 302 → login do hub (next = vitrine).
     2) KV.get('handoff:' + t). Nulo (expirado/inexistente) → idem.
     3) KV.delete('handoff:' + t) IMEDIATAMENTE — uso único,
        antes de qualquer outra operação, para fechar a janela
        de replay mesmo em concorrência.
     4) Valida sid: lerSessao(env, 'msess', sid). Se a sessão foi
        revogada entre bridge e adopt, 302 → blog/entrar/.
     5) Valida `next` armazenado NO KV (nunca lido da URL): precisa
        começar com o próprio origin; default = home deste ambiente.
     6) Emite Set-Cookie m_session=<sid> HOST-ONLY em app.* (o
        helper cookie() já produz Path=/; HttpOnly; Secure; SameSite=Lax;
        Max-Age=SESSION_TTL) e 302 → next.
   Segurança:
     • `next` da URL é IGNORADO — só conta o que a bridge gravou no KV.
     • Delete-on-read antes da validação de sid impede que erro no
       passo 4 mantenha o token vivo para replay.
     • Sem novo cookie, apenas o m_session canônico (mesmo sid do blog),
       apontando para o mesmo msess:<sid> no KV compartilhado.
───────────────────────────────────────────────────────────── */
async function sessionAdopt(request, url, env) {
  const HOME     = url.origin + UDX_ENVS[UDX_SELF].home;
  const hub      = UDX_ENVS[UDX_HUB];
  const FALLBACK = hub.origin + hub.login + '?next=' + encodeURIComponent(HOME);
  const tok = url.searchParams.get('t');
  if (!tok) return Response.redirect(FALLBACK, 302);

  const raw = await env.KV.get('handoff:' + tok);
  if (!raw) return Response.redirect(FALLBACK, 302);

  // Uso único: apaga antes de qualquer validação subsequente.
  await env.KV.delete('handoff:' + tok);

  let payload = null;
  try { payload = JSON.parse(raw); } catch (e) { payload = null; }
  if (!payload || typeof payload.sid !== 'string' || !payload.sid) {
    return Response.redirect(FALLBACK, 302);
  }

  // Sessão ainda existe no KV compartilhado?
  const m = await lerSessao(env, 'msess', payload.sid);
  if (!m) return Response.redirect(FALLBACK, 302);

  // Whitelist do next armazenado (defesa em profundidade).
  const next = (typeof payload.next === 'string'
                && payload.next.startsWith(url.origin + '/'))
    ? payload.next
    : HOME;

  return new Response(null, {
    status: 302,
    headers: {
      'Location':   next,
      'Set-Cookie': cookie('m_session', payload.sid, SESSION_TTL)
    }
  });
}
async function meusAcessos(request, env) {
  const m = await getMember(request, env);
  if (!m) return json(null, 401);

  const types = Array.isArray(m.types) && m.types.length
    ? m.types
    : [m.type || 'Free'];

  const placeholders = types.map(() => '?').join(',');
  const [recursos, rules, prods] = await env.DB.batch([
    env.DB.prepare(
      //'SELECT key, label, path_prefix, icon, description FROM resources ORDER BY label'
      'SELECT key, label, path_prefix, icon, description, created_at FROM resources ORDER BY label'
    ),
    env.DB.prepare(
      'SELECT DISTINCT resource_key FROM access_rules WHERE member_type IN (' + placeholders + ')'
    ).bind(...types),
    // Só produtos ativos, já ordenados por posição dentro do recurso
    env.DB.prepare(
      'SELECT rp.resource_key, p.id, p.slug, p.label, p.description, p.url, p.icon, p.external ' +
      'FROM resource_products rp ' +
      'JOIN products p ON p.id = rp.product_id ' +
      'WHERE p.active = 1 ' +
      'ORDER BY rp.resource_key, rp.position, p.label'
    ),
  ]);

  const liberados = new Set((rules.results || []).map(r => r.resource_key));
  // mapa { key: Set<type> } de TODAS as regras (cacheado no KV) — p/ derivar o nível
  const regrasMap = await carregarRegrasAcesso(env);

  // agrupa produtos por resource_key
  const produtosPorRecurso = {};
  for (const p of (prods.results || [])) {
    (produtosPorRecurso[p.resource_key] ||= []).push({
      id: p.id, slug: p.slug, label: p.label, description: p.description,
      url: p.url, icon: p.icon, external: !!p.external,
    });
  }

  const resources = (recursos.results || []).map(r => ({
    ...r,
    allowed:  liberados.has(r.key),
    level:    nivelDoRecurso(regrasMap[r.key]),   // slug do tier de entrada (ou null)
    // Regra de herança: só entrega a lista de produtos se o membro tem acesso ao card.
    // Isso evita expor a lista de conteúdos de um card bloqueado.
    products: liberados.has(r.key) ? (produtosPorRecurso[r.key] || []) : [],
  }));

  return json({ types, type: types[0], resources });
}

/* ─────────────────────────────────────────────────────────────
   MUSICALITY DRILLS · persistência do catálogo de referências
   ------------------------------------------------------------------
   Persistência via D1 na tabela music_tracks (ver migração ao final
   deste patch). Chave primária: fingerprint SHA-256 (64 hex). Dados
   completos (bpm, beats[], confidence, tempoStability, tempoCandidates,
   metadados do arquivo) serializados em `data` como JSON.
   O catálogo é GLOBAL: o mesmo arquivo carregado por dois membros
   diferentes gera o mesmo fingerprint e reutiliza a análise já feita.
───────────────────────────────────────────────────────────── */

function validFingerprint(v){ return /^[a-f0-9]{64}$/.test(v||''); }

function validMusicTrack(t){
  if (!t || !validFingerprint(t.fingerprint)) return false;
  if (!Number.isFinite(Number(t.bpm)) || Number(t.bpm) <= 0) return false;
  if (!Array.isArray(t.beats) || t.beats.length < 4) return false;
  return t.beats.every(v => Number.isFinite(Number(v)) && Number(v) >= 0);
}

async function musicTracksList(env){
  try {
    const rows = await env.DB.prepare(
      'SELECT fingerprint, data, updated_at FROM music_tracks ORDER BY updated_at DESC LIMIT 500'
    ).all();

    const tracks = [];
    for (const r of (rows.results || [])) {
      try {
        const parsed = JSON.parse(r.data);
        if (parsed && parsed.fingerprint === r.fingerprint) {
          tracks.push({ ...parsed, updatedAt: r.updated_at });
        }
      } catch (_) { /* linha corrompida — ignora silenciosamente */ }
    }
    return json({ version: 1, tracks });
  } catch (err) {
    console.error('[music-tracks/list] erro:', err);
    return json({ error: 'Falha ao ler catálogo.', tracks: [] }, 500);
  }
}

async function musicTracksSave(request, env, member){
  let payload;
  try {
    const raw = await request.text();
    payload = raw ? JSON.parse(raw) : {};
  } catch (_) {
    return json({ error: 'JSON inválido.' }, 400);
  }
  const incoming = payload.track;
  if (!validMusicTrack(incoming)) {
    return json({ error: 'Registro inválido: fingerprint SHA-256, bpm e beats[] válidos são obrigatórios.' }, 400);
  }

  const now = new Date().toISOString();
  const n = (v, fallback=0) => { const x = Number(v); return Number.isFinite(x) ? x : fallback; };

  // Merge defensivo com o registro anterior, se existir (preserva createdAt).
  let previous = null;
  try {
    const row = await env.DB.prepare(
      'SELECT data FROM music_tracks WHERE fingerprint = ?'
    ).bind(String(incoming.fingerprint)).first();
    if (row && row.data) { try { previous = JSON.parse(row.data); } catch (_) { previous = null; } }
  } catch (_) { /* segue com previous=null */ }

  const merged = {
    fingerprint:      String(incoming.fingerprint),
    fileName:         String(incoming.fileName || previous?.fileName || ''),
    title:            String(incoming.title || previous?.title || incoming.fileName || 'Faixa sem título'),
    mimeType:         String(incoming.mimeType || previous?.mimeType || ''),
    fileSize:         n(incoming.fileSize, n(previous?.fileSize, 0)),
    lastModified:     n(incoming.lastModified, n(previous?.lastModified, 0)),
    duration:         n(incoming.duration, n(previous?.duration, 0)),
    bpm:              Number(incoming.bpm),
    beats:            incoming.beats.map(Number),
    confidence:       n(incoming.confidence, 0),
    tempoStability:   n(incoming.tempoStability, 0),
    tempoCandidates:  Array.isArray(incoming.tempoCandidates) ? incoming.tempoCandidates : [],
    status:           'ready',
    source:           String(incoming.source || 'local-dsp'),
    createdAt:        String(previous?.createdAt || incoming.createdAt || now),
    updatedAt:        String(incoming.updatedAt || now),
    // Auditoria mínima: qual membro registrou por último. Não filtra reads
    // (catálogo é global) — apenas rastreável em consultas administrativas.
    lastEditedBy:     member?.email || null
  };

  try {
    await env.DB.prepare(
      'INSERT INTO music_tracks (fingerprint, data, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(fingerprint) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
    ).bind(merged.fingerprint, JSON.stringify(merged), merged.updatedAt).run();

    return json({ ok: true, fingerprint: merged.fingerprint, status: 'ready' });
  } catch (err) {
    console.error('[music-tracks/save] erro:', err);
    return json({ error: err.message || 'Falha ao salvar referência rítmica.' }, 500);
  }
}

/* ================================================================
   CONSTANTES
================================================================ */
const TALENTOS_RESOURCE = 'arvore_talentos';
const TALENTOS_XP_POR_PONTO = 100;
const TALENTOS_MAX_PAGINAS  = 5;
 
/* Contadores materializados — mesmo padrão de 'membros' e 'erros'.
   Mantidos por incremento aqui; ressincronizados pelo bloco 4 de
   sql/talentos.otimizacao.sql. */
const CNT_PENDENTES = 'talentos_pendentes';
const CNT_APROVADOS = 'talentos_aprovados';
const CNT_TITULOS   = 'talentos_titulos';
 
/* Ajusta um contador em ±n. Devolve o statement para entrar num batch,
   evitando round-trip extra. */
function contador(env, nome, delta) {
  return env.DB
    .prepare('UPDATE counters SET value = value + ? WHERE name = ?')
    .bind(delta, nome);
}
 
 
/* ================================================================
   PORTARIA — o membro pode usar a árvore?
   Reusa access_rules, então basta a coordenação marcar o tipo no
   painel admin para liberar/bloquear sem tocar em código.
================================================================ */
async function talentosGuard(request, env) {
  const m = await getMember(request, env);
  if (!m) return { erro: json(null, 401) };
 
  const types = Array.isArray(m.types) && m.types.length ? m.types : [m.type || 'Free'];
  const ok = await podeAcessar(env, types, TALENTOS_RESOURCE);
  if (!ok) return { erro: json({ erro: 'sem acesso' }, 403) };
 
  return { email: m.email, types };
}
 
 
/* ================================================================
   GET /api/talentos/estado
   Devolve o retrato completo do membro: XP por perfil, desafios já
   aprovados, títulos e as páginas de plano.
================================================================ */
async function talentosEstado(request, env) {
  const g = await talentosGuard(request, env);
  if (g.erro) return g.erro;
 
  const [xpRows, desafios, titulos, paginas] = await env.DB.batch([
    env.DB.prepare('SELECT perfil_id, xp FROM talent_xp WHERE email = ?').bind(g.email),
    env.DB.prepare(
      "SELECT desafio_id FROM talent_progresso WHERE email = ? AND status = 'aprovado'"
    ).bind(g.email),
    env.DB.prepare('SELECT titulo_id FROM talent_titulos WHERE email = ?').bind(g.email),
    env.DB.prepare(
      'SELECT page_id, nome, alocacao, atual FROM talent_paginas WHERE email = ? ORDER BY page_id'
    ).bind(g.email),
  ]);
 
  const xp = { bailarino: 0, professor: 0, performer: 0 };
  for (const r of (xpRows.results || [])) xp[r.perfil_id] = r.xp;
 
  let listaPaginas = (paginas.results || []).map(p => ({
    id:   p.page_id,
    nome: p.nome,
    alocacao: parseJSON(p.alocacao, {}),
  }));
  if (!listaPaginas.length) {
    listaPaginas = [{ id: 1, nome: 'Plano 01', alocacao: {} }];
  }
 
  const atual = (paginas.results || []).find(p => p.atual === 1);
 
  return json({
    versao:      '1.0.0',
    xp,
    desafios:    (desafios.results || []).map(r => r.desafio_id),
    titulos:     (titulos.results  || []).map(r => r.titulo_id),
    paginaAtual: atual ? atual.page_id : listaPaginas[0].id,
    paginas:     listaPaginas,
  });
}
 
 
/* ================================================================
   POST /api/talentos/plano
   Body: { paginaAtual, paginas: [{ id, nome, alocacao }] }
 
   O servidor NÃO confia na alocação recebida: revalida contra o
   catálogo (ranks_max, tier.requisito, pré-requisitos) e contra o
   saldo real de XP. Alocação inválida é rejeitada por inteiro.
================================================================ */
async function talentosSalvarPlano(request, env) {
  const g = await talentosGuard(request, env);
  if (g.erro) return g.erro;
 
  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
 
  const paginas = Array.isArray(body.paginas) ? body.paginas.slice(0, TALENTOS_MAX_PAGINAS) : [];
  if (!paginas.length) return json({ ok: false, erro: 'Nenhuma página enviada.' }, 400);
 
  const catalogo = await carregarCatalogo(env);
  const saldo    = await carregarSaldoPontos(env, g.email);
 
  const limpas = [];
  for (const pg of paginas) {
    const pageId = Math.max(1, Math.min(TALENTOS_MAX_PAGINAS, Math.floor(pg.id || 1)));
    const aloc   = sanitizarAlocacao(pg.alocacao, catalogo);
    const v      = validarAlocacao(aloc, catalogo, saldo);
 
    if (!v.ok) {
      await logEvent(env, g.email, 'talento_plano_erro', `p${pageId}: ${v.motivo}`);
      return json({ ok: false, erro: `Plano ${pageId}: ${v.motivo}` }, 422);
    }
    limpas.push({
      id:   pageId,
      nome: String(pg.nome || `Plano 0${pageId}`).slice(0, 40),
      alocacao: aloc,
    });
  }
 
  const atual = limpas.some(p => p.id === body.paginaAtual) ? body.paginaAtual : limpas[0].id;
 
  const stmts = [
    env.DB.prepare('UPDATE talent_paginas SET atual = 0 WHERE email = ?').bind(g.email),
  ];
  for (const p of limpas) {
    stmts.push(
      env.DB.prepare(
        'INSERT INTO talent_paginas (email, page_id, nome, alocacao, atual, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, datetime('now')) " +
        'ON CONFLICT(email, page_id) DO UPDATE SET ' +
        "nome = excluded.nome, alocacao = excluded.alocacao, " +
        "atual = excluded.atual, updated_at = datetime('now')"
      ).bind(g.email, p.id, p.nome, JSON.stringify(p.alocacao), p.id === atual ? 1 : 0)
    );
  }
  await env.DB.batch(stmts);
 
  // Títulos são permanentes: concede os que a página ativa já satisfaz.
  const ativa = limpas.find(p => p.id === atual);
  const novos = await concederTitulos(env, g.email, ativa.alocacao, catalogo);
 
  await logEvent(env, g.email, 'talento_plano_salvo',
    `pagina ${atual}` + (novos.length ? ` · titulos: ${novos.join(',')}` : ''));
 
  return json({ ok: true, paginaAtual: atual, titulosNovos: novos });
}
 
 
/* ================================================================
   POST /api/talentos/desafio
   Body: { desafio, habilidade, comprovacao? }
 
   O cliente informa QUAL desafio concluiu — nunca quanto vale.
   Desafios com auto_aprovar = 1 creditam na hora; o resto entra na
   fila da coordenação (status 'pendente').
================================================================ */
async function talentosEnviarDesafio(request, env) {
  const g = await talentosGuard(request, env);
  if (g.erro) return g.erro;
 
  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
 
  const desafioId = String(body.desafio || '').slice(0, 60);
  if (!desafioId) return json({ ok: false, erro: 'Desafio não informado.' }, 400);
 
  const d = await env.DB.prepare(
    'SELECT id, perfil_id, xp, auto_aprovar FROM talent_desafios WHERE id = ? AND ativo = 1'
  ).bind(desafioId).first();
  if (!d) {
    await logEvent(env, g.email, 'talento_desafio_erro', `inexistente: ${desafioId}`);
    return json({ ok: false, erro: 'Desafio inexistente ou desativado.' }, 404);
  }
 
  const jaTem = await env.DB.prepare(
    'SELECT status FROM talent_progresso WHERE email = ? AND desafio_id = ?'
  ).bind(g.email, desafioId).first();
  if (jaTem) {
    return json({ ok: true, status: jaTem.status, duplicado: true });
  }
 
  const comprovacao = String(body.comprovacao || '').slice(0, 500);
  const status = d.auto_aprovar === 1 ? 'aprovado' : 'pendente';
 
  // Grava o progresso e ajusta o contador no mesmo round-trip.
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO talent_progresso (email, desafio_id, perfil_id, xp, status, comprovacao, reviewed_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? = 'aprovado' THEN datetime('now') ELSE NULL END)"
    ).bind(g.email, desafioId, d.perfil_id, d.xp, status, comprovacao, status),
    contador(env, status === 'aprovado' ? CNT_APROVADOS : CNT_PENDENTES, 1),
  ]);
 
  await logEvent(env, g.email, 'talento_desafio_' + status, desafioId);
 
  if (status !== 'aprovado') {
    return json({ ok: true, status: 'pendente' });
  }
 
  const xp = await recalcularXP(env, g.email, d.perfil_id);
  return json({ ok: true, status: 'aprovado', xp });
}
 
 
/* ================================================================
   ADMIN — fila de validação
================================================================ */
async function talentosFila(env) {
  const rows = await env.DB.prepare('SELECT * FROM v_talent_fila LIMIT 200').all();
  return json({ fila: rows.results || [] });
}
 
/* Body: { id, decisao: 'aprovado'|'recusado', parecer? } */
async function talentosAvaliar(request, env, admin) {
  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
 
  const id      = Math.floor(body.id || 0);
  const decisao = body.decisao === 'aprovado' ? 'aprovado' : 'recusado';
  const parecer = String(body.parecer || '').slice(0, 500);
  if (!id) return json({ ok: false, erro: 'Registro não informado.' }, 400);
 
  const reg = await env.DB.prepare(
    'SELECT email, perfil_id, status, desafio_id FROM talent_progresso WHERE id = ?'
  ).bind(id).first();
  if (!reg) return json({ ok: false, erro: 'Registro inexistente.' }, 404);
  if (reg.status !== 'pendente') {
    await logEvent(env, admin.email, 'talento_avaliar_erro', `id ${id} já avaliado`);
    return json({ ok: false, erro: 'Já avaliado.' }, 409);
  }
 
  // Sai da fila; entra em aprovados só se aprovado.
  const escritas = [
    env.DB.prepare(
      "UPDATE talent_progresso SET status = ?, avaliador = ?, parecer = ?, " +
      "reviewed_at = datetime('now') WHERE id = ?"
    ).bind(decisao, admin.email || 'admin', parecer, id),
    contador(env, CNT_PENDENTES, -1),
  ];
  if (decisao === 'aprovado') escritas.push(contador(env, CNT_APROVADOS, 1));
  await env.DB.batch(escritas);
 
  if (decisao === 'aprovado') { await trilhaAoAprovar(env, reg.email, reg.perfil_id); }   // ◀── INSERIR

  // ◀── REPUTAÇÃO & DESEMPENHO: nota absoluta opcional na aprovação (reavaliável depois via /api/admin/talentos/reavaliar)
  if (decisao === 'aprovado' && body.nota != null) {
    const _nota = notaValida(body.nota);
    if (_nota !== null) {
      await registrarNota(env, { progressoId: id, email: reg.email, perfil: reg.perfil_id, desafioId: reg.desafio_id, nota: _nota, avaliador: admin.email || 'admin', parecer });
    }
  }
  
  await logEvent(env, reg.email, 'talento_desafio_' + decisao,
    `${reg.desafio_id} por ${admin.email || 'admin'}`);
 
  const xp = decisao === 'aprovado'
    ? await recalcularXP(env, reg.email, reg.perfil_id)
    : null;
 
  return json({ ok: true, decisao, xp });
}
 
 
/* ================================================================
   AUXILIARES
================================================================ */
 
function parseJSON(txt, fallback) {
  try { return JSON.parse(txt); } catch { return fallback; }
}
 
/* Recalcula o saldo materializado a partir dos aprovados.
   Fonte única de verdade: talent_progresso. */
async function recalcularXP(env, email, perfilId) {
  await env.DB.prepare(
    'INSERT INTO talent_xp (email, perfil_id, xp, updated_at) ' +
    "SELECT ?, ?, COALESCE(SUM(xp), 0), datetime('now') FROM talent_progresso " +
    "WHERE email = ? AND perfil_id = ? AND status = 'aprovado' " +
    'ON CONFLICT(email, perfil_id) DO UPDATE SET ' +
    "xp = excluded.xp, updated_at = datetime('now')"
  ).bind(email, perfilId, email, perfilId).run();
 
  const rows = await env.DB.prepare(
    'SELECT perfil_id, xp FROM talent_xp WHERE email = ?'
  ).bind(email).all();
 
  const xp = { bailarino: 0, professor: 0, performer: 0 };
  for (const r of (rows.results || [])) xp[r.perfil_id] = r.xp;
  return xp;
}
 
/* Catálogo em memória (cacheável no KV se o volume crescer). */
async function carregarCatalogo(env) {
  const [habs, reqs, tiers] = await env.DB.batch([
    env.DB.prepare(
      'SELECT id, perfil_id, tier, ranks_max, tipo FROM talent_habilidades WHERE ativo = 1'
    ),
    env.DB.prepare('SELECT habilidade_id, requer_id FROM talent_requisitos'),
    env.DB.prepare('SELECT perfil_id, n, requisito FROM talent_tiers'),
  ]);
 
  const habilidades = {};
  for (const h of (habs.results || [])) {
    habilidades[h.id] = {
      id: h.id, perfilId: h.perfil_id, tier: h.tier,
      ranksMax: h.ranks_max, tipo: h.tipo, requer: [],
    };
  }
  for (const r of (reqs.results || [])) {
    if (habilidades[r.habilidade_id]) habilidades[r.habilidade_id].requer.push(r.requer_id);
  }
 
  const tierReq = {};
  for (const t of (tiers.results || [])) tierReq[`${t.perfil_id}:${t.n}`] = t.requisito;
 
  return { habilidades, tierReq };
}
 
/* Pontos totais por perfil = floor(xp / 100) */
async function carregarSaldoPontos(env, email) {
  const rows = await env.DB.prepare(
    'SELECT perfil_id, xp FROM talent_xp WHERE email = ?'
  ).bind(email).all();
 
  const saldo = { bailarino: 0, professor: 0, performer: 0 };
  for (const r of (rows.results || [])) {
    saldo[r.perfil_id] = Math.floor(r.xp / TALENTOS_XP_POR_PONTO);
  }
  return saldo;
}
 
/* Descarta ids desconhecidos e ranks fora do intervalo. */
function sanitizarAlocacao(bruto, catalogo) {
  const limpo = {};
  if (!bruto || typeof bruto !== 'object') return limpo;
 
  for (const id of Object.keys(bruto)) {
    const h = catalogo.habilidades[id];
    if (!h || h.tipo === 'titulo') continue;
    const v = Math.floor(bruto[id]);
    if (v > 0) limpo[id] = Math.min(v, h.ranksMax);
  }
  return limpo;
}
 
/* Validação completa: orçamento, faixa e pré-requisitos. */
function validarAlocacao(aloc, catalogo, saldo) {
  const gastos = { bailarino: 0, professor: 0, performer: 0 };
  for (const id of Object.keys(aloc)) {
    const h = catalogo.habilidades[id];
    gastos[h.perfilId] += aloc[id];
  }
 
  for (const p of Object.keys(gastos)) {
    if (gastos[p] > (saldo[p] || 0)) {
      return { ok: false, motivo: `pontos investidos em ${p} excedem o saldo de XP.` };
    }
  }
 
  for (const id of Object.keys(aloc)) {
    const h   = catalogo.habilidades[id];
    const req = catalogo.tierReq[`${h.perfilId}:${h.tier}`] || 0;
 
    if (gastos[h.perfilId] < req) {
      return { ok: false, motivo: `${id} exige ${req} ponto(s) na faixa e há ${gastos[h.perfilId]}.` };
    }
    for (const pid of h.requer) {
      const pr = catalogo.habilidades[pid];
      if (!pr) continue;
      if ((aloc[pid] || 0) < pr.ranksMax) {
        return { ok: false, motivo: `${id} exige ${pid} no nível máximo.` };
      }
    }
  }
 
  return { ok: true };
}
 
/* Concede títulos cujos pré-requisitos estão satisfeitos na alocação ativa. */
async function concederTitulos(env, email, aloc, catalogo) {
  const gastos = { bailarino: 0, professor: 0, performer: 0 };
  for (const id of Object.keys(aloc)) {
    gastos[catalogo.habilidades[id].perfilId] += aloc[id];
  }
 
  const novos = [];
  for (const id of Object.keys(catalogo.habilidades)) {
    const h = catalogo.habilidades[id];
    if (h.tipo !== 'titulo') continue;
 
    const req = catalogo.tierReq[`${h.perfilId}:${h.tier}`] || 0;
    if (gastos[h.perfilId] < req) continue;
 
    const completo = h.requer.every(pid => {
      const pr = catalogo.habilidades[pid];
      return pr && (aloc[pid] || 0) >= pr.ranksMax;
    });
    if (completo) novos.push(h);
  }
 
  if (!novos.length) return [];
 
  // INSERT OR IGNORE pode não inserir nada (título já concedido),
  // então o contador é acertado pelo delta real.
  const antes = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM talent_titulos WHERE email = ?'
  ).bind(email).first();
 
  await env.DB.batch(novos.map(h =>
    env.DB.prepare(
      'INSERT OR IGNORE INTO talent_titulos (email, titulo_id, perfil_id) VALUES (?, ?, ?)'
    ).bind(email, h.id, h.perfilId)
  ));
 
  const depois = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM talent_titulos WHERE email = ?'
  ).bind(email).first();
 
  const delta = (depois?.n || 0) - (antes?.n || 0);
  if (delta > 0) await contador(env, CNT_TITULOS, delta).run();
 
  return novos.map(h => h.id);
}


/* ───────────────────────── membros: senha ───────────────────────── */

async function memberRegister(request, url, env) {
  let email = '', password = '', phone = '', name = '', type = 'Free';
  try { const b = await request.json();
    email = (b.email || '').trim().toLowerCase(); password = b.password || '';
    phone = (b.phone || '').trim().slice(0, 30); name = (b.name || '').trim().slice(0, 80);
    type  = (b.type  || 'Free').trim();
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  if (homologacao(env) && !homoIdentity(email)) return json({ ok: false, erro: 'Use uma identidade de teste.' }, 400);
  if (!MEMBER_TYPES.includes(type)) type = 'Free';   //<-- MODIFICAR APÓS TODOS OS ALUNOS SE CADASTRAREM -->
  //if (!MEMBER_TYPES.includes(type)) type = 'Aluno(a)';

  if (!emailValido(email)) return json({ ok: false, erro: 'Informe um e-mail válido.' }, 400);
  if (password.length < 8) return json({ ok: false, erro: 'A senha precisa ter ao menos 8 caracteres.' }, 400);

  const existe = await env.DB.prepare((homologacao(env) ? 'SELECT status, pass_hash FROM members WHERE email = ?' : 'SELECT status FROM members WHERE email = ?')).bind(email).first();
  if (homologacao(env) && existe && !homoHash(existe.pass_hash))
    return json({ ok: false, erro: 'Identidade de teste indisponível.' }, 409);
  if (existe && existe.status === 'active') return json({ ok: false, erro: 'Este e-mail já tem conta. Faça login.' }, 409);

  const { hash, salt } = await hashSenha(password, env);
  const token = issueAuthToken(env, 'member-confirm', 24);
  const agora = new Date().toISOString();

  /* DEPOIS */
  if (existe) {
    await env.DB.batch([
      env.DB.prepare('UPDATE members SET name=?, phone=?, pass_hash=?, pass_salt=?, type=?, confirm_token=?, created_at=? WHERE email=?')
        .bind(name, phone, hash, salt, type, token, agora, email),
      // garante que member_types tenha ao menos o tipo inicial
      env.DB.prepare('INSERT OR IGNORE INTO member_types (email, type, created_at) VALUES (?,?,?)')
        .bind(email, type, agora),
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO members (email, name, phone, pass_hash, pass_salt, status, type, confirm_token, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(email, name, phone, hash, salt, 'pending', type, token, agora),
      env.DB.prepare('INSERT OR IGNORE INTO member_types (email, type, created_at) VALUES (?,?,?)')
        .bind(email, type, agora),
      env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'membros'"),
    ]);
    await env.KV.delete(ADMIN_CACHE_KEY);
    await logEvent(env, email, 'member_cadastro', name || null);
  }

  const res = await enviarEmail(env, email, 'Confirme sua conta — Up Dance Xperience',
    emailConfirmacaoConta(name, url.origin + '/api/member/confirm?token=' + token));
  await logEvent(env, email, res.ok ? 'member_confirma_enviado' : 'member_confirma_erro', res.error || null);
  return json({ ok: true });
}

async function memberConfirm(request, url, env) {
  const token = url.searchParams.get('token') || '';
  if (!token || (homologacao(env) && !homoToken(token, 'member-confirm', 24))) return Response.redirect(url.origin + '/entrar/?status=invalido', 302);
  const m = await env.DB.prepare((homologacao(env) ? 'SELECT email, status, pass_hash FROM members WHERE confirm_token = ?' : 'SELECT email, status FROM members WHERE confirm_token = ?')).bind(token).first();
  if (!m || (homologacao(env) && (!homoIdentity(m.email) || !homoHash(m.pass_hash)))) return Response.redirect(url.origin + '/entrar/?status=invalido', 302);
  /* DEPOIS */
  if (m.status !== 'active') {
    await env.DB.prepare('UPDATE members SET status=?, confirmed_at=?, confirm_token=NULL WHERE confirm_token=?')
      .bind('active', new Date().toISOString(), token).run();
    await env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'membros_ativos'").run();
    await env.KV.delete(ADMIN_CACHE_KEY);                                    // <-- adicionar
    await logEvent(env, m.email, 'member_confirmado', null);
  }
  return Response.redirect(url.origin + '/entrar/?status=confirmado', 302);
}

async function memberLogin(request, env) {
  let email = '', password = '';
  try { const b = await request.json(); email = (b.email || '').trim().toLowerCase(); password = b.password || ''; }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  const invalido = json({ ok: false, erro: 'E-mail ou senha incorretos.' }, 401);
  if (homologacao(env) && !homoIdentity(email)) return invalido;
  const m = await env.DB.prepare('SELECT email, pass_hash, pass_salt, status, type FROM members WHERE email = ?').bind(email).first();
  if (!m || (homologacao(env) && !homoHash(m.pass_hash))) return invalido;
  if (m.status !== 'active') return json({ ok: false, erro: 'Confirme seu e-mail antes de entrar.' }, 403);
  if (!await conferirSenha(password, m.pass_salt, m.pass_hash, env)) return invalido;

  const types = await tiposDoMembro(env, m.email);
  const sid = await criarSessao(env, 'msess', {
    email: m.email,
    role: 'member',
    types,                    // array — usado por meusAcessos e guarda de rota
    type: types[0] || 'Free', // string — retrocompatibilidade com código legado
  });
  await logEvent(env, m.email, 'member_login', null);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie('m_session', sid, SESSION_TTL) });
}

/* ─────────── membros: recuperação de senha ─────────── */

async function memberForgot(request, url, env) {
  let email = '';
  try { email = ((await request.json()).email || '').trim().toLowerCase(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  // resposta genérica: nunca revelamos se o e-mail existe
  const generica = json({ ok: true });
  if (!emailValido(email)) return json({ ok: false, erro: 'Informe um e-mail válido.' }, 400);

  if (homologacao(env) && !homoIdentity(email)) return generica;

  const activeQuery = "SELECT email FROM members WHERE email=? AND status='active'";
  let m;
  // cooldown reutilizando a chave já existente
  if (await env.KV.get('cd:' + email)) return generica;
  if (homologacao(env)) {
    m = await env.DB.prepare("SELECT email, pass_hash FROM members WHERE email=? AND status='active'").bind(email).first();
    if (!homoHash(m?.pass_hash)) return generica;
  }
  await env.KV.put('cd:' + email, '1', { expirationTtl: COOLDOWN_TTL });
  if (!homologacao(env)) m = await env.DB.prepare(activeQuery).bind(email).first();
  if (!m) { await logEvent(env, email, 'reset_ignorado', 'sem_conta_ativa'); return generica; }

  const token   = issueAuthToken(env, 'member-reset', 32);
  const expires = new Date(Date.now() + RESET_TTL * 1000).toISOString();
  await env.DB.prepare('UPDATE members SET reset_token=?, reset_expires=? WHERE email=?')
    .bind(token, expires, email).run();

  const link = url.origin + '/reset-senha/?token=' + token;
  const res  = await enviarEmail(env, email, 'Redefinir sua senha — Up Dance Xperience', emailReset(link));
  await logEvent(env, email, res.ok ? 'reset_enviado' : 'reset_erro', res.error || null);
  return generica;
}

async function memberReset(request, env) {
  let token = '', password = '';
  try { const b = await request.json(); token = (b.token || '').trim(); password = b.password || ''; }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  if (!token) return json({ ok: false, erro: 'Token ausente.' }, 400);
  if (password.length < 8) return json({ ok: false, erro: 'A nova senha precisa ter ao menos 8 caracteres.' }, 400);

  if (homologacao(env) && !homoToken(token, 'member-reset', 32))
    return json({ ok: false, erro: 'Link inválido.' }, 400);
  const m = await env.DB.prepare((homologacao(env) ? 'SELECT email, reset_expires, pass_hash FROM members WHERE reset_token=?' : 'SELECT email, reset_expires FROM members WHERE reset_token=?')).bind(token).first();
  if (!m || (homologacao(env) && (!homoIdentity(m.email) || !homoHash(m.pass_hash)))) return json({ ok: false, erro: 'Link inválido.' }, 400);
  if (!m.reset_expires || new Date(m.reset_expires).getTime() < Date.now()) {
    await env.DB.prepare('UPDATE members SET reset_token=NULL, reset_expires=NULL WHERE email=?').bind(m.email).run();
    return json({ ok: false, erro: 'Link expirado. Solicite outro.' }, 400);
  }

  const { hash, salt } = await hashSenha(password, env);
  await env.DB.prepare('UPDATE members SET pass_hash=?, pass_salt=?, reset_token=NULL, reset_expires=NULL WHERE email=?')
    .bind(hash, salt, m.email).run();

  // invalida todas as sessões ativas desse e-mail (varre por prefixo)
  try {
    let cursor;
    do {
      const list = await env.KV.list({ prefix: 'msess:', cursor });
      for (const k of list.keys) {
        const raw = await env.KV.get(k.name);
        if (raw) { try { const s = JSON.parse(raw); if (s.email === m.email) await env.KV.delete(k.name); } catch {} }
      }
      cursor = list.list_complete ? undefined : list.cursor;
    } while (cursor);
  } catch (e) { console.error('purge sessions:', e.message); }

  await logEvent(env, m.email, 'reset_concluido', null);
  return json({ ok: true });
}

async function paginaReset(request, url, env) {
  // Redireciona para a página estática se ela existir nos ASSETS;
  // caso o worker precise servir inline, troque isto por um HTML simples.
  return env.ASSETS.fetch(request);
}

/* ───────────────────────── membros: magic link (alternativa) ───────────────────────── */

async function pedirLink(request, url, env) {
  let email = '';
  try { email = ((await request.json()).email || '').trim().toLowerCase(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
  const generica = json({ ok: true });
  if (!emailValido(email)) return json({ ok: false, erro: 'Informe um e-mail válido.' }, 400);

  if (homologacao(env) && !homoIdentity(email)) return generica;

  // permite magic link para quem é membro ativo OU está na allowlist do KV
  const ehMembro = await env.DB.prepare((homologacao(env) ? "SELECT pass_hash FROM members WHERE email=? AND status='active'" : "SELECT 1 FROM members WHERE email=? AND status='active'")).bind(email).first();
  if (homologacao(env)) {
    if (!homoHash(ehMembro?.pass_hash)) return generica;
  } else if (!ehMembro && !await env.KV.get('allow:' + email)) return generica;
  if (await env.KV.get('cd:' + email)) return generica;
  await env.KV.put('cd:' + email, '1', { expirationTtl: COOLDOWN_TTL });

  const token = issueAuthToken(env, 'member-magic', 32);
  await env.KV.put('magic:' + token, email, { expirationTtl: MAGIC_TTL });
  const res = await enviarEmail(env, email, 'Seu link de acesso — Up Dance Xperience',
    emailLogin(url.origin + '/api/auth/verify?token=' + token));
  await logEvent(env, email, res.ok ? 'magic_enviado' : 'magic_erro', res.error || null);
  return generica;
}

async function verificarLink(request, url, env) {
  const token = url.searchParams.get('token') || '';
  if (!token || (homologacao(env) && !homoToken(token, 'member-magic', 32))) return Response.redirect(url.origin + '/entrar/?status=invalido', 302);
  const email = await env.KV.get('magic:' + token);
  if (!email || (homologacao(env) && !homoIdentity(email))) return Response.redirect(url.origin + '/entrar/?status=expirado', 302);
  await env.KV.delete('magic:' + token);

  const types = await tiposDoMembro(env, email);
  const sid = await criarSessao(env, 'msess', {
    email,
    role: 'member',
    types,
    type: types[0] || 'Free',
  });
  await logEvent(env, email, 'magic_login_ok', null);
  return new Response(null, { status: 302, headers: { 'Location': url.origin + '/membros/', 'Set-Cookie': cookie('m_session', sid, SESSION_TTL) } });
}

/* ───────────────────────── admin: senha (login separado) ───────────────────────── */

async function adminSetup(request, env) {
  let key = '', email = '', password = '';
  try { const b = await request.json(); key = b.setup_key || ''; email = (b.email || '').trim().toLowerCase(); password = b.password || ''; }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
  if (!env.ADMIN_SETUP_KEY || key !== env.ADMIN_SETUP_KEY) return json({ ok: false, erro: 'Chave de setup inválida.' }, 403);
  if (!emailValido(email)) return json({ ok: false, erro: 'E-mail inválido.' }, 400);
  if (password.length < 10) return json({ ok: false, erro: 'Senha de admin: mínimo 10 caracteres.' }, 400);

  const { hash, salt } = await hashSenha(password, env);
  const existe = await env.DB.prepare('SELECT id FROM admins WHERE email = ?').bind(email).first();
  if (existe) await env.DB.prepare('UPDATE admins SET pass_hash=?, pass_salt=? WHERE email=?').bind(hash, salt, email).run();
  else        await env.DB.prepare('INSERT INTO admins (email, pass_hash, pass_salt, created_at) VALUES (?,?,?,?)').bind(email, hash, salt, new Date().toISOString()).run();
  return json({ ok: true });
}

async function adminLogin(request, env) {
  let email = '', password = '';
  try { const b = await request.json(); email = (b.email || '').trim().toLowerCase(); password = b.password || ''; }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  const invalido = json({ ok: false, erro: 'E-mail ou senha incorretos.' }, 401);
  if (homologacao(env) && !homoIdentity(email)) return invalido;
  const a = await env.DB.prepare('SELECT email, pass_hash, pass_salt FROM admins WHERE email = ?').bind(email).first();
  if (!a || (homologacao(env) && !homoHash(a.pass_hash))) return invalido;
  if (!await conferirSenha(password, a.pass_salt, a.pass_hash, env)) return invalido;

  const sid = await criarSessao(env, 'asess', { email: a.email, role: 'admin' });
  await logEvent(env, a.email, 'admin_login', null);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie('a_session', sid, SESSION_TTL) });
}

/*async function dadosAdmin(env) {
  const subs = await env.DB.prepare('SELECT email, name, phone, status, created_at, confirmed_at FROM subscribers ORDER BY id DESC LIMIT 100').all();
  const mem  = await env.DB.prepare('SELECT email, name, phone, status, type, created_at, confirmed_at FROM members ORDER BY id DESC LIMIT 100').all();
  const evs  = await env.DB.prepare('SELECT email, type, detail, created_at FROM events ORDER BY id DESC LIMIT 100').all();
  //const types = await env.DB.prepare('SELECT email, name, phone, status, type, created_at, confirmed_at FROM members ORDER BY id DESC LIMIT 100').all();
  const stats = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM members) AS membros," +
    " (SELECT COUNT(*) FROM members WHERE status='active') AS membros_ativos," +
    " (SELECT COUNT(*) FROM subscribers WHERE status='confirmed') AS news_confirmados," +
    " (SELECT COUNT(*) FROM events WHERE type LIKE '%_erro') AS erros"
  ).first();
  return json({ stats, members: mem.results || [], subscribers: subs.results || [], events: evs.results || [], memberTypes: MEMBER_TYPES, });
}*/

/* DEPOIS */
const ADMIN_CACHE_KEY = 'admin:data';
const ADMIN_CACHE_TTL = 60; // segundos

async function dadosAdmin(env) {
  // 1) tenta cache
  const cached = await env.KV.get(ADMIN_CACHE_KEY);
  if (cached) {
    return new Response(cached, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Cache': 'HIT' }
    });
  }

  // 2) miss: dispara as queries em batch (1 round-trip só)
  const [subs, mem, memTypes, stats] = await env.DB.batch([
    env.DB.prepare('SELECT email, name, phone, status, created_at, confirmed_at FROM subscribers ORDER BY id DESC LIMIT 50'),
    env.DB.prepare('SELECT email, name, phone, status, type, created_at, confirmed_at FROM members ORDER BY id DESC LIMIT 50'),
    env.DB.prepare(
      'SELECT mt.email, mt.type FROM member_types mt ' +
      'JOIN (SELECT email FROM members ORDER BY id DESC LIMIT 50) top50 ' +
      'ON top50.email = mt.email'
    ),
    env.DB.prepare(
      "SELECT " +
      "  MAX(CASE WHEN name='membros'          THEN value END) AS membros," +
      "  MAX(CASE WHEN name='membros_ativos'   THEN value END) AS membros_ativos," +
      "  MAX(CASE WHEN name='news_confirmados' THEN value END) AS news_confirmados," +
      "  MAX(CASE WHEN name='erros'            THEN value END) AS erros " +
      "FROM counters"
    )
  ]);

  // agrupa tipos por email
  const typesByEmail = {};
  for (const r of (memTypes.results || [])) {
    (typesByEmail[r.email] ||= []).push(r.type);
  }
  const membersEnriched = (mem.results || []).map(m => ({
    ...m,
    types: typesByEmail[m.email] || (m.type ? [m.type] : []),
  }));

  const payload = JSON.stringify({
    stats: stats.results?.[0] || {},
    members:     membersEnriched,
    subscribers: subs.results || [],
    memberTypes: MEMBER_TYPES,
  });

  // 3) grava no cache (fire-and-forget não é necessário aqui; é rápido)
  await env.KV.put(ADMIN_CACHE_KEY, payload, { expirationTtl: ADMIN_CACHE_TTL });

  return new Response(payload, {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Cache': 'MISS' }
  });
}

async function dadosAdminEventos(env) {
    const CACHE_KEY = 'admin:events';
    const cached = await env.KV.get(CACHE_KEY);
    if (cached) return new Response(cached, { status: 200, headers: { 'Content-Type': 'application/json' } });

    const evs = await env.DB.prepare(
      'SELECT email, type, detail, created_at FROM events ORDER BY id DESC LIMIT 50'
    ).all();
    const payload = JSON.stringify({ events: evs.results || [] });
    await env.KV.put(CACHE_KEY, payload, { expirationTtl: ADMIN_CACHE_TTL });
    return new Response(payload, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

/* ─────────────────── admin: gestão de "type" de um membro ─────────────────── */

async function adminMemberLookup(request, env) {
  const url = new URL(request.url);
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  if (!emailValido(email)) return json({ ok: false, erro: 'E-mail inválido.' }, 400);

  const m = await env.DB.prepare(
    'SELECT email, name, phone, status, type, created_at, confirmed_at FROM members WHERE email = ?'
  ).bind(email).first();

  if (!m) return json({ ok: false, erro: 'Membro não encontrado.' }, 404);
  return json({ ok: true, member: m, types: MEMBER_TYPES });
}

/* ─────────── admin: atualizar "type" de um membro ─────────── */
async function adminMemberUpdateType(request, env, admin) {
  let email = '', types = [];
  try {
    const b = await request.json();
    email = (b.email || '').trim().toLowerCase();
    // Aceita { types: [...] } (novo) ou { type: '...' } (compat retro)
    if (Array.isArray(b.types)) types = b.types.map(t => String(t || '').trim());
    else if (b.type)            types = [String(b.type).trim()];
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  if (!emailValido(email)) return json({ ok: false, erro: 'E-mail inválido.' }, 400);
  if (!types.length)       return json({ ok: false, erro: 'Informe ao menos 1 tipo.' }, 400);

  const invalidos = types.filter(t => !MEMBER_TYPES.includes(t));
  if (invalidos.length) return json({ ok: false, erro: 'Tipos inválidos: ' + invalidos.join(', ') }, 400);

  const m = await env.DB.prepare('SELECT email FROM members WHERE email = ?').bind(email).first();
  if (!m) return json({ ok: false, erro: 'Membro não encontrado.' }, 404);

  const anteriores = await tiposDoMembro(env, email);
  const agora = new Date().toISOString();

  // Reescreve o conjunto em 1 batch: apaga todos os pares antigos, insere os novos,
  // e atualiza members.type para refletir o "tipo principal" (o primeiro do array).
  const stmts = [
    env.DB.prepare('DELETE FROM member_types WHERE email = ?').bind(email),
  ];
  for (const t of types) {
    stmts.push(env.DB.prepare(
      'INSERT INTO member_types (email, type, created_at) VALUES (?,?,?)'
    ).bind(email, t, agora));
  }
  stmts.push(env.DB.prepare('UPDATE members SET type = ? WHERE email = ?').bind(types[0], email));
  await env.DB.batch(stmts);

  await env.KV.delete(ADMIN_CACHE_KEY);
  await logEvent(
    env, email, 'admin_update_types',
    `[${anteriores.join(',')}] → [${types.join(',')}] por ${admin.email}`
  );
  return json({ ok: true, alterado: true, types, anteriores });
}

async function adminAccessList(env) {
  const [resources, rules] = await env.DB.batch([
    env.DB.prepare('SELECT key, label, path_prefix, icon, description FROM resources ORDER BY label'),
    env.DB.prepare('SELECT resource_key, member_type FROM access_rules'),
  ]);
  const map = {};
  for (const r of (rules.results || [])) (map[r.resource_key] ||= []).push(r.member_type);
  return json({
    ok: true,
    memberTypes: MEMBER_TYPES,
    resources: (resources.results || []).map(r => ({ ...r, allowed: map[r.key] || [] })),
  });
}

async function adminResourceSave(request, env, admin) {
  let key = '', label = '', path_prefix = '', icon = '', description = '', external_url = '';
  try { const b = await request.json();
    key          = (b.key          || '').trim().toLowerCase();
    label        = (b.label        || '').trim().slice(0, 120);
    path_prefix  = (b.path_prefix  || '').trim();
    icon         = (b.icon         || '').trim().slice(0, 60);   // ex.: 'star-four-points-outline'
    description  = (b.description  || '').trim().slice(0, 240);
    external_url = (b.external_url || '').trim().slice(0, 500);
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  if (!/^[a-z0-9\-]{2,60}$/.test(key)) return json({ ok: false, erro: 'Chave inválida (use a-z, 0-9, hífen).' }, 400);
  if (!label) return json({ ok: false, erro: 'Rótulo obrigatório.' }, 400);
  // sanidade: nome de ícone MDI segue o padrão "coisa-coisa-coisa"
  if (icon && !/^[a-z0-9\-]{2,60}$/.test(icon)) return json({ ok: false, erro: 'Ícone inválido (use nome MDI sem prefixo "mdi-").' }, 400);
    
  // path_prefix, quando informado, precisa começar em '/' e não pode conter
  // coringas do LIKE (%, _). Isso previne o erro "LIKE or GLOB pattern too
  // complex" e mantém o middleware de acesso previsível.
  if (path_prefix) {
    if (path_prefix[0] !== '/') {
      return json({ ok: false, erro: 'Prefixo de caminho deve começar com "/".' }, 400);
    }
    if (/[%_]/.test(path_prefix)) {
      return json({ ok: false, erro: 'Prefixo de caminho não pode conter os caracteres "%" ou "_".' }, 400);
    }
    if (path_prefix.length > 120) {
      return json({ ok: false, erro: 'Prefixo de caminho excede 120 caracteres.' }, 400);
    }
  }

  if (external_url && !/^https?:\/\//.test(external_url)) {
    return json({ ok: false, erro: 'URL externa deve começar com http:// ou https://' }, 400);
  }
  
  await env.DB.prepare(
    'INSERT INTO resources (key, label, path_prefix, icon, description, external_url, created_at) ' +
    'VALUES (?,?,?,?,?,?,?) ' +
    'ON CONFLICT(key) DO UPDATE SET ' +
    '  label        = excluded.label, ' +
    '  path_prefix  = excluded.path_prefix, ' +
    '  icon         = excluded.icon, ' +
    '  description  = excluded.description, ' +
    '  external_url = excluded.external_url'
  ).bind(
    key,
    label,
    path_prefix  || null,
    icon         || null,
    description  || null,
    external_url || null,
    new Date().toISOString()
  ).run();

  await env.KV.delete(ACCESS_CACHE_KEY);
  await logEvent(env, admin.email, 'admin_resource_save', key);
  return json({ ok: true });
}

async function adminResourceDelete(request, env, admin) {
  // body: { key: 'chave-do-recurso' }
  let key = '';
  try {
    const b = await request.json();
    key = (b.key || '').trim().toLowerCase();
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  if (!/^[a-z0-9\-]{2,60}$/.test(key)) {
    return json({ ok: false, erro: 'Chave inválida (use a-z, 0-9, hífen).' }, 400);
  }

  const existe = await env.DB.prepare('SELECT key, label FROM resources WHERE key=?').bind(key).first();
  if (!existe) return json({ ok: false, erro: 'Recurso não cadastrado.' }, 404);

  // resource_products cascateia por FK ON DELETE CASCADE.
  // access_rules NÃO cascateia (não há FK) — apagar manualmente.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM access_rules WHERE resource_key=?').bind(key),
    env.DB.prepare('DELETE FROM resources    WHERE key=?').bind(key),
  ]);

  // Duas caches podem estar sujas depois desta operação:
  //  - access:rules → o map de tipos por recurso mudou
  //  - admin:data   → a listagem consumida por dadosAdmin traz este recurso
  await env.KV.delete(ACCESS_CACHE_KEY);
  await env.KV.delete(ADMIN_CACHE_KEY);
  await logEvent(env, admin.email, 'admin_resource_delete', key);
  return json({ ok: true, key, label: existe.label });
}

async function adminAccessSave(request, env, admin) {
  // body: { resource_key, types: ['Premium','Professor(a)', ...] }
  let key = '', tipos = [];
  try { const b = await request.json();
    key = (b.resource_key || '').trim();
    tipos = Array.isArray(b.types) ? b.types : [];
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  const invalidos = tipos.filter(t => !MEMBER_TYPES.includes(t));
  if (invalidos.length) return json({ ok: false, erro: 'Tipos inválidos: ' + invalidos.join(', ') }, 400);

  const existe = await env.DB.prepare('SELECT key FROM resources WHERE key=?').bind(key).first();
  if (!existe) return json({ ok: false, erro: 'Recurso não cadastrado.' }, 404);

  const now = new Date().toISOString();
  const stmts = [ env.DB.prepare('DELETE FROM access_rules WHERE resource_key=?').bind(key) ];
  for (const t of tipos) {
    stmts.push(env.DB.prepare(
      'INSERT INTO access_rules (resource_key, member_type, created_at) VALUES (?,?,?)'
    ).bind(key, t, now));
  }
  await env.DB.batch(stmts);
  await env.KV.delete(ACCESS_CACHE_KEY);
  await logEvent(env, admin.email, 'admin_access_save', key + ': ' + tipos.join(','));
  return json({ ok: true });
}

/* ───────────────────────── newsletter (e-mail + telefone opcional) ───────────────────────── */

async function inscrever(request, url, env) {
  let email = '', name = '', phone = '';
  try { const b = await request.json();
    email = (b.email || '').trim().toLowerCase(); name = (b.name || '').trim().slice(0, 80);
    phone = (b.phone || '').trim().slice(0, 30);
  } catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }
  if (!emailValido(email)) return json({ ok: false, erro: 'Informe um e-mail válido.' }, 400);

  if (homologacao(env) && !homoIdentity(email)) return json({ ok: false, erro: 'Use uma identidade de teste.' }, 400);
  const agora = new Date().toISOString();
  const token = issueAuthToken(env, 'newsletter-confirm', 24);
  const existente = await env.DB.prepare((homologacao(env) ? 'SELECT status, confirm_token FROM subscribers WHERE email = ?' : 'SELECT status FROM subscribers WHERE email = ?')).bind(email).first();
  if (existente && existente.status === 'confirmed') return json({ ok: true, jaInscrito: true });

  if (homologacao(env) && existente && !homoToken(existente.confirm_token, 'newsletter-confirm', 24))
    return json({ ok: false, erro: 'Identidade de teste indisponível.' }, 409);

  /* DEPOIS */
  if (existente) {
    await env.DB.prepare('UPDATE subscribers SET confirm_token=?, name=?, phone=?, created_at=? WHERE email=?')
      .bind(token, name, phone, agora, email).run();
  } else {
    await env.DB.prepare('INSERT INTO subscribers (email, name, phone, status, confirm_token, created_at) VALUES (?,?,?,?,?,?)')
      .bind(email, name, phone, 'pending', token, agora).run();
    await env.KV.delete(ADMIN_CACHE_KEY);                                    // <-- adicionar
    await logEvent(env, email, 'news_pendente', null);
  }
  const res = await enviarEmail(env, email, 'Confirme sua inscrição — Up Dance Xperience',
    emailConfirmacao(name, url.origin + '/api/newsletter/confirm?token=' + token));
  await logEvent(env, email, res.ok ? 'news_confirma_enviado' : 'news_confirma_erro', res.error || null);
  return json({ ok: true });
}

async function confirmar(request, url, env) {
  const token = url.searchParams.get('token') || '';
  if (!token || (homologacao(env) && !homoToken(token, 'newsletter-confirm', 24))) return Response.redirect(url.origin + '/cadastro/?status=invalido', 302);
  const row = await env.DB.prepare('SELECT email, status FROM subscribers WHERE confirm_token = ?').bind(token).first();
  if (!row || (homologacao(env) && !homoIdentity(row.email))) return Response.redirect(url.origin + '/cadastro/?status=invalido', 302);
  /* DEPOIS */
  if (row.status !== 'confirmed') {
    await env.DB.prepare('UPDATE subscribers SET status=?, confirmed_at=?, confirm_token=NULL WHERE confirm_token=?')
      .bind('confirmed', new Date().toISOString(), token).run();
    await env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'news_confirmados'").run();
    await env.KV.delete(ADMIN_CACHE_KEY);                                    // <-- adicionar
    await logEvent(env, row.email, 'news_confirmado', null);
  }
  return Response.redirect(url.origin + '/cadastro/?status=confirmado', 302);
}

/* ───────────────────────── e-mail (Gmail SMTP) ───────────────────────── */

async function enviarEmail(env, to, subject, html) {
  const homologacao = env.AMBIENTE === 'homologacao';
  let username = env.GMAIL_USER;
  let password = env.GMAIL_APP_PASSWORD;
  if (homologacao) {
    const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
    const isSingleEmail = value => /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(value);
    const isOriginalInbox = value => {
      const [local, domain] = value.split('@');
      return (domain === 'gmail.com' || domain === 'googlemail.com') &&
        local.split('+', 1)[0].replace(/\./g, '') === 'updancexperience';
    };
    const recipient = normalize(to);
    const mode = env.HOMO_MAIL_MODE || 'captura';
    if (mode === 'captura') {
      if (!isSingleEmail(recipient) || !recipient.endsWith('@example.invalid'))
        return {ok:false,error:'Destinatário não permitido na homologação'};
      try {
        await env.KV.put('homo:mail:'+recipient, JSON.stringify({subject, html}), {expirationTtl:3600});
        return {ok:true};
      } catch (_) {
        return {ok:false,error:'Captura de e-mail indisponível na homologação'};
      }
    }
    const allowedRecipient = normalize(env.HOMO_MAIL_TO);
    username = normalize(username);
    password = password || env.GMAIL_PASSWORD;
    if (mode !== 'smtp-teste' || !isSingleEmail(recipient) || recipient !== allowedRecipient ||
        !isSingleEmail(username) || !password || isOriginalInbox(recipient) ||
        (isOriginalInbox(username) && env.HOMO_MAIL_ALLOW_ORIGINAL !== '1'))
      return {ok:false,error:'Envio SMTP bloqueado na homologação'};
    to = recipient;
    subject = '[HOMOLOGAÇÃO] ' + subject;
  }
  try {
    const mailer = await WorkerMailer.connect({
      host: 'smtp.gmail.com', port: 587, startTls: true, authType: 'login',
      credentials: { username, password },
    });
    await mailer.send({ from: { name: 'Up Dance Xperience', email: username }, to, subject, html });
    if (typeof mailer.close === 'function') { try { await mailer.close(); } catch (_) {} }
    return { ok: true };
  } catch (err) {
    if (homologacao) return {ok:false,error:'Envio SMTP indisponível na homologação'};
    console.error('Gmail SMTP falhou:', err.message);
    return { ok: false, error: String(err.message || err).slice(0, 200) };
  }
}
function moldura(html) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:auto;background:#020118;color:#DFE0F2;border-radius:14px;overflow:hidden"><div style="padding:28px 28px 8px">${html}</div></div>`;
}
function botao(href, t) {
  return `<a href="${href}" style="display:inline-block;background:#BF0449;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:9px;font-size:15px">${t}</a>`;
}
function emailLogin(link) {
  return moldura(`<h2 style="margin:0 0 12px;font-size:18px;color:#fff">Seu acesso à Up Dance Xperience</h2>
    <p style="color:#b9bad6;font-size:14px;line-height:1.6;margin:0 0 22px">Clique para entrar. O link vale 15 minutos e é de uso único.</p>
    ${botao(link, 'Entrar na área de membros')}
    <p style="color:#6f6c94;font-size:12px;margin:24px 0 0">Não pediu acesso? Ignore este e-mail.</p>`);
}
function emailConfirmacaoConta(name, link) {
  const ola = name ? ('Olá, ' + name + '!') : 'Olá!';
  return moldura(`<h2 style="margin:0 0 12px;font-size:18px;color:#fff">${ola}</h2>
    <p style="color:#b9bad6;font-size:14px;line-height:1.6;margin:0 0 22px">Confirme seu e-mail para ativar sua conta de membro na Up Dance Xperience.</p>
    ${botao(link, 'Ativar minha conta')}
    <p style="color:#6f6c94;font-size:12px;margin:24px 0 0">Não criou conta? Ignore este e-mail.</p>`);
}
function emailConfirmacao(name, link) {
  const ola = name ? ('Olá, ' + name + '!') : 'Olá!';
  return moldura(`<h2 style="margin:0 0 12px;font-size:18px;color:#fff">${ola}</h2>
    <p style="color:#b9bad6;font-size:14px;line-height:1.6;margin:0 0 22px">Confirme sua inscrição na newsletter da Up Dance Xperience.</p>
    ${botao(link, 'Confirmar inscrição')}
    <p style="color:#6f6c94;font-size:12px;margin:24px 0 0">Não fez este cadastro? Ignore este e-mail.</p>`);
}

function emailReset(link) {
  return moldura(`<h2 style="margin:0 0 12px;font-size:18px;color:#fff">Redefinir sua senha</h2>
    <p style="color:#b9bad6;font-size:14px;line-height:1.6;margin:0 0 22px">Recebemos um pedido para redefinir sua senha. O link abaixo vale 30 minutos e é de uso único.</p>
    ${botao(link, 'Criar nova senha')}
    <p style="color:#6f6c94;font-size:12px;margin:24px 0 0">Se não foi você, ignore este e-mail — sua senha atual continua válida.</p>`);
}

/* ================================================================
   >>> MESCLADO DE worker_trilhas.js — movido para o escopo de modulo
   do index.js para reutilizar os helpers (json, getMember, podeAcessar,
   logEvent, contador, CNT_PENDENTES). Corrige ReferenceError -> 500 em
   /api/trilha/estado, /api/trilha/desafio e no gancho trilhaAoAprovar.
================================================================ */
/* ================================================================
   TRILHAS DE NÍVEL (Free / Iniciante / Intermediário) — backend
   GENERALIZADO. Substitui os endpoints /api/temporada/* por
   /api/trilha/*, distinguindo o nível por 'perfil'.
   Reusa as tabelas talent_* com perfil_id = <perfil>.
================================================================ */

/* Config por trilha. O limiar é DERIVADO da soma dos desafios (únicos) de
   cada data module (validado por teste). fundamentos = 608 = soma dos 59
   desafios ÚNICOS dos 2 cards (Alongamentos + Fundamentos), já com os IDs
   do nó fund-coreo renomeados para fund-coreo-d1..d3 (sem colisão com a
   trilha Iniciante). intermediario = 2430 = soma dos 166 desafios ÚNICOS dos
   3 cards (Preparo + Cultura & Vocabulário + Corpo & Improviso), IDs 'i2-*'. */
const TRILHAS = {
  fundamentos:   { resource: 'nivel-free',            limiar: 608,  insignia: 'fund-insignia' },
  iniciante:     { resource: 'nivel-iniciante',       limiar: 1634, insignia: 'ini-insignia'  },
  intermediario: { resource: 'nivel-intermediario',   limiar: 2430, insignia: 'int-insignia'  },
};

function trilhaConfig(perfil) {
  return Object.prototype.hasOwnProperty.call(TRILHAS, perfil) ? TRILHAS[perfil] : null;
}

/* Portaria por trilha: membro com acesso ao resource daquele nível. */
async function trilhaGuard(request, env, perfil) {
  const cfg = trilhaConfig(perfil);
  if (!cfg) return { erro: json({ erro: 'Trilha desconhecida.' }, 400) };
  const m = await getMember(request, env);
  if (!m) return { erro: json(null, 401) };
  const types = Array.isArray(m.types) && m.types.length ? m.types : [m.type || 'Free'];
  const ok = await podeAcessar(env, types, cfg.resource);
  if (!ok) return { erro: json({ erro: 'sem acesso' }, 403) };
  return { email: m.email, types, cfg };
}

/* XPE = soma dos desafios aprovados do perfil. */
async function recalcularXPETrilha(env, email, perfil) {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(xp),0) AS xpe FROM talent_progresso " +
    "WHERE email = ? AND perfil_id = ? AND status = 'aprovado'"
  ).bind(email, perfil).first();
  return row ? row.xpe : 0;
}

/* GET /api/trilha/estado?perfil=<perfil> */
async function trilhaEstado(request, env, url) {
  url = url || new URL(request.url);
  try{
    const perfil = (url.searchParams.get('perfil') || '').trim();
    const g = await trilhaGuard(request, env, perfil);
    if (g.erro) return g.erro;

    const [aprovados, insignias] = await env.DB.batch([
      env.DB.prepare(
        "SELECT desafio_id FROM talent_progresso " +
        "WHERE email = ? AND perfil_id = ? AND status = 'aprovado'"
      ).bind(g.email, perfil),
      env.DB.prepare(
        "SELECT titulo_id FROM talent_titulos WHERE email = ? AND perfil_id = ?"
      ).bind(g.email, perfil),
    ]);

    const xpe = await recalcularXPETrilha(env, g.email, perfil);
    return json({
      perfil,
      xpe,
      desafios:  (aprovados.results || []).map(r => r.desafio_id),
      insignias: (insignias.results || []).map(r => r.titulo_id),
      elegivel:  xpe >= g.cfg.limiar,
    });
 } catch (e) {
   return json({ erro: 'debug', message: String((e && e.message) || e), stack: String((e && e.stack) || '') }, 500);
 }
}

/* POST /api/trilha/desafio  Body: { perfil, desafio, comprovacao? }
   Toda aprovação passa por revisão humana → entra como 'pendente'
   (auto_aprovar é ignorado aqui de propósito; ver decisão de produto). */
async function trilhaEnviarDesafio(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  const perfil    = String(body.perfil  || '').trim();
  const desafioId = String(body.desafio || '').slice(0, 60);
  const g = await trilhaGuard(request, env, perfil);
  if (g.erro) return g.erro;
  if (!desafioId) return json({ ok: false, erro: 'Desafio não informado.' }, 400);

  /* Só aceita desafios REALMENTE do perfil desta trilha. */
  const d = await env.DB.prepare(
    "SELECT id, perfil_id, xp FROM talent_desafios WHERE id = ? AND ativo = 1 AND perfil_id = ?"
  ).bind(desafioId, perfil).first();
  if (!d) {
    await logEvent(env, g.email, 'trilha_desafio_erro', `${perfil}: ${desafioId}`);
    return json({ ok: false, erro: 'Desafio inexistente ou fora da trilha.' }, 404);
  }

  const jaTem = await env.DB.prepare(
    'SELECT status FROM talent_progresso WHERE email = ? AND desafio_id = ?'
  ).bind(g.email, desafioId).first();
  if (jaTem) return json({ ok: true, status: jaTem.status, duplicado: true });

  const comprovacao = String(body.comprovacao || '').slice(0, 500);

  /* Revisão obrigatória: sempre 'pendente'. */
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO talent_progresso (email, desafio_id, perfil_id, xp, status, comprovacao) ' +
      "VALUES (?, ?, ?, ?, 'pendente', ?)"
    ).bind(g.email, desafioId, perfil, d.xp, comprovacao),
    contador(env, CNT_PENDENTES, 1),
  ]);
  await logEvent(env, g.email, 'trilha_desafio_pendente', `${perfil}: ${desafioId}`);
  return json({ ok: true, status: 'pendente' });
}

/* Concessão da insígnia + elegibilidade acontece na APROVAÇÃO (fila de revisão).
   Ganchar no fluxo de aprovação existente (talentosAvaliar): após marcar
   'aprovado', se o perfil for uma trilha e o XPE cruzar o limiar, gravar a
   insígnia da trilha. Ver inserção apontada no texto. */
async function trilhaAoAprovar(env, email, perfil) {
  const cfg = trilhaConfig(perfil);
  if (!cfg) return;
  const xpe = await recalcularXPETrilha(env, email, perfil);
  if (xpe >= cfg.limiar) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO talent_titulos (email, titulo_id, perfil_id) VALUES (?, ?, ?)'
    ).bind(email, cfg.insignia, perfil).run();
  }
}

/* ================================================================
   >>> MESCLADO DE worker_reputacao.js — idem: reputacaoEstado,
   talentosReavaliar, notaValida, registrarNota (usados no router e em
   talentosAvaliar).
================================================================ */
/* ================================================================
   ECONOMIA DE REPUTAÇÃO & DESEMPENHO — backend
   Duas moedas DISTINTAS derivadas de notas ABSOLUTAS de avaliação:
     • PR (Reputação): acumulada — soma das notas ATUAIS. Reconhecimento
       do corpo de trabalho; cresce com volume × qualidade.
     • PD (Desempenho): atual — média das últimas N notas (recência).
       Reflete a "forma" corrente; sobe e desce; escala 0..100.
   Notas são REAVALIÁVEIS: cada avaliação é uma linha em talent_avaliacoes;
   a nota atual de um progresso é a de maior id. PR/PD são materializados em
   talent_reputacao (por perfil e no rollup '_global'), no mesmo padrão de
   recalcularXP. Reusa helpers globais do index.js (json, logEvent, getMember,
   getAdmin, contador). Ganchado em talentosAvaliar (ver index.js).
================================================================ */

const REP = {
  notaMin: 0,
  notaMax: 100,          // escala da nota absoluta (ajustável)
  desempenhoJanela: 10,  // N últimas avaliações que compõem o Desempenho (recência)

  /* Escopo dos TÍTULOS — DECISÃO EM ABERTO (perfil vs global).
     'perfil'  → títulos por perfil real (bailarino/professor/performer/trilhas)
     'global'  → um único título agregando todos os perfis ('_global') */
  escopoTitulos: 'perfil',

  /* Catálogo PROVISÓRIO de títulos (limiares ajustáveis). */
  titulosReputacao: [   // sobre PR (acumulada)
    { id: 'rep-1', nome: 'Reconhecido(a)', min: 500  },
    { id: 'rep-2', nome: 'Referência',     min: 1500 },
    { id: 'rep-3', nome: 'Autoridade',     min: 4000 },
    { id: 'rep-4', nome: 'Lenda',          min: 8000 },
  ],
  titulosDesempenho: [  // sobre PD (0..100)
    { id: 'des-1', nome: 'Consistente', min: 60 },
    { id: 'des-2', nome: 'Destaque',    min: 75 },
    { id: 'des-3', nome: 'Excelência',  min: 88 },
    { id: 'des-4', nome: 'Elite',       min: 95 },
  ],
};

const GLOBAL = '_global';

function notaValida(x) {
  const n = Math.round(Number(x));
  if (!Number.isFinite(n)) return null;
  if (n < REP.notaMin || n > REP.notaMax) return null;
  return n;
}

/* Registra uma nota (1ª avaliação OU reavaliação) e recomputa PR/PD. */
async function registrarNota(env, { progressoId, email, perfil, desafioId, nota, avaliador, parecer }) {
  await env.DB.prepare(
    'INSERT INTO talent_avaliacoes (progresso_id, email, perfil_id, desafio_id, nota, avaliador, parecer) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(progressoId, email, perfil, desafioId, nota, avaliador || null, parecer || null).run();
  await env.DB.prepare(
    "INSERT INTO counters (name, value) VALUES ('reputacao_avaliacoes', 1) " +
    "ON CONFLICT(name) DO UPDATE SET value = value + 1"
  ).run();
  return recalcularReputacao(env, email);
}

/* Recomputa PR e PD por perfil e no rollup global, a partir das notas ATUAIS
   (última avaliação de cada progresso). Materializa em talent_reputacao. */
async function recalcularReputacao(env, email) {
  const cur = (await env.DB.prepare(
    'SELECT a.perfil_id AS perfil, a.nota AS nota, a.id AS aid ' +
    'FROM talent_avaliacoes a ' +
    'JOIN (SELECT progresso_id, MAX(id) AS mid FROM talent_avaliacoes WHERE email = ? GROUP BY progresso_id) L ' +
    '  ON L.progresso_id = a.progresso_id AND L.mid = a.id ' +
    'WHERE a.email = ? ORDER BY a.id DESC'
  ).bind(email, email).all()).results || [];

  const grupos = {};                                  // perfil -> [notas em ordem de recência]
  const push = (k, nota) => { (grupos[k] = grupos[k] || []).push(nota); };
  cur.forEach(r => { push(r.perfil, r.nota); push(GLOBAL, r.nota); });

  const escopos = [];
  for (const [perfil, notas] of Object.entries(grupos)) {
    const pr = notas.reduce((a, n) => a + n, 0);                       // acumulada
    const jan = notas.slice(0, REP.desempenhoJanela);                 // N mais recentes
    const pd = jan.length ? Math.round(jan.reduce((a, n) => a + n, 0) / jan.length) : 0;
    await env.DB.prepare(
      'INSERT INTO talent_reputacao (email, perfil_id, pr, pd, n_avaliacoes, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, datetime('now')) " +
      'ON CONFLICT(email, perfil_id) DO UPDATE SET ' +
      "pr = excluded.pr, pd = excluded.pd, n_avaliacoes = excluded.n_avaliacoes, updated_at = datetime('now')"
    ).bind(email, perfil, pr, pd, notas.length).run();
    escopos.push({ perfil, pr, pd, n: notas.length });
  }
  await concederRepTitulos(env, email, escopos);
  return escopos;
}

async function concederRepTitulos(env, email, escopos) {
  for (const e of escopos) {
    const isGlobal = e.perfil === GLOBAL;
    if (REP.escopoTitulos === 'perfil' && isGlobal) continue;
    if (REP.escopoTitulos === 'global' && !isGlobal) continue;
    for (const t of REP.titulosReputacao)  if (e.pr >= t.min) await grantRepTitulo(env, email, t.id, 'reputacao',  e.perfil);
    for (const t of REP.titulosDesempenho) if (e.pd >= t.min) await grantRepTitulo(env, email, t.id, 'desempenho', e.perfil);
  }
  await env.DB.prepare(
    "INSERT INTO counters (name, value) VALUES ('reputacao_titulos', (SELECT COUNT(*) FROM talent_rep_titulos)) " +
    "ON CONFLICT(name) DO UPDATE SET value = excluded.value"
  ).run();
}

async function grantRepTitulo(env, email, tituloId, eixo, escopo) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO talent_rep_titulos (email, titulo_id, eixo, escopo) VALUES (?, ?, ?, ?)'
  ).bind(email, tituloId, eixo, escopo).run();
}

/* ------------------------- HANDLERS HTTP ------------------------- */

/* POST /api/admin/talentos/reavaliar  Body: { id, nota, parecer? }
   Reavalia um progresso JÁ APROVADO (não mexe em status/XP; só nota/PR/PD). */
async function talentosReavaliar(request, env, admin) {
  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, erro: 'Requisição inválida.' }, 400); }

  const id = Math.floor(body.id || 0);
  const nota = notaValida(body.nota);
  const parecer = String(body.parecer || '').slice(0, 500);
  if (!id) return json({ ok: false, erro: 'Registro não informado.' }, 400);
  if (nota === null) return json({ ok: false, erro: `Nota inválida (use ${REP.notaMin}..${REP.notaMax}).` }, 400);

  const reg = await env.DB.prepare(
    'SELECT email, perfil_id, status, desafio_id FROM talent_progresso WHERE id = ?'
  ).bind(id).first();
  if (!reg) return json({ ok: false, erro: 'Registro inexistente.' }, 404);
  if (reg.status !== 'aprovado') return json({ ok: false, erro: 'Só é possível avaliar itens aprovados.' }, 409);

  await registrarNota(env, {
    progressoId: id, email: reg.email, perfil: reg.perfil_id, desafioId: reg.desafio_id,
    nota, avaliador: admin.email || 'admin', parecer,
  });
  await logEvent(env, reg.email, 'reputacao_reavaliar', `${reg.desafio_id} nota=${nota} por ${admin.email || 'admin'}`);
  const estado = await lerReputacao(env, reg.email);
  return json({ ok: true, nota, reputacao: estado });
}

/* GET /api/reputacao/estado — PR/PD e títulos do membro logado. */
async function reputacaoEstado(request, env) {
  const m = await getMember(request, env);
  if (!m) return json(null, 401);
  return json({ ok: true, reputacao: await lerReputacao(env, m.email) });
}

async function lerReputacao(env, email) {
  const [rep, tit] = await env.DB.batch([
    env.DB.prepare('SELECT perfil_id, pr, pd, n_avaliacoes FROM talent_reputacao WHERE email = ?').bind(email),
    env.DB.prepare('SELECT titulo_id, eixo, escopo FROM talent_rep_titulos WHERE email = ?').bind(email),
  ]);
  const porPerfil = {}; let global = { pr: 0, pd: 0, n: 0 };
  for (const r of (rep.results || [])) {
    if (r.perfil_id === GLOBAL) global = { pr: r.pr, pd: r.pd, n: r.n_avaliacoes };
    else porPerfil[r.perfil_id] = { pr: r.pr, pd: r.pd, n: r.n_avaliacoes };
  }
  return { global, porPerfil, titulos: (tit.results || []) };
}