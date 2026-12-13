const assert = require('node:assert/strict');
const path = require('node:path');
const {pbkdf2Sync,randomBytes} = require('node:crypto');
const dep = n => require(process.env.UDX_DEPS ? path.join(process.env.UDX_DEPS,n) : n);
const {build} = dep('esbuild');
const {Miniflare,convertV4MiniflareOptions} = dep('miniflare');
const root = path.resolve(__dirname,'..');
const entry = path.resolve(__dirname,'entry.mjs');
const origin='https://auth-gate.example.invalid', access=randomBytes(24).toString('hex');
const authorization='Basic '+Buffer.from('homologacao:'+access).toString('base64');
const member='qa-member@example.invalid', admin='qa-admin@example.invalid', subscriber='qa-newsletter@example.invalid',
  archive='qa-collision@example.invalid', outside='copied-identity@example.invalid';
const password=randomBytes(13).toString('hex'), change=randomBytes(14).toString('hex');
const salt=randomBytes(16);
const legacy=pbkdf2Sync(password,salt,100000,32,'sha256').toString('hex');
const oldToken=randomBytes(24).toString('hex');
const schema=[
 "CREATE TABLE members(email TEXT PRIMARY KEY, name TEXT, phone TEXT, pass_hash TEXT, pass_salt TEXT, type TEXT, status TEXT, confirm_token TEXT, reset_token TEXT, reset_expires TEXT, confirmed_at TEXT, created_at TEXT);",
 "CREATE TABLE member_types(email TEXT, type TEXT, created_at TEXT, UNIQUE(email,type));",
 "CREATE TABLE admins(email TEXT PRIMARY KEY, pass_hash TEXT, pass_salt TEXT);",
 "CREATE TABLE subscribers(email TEXT PRIMARY KEY, name TEXT, phone TEXT, status TEXT, confirm_token TEXT, created_at TEXT, confirmed_at TEXT);",
 "CREATE TABLE counters(name TEXT PRIMARY KEY, value INTEGER);",
 "CREATE TABLE events(email TEXT, type TEXT, detail TEXT, created_at TEXT);"
];
(async()=>{
 const out=await build({
   stdin:{contents:'import app from '+JSON.stringify(entry)+'; export default {fetch(r,e,c){return app.fetch(r,{...e,ASSETS:{fetch(){return new Response("fixture")}}},c)}}',resolveDir:root},
   nodePaths:process.env.UDX_DEPS?[process.env.UDX_DEPS]:[],bundle:true,platform:'neutral',mainFields:['module','main'],format:'esm',external:['cloudflare:*','node:*'],write:false,logLevel:'silent'
 });
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'udx-auth',compatibilityDate:'2026-06-17',
  compatibilityFlags:['nodejs_compat'],script:out.outputFiles[0].text,modules:true,
  bindings:{AMBIENTE:'homologacao',HOMO_ORIGIN:origin,HOMO_ACESSO:access,HOMO_MAIL_MODE:'captura'},
  kvNamespaces:['KV'],d1Databases:['DB'],outboundService:()=>{throw Error('Outbound blocked in fixture');}}],port:0,host:'127.0.0.1',cf:false}));
 try{
  const [w,db,kv]=await Promise.all([mf.getWorker('udx-auth'),mf.getD1Database('DB','udx-auth'),mf.getKVNamespace('KV','udx-auth')]);
  await db.exec(schema.join('\n'));
  const run=(q,...v)=>db.prepare(q).bind(...v).run(); const first=(q,...v)=>db.prepare(q).bind(...v).first();
  const call=(route,body,cookie)=>w.fetch(origin+route,{method:body===undefined?'GET':'POST',
    headers:{authorization,...(body===undefined?{}:{'content-type':'application/json'}),...(cookie?{cookie}:{})},redirect:'manual',...(body===undefined?{}:{body:JSON.stringify(body)})});
  const cookieOf=r=>r.headers.get('set-cookie')?.split(';')[0]; let checks=0;
  for(const address of [archive,outside]) await run('INSERT INTO members(email,pass_hash,pass_salt,status,confirm_token,reset_token) VALUES(?,?,?,?,?,?)',address,legacy,salt.toString('hex'),'pending',oldToken,oldToken);
  await run('INSERT INTO admins VALUES(?,?,?)',admin,'homo-v1:'+legacy,salt.toString('hex'));
  await run('INSERT INTO admins VALUES(?,?,?)',archive,legacy,salt.toString('hex'));
  await run('INSERT INTO subscribers(email,status,confirm_token) VALUES(?,?,?)',archive,'pending',oldToken);
  assert.equal((await call('/api/member/login',{email:outside,password})).status,401); checks++;
  assert.equal((await call('/api/member/login',{email:archive,password})).status,401); checks++;
  assert.equal((await call('/api/member/register',{email:outside,password})).status,400); checks++;
  assert.equal((await call('/api/member/register',{email:archive,password})).status,409); checks++;
  assert.equal((await call('/api/member/confirm?token='+oldToken)).headers.get('location'),origin+'/entrar/?status=invalido'); checks++;
  assert.equal((await call('/api/member/reset',{token:oldToken,password:change})).status,400); checks++;
  assert.equal((await call('/api/newsletter/subscribe',{email:archive})).status,409); checks++;
  assert.equal((await call('/api/newsletter/confirm?token='+oldToken)).headers.get('location'),origin+'/cadastro/?status=invalido'); checks++;
  assert.equal((await first('SELECT pass_hash FROM members WHERE email=?',archive)).pass_hash,legacy); checks++;
  assert.equal((await call('/api/member/register',{email:member,password,name:'Membro QA'})).status,200); checks++;
  const row=await first('SELECT confirm_token,pass_hash FROM members WHERE email=?',member);
  assert.match(row.confirm_token,/^homo-v1-member-confirm-[0-9a-f]{48}$/); assert.match(row.pass_hash,/^homo-v1:[0-9a-f]{64}$/); checks+=2;
  assert.equal((await call('/api/member/confirm?token='+row.confirm_token)).headers.get('location'),origin+'/entrar/?status=confirmado'); checks++;
  const signin=await call('/api/member/login',{email:member,password});assert.equal(signin.status,200); checks++;
  const mCookie=cookieOf(signin); assert.equal((await call('/api/me',undefined,mCookie)).status,200); checks++;
  assert.equal((await call('/api/member/logout',{},mCookie)).status,200);
  assert.equal((await call('/api/me',undefined,mCookie)).status,401);checks+=2;
  assert.equal((await call('/api/member/forgot',{email:member})).status,200);
  const expired=await first('SELECT reset_token FROM members WHERE email=?',member);
  await run('UPDATE members SET reset_expires=? WHERE email=?','2000-01-01T00:00:00Z',member);
  assert.equal((await call('/api/member/reset',{token:expired.reset_token,password:change})).status,400);checks++;
  const keysAfterExpiry=(await kv.list()).keys.map(k=>k.name);
  await Promise.all(keysAfterExpiry.filter(k=>k.endsWith('cd:'+member)).map(k=>kv.delete(k)));
  assert.equal((await call('/api/member/forgot',{email:member})).status,200);checks++;
  const reset=await first('SELECT reset_token FROM members WHERE email=?',member);
  assert.match(reset.reset_token,/^homo-v1-member-reset-[0-9a-f]{64}$/); checks+=2;
  assert.equal((await call('/api/member/reset',{token:reset.reset_token,password:change})).status,200);
  assert.equal((await call('/api/member/reset',{token:reset.reset_token,password:change})).status,400);
  assert.equal((await call('/api/member/login',{email:member,password:change})).status,200); checks+=3;
  const keys=(await kv.list()).keys.map(k=>k.name);
  await Promise.all(keys.filter(k=>k.endsWith('cd:'+member)).map(k=>kv.delete(k)));
  assert.equal((await call('/api/auth/request',{email:member})).status,200); checks++;
  const match=(await kv.list()).keys.map(k=>k.name).find(k=>k.includes('magic:homo-v1-member-magic-')); 
  assert.ok(match);const magic=match.slice(match.indexOf('homo-v1-member-magic-'));checks++;
  assert.equal((await call('/api/auth/verify?token='+magic)).headers.get('location'),origin+'/membros/');
  assert.equal((await call('/api/auth/verify?token='+magic)).headers.get('location'),origin+'/entrar/?status=expirado'); checks+=2;
  assert.equal((await call('/api/newsletter/subscribe',{email:subscriber,name:'Notícias QA'})).status,200);
  const news=await first('SELECT confirm_token FROM subscribers WHERE email=?',subscriber);
  assert.match(news.confirm_token,/^homo-v1-newsletter-confirm-[0-9a-f]{48}$/); checks+=2;
  assert.ok((await call('/api/newsletter/confirm?token='+news.confirm_token)).headers.get('location').endsWith('status=confirmado'));checks++;
  assert.equal((await call('/api/admin/login',{email:archive,password})).status,401); checks++;
  const aLogin=await call('/api/admin/login',{email:admin,password});assert.equal(aLogin.status,200);checks++;
  for(const route of ['/admin/','/api/admin/data','/api/admin/events','/api/admin/talentos/fila']){assert.equal((await call(route,undefined,cookieOf(aLogin))).status,403);checks++;}
  assert.equal((await call('/api/admin/setup',{},cookieOf(aLogin))).status,403);checks++;
  assert.equal((await call('/api/admin/logout',{},cookieOf(aLogin))).status,200);checks++;
  console.log(path.basename(root)+': '+checks+' verificações defensivas locais com dados fictícios');
 }finally{await mf.dispose()}
})().catch(e=>{console.error(e);process.exitCode=1;});
