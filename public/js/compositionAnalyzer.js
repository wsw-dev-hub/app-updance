// compositionAnalyzer.js
// UDX — análise pedagógica de composição coreográfica.
// Uma pessoa por vídeo; sem correlação com o Performer Analyzer.


const $ = id => document.getElementById(id);
const videoInput = $('videoInput');
const video = $('video');
const canvas = $('canvas');
const processBtn = $('processBtn');
const resetBtn = $('resetBtn');
const progressBar = $('progressBar');
const statusEl = $('status');
const fileName = $('fileName');
const sampleInfo = $('sampleInfo');
const results = $('results');
const feedbackSection = $('feedbackSection');

let landmarker = null;
let drawingUtils = null;
let frames = [];
let profileChart = null;
let timelineChart = null;
let lastAnalysis = null;
let feedbackMode = 'simplificado';

function setStatus(text){ statusEl.textContent = text; }
function setProgress(v){
  const p = Math.max(0, Math.min(100, v));
  progressBar.style.width = `${p.toFixed(0)}%`;
  progressBar.textContent = `${p.toFixed(0)}%`;
}
function clamp(v,a=0,b=100){ return Math.max(a,Math.min(b,v)); }
function mean(a){ return a.length ? a.reduce((s,v)=>s+v,0)/a.length : 0; }
function sd(a){ if(a.length<2)return 0; const m=mean(a); return Math.sqrt(mean(a.map(v=>(v-m)**2))); }
function dist(a,b){ return (!a||!b)?0:Math.hypot(a.x-b.x,a.y-b.y,(a.z??0)-(b.z??0)); }
function midpoint(a,b){ return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:((a.z??0)+(b.z??0))/2}; }
function vis(p){ return (p?.visibility ?? 0) >= .45; }
function pct(n,d){ return d ? n/d*100 : 0; }

async function initLandmarker(){
  if(landmarker?.close) landmarker.close();
  const vision = await FilesetResolver.forVisionTasks(
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm'
  );
  landmarker = await PoseLandmarker.createFromOptions(vision,{
    baseOptions:{
      modelAssetPath:'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'
    },
    runningMode:'VIDEO',
    numPoses:1
  });
  drawingUtils = new DrawingUtils(canvas.getContext('2d'));
}

function syncCanvas(){
  if(!video.videoWidth||!video.videoHeight)return;
  canvas.width=video.videoWidth; canvas.height=video.videoHeight;
}

function drawPose(kp){
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!kp||!drawingUtils)return;
  drawingUtils.drawConnectors(kp,PoseLandmarker.POSE_CONNECTIONS,{color:'#6f42c1',lineWidth:3});
  drawingUtils.drawLandmarks(kp,{color:'#FA33A1',lineWidth:1,radius:2.5});
}

function featureFrom(kp, prev, dt){
  const shL=kp[11],shR=kp[12],hipL=kp[23],hipR=kp[24],ankL=kp[27],ankR=kp[28];
  if(![shL,shR,hipL,hipR,ankL,ankR].every(vis)) return null;
  const shoulder=midpoint(shL,shR), hip=midpoint(hipL,hipR), ankle=midpoint(ankL,ankR);
  const bodyH=Math.max(.12,dist(shoulder,ankle));
  const centroid=midpoint(shoulder,hip);

  const tracked=[0,11,12,13,14,15,16,23,24,25,26,27,28,31,32]
    .filter(i=>vis(kp[i]) && prev && vis(prev[i]));
  const motion=tracked.length
    ? mean(tracked.map(i=>dist(kp[i],prev[i])/(bodyH*Math.max(dt,.01))))
    : 0;

  const spread=(dist(kp[15],kp[16])+dist(kp[27],kp[28]))/(2*bodyH);
  const armSpan=vis(kp[15])&&vis(kp[16]) ? dist(kp[15],kp[16])/bodyH : 0;
  const verticalReach=vis(kp[15])&&vis(kp[16])
    ? ((shoulder.y-kp[15].y)+(shoulder.y-kp[16].y))/(2*bodyH) : 0;
  const asym=vis(kp[15])&&vis(kp[16]) ? Math.abs((kp[15].y-shoulder.y)-(kp[16].y-shoulder.y))/bodyH : 0;

  return {centroid,hipY:hip.y,bodyH,motion,spread,armSpan,verticalReach,asym};
}

function cosine(a,b){
  let dot=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i]}
  return dot/(Math.sqrt(aa*bb)+1e-9);
}

function analyzeComposition(frames){
  const feats=frames.map(f=>f.feature).filter(Boolean);
  if(feats.length<8) return null;

  const hipYs=feats.map(f=>f.hipY);
  const sorted=[...hipYs].sort((a,b)=>a-b);
  const baseline=sorted[Math.floor(sorted.length/2)];
  const bodyH=mean(feats.map(f=>f.bodyH));

  // Níveis: deslocamento do quadril em relação à mediana do trecho.
  const levelOf=f=>{
    const dy=(f.hipY-baseline)/(bodyH||.3);
    if(dy > .10) return 0;       // baixo
    if(dy < -.075) return 2;     // alto
    return 1;                    // médio
  };
  const levels=feats.map(levelOf);
  const levelCounts=[0,0,0]; levels.forEach(v=>levelCounts[v]++);

  // Espaço: ocupação de grade 3x3 pelo centróide.
  const cells=new Set();
  feats.forEach(f=>{
    const cx=Math.max(0,Math.min(2,Math.floor(f.centroid.x*3)));
    const cy=Math.max(0,Math.min(2,Math.floor(f.centroid.y*3)));
    cells.add(`${cx}:${cy}`);
  });
  const spatialVariation=clamp(cells.size/9*100);

  // Densidade: atividade temporal do corpo.
  const motions=feats.map(f=>f.motion);
  const medMotion=[...motions].sort((a,b)=>a-b)[Math.floor(motions.length/2)]||.01;
  const activeThreshold=Math.max(.12,medMotion*.55);
  const activeRate=pct(motions.filter(v=>v>activeThreshold).length,motions.length);
  const densityScore=clamp(activeRate*.72 + clamp(mean(motions)*55)*.28);

  // Janela temporal ~1s para vocabulário/repetição.
  const fpsApprox=frames.length/Math.max(.1,frames.at(-1).time-frames[0].time);
  const win=Math.max(4,Math.round(fpsApprox));
  const windows=[];
  for(let i=0;i<feats.length;i+=win){
    const s=feats.slice(i,i+win);
    if(s.length<Math.max(3,win*.45))continue;
    windows.push([
      mean(s.map(x=>x.motion)),
      mean(s.map(x=>x.spread)),
      mean(s.map(x=>x.armSpan)),
      mean(s.map(x=>x.verticalReach)),
      mean(s.map(x=>x.asym)),
      mean(s.map(levelOf))
    ]);
  }
  let similarities=[];
  for(let i=1;i<windows.length;i++) similarities.push(cosine(windows[i-1],windows[i]));
  const repetition=clamp(mean(similarities)*100,0,100);
  const contrast=clamp(100-repetition + sd(motions)*20,0,100);

  // Diversidade: variação normalizada das assinaturas + ocupação espacial.
  const featureVar=[
    sd(feats.map(f=>f.spread))*180,
    sd(feats.map(f=>f.armSpan))*120,
    sd(feats.map(f=>f.verticalReach))*150,
    sd(feats.map(f=>f.asym))*160,
    sd(levels)*45
  ];
  const diversity=clamp(mean(featureVar)*.72 + spatialVariation*.28);

  // Variação de níveis considera distribuição + mudanças.
  const usedLevels=levelCounts.filter(v=>v>Math.max(1,levels.length*.04)).length;
  let levelChanges=0; for(let i=1;i<levels.length;i++) if(levels[i]!==levels[i-1])levelChanges++;
  const levelVar=clamp(usedLevels/3*70 + clamp(levelChanges/Math.max(1,levels.length)*300)*.30);

  // Frases: vales de movimento sustentados como separadores.
  const smooth=motions.map((_,i)=>mean(motions.slice(Math.max(0,i-2),Math.min(motions.length,i+3))));
  const pauseThreshold=Math.max(.08,medMotion*.38);
  const phraseBreaks=[];
  let runStart=null;
  smooth.forEach((v,i)=>{
    if(v<pauseThreshold && runStart===null) runStart=i;
    if((v>=pauseThreshold || i===smooth.length-1) && runStart!==null){
      const end=i;
      if(end-runStart>=Math.max(2,Math.round(fpsApprox*.20))){
        phraseBreaks.push(Math.round((runStart+end)/2));
      }
      runStart=null;
    }
  });
  const boundaries=[0,...phraseBreaks.filter(i=>i>2&&i<feats.length-3),feats.length-1];
  const phraseCount=Math.max(1,boundaries.length-1);
  const articulation=clamp(Math.min(phraseCount,8)/8*55 + contrast*.25 + diversity*.20);

  const complexity=clamp(
    diversity*.24 + levelVar*.16 + spatialVariation*.16 +
    articulation*.18 + densityScore*.14 + contrast*.12
  );

  // Timeline agregada ~1s
  const timeline=[];
  for(let i=0;i<feats.length;i+=win){
    const s=feats.slice(i,i+win);
    const t=frames[Math.min(frames.length-1,i)]?.time ?? 0;
    timeline.push({
      time:+t.toFixed(1),
      level:+mean(s.map(levelOf)).toFixed(2),
      density:+clamp(mean(s.map(x=>x.motion))*60).toFixed(1)
    });
  }

  const phrases=[];
  for(let i=0;i<boundaries.length-1;i++){
    const a=boundaries[i],b=boundaries[i+1];
    const start=frames[Math.min(a,frames.length-1)]?.time??0;
    const end=frames[Math.min(b,frames.length-1)]?.time??frames.at(-1).time;
    phrases.push({index:i+1,start,end,duration:Math.max(0,end-start)});
  }

  return {
    metrics:{
      diversidade:diversity,
      niveis:levelVar,
      espaco:spatialVariation,
      frases:articulation,
      densidade:densityScore,
      contraste:contrast,
      complexidade:complexity,
      repeticao:repetition
    },
    levels:{
      baixo:pct(levelCounts[0],levels.length),
      medio:pct(levelCounts[1],levels.length),
      alto:pct(levelCounts[2],levels.length)
    },
    timeline,phrases, fpsApprox,
    samples:feats.length
  };
}

function renderProfile(a){
  const ctx=$('compositionProfileChart');
  if(profileChart)profileChart.destroy();
  const M=a.metrics;
  const labels=['Diversidade','Variação de níveis','Variação espacial','Articulação de frases','Densidade','Contraste'];
  const values=[M.diversidade,M.niveis,M.espaco,M.frases,M.densidade,M.contraste];
  profileChart=new Chart(ctx,{
    type:'bar',
    data:{labels,datasets:[{label:'Índice',data:values,backgroundColor:'rgba(111,66,193,.35)',borderColor:'#FA33A1',borderWidth:1.5,borderRadius:6}]},
    options:{
      responsive:true,maintainAspectRatio:false,indexAxis:'y',
      scales:{
        x:{min:0,max:100,ticks:{color:'#b0b3cc'},grid:{color:'rgba(223,224,242,.06)'}},
        y:{ticks:{color:'#DFE0F2'},grid:{display:false}}
      },
      plugins:{
        legend:{display:false},
        tooltip:{callbacks:{label:c=>` ${c.raw.toFixed(1)} / 100`}}
      }
    }
  });

  $('profileLabel').textContent =
    M.complexidade>=70?'Composição de alta variedade':
    M.complexidade>=45?'Composição moderadamente variada':'Composição concentrada';

  const strongest=labels[values.indexOf(Math.max(...values))];
  const weakest=labels[values.indexOf(Math.min(...values))];
  $('profileSummary').innerHTML=`
    <div class="composition-summary-line"><strong>Ponto mais presente:</strong> ${strongest}.</div>
    <div class="composition-summary-line"><strong>Maior oportunidade:</strong> ${weakest}.</div>
    <div class="composition-summary-line"><strong>Índice geral de complexidade:</strong> ${M.complexidade.toFixed(0)} / 100.</div>`;
}

function renderHeights(a){
  const entries=[['Baixo',a.levels.baixo],['Médio',a.levels.medio],['Alto',a.levels.alto]];
  $('heightCards').innerHTML=entries.map(([n,v])=>`
    <div class="composition-height-card"><b>${v.toFixed(0)}%</b><span>${n}</span></div>`).join('');
}

function renderTimeline(a){
  if(timelineChart)timelineChart.destroy();
  timelineChart=new Chart($('compositionTimelineChart'),{
    type:'line',
    data:{
      labels:a.timeline.map(p=>`${p.time.toFixed(1)}s`),
      datasets:[
        {label:'Nível corporal',data:a.timeline.map(p=>p.level),borderColor:'#FA33A1',backgroundColor:'rgba(250,51,161,.12)',stepped:true,tension:0,pointRadius:1,yAxisID:'y'},
        {label:'Densidade',data:a.timeline.map(p=>p.density),borderColor:'#6f42c1',backgroundColor:'rgba(111,66,193,.10)',tension:.3,pointRadius:1,yAxisID:'y1'}
      ]
    },
    options:{
      responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      scales:{
        x:{ticks:{color:'#b0b3cc',maxTicksLimit:8},grid:{color:'rgba(223,224,242,.05)'}},
        y:{min:0,max:2,ticks:{color:'#b0b3cc',callback:v=>['Baixo','Médio','Alto'][v]??''},grid:{color:'rgba(223,224,242,.05)'}},
        y1:{min:0,max:100,position:'right',ticks:{color:'#b0b3cc',callback:v=>`${v}`},grid:{drawOnChartArea:false}}
      },
      plugins:{legend:{labels:{color:'#DFE0F2'}}}
    }
  });

  $('phraseCards').innerHTML=a.phrases.slice(0,8).map(p=>`
    <div class="composition-phrase-card">
      <b>Frase ${String(p.index).padStart(2,'0')}</b>
      <small>${p.start.toFixed(1)}s – ${p.end.toFixed(1)}s · ${p.duration.toFixed(1)}s</small>
    </div>`).join('');
}

function qualityWord(v){ return v>=70?'forte':v>=45?'moderada':'contida'; }

function renderFeedback(a,mode=feedbackMode){
  const M=a.metrics;
  const entries=[
    ['diversidade','diversidade de movimentos',M.diversidade],
    ['niveis','variação de níveis',M.niveis],
    ['espaco','variação espacial',M.espaco],
    ['frases','articulação entre frases',M.frases],
    ['densidade','densidade coreográfica',M.densidade],
    ['contraste','contraste',M.contraste]
  ].sort((x,y)=>x[2]-y[2]);
  const weakest=entries[0], strongest=entries.at(-1);

  let html='';
  if(mode==='simplificado'){
    html=`
      <div class="composition-feedback-block"><h4>Leitura geral</h4>
        <p>A composição apresenta <strong>${qualityWord(M.complexidade)}</strong> variedade estrutural. O recurso mais evidente é <strong>${strongest[1]}</strong>; o ponto que mais pode ampliar a sensação de desenvolvimento é <strong>${weakest[1]}</strong>.</p>
      </div>
      <div class="composition-feedback-block"><h4>Como ler os níveis</h4>
        <p>O trecho permanece ${a.levels.medio>=55?'principalmente no nível médio':'distribuído entre diferentes alturas'}. Baixo ${a.levels.baixo.toFixed(0)}%, médio ${a.levels.medio.toFixed(0)}% e alto ${a.levels.alto.toFixed(0)}%.</p>
      </div>`;
  }else if(mode==='especialista'){
    html=`
      <div class="composition-feedback-block"><h4>Índices</h4><ul>
        ${entries.map(e=>`<li>${e[1]}: <strong>${e[2].toFixed(1)}/100</strong></li>`).join('')}
        <li>complexidade composta: <strong>${M.complexidade.toFixed(1)}/100</strong></li>
        <li>repetição estimada entre janelas: <strong>${M.repeticao.toFixed(1)}/100</strong></li>
        <li>frases estimadas: <strong>${a.phrases.length}</strong></li>
      </ul></div>
      <div class="composition-feedback-block"><h4>Interpretação</h4>
        <p>Os índices combinam variação cinemática, ocupação espacial, alternância de níveis, atividade temporal e separadores de frase derivados de vales de movimento. Servem como indicadores comparativos dentro do próprio sistema.</p>
      </div>`;
  }else{
    const tips=[];
    if(M.niveis<55) tips.push('Escolha uma frase e reconstrua-a em três versões: baixa, média e alta. Depois combine duas delas no mesmo trecho.');
    if(M.espaco<55) tips.push('Repita a mesma frase deslocando o centro do corpo para regiões diferentes do espaço, sem aumentar a quantidade de passos.');
    if(M.diversidade<55) tips.push('Crie uma variação da frase trocando apenas uma família de ação: direção, amplitude, forma ou articulação.');
    if(M.frases<55) tips.push('Marque claramente início, desenvolvimento e fechamento de duas frases; experimente uma transição contínua e outra abrupta.');
    if(M.contraste<55) tips.push('Escolha dois momentos e torne-os deliberadamente opostos em densidade, nível ou amplitude.');
    if(M.densidade>78) tips.push('Insira uma pausa ou zona de menor atividade para criar respiro e aumentar contraste.');
    if(!tips.length) tips.push('A composição está relativamente equilibrada. Refine transições e preserve os contrastes já presentes.');
    html=`
      <div class="composition-feedback-block"><h4>Prioridade</h4>
        <p>Comece por <strong>${weakest[1]}</strong>. Trabalhe uma variável por vez e compare o resultado antes/depois.</p>
      </div>
      <div class="composition-feedback-block"><h4>Dicas de composição</h4><ul>${tips.map(t=>`<li>${t}</li>`).join('')}</ul></div>
      <div class="composition-feedback-block"><h4>Como progredir</h4>
        <p>Faça uma versão curta da alteração, grave novamente e compare o novo Perfil Coreográfico. O objetivo não é maximizar todos os índices, e sim alinhar as escolhas à intenção da obra.</p>
      </div>`;
  }
  $('compositionFeedback').innerHTML=html;
}

async function processVideo(){
  if(!video.src){setStatus('Selecione um vídeo primeiro.');return}
  processBtn.disabled=true; results.hidden=true; feedbackSection.hidden=true; setProgress(0);
  setStatus('Preparando leitura corporal…');

  try{
    await initLandmarker();
    syncCanvas();
    frames=[];
    const duration=video.duration;
    const targetFps=Math.min(12,Math.max(6,Math.round((duration>90)?8:12)));
    const dt=1/targetFps;
    const total=Math.floor(duration/dt)+1;
    let prev=null;

    for(let i=0;i<total;i++){
      const t=Math.min(duration-.001,i*dt);
      video.currentTime=t;
      await new Promise(r=>{
        const done=()=>{video.removeEventListener('seeked',done);r()};
        video.addEventListener('seeked',done,{once:true});
        setTimeout(done,250);
      });
      const res=landmarker.detectForVideo(video,i+1);
      const kp=res.landmarks?.[0];
      if(kp){
        const feature=featureFrom(kp,prev,dt);
        frames.push({time:t,kp,feature});
        prev=kp;
        drawPose(kp);
      }
      if(i%2===0)setProgress((i+1)/total*100);
    }

    const a=analyzeComposition(frames);
    if(!a) throw new Error('Poucos frames válidos para construir a análise.');

    lastAnalysis=a;
    renderProfile(a); renderHeights(a); renderTimeline(a); renderFeedback(a);
    sampleInfo.textContent=`${a.samples} amostras válidas`;
    results.hidden=false; feedbackSection.hidden=false;
    setProgress(100);
    setStatus('Análise concluída. Comece pelo Perfil Coreográfico e depois veja a timeline.');
    results.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(err){
    console.error('[composition]',err);
    setStatus(`Não foi possível concluir: ${err.message}`);
  }finally{
    processBtn.disabled=false;
  }
}

videoInput.addEventListener('change',()=>{
  const f=videoInput.files?.[0];
  if(!f)return;
  if(video.src)URL.revokeObjectURL(video.src);
  video.src=URL.createObjectURL(f);
  fileName.textContent=f.name;
  setStatus('Carregando vídeo…');
  video.onloadedmetadata=()=>{
    syncCanvas();
    processBtn.disabled=false;
    setStatus(`Vídeo pronto · ${video.duration.toFixed(1)}s.`);
  };
});

processBtn.addEventListener('click',processVideo);
resetBtn.addEventListener('click',()=>{
  if(video.src)URL.revokeObjectURL(video.src);
  video.removeAttribute('src'); video.load(); canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
  videoInput.value=''; fileName.textContent='Escolher vídeo'; frames=[]; lastAnalysis=null;
  results.hidden=true; feedbackSection.hidden=true; sampleInfo.textContent='Sem análise'; setProgress(0); setStatus('Aguardando um vídeo.');
  processBtn.disabled=true;
  profileChart?.destroy();timelineChart?.destroy();profileChart=timelineChart=null;
});

document.addEventListener('click',e=>{
  const b=e.target.closest('[data-composition-mode]');
  if(!b)return;
  feedbackMode=b.dataset.compositionMode;
  document.querySelectorAll('[data-composition-mode]').forEach(x=>{
    const on=x===b;x.classList.toggle('is-active',on);x.setAttribute('aria-pressed',String(on));
  });
  if(lastAnalysis)renderFeedback(lastAnalysis,feedbackMode);
});

// Tema compatível com os demais apps UDX.
(function initTheme(){
  const saved=localStorage.getItem('theme');
  const system=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';
  document.documentElement.setAttribute('data-bs-theme',saved||system);
})();
