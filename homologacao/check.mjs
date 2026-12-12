import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {fileURLToPath} from 'node:url';
const src=fileURLToPath(new URL('entry.mjs',import.meta.url));
const contents=`import app from ${JSON.stringify(src)}; export default {fetch(r,e,c){return app.fetch(r,{...e,ASSETS:{fetch(){return new Response('App homologação')}}},c)}}`;
const out=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'neutral',mainFields:['module','main'],format:'esm',external:['cloudflare:*','node:*'],write:false,logLevel:'silent'});
const origin='https://app-homologacao.example.invalid',key=randomBytes(32).toString('hex');
const authorization='Basic '+Buffer.from('homologacao:'+key).toString('base64');
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:"app",compatibilityDate:'2026-06-17',compatibilityFlags:['nodejs_compat'],script:out.outputFiles[0].text,modules:true,bindings:{AMBIENTE:'homologacao',HOMO_ORIGIN:origin,HOMO_ACESSO:key,HOMO_MAIL_MODE:'captura'},kvNamespaces:['KV'],d1Databases:['DB'],outboundService:()=>new Response(null,{status:403})}],port:0,host:"127.0.0.1",cf:false}));
try{
 const w=await mf.getWorker("app");
 const get=(path,auth=true)=>w.fetch(origin+path,{headers:auth?{authorization}:{},redirect:'manual'});
 assert.equal((await get('/',false)).status,401);
 const home=await get('/'); assert.equal(home.status,302); assert.equal(home.headers.get('location'),origin+'/entrar/'); assert.equal(home.headers.get('cache-control'),'private, no-store');
 const signin=await get('/entrar/'); assert.equal(signin.status,200); assert.equal(signin.headers.get('location'),null);
 assert.equal((await get('/api/session/adopt')).status,403);
 assert.equal((await get('/api/music-tracks')).status,401);
 assert.equal((await w.fetch('https://wrong.example.invalid/',{headers:{authorization}})).status,503);
 console.log('7 verificações locais de isolamento aprovadas.');
} finally{await mf.dispose()}
