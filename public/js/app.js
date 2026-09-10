(() => {
'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  ctx:null, buffer:null, file:null, analysis:null, source:null, running:false,
  startAt:0, raf:0, beatIndex:0, lastVisual:-1,
  hits:0, tapErrors:[], streak:0, tappedBeats:new Set(),
  sync:null,
  clickIndex:0,
  lastRafTs:0,
  rafIntervals:[],
  visualLeadSec:0,
  fingerprint:null,
  savedProfile:null,
  playbackPass:1,
  syncObservations:[],
  visualRenderErrors:[],
  wakeLock:null
};

const CFG = {
  minBpm: 48,
  maxBpm: 210,
  bpmStep: 0.25,
  frameSec: 0.023,
  hopSec: 0.0115,
  segmentSec: 12,
  peakWindowMs: 55,
  maxLocalCorrectionMs: 32,
  tempoAdapt: 0.10,
  maxIntervalChange: 0.025,
  cycleCandidates: [2,3,4,6,8],

  // Sincronização hierárquica
  syncLookaheadSec: 0.12,
  visualCommitSec: 0.085,
  maxRuntimeErrorSec: 0.055,
  maxTrackOffsetSec: 0.060,

  // Offset inicial é pré-calculado antes do play.
  preCalibrateBeats: 24,
  minPreCalibrationSamples: 7,

  // Ajustes aplicados aos marcadores são limitados e só mudam entre beats.
  maxOffsetApplyStepSec: 0.0030,
  maxDriftApplyStepSec: 0.00025,

  // Drift só é corrigido quando há tendência persistente.
  driftWindowBeats: 14,
  driftMinSamples: 9,
  driftConfidenceThreshold: 0.86,
  driftSlopeThresholdSecPerBeat: 0.0012,
  maxDriftCorrectionSec: 0.030,
  maxDriftStepSec: 0.00018,

  // Latência visual é calibrada e congelada.
  visualCalibrationFrames: 90,
  visualRecalibrationThresholdMs: 3.5,

  lockResidualSec: 0.014,
  lockConfidence: 0.78,

  // Aprendizado persistente entre reproduções
  profileVersion: 1,
  anchorEveryBeats: 8,
  maxLearnedCorrectionSec: 0.028,
  minObservationsToSave: 8,
  maxAnchors: 96
};


const SyncProfileDB = {
  db:null,
  async open(){
    if(this.db)return this.db;
    this.db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('ritmo-pedagogico-sync',1);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains('profiles')){
          db.createObjectStore('profiles',{keyPath:'fingerprint'});
        }
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    return this.db;
  },
  async get(fingerprint){
    try{
      const db=await this.open();
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('profiles','readonly');
        const req=tx.objectStore('profiles').get(fingerprint);
        req.onsuccess=()=>resolve(req.result||null);
        req.onerror=()=>reject(req.error);
      });
    }catch(e){
      console.warn('IndexedDB indisponível:',e);
      return null;
    }
  },
  async put(profile){
    try{
      const db=await this.open();
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('profiles','readwrite');
        tx.objectStore('profiles').put(profile);
        tx.oncomplete=()=>resolve(true);
        tx.onerror=()=>reject(tx.error);
      });
    }catch(e){
      console.warn('Falha ao salvar perfil:',e);
      return false;
    }
  },
  async remove(fingerprint){
    try{
      const db=await this.open();
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('profiles','readwrite');
        tx.objectStore('profiles').delete(fingerprint);
        tx.oncomplete=()=>resolve(true);
        tx.onerror=()=>reject(tx.error);
      });
    }catch(e){ return false; }
  }
};

async function fingerprintArrayBuffer(ab){
  // SHA-256 em HTTPS/localhost. Em HTTP de rede local usa fallback determinístico.
  if(globalThis.crypto?.subtle){
    try{
      const digest=await crypto.subtle.digest('SHA-256',ab.slice(0));
      return Array.from(new Uint8Array(digest))
        .map(b=>b.toString(16).padStart(2,'0')).join('');
    }catch(_){}
  }

  const bytes=new Uint8Array(ab);
  let h1=2166136261>>>0,h2=0x9e3779b9>>>0;
  const step=Math.max(1,Math.floor(bytes.length/250000));
  for(let i=0;i<bytes.length;i+=step){
    const b=bytes[i];
    h1^=b; h1=Math.imul(h1,16777619)>>>0;
    h2^=(b+i)&255; h2=Math.imul(h2,2246822519)>>>0;
  }
  return `fnv-${bytes.length}-${h1.toString(16)}${h2.toString(16)}`;
}

function environmentSignature(){
  const nav=navigator;
  return {
    platform:nav.userAgentData?.platform||nav.platform||'unknown',
    mobile:!!nav.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent),
    pixelRatio:Number(globalThis.devicePixelRatio||1),
    screenW:screen?.width||0,
    screenH:screen?.height||0
  };
}

function environmentCompatible(saved,current){
  if(!saved || !current)return false;
  if(saved.mobile!==current.mobile)return false;
  const pr=Math.abs((saved.pixelRatio||1)-(current.pixelRatio||1));
  return pr<=0.6;
}

function profileCorrectionAt(profile,time){
  const anchors=profile?.track?.anchors;
  if(!Array.isArray(anchors)||!anchors.length)return 0;
  if(time<=anchors[0].time)return anchors[0].correctionSec||0;
  const last=anchors[anchors.length-1];
  if(time>=last.time)return last.correctionSec||0;

  let lo=0,hi=anchors.length-1;
  while(lo+1<hi){
    const m=(lo+hi)>>1;
    if(anchors[m].time<=time)lo=m;else hi=m;
  }
  const a=anchors[lo],b=anchors[hi];
  const span=Math.max(1e-6,b.time-a.time);
  const u=clamp((time-a.time)/span,0,1);
  return (a.correctionSec||0)*(1-u)+(b.correctionSec||0)*u;
}

function buildCorrectionAnchors(observations){
  const valid=observations.filter(o=>o.reliable && Number.isFinite(o.errorSec));
  if(valid.length<CFG.minObservationsToSave)return [];

  const anchors=[];
  for(let start=0;start<valid.length;start+=CFG.anchorEveryBeats){
    const chunk=valid.slice(start,start+CFG.anchorEveryBeats);
    if(chunk.length<3)continue;
    const time=median(chunk.map(o=>o.baseTime));
    const correction=clamp(
      median(chunk.map(o=>o.errorSec)),
      -CFG.maxLearnedCorrectionSec,
      CFG.maxLearnedCorrectionSec
    );
    anchors.push({time,correctionSec:correction});
    if(anchors.length>=CFG.maxAnchors)break;
  }

  // Suavização entre âncoras para não reproduzir ruído da primeira passagem.
  return anchors.map((a,i)=>{
    const vals=[];
    for(let k=Math.max(0,i-1);k<=Math.min(anchors.length-1,i+1);k++){
      vals.push(anchors[k].correctionSec);
    }
    return {time:a.time,correctionSec:median(vals)};
  });
}

async function saveLearnedProfile(reason='stop'){
  if(!state.fingerprint || !state.analysis)return false;
  if(state.syncObservations.length<CFG.minObservationsToSave &&
     state.visualRenderErrors.length<CFG.minObservationsToSave)return false;

  const anchors=buildCorrectionAnchors(state.syncObservations);
  const visualBias=state.visualRenderErrors.length
    ? clamp(median(state.visualRenderErrors),-.035,.035)
    : 0;

  const previous=state.savedProfile;
  const profile={
    fingerprint:state.fingerprint,
    version:CFG.profileVersion,
    updatedAt:Date.now(),
    reason,
    audio:{
      duration:state.analysis.duration,
      sampleRate:state.buffer?.sampleRate||0,
      bpm:state.analysis.bpm,
      interval:state.analysis.interval
    },
    track:{
      globalOffsetSec:state.sync?.trackOffsetAppliedSec||0,
      driftSec:state.sync?.driftAppliedSec||0,
      anchors:anchors.length?anchors:(previous?.track?.anchors||[])
    },
    device:{
      environment:environmentSignature(),
      audioLatencySec:estimatedAudioLatency(),
      visualLatencySec:state.sync?.visualLatencySec||estimatedVisualLatency(),
      renderBiasSec:visualBias || previous?.device?.renderBiasSec || 0
    },
    quality:{
      observations:state.syncObservations.length,
      visualSamples:state.visualRenderErrors.length,
      accepted:state.sync?.accepted||0,
      rejected:state.sync?.rejected||0,
      trackerConfidence:state.sync?.confidence||0
    },
    passes:(previous?.passes||0)+1
  };

  const ok=await SyncProfileDB.put(profile);
  if(ok){
    state.savedProfile=profile;
    state.playbackPass=profile.passes+1;
    renderProfileStatus();
  }
  return ok;
}

function renderProfileStatus(){
  const el=$('profileStatus');
  if(!el)return;

  if(!state.fingerprint){
    el.textContent='Perfil da faixa: —';
    el.className='profile-status';
    return;
  }

  if(state.savedProfile){
    const p=state.savedProfile;
    el.textContent=`Perfil da faixa carregado · ${p.passes||1} reprodução(ões) registrada(s) · próxima execução usa calibração aprendida.`;
    el.className='profile-status ready';
    $('resetProfileBtn').disabled=false;
  }else{
    el.textContent='Perfil da faixa: primeira reprodução será usada para aprender correções.';
    el.className='profile-status learning';
    $('resetProfileBtn').disabled=false;
  }
}

async function requestWakeLock(){
  if(!('wakeLock' in navigator))return;
  try{ state.wakeLock=await navigator.wakeLock.request('screen'); }
  catch(_){}
}

async function releaseWakeLock(){
  try{ await state.wakeLock?.release(); }catch(_){}
  state.wakeLock=null;
}

function setProgress(v,text){
  $('progressFill').style.width=`${Math.max(0,Math.min(100,v))}%`;
  if(text) $('analysisStatus').textContent=text;
}
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
function mean(a){return a.length?a.reduce((s,v)=>s+v,0)/a.length:0;}
function median(a){
  if(!a.length)return 0;
  const b=[...a].sort((x,y)=>x-y),m=Math.floor(b.length/2);
  return b.length%2?b[m]:(b[m-1]+b[m])/2;
}
function stdev(a){
  if(a.length<2)return 0;
  const m=mean(a);
  return Math.sqrt(mean(a.map(v=>(v-m)*(v-m))));
}
function fmtPct(v){return `${Math.round(clamp(v,0,1)*100)}%`;}

async function ensureCtx(){
  if(!state.ctx) state.ctx=new (window.AudioContext||window.webkitAudioContext)();
  if(state.ctx.state==='suspended') await state.ctx.resume();
}

function downmix(buffer){
  const out=new Float32Array(buffer.length);
  for(let c=0;c<buffer.numberOfChannels;c++){
    const d=buffer.getChannelData(c);
    for(let i=0;i<d.length;i++) out[i]+=d[i]/buffer.numberOfChannels;
  }
  return out;
}

/* ------------------------------------------------------------------
   EXTRAÇÃO MULTIBANDA
   O sistema não tenta "classificar instrumentos". As bandas servem só
   para reduzir a dependência de um único tipo de ataque percussivo.
------------------------------------------------------------------ */
function onePoleAlpha(fc,sr){
  return 1-Math.exp(-2*Math.PI*fc/sr);
}
function buildBandSignals(samples,sr){
  const low=new Float32Array(samples.length);
  const lowMid=new Float32Array(samples.length);
  const aLow=onePoleAlpha(180,sr);
  const aMid=onePoleAlpha(2400,sr);
  let lpLow=0,lpMid=0;

  for(let i=0;i<samples.length;i++){
    const x=samples[i];
    lpLow += aLow*(x-lpLow);
    lpMid += aMid*(x-lpMid);
    low[i]=lpLow;
    lowMid[i]=lpMid;
  }

  const mid=new Float32Array(samples.length);
  const high=new Float32Array(samples.length);
  for(let i=0;i<samples.length;i++){
    mid[i]=lowMid[i]-low[i];
    high[i]=samples[i]-lowMid[i];
  }
  return {low,mid,high};
}

function frameRms(signal,start,len){
  let e=0;
  const end=Math.min(signal.length,start+len);
  for(let i=start;i<end;i++){const x=signal[i];e+=x*x;}
  return Math.sqrt(e/Math.max(1,end-start));
}

function robustNormalize(arr){
  const vals=Array.from(arr);
  const med=median(vals);
  const dev=vals.map(v=>Math.abs(v-med));
  const mad=median(dev)||1e-6;
  const out=new Float32Array(arr.length);
  for(let i=0;i<arr.length;i++){
    out[i]=Math.max(0,(arr[i]-med)/(mad*1.4826+1e-6));
  }
  return out;
}

function positiveFlux(energy){
  const out=new Float32Array(energy.length);
  for(let i=1;i<energy.length;i++){
    const prev=Math.log1p(energy[i-1]*20);
    const cur=Math.log1p(energy[i]*20);
    out[i]=Math.max(0,cur-prev);
  }
  return robustNormalize(out);
}

function extractOnsetEnvelope(samples,sr){
  const {low,mid,high}=buildBandSignals(samples,sr);
  const frame=Math.max(256,Math.round(sr*CFG.frameSec));
  const hop=Math.max(128,Math.round(sr*CFG.hopSec));
  const n=Math.max(1,Math.floor((samples.length-frame)/hop)+1);

  const eLow=new Float32Array(n),eMid=new Float32Array(n),eHigh=new Float32Array(n);
  for(let f=0;f<n;f++){
    const s=f*hop;
    eLow[f]=frameRms(low,s,frame);
    eMid[f]=frameRms(mid,s,frame);
    eHigh[f]=frameRms(high,s,frame);
  }

  const fLow=positiveFlux(eLow),fMid=positiveFlux(eMid),fHigh=positiveFlux(eHigh);

  // Peso adaptativo: uma banda com variação informativa recebe maior participação,
  // mas nenhuma banda pode dominar completamente o envelope.
  const infos=[stdev(Array.from(fLow)),stdev(Array.from(fMid)),stdev(Array.from(fHigh))];
  const total=infos.reduce((a,b)=>a+b,0)||1;
  const w=infos.map(v=>clamp(v/total,0.20,0.45));
  const ws=w.reduce((a,b)=>a+b,0);
  for(let i=0;i<w.length;i++)w[i]/=ws;

  const onset=new Float32Array(n);
  for(let i=0;i<n;i++){
    onset[i]=fLow[i]*w[0]+fMid[i]*w[1]+fHigh[i]*w[2];
  }

  // Suavização curta preserva ataques e reduz ruído frame-a-frame.
  const smooth=new Float32Array(n);
  for(let i=0;i<n;i++){
    smooth[i]=(onset[i-1]||0)*0.20+onset[i]*0.60+(onset[i+1]||0)*0.20;
  }

  return {onset:smooth, hopSec:hop/sr, bandWeights:w};
}

function autocorrAt(arr,lag,start=0,end=arr.length){
  lag=Math.max(1,Math.round(lag));
  let xy=0,xx=0,yy=0;
  const from=Math.max(start+lag,lag);
  const to=Math.min(end,arr.length);
  for(let i=from;i<to;i++){
    const x=arr[i],y=arr[i-lag];
    xy+=x*y;xx+=x*x;yy+=y*y;
  }
  return xy/(Math.sqrt(xx*yy)+1e-9);
}

function tempoScore(onset,hopSec,bpm,start=0,end=onset.length){
  const lag=(60/bpm)/hopSec;
  const l=Math.round(lag);
  const base=autocorrAt(onset,l,start,end);
  const double=autocorrAt(onset,Math.round(l*2),start,end);
  const half=l>=4?autocorrAt(onset,Math.round(l/2),start,end):0;

  // Comb score favorece periodicidade persistente, mas reduz a atração por
  // subdivisões muito fortes que geram double-time artificial.
  return base*0.68 + double*0.22 + half*0.10;
}

function estimateTempoRange(onset,hopSec,minBpm,maxBpm,start=0,end=onset.length){
  const candidates=[];
  for(let bpm=minBpm;bpm<=maxBpm;bpm+=CFG.bpmStep){
    candidates.push({bpm,score:tempoScore(onset,hopSec,bpm,start,end)});
  }
  candidates.sort((a,b)=>b.score-a.score);
  return candidates;
}

function phaseAlignment(onset,hopSec,bpm,phase,startTime=0,endTime=null){
  const interval=60/bpm;
  const duration=onset.length*hopSec;
  const end=endTime==null?duration:endTime;
  let sum=0,count=0;
  for(let t=Math.max(phase,startTime);t<end;t+=interval){
    const idx=Math.round(t/hopSec);
    let peak=0;
    for(let k=-2;k<=2;k++)peak=Math.max(peak,onset[idx+k]||0);
    sum+=peak;count++;
  }
  return count?sum/count:0;
}

function bestPhase(onset,hopSec,bpm,startTime=0,endTime=null){
  const interval=60/bpm;
  let best={phase:0,score:-Infinity};
  const steps=96;
  for(let i=0;i<steps;i++){
    const p=interval*i/steps;
    const s=phaseAlignment(onset,hopSec,bpm,p,startTime,endTime);
    if(s>best.score)best={phase:p,score:s};
  }
  return best;
}

function segmentTempoConsensus(onset,hopSec,globalBpm){
  const segmentFrames=Math.max(1,Math.round(CFG.segmentSec/hopSec));
  const local=[];
  for(let start=0;start<onset.length;start+=segmentFrames){
    const end=Math.min(onset.length,start+segmentFrames);
    if(end-start<segmentFrames*0.45)continue;
    const min=Math.max(CFG.minBpm,globalBpm*0.72);
    const max=Math.min(CFG.maxBpm,globalBpm*1.38);
    const cand=estimateTempoRange(onset,hopSec,min,max,start,end)[0];
    if(cand&&Number.isFinite(cand.bpm))local.push(cand.bpm);
  }
  if(!local.length)return {localBpms:[globalBpm],medianBpm:globalBpm,agreement:0.5,variation:0};

  // Resolve segmentos que caíram exatamente em half/double do consenso.
  let center=median(local);
  const normalized=local.map(b=>{
    let opts=[b,b*2,b/2].filter(x=>x>=CFG.minBpm&&x<=CFG.maxBpm);
    opts.sort((a,c)=>Math.abs(a-center)-Math.abs(c-center));
    return opts[0];
  });
  center=median(normalized);
  const spread=stdev(normalized);
  const variation=spread/(center||1);
  const agreement=clamp(1-variation*7,0,1);
  return {localBpms:normalized,medianBpm:center,agreement,variation};
}

function chooseTempo(onset,hopSec){
  const global=estimateTempoRange(onset,hopSec,CFG.minBpm,CFG.maxBpm);
  const top=global.slice(0,12);

  // Inclui explicitamente relações half/double dos melhores candidatos.
  const pool=new Map();
  for(const c of top){
    for(const factor of [0.5,1,2]){
      const bpm=c.bpm*factor;
      if(bpm>=CFG.minBpm&&bpm<=CFG.maxBpm){
        const key=(Math.round(bpm*4)/4).toFixed(2);
        if(!pool.has(key)) pool.set(key,{bpm:Number(key)});
      }
    }
  }

  const evaluated=[];
  for(const item of pool.values()){
    const bpm=item.bpm;
    const periodic=tempoScore(onset,hopSec,bpm);
    const phase=bestPhase(onset,hopSec,bpm);
    const seg=segmentTempoConsensus(onset,hopSec,bpm);
    const proximity=Math.exp(-Math.abs(seg.medianBpm-bpm)/Math.max(8,bpm*0.12));

    // Sem viés fixo para "105 BPM". O candidato vence por evidência do áudio.
    const score=periodic*0.52 + clamp(phase.score/3.5,0,1)*0.22 +
                seg.agreement*0.18 + proximity*0.08;
    evaluated.push({bpm,score,periodic,phase,segment:seg});
  }
  evaluated.sort((a,b)=>b.score-a.score);

  // Evita trocar por double/half quando as evidências são praticamente empatadas:
  // usa o consenso local como desempate.
  let best=evaluated[0];
  for(const c of evaluated.slice(1,6)){
    const ratio=c.bpm/best.bpm;
    const harmonic=Math.abs(ratio-2)<0.03||Math.abs(ratio-.5)<0.03;
    if(harmonic && Math.abs(c.score-best.score)<0.025){
      const dBest=Math.abs(best.bpm-best.segment.medianBpm);
      const dC=Math.abs(c.bpm-c.segment.medianBpm);
      if(dC<dBest)best=c;
    }
  }
  return {best,candidates:evaluated.slice(0,8)};
}

function localPeak(onset,hopSec,expected,windowSec){
  const center=Math.round(expected/hopSec);
  const radius=Math.max(1,Math.round(windowSec/hopSec));
  let bestIdx=center,best=-Infinity;
  for(let i=center-radius;i<=center+radius;i++){
    const v=onset[i]||0;
    // proximidade entra no score para reduzir saltos a transientes vizinhos
    const dist=Math.abs(i-center)/Math.max(1,radius);
    const s=v*(1-0.28*dist);
    if(s>best){best=s;bestIdx=i;}
  }
  return {time:bestIdx*hopSec,strength:Math.max(0,onset[bestIdx]||0)};
}

function beatSupportStats(onset,hopSec,beats){
  const strengths=[];
  for(const t of beats){
    const idx=Math.round(t/hopSec);
    let p=0;
    for(let k=-2;k<=2;k++)p=Math.max(p,onset[idx+k]||0);
    strengths.push(p);
  }
  const med=median(strengths);
  const supported=strengths.filter(v=>v>=Math.max(.35,med*.45)).length;
  return {strengths,ratio:supported/Math.max(1,strengths.length),medianStrength:med};
}

/* Rastreador causal/suave:
   - prevê o próximo pulso;
   - só usa onset local como correção limitada;
   - ajusta o intervalo lentamente;
   - não força grade perfeitamente reta em músicas com andamento variável. */
function trackBeats(onset,hopSec,bpm,phase,duration){
  let interval=60/bpm;
  let t=phase;
  const beats=[];
  const intervals=[];
  const corrections=[];
  const strengths=[];
  const maxCorrection=CFG.maxLocalCorrectionMs/1000;

  // Garante início dentro da faixa.
  while(t<0)t+=interval;
  while(t>interval)t-=interval;

  let prevAccepted=null;
  let guard=0;
  while(t<duration && guard++<20000){
    const window=Math.min(CFG.peakWindowMs/1000,interval*0.10);
    const peak=localPeak(onset,hopSec,t,window);
    const rawErr=peak.time-t;

    // Threshold relativo local.
    const idx=Math.round(t/hopSec);
    let neighborhood=[];
    const rr=Math.max(3,Math.round(.25/hopSec));
    for(let i=Math.max(0,idx-rr);i<=Math.min(onset.length-1,idx+rr);i++)neighborhood.push(onset[i]);
    const localMed=median(neighborhood);
    const reliable=peak.strength>=Math.max(.30,localMed*1.25);

    let correction=reliable?clamp(rawErr,-maxCorrection,maxCorrection):0;
    correction*=0.48; // a previsão métrica permanece dominante

    const actual=t+correction;
    beats.push(actual);
    corrections.push(correction);
    strengths.push(peak.strength);

    if(prevAccepted!=null){
      const observed=actual-prevAccepted;
      if(observed>interval*.70 && observed<interval*1.30){
        const desired=interval + (observed-interval)*CFG.tempoAdapt;
        const lo=interval*(1-CFG.maxIntervalChange);
        const hi=interval*(1+CFG.maxIntervalChange);
        interval=clamp(desired,lo,hi);
      }
      intervals.push(interval);
    }
    prevAccepted=actual;
    t += interval;
  }

  return {beats,intervals,corrections,strengths,centralInterval:median(intervals)||60/bpm};
}

function detectCycle(onset,hopSec,beats){
  if(beats.length<12)return {length:4,confidence:0.25,scores:[]};
  const support=beatSupportStats(onset,hopSec,beats).strengths;
  const globalMean=mean(support)||1;
  const scores=[];

  for(const len of CFG.cycleCandidates){
    if(beats.length<len*3)continue;
    const posMeans=[];
    for(let p=0;p<len;p++){
      const vals=[];
      for(let i=p;i<support.length;i+=len)vals.push(support[i]);
      posMeans.push(mean(vals));
    }

    // Mede repetibilidade da assinatura de acentos entre ciclos.
    const cycleVecs=[];
    for(let s=0;s+len<=support.length;s+=len){
      const v=support.slice(s,s+len);
      const vm=mean(v),vs=stdev(v)||1;
      cycleVecs.push(v.map(x=>(x-vm)/vs));
    }
    let similarity=0,pairs=0;
    for(let i=1;i<cycleVecs.length;i++){
      const a=cycleVecs[i-1],b=cycleVecs[i];
      let dot=0,aa=0,bb=0;
      for(let k=0;k<len;k++){dot+=a[k]*b[k];aa+=a[k]*a[k];bb+=b[k]*b[k];}
      similarity+=dot/(Math.sqrt(aa*bb)+1e-9);pairs++;
    }
    similarity=pairs?similarity/pairs:0;

    const accentContrast=(Math.max(...posMeans)-Math.min(...posMeans))/(globalMean+1e-9);
    const score=clamp((similarity+1)/2,0,1)*0.72 + clamp(accentContrast/1.2,0,1)*0.28;
    scores.push({length:len,score});
  }

  scores.sort((a,b)=>b.score-a.score);
  const best=scores[0]||{length:4,score:0};
  const second=scores[1]?.score||0;
  const confidence=clamp((best.score-second)*2.2+best.score*.45,0,1);

  // Se não há evidência clara, evita afirmar um ciclo exótico.
  if(confidence<0.42){
    const four=scores.find(s=>s.length===4);
    return {length:four?4:best.length,confidence,scores};
  }
  return {length:best.length,confidence,scores};
}

function stabilityFromIntervals(intervals){
  if(intervals.length<3)return 0;
  const m=median(intervals)||1;
  const mad=median(intervals.map(v=>Math.abs(v-m)));
  return clamp(1-(mad/m)*18,0,1);
}

function buildConfidence(tempo,tracked,onset,hopSec,cycle){
  const periodic=clamp((tempo.periodic+0.05)/0.65,0,1);
  const segment=tempo.segment.agreement;
  const beatSupport=beatSupportStats(onset,hopSec,tracked.beats).ratio;
  const stability=stabilityFromIntervals(tracked.intervals);
  // Ciclo tem peso pequeno porque o objetivo principal é pulso confiável.
  return clamp(periodic*.34+segment*.24+beatSupport*.24+stability*.14+cycle.confidence*.04,0,1);
}

async function analyze(){
  await ensureCtx();
  const ab=await state.file.arrayBuffer();

  setProgress(5,'Identificando a faixa…');
  state.fingerprint=await fingerprintArrayBuffer(ab);
  state.savedProfile=await SyncProfileDB.get(state.fingerprint);
  state.playbackPass=(state.savedProfile?.passes||0)+1;
  renderProfileStatus();

  setProgress(8,'Decodificando áudio…');
  state.buffer=await state.ctx.decodeAudioData(ab.slice(0));
  const mono=downmix(state.buffer);

  setProgress(25,'Separando indícios temporais por faixa de frequência…');
  await new Promise(r=>setTimeout(r,10));
  const features=extractOnsetEnvelope(mono,state.buffer.sampleRate);

  setProgress(48,'Comparando hipóteses de pulso e half/double-time…');
  await new Promise(r=>setTimeout(r,10));
  const tempoSelection=chooseTempo(features.onset,features.hopSec);
  const tempo=tempoSelection.best;

  setProgress(68,'Rastreando variações locais do pulso…');
  const phase=bestPhase(features.onset,features.hopSec,tempo.bpm);
  const tracked=trackBeats(
    features.onset,features.hopSec,tempo.bpm,phase.phase,state.buffer.duration
  );

  setProgress(84,'Identificando repetição do padrão de acentos…');
  const cycle=detectCycle(features.onset,features.hopSec,tracked.beats);

  const centralInterval=tracked.centralInterval||60/tempo.bpm;
  const centralBpm=60/centralInterval;
  const stability=stabilityFromIntervals(tracked.intervals);
  const confidence=buildConfidence(tempo,tracked,features.onset,features.hopSec,cycle);

  const localBpms=tracked.intervals
    .filter(v=>v>.2&&v<2)
    .map(v=>60/v);
  const bpmVariation=localBpms.length?stdev(localBpms):0;

  state.analysis={
    bpm:centralBpm,
    baseBpm:tempo.bpm,
    beats:tracked.beats,
    interval:centralInterval,
    confidence,
    stability,
    duration:state.buffer.duration,
    cycleLength:cycle.length,
    cycleConfidence:cycle.confidence,
    bpmVariation,
    localBpms,
    tempoCandidates:tempoSelection.candidates,
    bandWeights:features.bandWeights,
    segmentAgreement:tempo.segment.agreement,
    onset:features.onset,
    hopSec:features.hopSec
  };

  setProgress(100,'Leitura rítmica concluída.');
  renderAnalysis();
}

function renderAnalysis(){
  const a=state.analysis;
  $('bpm').textContent=a.bpm.toFixed(1);
  $('confidence').textContent=fmtPct(a.confidence);
  $('stability').textContent=fmtPct(a.stability);
  $('interval').textContent=`${Math.round(a.interval*1000)} ms`;
  $('cycle').textContent=`${a.cycleLength} pulsos`;
  $('tempoVariation').textContent=`±${a.bpmVariation.toFixed(1)} BPM`;

  let pace='moderado';
  if(a.bpm<82)pace='mais espaçado';
  else if(a.bpm>140)pace='mais rápido';

  const confidenceText =
    a.confidence>=.80 ? 'Leitura de alta confiabilidade para prática.' :
    a.confidence>=.65 ? 'Leitura utilizável; confirme auditivamente o pulso antes de treinar precisão.' :
    'Leitura incerta: a faixa possui poucos indícios regulares ou forte variação temporal.';

  const cls=a.confidence>=.80?'good':'warn';

  $('pedagogy').innerHTML=`
    <h3>Leitura pedagógica</h3>
    <p>
      O pulso central foi estimado em <strong>${a.bpm.toFixed(1)} BPM</strong>.
      A repetição de acentos sugere um ciclo de <strong>${a.cycleLength} pulsos</strong>
      ${a.cycleConfidence<.42?'(ciclo tratado como hipótese conservadora)':''}.
      O sistema acompanha pequenas variações locais sem transformar ataques secundários
      em novos pulsos. Para estudo, conte <strong>${Array.from({length:a.cycleLength},(_,i)=>i+1).join(' ')}</strong>
      e repita o ciclo enquanto acompanha a música.
    </p>
    <div class="confidence-note ${cls}">
      ${confidenceText} Consenso entre trechos: <strong>${fmtPct(a.segmentAgreement)}</strong>.
      Variação local estimada: <strong>±${a.bpmVariation.toFixed(1)} BPM</strong>.
    </div>`;

  $('playBtn').disabled=false;
  $('tapBtn').disabled=false;
  $('stopBtn').disabled=false;
  buildCountGrid();

  if($('syncLock')){
    $('syncLock').textContent='AGUARDANDO';
    $('syncLock').className='sync-badge';
    $('trackOffset').textContent='—';
    $('driftCorrection').textContent='—';
    $('residualError').textContent='—';
    $('audioLatency').textContent='—';
    $('visualLatency').textContent='—';
    $('trackerConfidence').textContent='—';
    $('driftSlope').textContent='—';
    $('syncSamples').textContent='0';
    $('rejectedSamples').textContent='0';
    $('playbackPass').textContent=state.savedProfile ? `${state.playbackPass}ª (perfil)` : '1ª (aprendizado)';
    $('learnedCorrection').textContent=state.savedProfile ? 'carregado' : 'aprendendo';
    $('learnedVisualBias').textContent=state.savedProfile ? 'carregado' : 'aprendendo';
  }
}


function estimatedAudioLatency(){
  const ctx=state.ctx;
  if(!ctx)return 0;
  if(Number.isFinite(ctx.outputLatency) && ctx.outputLatency>=0)return clamp(ctx.outputLatency,0,.25);
  if(Number.isFinite(ctx.baseLatency) && ctx.baseLatency>=0)return clamp(ctx.baseLatency,0,.25);
  return 0;
}

function estimatedVisualLatency(){
  // Estimativa conservadora: meia duração de um frame efetivo.
  const arr=state.rafIntervals.slice(-90).filter(v=>v>5&&v<80);
  const frameMs=arr.length?median(arr):16.67;
  return clamp(frameMs/2000,0,.035);
}

function createSyncTracker(){
  return {
    state:'PRÉ-CALIBRADO',

    trackOffsetTargetSec:state.savedProfile?.track?.globalOffsetSec||0,
    trackOffsetAppliedSec:state.savedProfile?.track?.globalOffsetSec||0,

    driftTargetSec:state.savedProfile?.track?.driftSec||0,
    driftAppliedSec:state.savedProfile?.track?.driftSec||0,

    acceptedErrors:[],
    rawErrors:[],
    rejected:0,
    accepted:0,
    confidence:0,
    locked:false,
    calibrated:true,
    lastProcessed:-1,

    visualLatencySec:0,
    visualLatencyFrozen:false,
    lastVisualCalibrationHz:0,

    driftSlopeSecPerBeat:0,
    driftConfidence:0,

    lastAppliedBeat:-1,
    committedTargets:new Map()
  };
}

function runtimeOnsetEvidence(expected){
  const a=state.analysis;
  if(!a?.onset || !a?.hopSec)return null;

  const window=Math.min(CFG.maxRuntimeErrorSec,a.interval*.085);
  const center=Math.round(expected/a.hopSec);
  const radius=Math.max(2,Math.round(window/a.hopSec));

  const neighborhood=[];
  for(let i=Math.max(0,center-radius*3);i<=Math.min(a.onset.length-1,center+radius*3);i++){
    neighborhood.push(a.onset[i]||0);
  }
  const localMed=median(neighborhood);
  const localSd=stdev(neighborhood)||1e-6;

  let bestIdx=center,bestScore=-Infinity,bestStrength=0;
  for(let i=center-radius;i<=center+radius;i++){
    const strength=a.onset[i]||0;
    const dist=Math.abs(i-center)/Math.max(1,radius);
    const prominence=(strength-localMed)/(localSd+1e-6);
    const score=prominence*(1-.40*dist);
    if(score>bestScore){
      bestScore=score;
      bestIdx=i;
      bestStrength=strength;
    }
  }

  const observed=bestIdx*a.hopSec;
  const error=observed-expected;
  const reliable=bestScore>=0.62 && bestStrength>=Math.max(.28,localMed*1.18);

  return {observed,error,reliable,strength:bestStrength,score:bestScore};
}


function preCalibrateTrackOffset(){
  const a=state.analysis;
  if(!a?.beats?.length || !a?.onset || !a?.hopSec)return {offset:0,samples:0};

  const errors=[];
  const maxBeats=Math.min(CFG.preCalibrateBeats,a.beats.length);

  for(let i=0;i<maxBeats;i++){
    const expected=a.beats[i];
    const ev=runtimeOnsetEvidence(expected);
    if(!ev || !ev.reliable)continue;
    if(Math.abs(ev.error)>CFG.maxRuntimeErrorSec)continue;
    errors.push(ev.error);
  }

  if(errors.length<CFG.minPreCalibrationSamples){
    return {offset:0,samples:errors.length};
  }

  return {
    offset:robustTrackOffset(errors),
    samples:errors.length
  };
}

function robustTrackOffset(errors){
  if(!errors.length)return 0;
  const sorted=[...errors].sort((a,b)=>a-b);
  const q1=sorted[Math.floor((sorted.length-1)*.25)];
  const q3=sorted[Math.floor((sorted.length-1)*.75)];
  const iqr=Math.max(.004,q3-q1);
  const filtered=sorted.filter(v=>v>=q1-1.5*iqr && v<=q3+1.5*iqr);
  return clamp(median(filtered.length?filtered:sorted),-CFG.maxTrackOffsetSec,CFG.maxTrackOffsetSec);
}

function linearRegressionSlope(values){
  if(values.length<2)return {slope:0,r2:0};
  const n=values.length;
  const mx=(n-1)/2;
  const my=mean(values);
  let num=0,den=0,ssTot=0,ssRes=0;
  for(let i=0;i<n;i++){
    num+=(i-mx)*(values[i]-my);
    den+=(i-mx)*(i-mx);
  }
  const slope=den?num/den:0;
  const intercept=my-slope*mx;
  for(let i=0;i<n;i++){
    const pred=intercept+slope*i;
    ssTot+=(values[i]-my)*(values[i]-my);
    ssRes+=(values[i]-pred)*(values[i]-pred);
  }
  const r2=ssTot>1e-12?clamp(1-ssRes/ssTot,0,1):0;
  return {slope,r2};
}

function calibrateVisualLatency(){
  const s=state.sync;
  if(!s || s.visualLatencyFrozen)return;

  const arr=state.rafIntervals
    .slice(-CFG.visualCalibrationFrames)
    .filter(v=>v>5&&v<80);

  if(arr.length<Math.min(45,CFG.visualCalibrationFrames))return;

  const frameMs=median(arr);
  s.visualLatencySec=clamp(frameMs/2000,0,.035);
  s.lastVisualCalibrationHz=1000/frameMs;
  s.visualLatencyFrozen=true;
}

function maybeRecalibrateVisualLatency(){
  const s=state.sync;
  if(!s || !s.visualLatencyFrozen)return;

  const arr=state.rafIntervals.slice(-60).filter(v=>v>5&&v<80);
  if(arr.length<45)return;

  const frameMs=median(arr);
  const currentMs=s.visualLatencySec*2000;
  if(Math.abs(frameMs-currentMs)>=CFG.visualRecalibrationThresholdMs){
    // Só reabre calibração quando há mudança sustentada no frame pacing.
    s.visualLatencyFrozen=false;
  }
}

function updateHierarchicalSync(beatIndex){
  const s=state.sync;
  const a=state.analysis;
  if(!s || !a || beatIndex<0 || beatIndex>=a.beats.length)return;
  if(beatIndex<=s.lastProcessed)return;

  s.lastProcessed=beatIndex;

  // A observação usa o valor realmente aplicado, não o alvo ainda pendente.
  const expected=a.beats[beatIndex] +
                 s.trackOffsetAppliedSec +
                 s.driftAppliedSec;

  const ev=runtimeOnsetEvidence(expected);

  if(!ev || !ev.reliable || Math.abs(ev.error)>CFG.maxRuntimeErrorSec){
    s.rejected++;
    updateSyncConfidence();
    return;
  }

  s.accepted++;

  state.syncObservations.push({
    beatIndex,
    baseTime:a.beats[beatIndex],
    expectedTime:expected,
    observedTime:ev.observed,
    errorSec:ev.error,
    strength:ev.strength,
    score:ev.score,
    reliable:true
  });
  if(state.syncObservations.length>1200)state.syncObservations.shift();

  s.rawErrors.push(ev.error);
  if(s.rawErrors.length>48)s.rawErrors.shift();

  s.acceptedErrors.push(ev.error);
  if(s.acceptedErrors.length>CFG.driftWindowBeats){
    s.acceptedErrors.shift();
  }

  if(s.acceptedErrors.length>=CFG.driftMinSamples){
    const reg=linearRegressionSlope(s.acceptedErrors);
    s.driftSlopeSecPerBeat=reg.slope;
    s.driftConfidence=reg.r2;

    const persistent =
      reg.r2>=CFG.driftConfidenceThreshold &&
      Math.abs(reg.slope)>=CFG.driftSlopeThresholdSecPerBeat;

    if(persistent){
      s.state='CORRIGINDO DRIFT';

      const targetStep=clamp(
        reg.slope*.12,
        -CFG.maxDriftStepSec,
        CFG.maxDriftStepSec
      );

      // Atualiza apenas o ALVO. A camada de apresentação converge em beats futuros.
      s.driftTargetSec=clamp(
        s.driftTargetSec+targetStep,
        -CFG.maxDriftCorrectionSec,
        CFG.maxDriftCorrectionSec
      );
    }else{
      s.state='TRAVADO';
    }
  }

  updateSyncConfidence();
}

function updateSyncConfidence(){
  const s=state.sync;
  if(!s)return;

  const recent=s.acceptedErrors.slice(-12);
  const residual=recent.length?median(recent.map(Math.abs)):.050;
  const sampleScore=clamp(s.accepted/Math.max(1,CFG.calibrationBeats),0,1);
  const residualScore=clamp(1-residual/.040,0,1);
  const acceptance=s.accepted/Math.max(1,s.accepted+s.rejected);

  s.confidence=clamp(
    sampleScore*.30+
    residualScore*.45+
    acceptance*.25,
    0,1
  );

  s.locked=s.calibrated &&
           residual<=CFG.lockResidualSec &&
           s.confidence>=CFG.lockConfidence;
}

function applyPendingSyncForBeat(index){
  const s=state.sync;
  if(!s || index<=s.lastAppliedBeat)return;
  s.lastAppliedBeat=index;

  const offsetDelta=s.trackOffsetTargetSec-s.trackOffsetAppliedSec;
  s.trackOffsetAppliedSec += clamp(
    offsetDelta,
    -CFG.maxOffsetApplyStepSec,
    CFG.maxOffsetApplyStepSec
  );

  const driftDelta=s.driftTargetSec-s.driftAppliedSec;
  s.driftAppliedSec += clamp(
    driftDelta,
    -CFG.maxDriftApplyStepSec,
    CFG.maxDriftApplyStepSec
  );
}

function correctedBeatTime(index){
  const a=state.analysis,s=state.sync;
  if(!a || !s)return a?.beats?.[index]??0;

  const learned=state.savedProfile
    ? profileCorrectionAt(state.savedProfile,a.beats[index])
    : 0;

  return a.beats[index] +
         s.trackOffsetAppliedSec +
         s.driftAppliedSec +
         learned;
}

function commitBeatTarget(index){
  const s=state.sync;
  if(!s)return correctedBeatTime(index);

  if(s.committedTargets.has(index)){
    return s.committedTargets.get(index);
  }

  // Só aqui a correção pendente passa a valer para o próximo marcador.
  applyPendingSyncForBeat(index);

  const t=correctedBeatTime(index);
  s.committedTargets.set(index,t);

  // Evita crescimento indefinido do mapa.
  for(const key of s.committedTargets.keys()){
    if(key<index-4)s.committedTargets.delete(key);
  }

  return t;
}

function beatTargetTime(index){
  const s=state.sync;
  if(s?.committedTargets?.has(index)){
    return s.committedTargets.get(index);
  }
  return correctedBeatTime(index);
}

function updateVisualLead(){
  const s=state.sync;
  if(!s)return;

  calibrateVisualLatency();
  maybeRecalibrateVisualLatency();

  const audio=estimatedAudioLatency();
  const visual=s.visualLatencyFrozen?s.visualLatencySec:estimatedVisualLatency();

  // Compensação fixa enquanto a calibração visual estiver congelada.
  state.visualLeadSec=clamp(visual-audio,-.080,.080);
}

function scheduleRuntimeClicks(elapsed){
  if(!$('clickToggle').checked || !state.running)return;
  const a=state.analysis;
  const cycle=a.cycleLength||4;
  const horizon=elapsed+CFG.syncLookaheadSec;

  while(state.clickIndex<a.beats.length){
    const preview=beatTargetTime(state.clickIndex);
    if(preview>horizon)break;

    const target=commitBeatTarget(state.clickIndex);

    if(target>=elapsed-.015){
      scheduleClick(state.startAt+target,(state.clickIndex%cycle)===0);
    }
    state.clickIndex++;
  }
}

function updateSyncPanel(){
  const s=state.sync;
  if(!s)return;

  const audioMs=estimatedAudioLatency()*1000;
  const visualSec=s.visualLatencyFrozen?s.visualLatencySec:estimatedVisualLatency();
  const visualMs=visualSec*1000;

  const recent=s.acceptedErrors.slice(-12);
  const residualMs=recent.length?median(recent.map(Math.abs))*1000:0;

  const offsetAppliedMs=s.trackOffsetAppliedSec*1000;
  const offsetTargetMs=s.trackOffsetTargetSec*1000;
  const driftAppliedMs=s.driftAppliedSec*1000;
  const driftTargetMs=s.driftTargetSec*1000;

  $('trackOffset').textContent=
    `${offsetAppliedMs>=0?'+':''}${offsetAppliedMs.toFixed(1)} ms` +
    (Math.abs(offsetTargetMs-offsetAppliedMs)>.2 ? ` → ${offsetTargetMs.toFixed(1)}` : '');

  $('driftCorrection').textContent=
    `${driftAppliedMs>=0?'+':''}${driftAppliedMs.toFixed(2)} ms` +
    (Math.abs(driftTargetMs-driftAppliedMs)>.05 ? ` → ${driftTargetMs.toFixed(2)}` : '');

  $('residualError').textContent=recent.length?`±${residualMs.toFixed(1)} ms`:'—';
  $('audioLatency').textContent=`${audioMs.toFixed(1)} ms`;
  $('visualLatency').textContent=`${visualMs.toFixed(1)} ms`;
  $('trackerConfidence').textContent=fmtPct(s.confidence);
  $('driftSlope').textContent=`${(s.driftSlopeSecPerBeat*1000).toFixed(3)} ms/beat`;
  $('syncSamples').textContent=String(s.accepted);
  $('rejectedSamples').textContent=String(s.rejected);
  $('playbackPass').textContent=state.savedProfile ? `${state.playbackPass}ª (perfil)` : '1ª (aprendizado)';

  const learnedAt=state.savedProfile && state.analysis
    ? profileCorrectionAt(state.savedProfile,state.analysis.beats[Math.min(state.beatIndex,state.analysis.beats.length-1)]||0)
    : 0;
  $('learnedCorrection').textContent=state.savedProfile
    ? `${learnedAt>=0?'+':''}${(learnedAt*1000).toFixed(1)} ms`
    : 'aprendendo';

  const renderBias=state.savedProfile?.device?.renderBiasSec||0;
  $('learnedVisualBias').textContent=state.savedProfile
    ? `${renderBias>=0?'+':''}${(renderBias*1000).toFixed(1)} ms`
    : 'aprendendo';

  const badge=$('syncLock');
  if(s.state==='CORRIGINDO DRIFT'){
    badge.textContent='CORRIGINDO DRIFT';
    badge.className='sync-badge drifting';
  }else if(s.visualLatencyFrozen){
    badge.textContent='TRAVADO';
    badge.className='sync-badge locked';
  }else{
    badge.textContent='CALIBRANDO TELA';
    badge.className='sync-badge calibrating';
  }
}

function buildCountGrid(){
  $('countGrid').innerHTML='';
  const count=state.analysis?.cycleLength||4;
  $('countGrid').style.gridTemplateColumns=`repeat(${count},1fr)`;
  for(let i=1;i<=count;i++){
    const el=document.createElement('div');
    el.className='beat';
    el.id=`beat-${i}`;
    el.innerHTML=`<span>${i}</span>${i<count?'<span class="sub">e</span>':''}`;
    $('countGrid').appendChild(el);
  }
  $('countGrid').classList.toggle('show-sub',$('subdivisionToggle').checked);
}

function flashBeat(n){
  if(state.lastVisual>0)$(`beat-${state.lastVisual}`)?.classList.remove('active');
  $(`beat-${n}`)?.classList.add('active');
  state.lastVisual=n;
}

function scheduleClick(when,accent){
  if(!$('clickToggle').checked)return;
  const o=state.ctx.createOscillator(),g=state.ctx.createGain();
  o.frequency.value=accent?1320:920;
  g.gain.setValueAtTime(accent?.12:.07,when);
  g.gain.exponentialRampToValueAtTime(.001,when+.045);
  o.connect(g);g.connect(state.ctx.destination);o.start(when);o.stop(when+.05);
}

async function start(){
  if(!state.analysis||state.running)return;
  await ensureCtx();
  stop();

  state.running=true;
  state.beatIndex=0;
  state.clickIndex=0;
  state.lastVisual=-1;
  state.lastRafTs=0;
  state.rafIntervals=[];
  state.sync=createSyncTracker();

  // Como todo o áudio já foi analisado, o offset global pode ser estimado ANTES
  // do primeiro flash. Isso elimina o salto de calibração observado na V4.
  state.syncObservations=[];
  state.visualRenderErrors=[];

  if(state.savedProfile){
    state.sync.trackOffsetTargetSec=state.savedProfile.track?.globalOffsetSec||0;
    state.sync.trackOffsetAppliedSec=state.sync.trackOffsetTargetSec;
    state.sync.driftTargetSec=state.savedProfile.track?.driftSec||0;
    state.sync.driftAppliedSec=state.sync.driftTargetSec;
    state.sync.accepted=state.savedProfile.quality?.accepted||0;
    state.sync.state='TRAVADO';
  }else{
    const pre=preCalibrateTrackOffset();
    state.sync.trackOffsetTargetSec=pre.offset;
    state.sync.trackOffsetAppliedSec=pre.offset;
    state.sync.accepted=pre.samples;
    state.sync.state='TRAVADO';
  }

  state.hits=0;state.tapErrors=[];state.streak=0;state.tappedBeats.clear();
  updateTapStats();
  updateVisualLead();
  updateSyncPanel();

  const src=state.ctx.createBufferSource();
  src.buffer=state.buffer;
  src.connect(state.ctx.destination);

  // Margem para que áudio, UI e scheduler iniciem sobre o mesmo relógio.
  state.startAt=state.ctx.currentTime+.14;
  src.start(state.startAt);
  state.source=src;

  await requestWakeLock();
  state.raf=requestAnimationFrame(loop);
}

function stop(){
  const hadRun=state.running;
  if(state.source){try{state.source.stop()}catch(_){ }state.source=null;}
  state.running=false;
  cancelAnimationFrame(state.raf);
  if(state.lastVisual>0)$(`beat-${state.lastVisual}`)?.classList.remove('active');
  state.lastVisual=-1;
  $('timelineFill').style.width='0%';
  releaseWakeLock();

  if(hadRun){
    saveLearnedProfile('stop');
  }
}

function loop(ts){
  if(!state.running)return;

  if(state.lastRafTs){
    const dt=ts-state.lastRafTs;
    if(dt>3&&dt<100){
      state.rafIntervals.push(dt);
      if(state.rafIntervals.length>120)state.rafIntervals.shift();
    }
  }
  state.lastRafTs=ts;
  updateVisualLead();

  const elapsed=state.ctx.currentTime-state.startAt;
  const a=state.analysis;
  const cycle=a.cycleLength||4;

  // Aprende somente depois do pulso já ter ocorrido. Nenhum beat já exibido é movido.
  while(state.sync.lastProcessed+1<a.beats.length){
    const i=state.sync.lastProcessed+1;
    const expected=correctedBeatTime(i);
    if(elapsed<expected+.022)break;
    updateHierarchicalSync(i);
  }

  scheduleRuntimeClicks(elapsed);

  // Quando o marcador entra na janela de compromisso, seu tempo é congelado.
  // Correções posteriores passam a valer somente para o marcador seguinte.
  if(state.beatIndex<a.beats.length){
    const preview=beatTargetTime(state.beatIndex)+state.visualLeadSec;
    if(preview-elapsed<=CFG.visualCommitSec){
      commitBeatTarget(state.beatIndex);
    }
  }

  // O sinal luminoso e o clique compartilham o mesmo beat comprometido.
  while(state.beatIndex<a.beats.length){
    const learnedBias=(state.savedProfile &&
      environmentCompatible(state.savedProfile.device?.environment,environmentSignature()))
      ? (state.savedProfile.device?.renderBiasSec||0)
      : 0;

    const target=beatTargetTime(state.beatIndex)+state.visualLeadSec-learnedBias;
    if(elapsed+.003<target)break;

    const renderError=elapsed-target;
    if(Math.abs(renderError)<.080){
      state.visualRenderErrors.push(renderError);
      if(state.visualRenderErrors.length>1200)state.visualRenderErrors.shift();
    }

    flashBeat((state.beatIndex%cycle)+1);
    state.beatIndex++;
  }

  $('timelineFill').style.width=`${clamp(elapsed/a.duration,0,1)*100}%`;
  updateSyncPanel();

  if(elapsed>=a.duration){stop();return;}
  state.raf=requestAnimationFrame(loop);
}

function nearestBeatError(elapsed){
  const beats=state.analysis.beats;
  let best=-1,d=Infinity;

  // Busca aproximada na grade-base, depois mede contra a grade corrigida.
  let lo=0,hi=beats.length-1;
  while(lo<=hi){
    const mid=(lo+hi)>>1;
    if(beats[mid]<elapsed)lo=mid+1;else hi=mid-1;
  }

  for(let i=Math.max(0,lo-3);i<=Math.min(beats.length-1,lo+3);i++){
    const diff=Math.abs(elapsed-beatTargetTime(i));
    if(diff<d){d=diff;best=i;}
  }
  return {index:best,error:d};
}

function tap(){
  if(!state.running)return;
  const elapsed=state.ctx.currentTime-state.startAt;
  const {index,error}=nearestBeatError(elapsed);
  if(index<0||state.tappedBeats.has(index))return;

  const window=Math.min(.16,state.analysis.interval*.24);
  if(error<=window){
    state.tappedBeats.add(index);
    state.hits++;state.streak++;state.tapErrors.push(error);
  }else{
    state.streak=0;
  }
  updateTapStats();
}

function updateTapStats(){
  $('hits').textContent=state.hits;
  $('streak').textContent=state.streak;
  $('avgError').textContent=state.tapErrors.length
    ?`${Math.round(mean(state.tapErrors)*1000)} ms`:'—';
}

$('audioFile').addEventListener('change',async e=>{
  const f=e.target.files?.[0];
  if(!f)return;
  stop();
  state.file=f;
  $('fileName').textContent=f.name;
  $('playBtn').disabled=true;$('tapBtn').disabled=true;
  setProgress(3,'Preparando análise…');

  try{await analyze();}
  catch(err){
    console.error(err);
    setProgress(0,`Falha ao analisar: ${err?.message||err}`);
  }
});

$('playBtn').addEventListener('click',start);
$('stopBtn').addEventListener('click',stop);
$('tapBtn').addEventListener('click',tap);
$('subdivisionToggle').addEventListener('change',buildCountGrid);
$('themeBtn').addEventListener('click',()=>document.body.classList.toggle('light'));

$('resetProfileBtn').addEventListener('click',async ()=>{
  if(!state.fingerprint)return;
  await SyncProfileDB.remove(state.fingerprint);
  state.savedProfile=null;
  state.playbackPass=1;
  renderProfileStatus();
  $('analysisStatus').textContent='Calibração salva removida. A próxima reprodução aprenderá novamente.';
});

document.addEventListener('visibilitychange',async ()=>{
  if(document.visibilityState==='visible' && state.running){
    await requestWakeLock();
  }
});


document.addEventListener('keydown',e=>{
  if(e.code==='Space'){
    e.preventDefault();
    if(state.running)tap();
  }
});

buildCountGrid();
})();
