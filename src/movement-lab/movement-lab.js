(()=>{
'use strict';
let authorized=false,controller=null,checking=null;
const RESOURCE='conexoes-movimento';
const BLOG='https://blog.updance.workers.dev';
const element=id=>document.getElementById(id);
function gate(title,message,canLogin=false){authorized=false;controller?.stop();element('movement-app').hidden=true;element('access-gate').hidden=false;element('gate-title').textContent=title;element('gate-message').textContent=message;element('gate-login').hidden=!canLogin;element('gate-retry').hidden=false;}
async function requestJSON(url){const abort=new AbortController();const timer=setTimeout(()=>abort.abort(),10000);try{const response=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:abort.signal});if(response.status===401)return null;if(!response.ok)throw new Error('api');return await response.json();}finally{clearTimeout(timer);}}
async function validate(){
 if(location.protocol==='file:'){gate('Abra pelo endereço do app','Esta versão usa o login e as permissões da plataforma. Instale os arquivos no ecossistema e abra /src/movement-lab/.');return false;}
 try{
  const member=await requestJSON('/api/me');
  if(!member?.email){gate('Entre para treinar','Sua sessão não está ativa. Acesse a plataforma para continuar.',true);element('gate-login').href=BLOG+'/api/session/bridge?next='+encodeURIComponent(location.href);return false;}
  const access=await requestJSON('/api/me/access');
  if(!access){gate('Sessão encerrada','Entre novamente na plataforma para continuar.',true);return false;}
  const resource=Array.isArray(access.resources)?access.resources.find(r=>r.key===RESOURCE):null;
  if(resource?.allowed!==true){gate('Acesso não disponível','Seu perfil ainda não possui permissão para Conexões de movimento. Consulte a coordenação.');return false;}
  const types=Array.isArray(member.types)&&member.types.length?member.types:[member.type||'Free'];
  element('member-types').textContent=types.join(' · ');element('member-email').textContent=member.email;
  ['member-badge','member-logout','user-chip'].forEach(id=>element(id).hidden=false);
  authorized=true;if(!controller)controller=initMovementLab();
  element('movement-app').hidden=false;element('access-gate').hidden=true;return true;
 }catch{gate('Não foi possível verificar seu acesso','Confira sua conexão e tente novamente.');return false;}
}
function verify(){if(!checking)checking=validate().finally(()=>{checking=null;});return checking;}
element('gate-retry').addEventListener('click',verify);
element('theme-toggle').addEventListener('click',()=>{const next=document.documentElement.getAttribute('data-bs-theme')==='dark'?'light':'dark';document.documentElement.setAttribute('data-bs-theme',next);try{localStorage.setItem('theme',next);}catch{}});
window.addEventListener('storage',event=>{if(event.key==='theme'&&['dark','light'].includes(event.newValue))document.documentElement.setAttribute('data-bs-theme',event.newValue);});
element('member-logout').addEventListener('click',async()=>{gate('Encerrando sessão','Aguarde um instante.');element('member-logout').disabled=true;try{const response=await fetch('/api/member/logout',{method:'POST',credentials:'same-origin'});if(!response.ok)throw new Error('logout');location.assign(BLOG+'/entrar/');}catch{gate('Não foi possível sair','Tente novamente para encerrar sua sessão.');}finally{element('member-logout').disabled=false;}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)verify();});
setInterval(()=>{if(!document.hidden)verify();},60000);
verify();

function initMovementLab(){

'use strict';
const axes={
 principal:[{id:'pulso',name:'Pulso',icon:'pulse',angle:225,guide:'Marque o pulso da música com pequenas flexões e extensões dos joelhos.'},{id:'balanco',name:'Balanço',icon:'sway',angle:315,guide:'Transfira o peso de um lado para o outro, mantendo um balanço contínuo.'},{id:'caminhada',name:'Caminhada',icon:'walk',angle:90,guide:'Caminhe com passos rítmicos, alternando os apoios.'}],
 secondary:[{id:'wave',name:'Wave',icon:'wave',angle:135,guide:'Acrescente uma onda que percorra os braços ou o tronco, sem perder a base.'},{id:'roll',name:'Roll',icon:'roll',angle:45,guide:'Acrescente movimentos circulares de ombros ou tronco, dentro de uma amplitude confortável.'},{id:'fragmentacao',name:'Fragmentação',icon:'fragment',angle:270,guide:'Divida o movimento em partes, com pausas breves entre elas.'}],
 external:[{id:'niveis',name:'Níveis',icon:'levels',angle:225,variants:[['baixo','Explore uma altura baixa, flexionando os joelhos dentro de uma amplitude confortável.'],['médio','Explore uma altura média, com os joelhos levemente flexionados.'],['alto','Explore uma postura alongada, elevando os braços sem exigir saltos.']]},{id:'direcoes',name:'Direções',icon:'direction',angle:315,variants:[['à frente','Oriente o gesto e os passos para a frente.'],['para trás','Oriente o gesto para trás e use passos pequenos quando houver espaço.'],['à esquerda','Oriente o gesto e o deslocamento para a esquerda.'],['à direita','Oriente o gesto e o deslocamento para a direita.'],['em diagonal','Oriente o gesto e os passos em diagonal.']]},{id:'velocidade',name:'Velocidade',icon:'speed',angle:135,variants:[['lenta','Prolongue o gesto secundário por 4 tempos, mantendo a base rítmica.'],['moderada','Desenvolva o gesto secundário em 2 tempos.'],['rápida','Execute o gesto secundário em 1 tempo e retome a base.']]},{id:'intensidade',name:'Intensidade',icon:'energy',angle:45,variants:[['suave','Use pouca força e transições leves, mantendo os movimentos visíveis.'],['moderada','Use energia equilibrada, com gestos claros e controle corporal.'],['forte','Acentue a energia dos gestos, mantendo controle e evitando impactos desnecessários.']]}]
};
const colors={principal:'var(--ml-p)',secondary:'var(--ml-s)',external:'var(--ml-e)'},radii={principal:177,secondary:270,external:363};
const mdiIcons={pulse:'pulse',sway:'swap-horizontal',walk:'walk',wave:'wave',roll:'rotate-right',fragment:'puzzle-outline',levels:'stairs',direction:'arrow-all',speed:'speedometer',energy:'lightning-bolt'};
const icons={pulse:'<path d="M-18 0h8l5-13 8 26 5-13h10"/>',sway:'<path d="M-20 3Q0-22 20 3M-20 3l2-8m-2 8 8-1M20 3l-2-8m2 8-8-1"/>',walk:'<ellipse cx="-7" cy="-5" rx="5" ry="11" transform="rotate(-25)"/><ellipse cx="9" cy="6" rx="5" ry="11" transform="rotate(-25)"/>',wave:'<path d="M-22 0Q-11-22 0 0T22 0"/>',roll:'<path d="M14-10A17 17 0 1 0 17 7M14-10h-10m10 0 1 10"/>',fragment:'<path d="M-19-9h9m8 0h9m8 0h4M-19 9h9m8 0h9m8 0h4"/>',levels:'<path d="M-20 13h13V2H6v-14h15"/>',direction:'<path d="M0-20v40m-20-20h40M0-20l-5 6m5-6 5 6M20 0l-6-5m6 5-6 5M0 20l-5-6m5 6 5-6M-20 0l6-5m-6 5 6 5"/>',speed:'<path d="M-19 12a21 21 0 0 1 38 0M0 10l11-15M-24-10h9m-13 8h10"/>',energy:'<path d="M4-20-13 3H0l-4 17L14-4H2Z"/>'};
const $=id=>document.getElementById(id),ns='http://www.w3.org/2000/svg';
function svgElement(tag,attrs){const el=document.createElementNS(ns,tag);for(const [key,val] of Object.entries(attrs))el.setAttribute(key,val);return el;}
function point(radius,angle){const rad=angle*Math.PI/180;return{x:410+radius*Math.cos(rad),y:410+radius*Math.sin(rad)};}
for(const [axis,items] of Object.entries(axes)){
 const radius=radii[axis],color=colors[axis];$('rings').append(svgElement('circle',{cx:410,cy:410,r:radius,class:'ring',stroke:color}));
 const a=point(radius,axis==='secondary'?192:175),b=point(radius,axis==='secondary'?175:192);$('rings').append(svgElement('path',{d:`M${a.x} ${a.y}A${radius} ${radius} 0 0 ${axis==='secondary'?0:1} ${b.x} ${b.y}`,fill:'none',stroke:color,'stroke-width':2,'marker-end':`url(#arrow-${axis==='principal'?'p':axis==='secondary'?'s':'e'})`}));
 items.forEach(item=>{item.pos=point(radius,item.angle);const g=svgElement('g',{id:'node-'+item.id,class:'node',transform:`translate(${item.pos.x} ${item.pos.y})`,style:`--c:${color}`});g.append(svgElement('circle',{r:43,class:'halo'}));g.append(svgElement('circle',{r:42,class:'disc'}));const ic=svgElement('g',{transform:'translate(0 -12)',stroke:color,'stroke-width':2.5,fill:'none','stroke-linecap':'round','stroke-linejoin':'round',class:'icon'});const foreign=svgElement('foreignObject',{x:-22,y:-22,width:44,height:44});const symbol=document.createElement('div');symbol.className='mdi mdi-'+mdiIcons[item.icon];symbol.setAttribute('aria-hidden','true');symbol.style.cssText='font-size:28px;line-height:44px;text-align:center;color:inherit';foreign.append(symbol);ic.style.color=color;ic.append(foreign);g.append(ic);const t=svgElement('text',{x:0,y:23,'text-anchor':'middle','font-size':item.id==='fragmentacao'?11:14,'font-weight':750});t.textContent=item.name;g.append(t);$('nodes').append(g);const opt=document.createElement('option');opt.value=item.id;opt.textContent=item.name;$(axis).append(opt);});
}
let current=null,previousKey='',history=[],interval=null,remaining=60,running=false,spinning=false;
const rotations={principal:0,secondary:0,external:0};
const axisNames=Object.keys(axes);
const modulo=angle=>((angle%360)+360)%360;
function arcPath(radius,start,end){const a=point(radius,start),b=point(radius,end);return `M${a.x} ${a.y}A${radius} ${radius} 0 0 ${end>start?1:0} ${b.x} ${b.y}`;}
const trailParts={};
for(const axis of axisNames){
 const accent=svgElement('g',{id:'accent-'+axis});
 [15,135,255].forEach(angle=>accent.append(svgElement('path',{d:arcPath(radii[axis],angle,angle+34),stroke:colors[axis],class:'orbit-accent'})));
 $('orbit-effects').append(accent);
 axes[axis].forEach(item=>{trailParts[item.id]=[];for(let i=0;i<5;i++){const path=svgElement('path',{fill:'none',stroke:colors[axis],'stroke-width':i===0?12:8,'stroke-linecap':'round',opacity:Math.max(.03,.21-i*.04)});$('trails').append(path);trailParts[item.id].push(path);}});
}
function positionAxis(axis,rotation){rotations[axis]=rotation;$('accent-'+axis).setAttribute('transform',`rotate(${rotation} 410 410)`);axes[axis].forEach(item=>{const angle=item.angle+rotation,direction=axis==='secondary'?-1:1;trailParts[item.id].forEach((path,index)=>path.setAttribute('d',arcPath(radii[axis],angle-direction*(15+index*10),angle-direction*(24+index*10))));item.pos=point(radii[axis],angle);$('node-'+item.id).setAttribute('transform',`translate(${item.pos.x} ${item.pos.y})`);});}
function lockControls(locked){spinning=locked;['draw','principal','secondary','external','duration','phrases','print','start','reset','copy'].forEach(id=>$(id).disabled=locked);$('wheel').setAttribute('aria-busy',String(locked));$('wheel').classList.toggle('spinning',locked);document.querySelector('.diagram').classList.toggle('spinning',locked);document.querySelector('.diagram').classList.toggle('aligned',!locked);if(locked)$('wheel').classList.remove('aligned');else $('wheel').classList.add('aligned');$('draw').innerHTML=locked?'Girando e alinhando…':'<span class="mdi mdi-dice-multiple-outline" aria-hidden="true"></span> Sortear combinação';}
function spinToSelection(selection,onComplete){
 const starts={...rotations},ends={};
 axisNames.forEach((axis,i)=>{const selected=[selection.p,selection.s,selection.e][i],target=modulo(-selected.angle),start=starts[axis];ends[axis]=axis==='secondary'?start-modulo(start-target)-720:start+modulo(target-start)+(axis==='external'?1080:720);});
 const duration=3000;let started=null,lastSeconds=-1;
 function countdown(seconds){if(seconds===lastSeconds)return;lastSeconds=seconds;axisNames.forEach(axis=>$('spin-time-'+axis).textContent=seconds>0?`${seconds} s`:'✓');$('center-caption').textContent=seconds>0?`Alinhamento em ${seconds} s`:'Alinhados • pronto para treinar';}
 countdown(3);
 const finish=()=>{axisNames.forEach(axis=>positionAxis(axis,modulo(ends[axis])));countdown(0);onComplete();};
 function frame(time){if(!authorized){lockControls(false);return;}if(started===null)started=time;const elapsed=time-started,progress=Math.min(1,elapsed/duration),eased=1-Math.pow(1-progress,2);countdown(Math.max(0,Math.ceil((duration-elapsed)/1000)));axisNames.forEach(axis=>positionAxis(axis,starts[axis]+(ends[axis]-starts[axis])*eased));if(progress<1){requestAnimationFrame(frame);}else{finish();}}
 requestAnimationFrame(frame);
}
function randomIndex(n){if(!globalThis.crypto?.getRandomValues)return Math.floor(Math.random()*n);const buffer=new Uint32Array(1),limit=Math.floor(4294967296/n)*n;do{crypto.getRandomValues(buffer);}while(buffer[0]>=limit);return buffer[0]%n;}
function format(seconds){return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
function stop(){clearInterval(interval);interval=null;running=false;$('start').textContent='Iniciar';}
function reset(){stop();remaining=Number($('duration').value);$('clock').textContent=format(remaining);}
function draw(){
 if(spinning||!authorized)return;
 const pools=Object.keys(axes).map(axis=>axes[axis].filter(item=>!$(axis).value||item.id===$(axis).value));
 const combinations=[];for(const p of pools[0])for(const s of pools[1])for(const e of pools[2])combinations.push({p,s,e,key:[p.id,s.id,e.id].join('|')});
 const candidates=combinations.length>1?combinations.filter(c=>c.key!==previousKey):combinations;const selection=candidates[randomIndex(candidates.length)];selection.variant=selection.e.variants[randomIndex(selection.e.variants.length)];selection.phrases=Number($('phrases').value);selection.duration=Number($('duration').value);reset();lockControls(true);$('result-content').hidden=true;$('empty').hidden=false;$('empty').textContent='Os três círculos estão girando. A atividade será liberada após o alinhamento.';$('wheel').classList.remove('has-result');document.querySelectorAll('.node').forEach(el=>{el.classList.remove('active');el.querySelector('.icon').style.color=el.style.getPropertyValue('--c');});$('connection').setAttribute('d','');$('center-caption').textContent='Conectando os eixos…';$('notice').textContent='';$('spin-status').textContent='Observe o giro durante 3 segundos. A atividade será exibida ao finalizar.';
 spinToSelection(selection,()=>{current=selection;previousKey=current.key;lockControls(false);render();history.unshift({...current});history=history.slice(0,8);renderHistory();$('notice').textContent='Elementos alinhados. Sua atividade está pronta para o treino.';$('spin-status').textContent=`Alinhados: ${current.p.name} + ${current.s.name} + ${current.e.name}`;});
}
function instructions(c){return[c.p.guide,c.s.guide,c.variant[1],`Monte uma sequência de ${c.phrases} × 8 tempos (${c.phrases*8} tempos). Repita durante ${c.duration} segundos, variando a forma de conectar os gestos.`];}
function title(c){return `${c.p.name} + ${c.s.name} · ${c.e.name}: ${c.variant[0]}`;}
function render(){const c=current;$('empty').hidden=true;$('result-content').hidden=false;$('activity').textContent=title(c);$('chips').replaceChildren();[['principal',c.p],['secondary',c.s],['external',c.e]].forEach(([axis,item])=>{const span=document.createElement('span');span.className='chip';span.style.setProperty('--c',colors[axis]);span.textContent=item.name;$('chips').append(span);});$('steps').replaceChildren();instructions(c).forEach(str=>{const li=document.createElement('li');li.textContent=str;$('steps').append(li);});document.querySelectorAll('.node').forEach(el=>{const active=[c.p,c.s,c.e].some(item=>el.id==='node-'+item.id);el.classList.toggle('active',active);el.querySelector('.icon').style.color=active?'white':el.style.getPropertyValue('--c');});$('wheel').classList.add('has-result');$('connection').setAttribute('d',`M${c.p.pos.x} ${c.p.pos.y}L${c.s.pos.x} ${c.s.pos.y}L${c.e.pos.x} ${c.e.pos.y}`);$('center-caption').textContent='Alinhados • pronto para treinar';$('wheel-desc').textContent='Combinação sorteada: '+title(c);['start','reset','copy'].forEach(id=>$(id).disabled=false);}
function renderHistory(){$('history').replaceChildren();$('history-empty').hidden=history.length>0;history.forEach(c=>{const li=document.createElement('li');li.textContent=`${title(c)} — ${c.phrases} × 8 tempos`; $('history').append(li);});}
$('draw').addEventListener('click',draw);
$('start').addEventListener('click',()=>{if(running){stop();$('start').textContent='Continuar';return;}if(remaining===0)reset();running=true;$('start').textContent='Pausar';const deadline=Date.now()+remaining*1000;interval=setInterval(()=>{remaining=Math.max(0,Math.ceil((deadline-Date.now())/1000));$('clock').textContent=format(remaining);if(remaining===0){stop();$('notice').textContent='Tempo concluído! Reflita sobre a conexão e experimente outra combinação.';}},200);});
$('reset').addEventListener('click',reset);
$('duration').addEventListener('change',()=>{reset();if(current){current.duration=Number($('duration').value);render();}});
$('phrases').addEventListener('change',()=>{if(current){current.phrases=Number($('phrases').value);render();}});
$('clear').addEventListener('click',()=>{history=[];renderHistory();$('notice').textContent='Histórico limpo.';});
$('copy').addEventListener('click',async()=>{const text=title(current)+'\n\n'+instructions(current).map((s,i)=>`${i+1}. ${s}`).join('\n');try{if(!navigator.clipboard?.writeText)throw new Error('clipboard');await navigator.clipboard.writeText(text);$('notice').textContent='Atividade copiada.';}catch{const area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';document.body.append(area);area.select();let copied=false;try{copied=document.execCommand('copy');}catch{}area.remove();$('notice').textContent=copied?'Atividade copiada.':'Selecione e copie o texto da atividade diretamente.';}});
$('print').addEventListener('click',()=>window.print());reset();

return {stop};

}
})();
