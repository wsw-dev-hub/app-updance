import app from '../worker/index.js';
import { isolateHomologationKV } from './kv-isolation.mjs';
import { timingSafeEqual } from 'node:crypto';

function safeEqual(actual, expected) {
  const a = Buffer.from(actual ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function locked(message='Homologação privada', status=401) {
  const headers = {'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'};
  if(status === 401) headers['WWW-Authenticate'] = 'Basic realm="App Homologacao", charset="UTF-8"';
  return new Response(message,{status, headers});
}
export default { async fetch(req,env,ctx) {
  const url = new URL(req.url);
  if (env.AMBIENTE !== 'homologacao' || !env.HOMO_ORIGIN || url.origin !== env.HOMO_ORIGIN ||
      !env.DB || !env.KV || !env.HOMO_ACESSO || env.HOMO_ACESSO.length < 40)
    return locked('Homologação indisponível',503);
  if (!safeEqual(req.headers.get('authorization'), 'Basic '+btoa('homologacao:'+env.HOMO_ACESSO)))
    return locked();
  if (['/api/session/bridge','/api/session/adopt','/api/admin/setup','/meus-apps'].includes(url.pathname.replace(/\/$/,'').toLowerCase()))
    return locked('Integração entre ambientes indisponível neste piloto',403);
  const headers = new Headers(req.headers);
  headers.delete('authorization');
  const response = await app.fetch(new Request(req,{headers}),{...env,KV:isolateHomologationKV(env.KV)},ctx);
  const location = response.headers.get('location');
  if (location && new URL(location,url).origin !== url.origin)
    return locked('Destino externo indisponível na homologação',403);
  const out = new Headers(response.headers);
  out.set('Cache-Control','private, no-store');
  out.set('X-Robots-Tag','noindex, nofollow');
  out.set('Referrer-Policy','no-referrer');
  out.set('Content-Security-Policy',"base-uri 'self'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'; media-src 'self'; frame-src 'self'");
  return new Response(response.body,{status:response.status,headers:out});
}};
