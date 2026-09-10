(() => {
'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  ctx:null, buffer:null, file:null, analysis:null, source:null, running:false,
  startAt:0, raf:0, beatIndex:0, lastVisual:-1,
  hits:0, tapErrors:[], streak:0, tappedBeats:new Set(), clickTimers:[]
};

function setProgress(v, text){
  $('progressFill').style.width = `${Math.max(0,Math.min(100,v))}%`;
  if(text) $('analysisStatus').textContent = text;
}
function fmtPct(v){ return `${Math.round(v*100)}%`; }
function clamp(v,a,b){ return Math.max(a,Math.min(b,v)); }

async function ensureCtx(){
  if(!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if(state.ctx.state === 'suspended') await state.ctx.resume();
}

function downmix(buffer){
  const out = new Float32Array(buffer.length);
  for(let ch=0; ch<buffer.numberOfChannels; ch++){
    const d = buffer.getChannelData(ch);
    for(let i=0;i<d.length;i++) out[i] += d[i]/buffer.numberOfChannels;
  }
  return out;
}

function rmsNovelty(samples, sr){
  const frame = Math.max(256, Math.round(sr*0.023));
  const hop = Math.max(128, Math.round(sr*0.0115));
  const n = Math.max(1, Math.floor((samples.length-frame)/hop));
  const energy = new Float32Array(n);
  for(let f=0;f<n;f++){
    const s = f*hop;
    let e=0;
    for(let i=0;i<frame;i++){ const x=samples[s+i]||0; e += x*x; }
    energy[f]=Math.sqrt(e/frame);
  }
  const novelty = new Float32Array(n);
  let mean=0;
  for(let i=1;i<n;i++){
    const d=Math.max(0, energy[i]-energy[i-1]);
    novelty[i]=Math.sqrt(d);
    mean+=novelty[i];
  }
  mean/=Math.max(1,n-1);
  let variance=0;
  for(const v of novelty) variance+=(v-mean)*(v-mean);
  const sd=Math.sqrt(variance/Math.max(1,n-1))||1;
  for(let i=0;i<n;i++) novelty[i]=Math.max(0,(novelty[i]-mean*0.7)/sd);
  return {novelty, hopSec:hop/sr};
}

function autocorrAt(arr, lag){
  let a=0,aa=0,bb=0;
  for(let i=lag;i<arr.length;i++){
    const x=arr[i], y=arr[i-lag];
    a+=x*y; aa+=x*x; bb+=y*y;
  }
  return a / (Math.sqrt(aa*bb)+1e-9);
}

function estimateTempo(novelty, hopSec){
  const minBpm=60, maxBpm=180;
  let candidates=[];
  for(let bpm=minBpm;bpm<=maxBpm;bpm+=0.25){
    const lag=Math.round((60/bpm)/hopSec);
    const score=autocorrAt(novelty,lag);
    candidates.push({bpm,score,lag});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const best=candidates[0];

  // Penaliza múltiplos/duplos quando praticamente equivalentes e prefere pulso pedagógico moderado.
  const neighbors=[best];
  for(const factor of [0.5,2]){
    const bpm=best.bpm*factor;
    if(bpm>=minBpm && bpm<=maxBpm){
      const lag=Math.round((60/bpm)/hopSec);
      neighbors.push({bpm,score:autocorrAt(novelty,lag),lag});
    }
  }
  neighbors.sort((a,b)=>{
    const sa=a.score - Math.abs(a.bpm-105)*0.0008;
    const sb=b.score - Math.abs(b.bpm-105)*0.0008;
    return sb-sa;
  });
  return {best:neighbors[0], candidates:candidates.slice(0,8)};
}

function phaseScore(novelty, hopSec, intervalSec, phase){
  let sum=0,count=0;
  const duration=novelty.length*hopSec;
  for(let t=phase;t<duration;t+=intervalSec){
    const idx=Math.round(t/hopSec);
    let local=0;
    for(let k=-1;k<=1;k++) local=Math.max(local, novelty[idx+k]||0);
    sum+=local; count++;
  }
  return count?sum/count:0;
}

function estimatePhase(novelty, hopSec, bpm){
  const interval=60/bpm;
  let best={phase:0,score:-Infinity};
  const steps=72;
  for(let i=0;i<steps;i++){
    const phase=interval*(i/steps);
    const score=phaseScore(novelty,hopSec,interval,phase);
    if(score>best.score) best={phase,score};
  }
  return best;
}

function localPeakTime(novelty, hopSec, expected, windowSec){
  const center=Math.round(expected/hopSec);
  const radius=Math.max(1,Math.round(windowSec/hopSec));
  let bestIdx=center, best=-Infinity;
  for(let i=center-radius;i<=center+radius;i++){
    const v=novelty[i]||0;
    if(v>best){best=v;bestIdx=i;}
  }
  return {time:bestIdx*hopSec, strength:Math.max(0,best)};
}

function buildBeatGrid(novelty, hopSec, bpm, phase, duration){
  const interval=60/bpm;
  const beats=[];
  const search=Math.min(0.030, interval*0.045);
  let corrections=[];
  for(let t=phase;t<duration;t+=interval){
    const peak=localPeakTime(novelty,hopSec,t,search);
    const delta=clamp(peak.time-t,-0.018,0.018);
    corrections.push(delta);
    beats.push(t + delta*0.35); // correção deliberadamente leve
  }

  // Remove micro-oscilação: suavização em 5 pontos, preservando a métrica.
  const smoothed=beats.map((v,i)=>{
    let s=0,w=0;
    for(let k=-2;k<=2;k++){
      const j=i+k;
      if(j>=0&&j<beats.length){ const ww=3-Math.abs(k); s+=beats[j]*ww; w+=ww; }
    }
    return s/w;
  });

  // Reancora à reta métrica para impedir drift e “perseguição” de transientes.
  const residuals=smoothed.map((v,i)=>v-(phase+i*interval));
  const sorted=[...residuals].sort((a,b)=>a-b);
  const median=sorted[Math.floor(sorted.length/2)]||0;
  const final=smoothed.map((v,i)=>{
    const metric=phase+i*interval+median;
    return metric + clamp(v-metric,-0.010,0.010)*0.4;
  });

  const absCorr=corrections.map(Math.abs);
  const meanCorr=absCorr.reduce((a,b)=>a+b,0)/Math.max(1,absCorr.length);
  return {beats:final, interval, meanCorr};
}

function stabilityFromGrid(beats){
  if(beats.length<4) return 0;
  const ints=[];
  for(let i=1;i<beats.length;i++) ints.push(beats[i]-beats[i-1]);
  const mean=ints.reduce((a,b)=>a+b,0)/ints.length;
  const variance=ints.reduce((a,b)=>a+(b-mean)**2,0)/ints.length;
  const cv=Math.sqrt(variance)/(mean||1);
  return clamp(1-cv*8,0,1);
}

async function analyze(){
  await ensureCtx();
  const ab=await state.file.arrayBuffer();
  setProgress(12,'Decodificando áudio…');
  state.buffer=await state.ctx.decodeAudioData(ab.slice(0));
  const mono=downmix(state.buffer);
  setProgress(32,'Extraindo indícios de pulso…');
  await new Promise(r=>setTimeout(r,20));

  const {novelty,hopSec}=rmsNovelty(mono,state.buffer.sampleRate);
  setProgress(55,'Estimando periodicidade…');
  const tempo=estimateTempo(novelty,hopSec);
  const bpm=tempo.best.bpm;
  const phase=estimatePhase(novelty,hopSec,bpm);
  setProgress(74,'Estabilizando a grade métrica…');
  const grid=buildBeatGrid(novelty,hopSec,bpm,phase.phase,state.buffer.duration);

  const stability=stabilityFromGrid(grid.beats);
  const tempoConfidence=clamp((tempo.best.score+0.15)/0.85,0,1);
  const phaseConfidence=clamp(phase.score/3.2,0,1);
  const confidence=clamp(tempoConfidence*0.72+phaseConfidence*0.28,0,1);

  state.analysis={
    bpm, beats:grid.beats, interval:grid.interval,
    confidence, stability, duration:state.buffer.duration,
    candidates:tempo.candidates, meanCorrection:grid.meanCorr
  };
  setProgress(100,'Padrão rítmico simplificado pronto.');
  renderAnalysis();
}

function renderAnalysis(){
  const a=state.analysis;
  $('bpm').textContent=a.bpm.toFixed(1);
  $('confidence').textContent=fmtPct(a.confidence);
  $('stability').textContent=fmtPct(a.stability);
  $('interval').textContent=`${Math.round(a.interval*1000)} ms`;

  let level='moderado';
  if(a.bpm<85) level='mais espaçado';
  else if(a.bpm>135) level='mais rápido';

  $('pedagogy').innerHTML=`
    <h3>Leitura pedagógica</h3>
    <p>
      O pulso estimado está em <strong>${a.bpm.toFixed(1)} BPM</strong>, com intervalo de
      aproximadamente <strong>${Math.round(a.interval*1000)} ms</strong> entre pulsos.
      Para estudo, acompanhe a música como uma sequência <strong>${level}</strong> de
      <strong>1 2 3 4 | 5 6 7 8</strong>. A grade exibida é deliberadamente simplificada:
      transientes secundários não são tratados como novos pulsos.
    </p>`;
  $('playBtn').disabled=false;
  $('tapBtn').disabled=false;
  $('stopBtn').disabled=false;
  buildCountGrid();
}

function buildCountGrid(){
  $('countGrid').innerHTML='';
  for(let i=1;i<=8;i++){
    const el=document.createElement('div');
    el.className='beat';
    el.id=`beat-${i}`;
    el.innerHTML=`<span>${i}</span>${i<8?'<span class="sub">e</span>':''}`;
    $('countGrid').appendChild(el);
  }
  $('countGrid').classList.toggle('show-sub',$('subdivisionToggle').checked);
}

function flashBeat(n){
  if(state.lastVisual>0) $(`beat-${state.lastVisual}`)?.classList.remove('active');
  $(`beat-${n}`)?.classList.add('active');
  state.lastVisual=n;
}

function scheduleClick(when, accent){
  if(!$('clickToggle').checked) return;
  const o=state.ctx.createOscillator(), g=state.ctx.createGain();
  o.frequency.value=accent?1350:950;
  g.gain.setValueAtTime(accent?.12:.07,when);
  g.gain.exponentialRampToValueAtTime(.001,when+.045);
  o.connect(g);g.connect(state.ctx.destination);o.start(when);o.stop(when+.05);
}

async function start(){
  if(!state.analysis || state.running) return;
  await ensureCtx();
  stop();
  state.running=true; state.beatIndex=0; state.lastVisual=-1;
  state.hits=0;state.tapErrors=[];state.streak=0;state.tappedBeats.clear();
  updateTapStats();

  const src=state.ctx.createBufferSource();
  src.buffer=state.buffer;
  src.connect(state.ctx.destination);
  state.startAt=state.ctx.currentTime+0.08;
  src.start(state.startAt);
  state.source=src;

  for(let i=0;i<state.analysis.beats.length;i++){
    const t=state.startAt+state.analysis.beats[i];
    scheduleClick(t,(i%4)===0);
  }
  state.raf=requestAnimationFrame(loop);
}

function stop(){
  if(state.source){try{state.source.stop()}catch(_){ } state.source=null;}
  state.running=false;
  cancelAnimationFrame(state.raf);
  if(state.lastVisual>0) $(`beat-${state.lastVisual}`)?.classList.remove('active');
  state.lastVisual=-1;
  $('timelineFill').style.width='0%';
}

function loop(){
  if(!state.running) return;
  const elapsed=state.ctx.currentTime-state.startAt;
  const beats=state.analysis.beats;

  while(state.beatIndex<beats.length && elapsed+0.004>=beats[state.beatIndex]){
    flashBeat((state.beatIndex%8)+1);
    state.beatIndex++;
  }

  $('timelineFill').style.width=`${clamp(elapsed/state.analysis.duration,0,1)*100}%`;
  if(elapsed>=state.analysis.duration){ stop(); return; }
  state.raf=requestAnimationFrame(loop);
}

function nearestBeatError(elapsed){
  const beats=state.analysis.beats;
  let best=-1,d=Infinity;
  const approx=Math.round(elapsed/state.analysis.interval);
  for(let i=Math.max(0,approx-2);i<=Math.min(beats.length-1,approx+2);i++){
    const diff=Math.abs(elapsed-beats[i]);
    if(diff<d){d=diff;best=i;}
  }
  return {index:best,error:d};
}

function tap(){
  if(!state.running) return;
  const elapsed=state.ctx.currentTime-state.startAt;
  const {index,error}=nearestBeatError(elapsed);
  if(index<0 || state.tappedBeats.has(index)) return;
  const window=Math.min(.18,state.analysis.interval*.28);
  if(error<=window){
    state.tappedBeats.add(index);
    state.hits++;state.streak++;
    state.tapErrors.push(error);
  }else{
    state.streak=0;
  }
  updateTapStats();
}

function updateTapStats(){
  $('hits').textContent=state.hits;
  $('streak').textContent=state.streak;
  $('avgError').textContent=state.tapErrors.length
    ? `${Math.round(state.tapErrors.reduce((a,b)=>a+b,0)/state.tapErrors.length*1000)} ms`
    : '—';
}

$('audioFile').addEventListener('change', async e=>{
  const f=e.target.files?.[0];
  if(!f) return;
  stop();
  state.file=f;
  $('fileName').textContent=f.name;
  $('playBtn').disabled=true;$('tapBtn').disabled=true;
  setProgress(4,'Preparando análise…');
  try{ await analyze(); }
  catch(err){
    console.error(err);
    setProgress(0,`Falha ao analisar: ${err?.message||err}`);
  }
});

$('playBtn').addEventListener('click',start);
$('stopBtn').addEventListener('click',stop);
$('tapBtn').addEventListener('click',tap);
$('subdivisionToggle').addEventListener('change',()=>buildCountGrid());
$('themeBtn').addEventListener('click',()=>document.body.classList.toggle('light'));
document.addEventListener('keydown',e=>{
  if(e.code==='Space'){
    e.preventDefault();
    if(state.running) tap();
  }
});

buildCountGrid();
})();
