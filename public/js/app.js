(() => {
'use strict';

const $ = id => document.getElementById(id);

const CFG = {
  minBpm: 48,
  maxBpm: 210,
  bpmStep: 0.5,
  frameSec: 0.023,
  hopSec: 0.0115,

  candidateWindowRatio: 0.16,
  candidateWindowMinSec: 0.055,
  candidateWindowMaxSec: 0.120,
  maxCandidatesPerBeat: 6,

  maxPointCorrectionSec: 0.075,
  maxCorrectionStepSec: 0.016,
  maxIntervalRatioChange: 0.05,

  visualCalibrationFrames: 90,

  // Nível 1: camada rítmica secundária temporal
  secondaryMinConfidence: 0.58,
  secondaryCandidateRatios: [0.5, 1.5, 2],
  secondaryMinSeparationSec: 0.09,
  secondaryEventWindowRatio: 0.16,

  // Nível 2: caracterização espectral por padrão
  spectralWindowSec: 0.055,
  spectralDominanceThreshold: 0.12,
  spectralMinEvents: 4,

  // Nível 3: classificação instrumental heurística
  instrumentMinConfidence: 0.46,
  instrumentTransientWindowSec: 0.045,
  instrumentTailWindowSec: 0.16,

  // V11: espectro mais relevante por segmento para marcar pulsos
  segmentBars: 4,
  segmentMinSec: 6,
  segmentMaxSec: 18,
  relevanceFloor: 0.20
};

const state = {
  ctx: null,
  file: null,
  buffer: null,
  analysis: null,
  source: null,
  running: false,
  startAt: 0,
  beatIndex: 0,
  secondaryIndex: 0,
  raf: 0,
  lastVisual: -1,
  lastSecondaryVisual: -1,
  lastRafTs: 0,
  rafIntervals: [],
  visualLatencySec: 0,
  visualLatencyFrozen: false,
  hits: 0,
  tapErrors: [],
  streak: 0,
  tappedBeats: new Set(),
  wakeLock: null
};

function clamp(v,a,b){ return Math.max(a,Math.min(b,v)); }
function mean(a){ return a.length ? a.reduce((s,v)=>s+v,0)/a.length : 0; }
function median(a){
  if(!a.length) return 0;
  const b=[...a].sort((x,y)=>x-y);
  const m=Math.floor(b.length/2);
  return b.length%2 ? b[m] : (b[m-1]+b[m])/2;
}
function stdev(a){
  if(a.length<2) return 0;
  const m=mean(a);
  return Math.sqrt(mean(a.map(v=>(v-m)*(v-m))));
}
function fmtPct(v){ return `${Math.round(clamp(v,0,1)*100)}%`; }

function setProgress(v,text){
  const fill=$('progressFill');
  const status=$('analysisStatus');
  if(fill) fill.style.width=`${clamp(v,0,100)}%`;
  if(status && text) status.textContent=text;
}

async function ensureCtx(){
  if(!state.ctx){
    state.ctx=new (window.AudioContext||window.webkitAudioContext)();
  }
  if(state.ctx.state==='suspended'){
    await state.ctx.resume();
  }
}

async function requestWakeLock(){
  if(!('wakeLock' in navigator)) return;
  try{ state.wakeLock=await navigator.wakeLock.request('screen'); }catch(_){}
}
async function releaseWakeLock(){
  try{ await state.wakeLock?.release(); }catch(_){}
  state.wakeLock=null;
}

function downmix(buffer){
  const out=new Float32Array(buffer.length);
  for(let c=0;c<buffer.numberOfChannels;c++){
    const d=buffer.getChannelData(c);
    for(let i=0;i<d.length;i++){
      out[i]+=d[i]/buffer.numberOfChannels;
    }
  }
  return out;
}

function onePoleAlpha(fc,sr){
  return 1-Math.exp(-2*Math.PI*fc/sr);
}

function buildBandSignals(samples,sr){
  const low=new Float32Array(samples.length);
  const mid=new Float32Array(samples.length);
  const high=new Float32Array(samples.length);

  const aLow=onePoleAlpha(180,sr);
  const aMid=onePoleAlpha(2400,sr);

  let lpLow=0,lpMid=0;
  for(let i=0;i<samples.length;i++){
    const x=samples[i];
    lpLow+=aLow*(x-lpLow);
    lpMid+=aMid*(x-lpMid);
    low[i]=lpLow;
    mid[i]=lpMid-lpLow;
    high[i]=x-lpMid;
  }
  return {low,mid,high};
}

function frameRms(signal,start,len){
  let e=0;
  const end=Math.min(signal.length,start+len);
  for(let i=start;i<end;i++){
    const x=signal[i];
    e+=x*x;
  }
  return Math.sqrt(e/Math.max(1,end-start));
}

function robustNormalize(arr){
  const vals=Array.from(arr);
  const med=median(vals);
  const mad=median(vals.map(v=>Math.abs(v-med)))||1e-6;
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

  const eL=new Float32Array(n);
  const eM=new Float32Array(n);
  const eH=new Float32Array(n);

  for(let f=0;f<n;f++){
    const s=f*hop;
    eL[f]=frameRms(low,s,frame);
    eM[f]=frameRms(mid,s,frame);
    eH[f]=frameRms(high,s,frame);
  }

  const fL=positiveFlux(eL);
  const fM=positiveFlux(eM);
  const fH=positiveFlux(eH);

  const infos=[
    stdev(Array.from(fL)),
    stdev(Array.from(fM)),
    stdev(Array.from(fH))
  ];
  const total=infos.reduce((a,b)=>a+b,0)||1;

  let weights=infos.map(v=>clamp(v/total,.20,.45));
  const ws=weights.reduce((a,b)=>a+b,0)||1;
  weights=weights.map(v=>v/ws);

  const onset=new Float32Array(n);
  for(let i=0;i<n;i++){
    const x=fL[i]*weights[0]+fM[i]*weights[1]+fH[i]*weights[2];
    const p=(fL[i-1]*weights[0]+fM[i-1]*weights[1]+fH[i-1]*weights[2])||0;
    const q=(fL[i+1]*weights[0]+fM[i+1]*weights[1]+fH[i+1]*weights[2])||0;
    onset[i]=p*.16+x*.68+q*.16;
  }

  return {
    onset,
    onsetLow:fL,
    onsetMid:fM,
    onsetHigh:fH,
    hopSec:hop/sr,
    weights
  };
}


function segmentLengthSec(duration,bpm){
  const barSec=(60/bpm)*4;
  return clamp(
    barSec*CFG.segmentBars,
    CFG.segmentMinSec,
    CFG.segmentMaxSec
  );
}

function sliceArray(arr,start,end){
  const s=Math.max(0,Math.floor(start));
  const e=Math.min(arr.length,Math.ceil(end));
  return arr.slice ? arr.slice(s,e) : Float32Array.from(Array.from(arr).slice(s,e));
}

function relevantEnvelopeForSegment(features,startSec,endSec){
  const start=Math.round(startSec/features.hopSec);
  const end=Math.round(endSec/features.hopSec);

  const bands=[
    {name:'grave',env:features.onsetLow},
    {name:'médio',env:features.onsetMid},
    {name:'agudo',env:features.onsetHigh}
  ];

  const stats=bands.map(b=>{
    const seg=Array.from(b.env.slice(start,end));
    const med=median(seg);
    const sd=stdev(seg);
    const peak=seg.length?Math.max(...seg):0;
    const info=sd*.62 + peak*.25 + med*.13;
    return {...b,info};
  });

  stats.sort((a,b)=>b.info-a.info);
  const best=stats[0];

  return {
    name:best?.name||'combinado',
    env:best?.env||features.onset,
    score:best?.info||0,
    alternatives:stats
  };
}

function buildSegmentSpectrumMap(features,bpm,duration){
  const segSec=segmentLengthSec(duration,bpm);
  const segments=[];

  for(let start=0; start<duration; start+=segSec){
    const end=Math.min(duration,start+segSec);
    const rel=relevantEnvelopeForSegment(features,start,end);

    segments.push({
      start,
      end,
      band:rel.name,
      score:rel.score,
      env:rel.env
    });
  }

  return segments;
}

function envelopeAtTimeFromSegments(features,segments,time){
  const seg=segments.find(s=>time>=s.start && time<s.end) || segments[segments.length-1];
  return seg?.env || features.onset;
}

function segmentBandAtTime(segments,time){
  const seg=segments.find(s=>time>=s.start && time<s.end) || segments[segments.length-1];
  return seg?.band || 'combinado';
}

function autocorrAt(arr,lag){
  lag=Math.max(1,Math.round(lag));
  let xy=0,xx=0,yy=0;
  for(let i=lag;i<arr.length;i++){
    const x=arr[i],y=arr[i-lag];
    xy+=x*y;xx+=x*x;yy+=y*y;
  }
  return xy/(Math.sqrt(xx*yy)+1e-9);
}

function tempoScore(onset,hopSec,bpm){
  const lag=(60/bpm)/hopSec;
  const l=Math.max(1,Math.round(lag));
  const base=autocorrAt(onset,l);
  const dbl=autocorrAt(onset,Math.round(l*2));
  const half=l>=4?autocorrAt(onset,Math.round(l/2)):0;
  return base*.68+dbl*.22+half*.10;
}

function estimateTempo(features,duration){
  const onset=features.onset;
  const hopSec=features.hopSec;

  const candidates=[];
  for(let bpm=CFG.minBpm;bpm<=CFG.maxBpm;bpm+=CFG.bpmStep){
    candidates.push({bpm,score:tempoScore(onset,hopSec,bpm)});
  }
  candidates.sort((a,b)=>b.score-a.score);

  const pool=new Map();
  for(const c of candidates.slice(0,10)){
    for(const f of [.5,1,2]){
      const bpm=c.bpm*f;
      if(bpm>=CFG.minBpm&&bpm<=CFG.maxBpm){
        const key=(Math.round(bpm*2)/2).toFixed(1);
        if(!pool.has(key)) pool.set(key,Number(key));
      }
    }
  }

  const evaluated=[];
  for(const bpm of pool.values()){
    const segments=buildSegmentSpectrumMap(features,bpm,duration);
    let total=0,weight=0;

    for(const seg of segments){
      const start=Math.round(seg.start/hopSec);
      const end=Math.round(seg.end/hopSec);
      const local=tempoScore(seg.env,hopSec,bpm);
      const span=Math.max(1,end-start);
      total+=local*span;
      weight+=span;
    }

    evaluated.push({
      bpm,
      score:weight?total/weight:tempoScore(onset,hopSec,bpm),
      segments
    });
  }

  evaluated.sort((a,b)=>b.score-a.score);
  return evaluated[0] || {
    bpm:candidates[0].bpm,
    score:candidates[0].score,
    segments:buildSegmentSpectrumMap(features,candidates[0].bpm,duration)
  };
}

function phaseScoreSegmentAware(features,segments,bpm,phase){
  const interval=60/bpm;
  const duration=features.onset.length*features.hopSec;
  let sum=0,count=0;

  for(let t=phase;t<duration;t+=interval){
    const env=envelopeAtTimeFromSegments(features,segments,t);
    const idx=Math.round(t/features.hopSec);
    let p=0;
    for(let k=-2;k<=2;k++) p=Math.max(p,env[idx+k]||0);
    sum+=p;
    count++;
  }

  return count?sum/count:0;
}

function estimatePhaseSegmentAware(features,segments,bpm){
  const interval=60/bpm;
  let best={phase:0,score:-Infinity};

  for(let i=0;i<96;i++){
    const phase=interval*i/96;
    const score=phaseScoreSegmentAware(features,segments,bpm,phase);
    if(score>best.score) best={phase,score};
  }

  return best;
}

function buildInitialGrid(bpm,phase,duration){
  const interval=60/bpm;
  const beats=[];
  for(let t=phase;t<duration;t+=interval){
    beats.push(t);
  }
  return {beats,interval};
}

function collectCandidates(features,segments,predicted,interval){
  const hopSec=features.hopSec;
  const env=envelopeAtTimeFromSegments(features,segments,predicted);

  const window=clamp(
    interval*CFG.candidateWindowRatio,
    CFG.candidateWindowMinSec,
    CFG.candidateWindowMaxSec
  );

  const center=Math.round(predicted/hopSec);
  const radius=Math.max(2,Math.round(window/hopSec));
  const out=[];

  for(let i=Math.max(1,center-radius);i<=Math.min(env.length-2,center+radius);i++){
    const v=env[i]||0;
    if(v>=(env[i-1]||0) && v>(env[i+1]||0)){
      out.push({
        time:i*hopSec,
        strength:v,
        fallback:false,
        band:segmentBandAtTime(segments,predicted)
      });
    }
  }

  out.sort((a,b)=>{
    const da=Math.abs(a.time-predicted)/window;
    const db=Math.abs(b.time-predicted)/window;
    return b.strength*(1-.35*db)-a.strength*(1-.35*da);
  });

  const selected=out.slice(0,CFG.maxCandidatesPerBeat-1);
  selected.push({
    time:predicted,
    strength:0,
    fallback:true,
    band:segmentBandAtTime(segments,predicted)
  });

  selected.sort((a,b)=>a.time-b.time);
  return selected;
}

function normalizeCandidateStrength(rows){
  const all=[];
  for(const row of rows){
    for(const c of row){
      if(!c.fallback) all.push(c.strength);
    }
  }
  const scale=median(all)||1;
  for(const row of rows){
    for(const c of row){
      c.normStrength=clamp(c.strength/(scale*2.4),0,1.5);
    }
  }
}

function alignGridGlobal(initialBeats,features,segments,interval){
  const rows=initialBeats.map(t=>collectCandidates(features,segments,t,interval));
  normalizeCandidateStrength(rows);

  const dp=[];
  const back=[];

  for(let i=0;i<rows.length;i++){
    dp[i]=new Array(rows[i].length).fill(Infinity);
    back[i]=new Array(rows[i].length).fill(-1);

    for(let j=0;j<rows[i].length;j++){
      const cur=rows[i][j];
      const corr=cur.time-initialBeats[i];

      const timingCost=Math.abs(corr)/Math.max(.02,CFG.maxPointCorrectionSec);
      const onsetCost=cur.fallback ? 1.1 : (1-clamp(cur.normStrength,0,1));
      const local=.38*timingCost+.22*onsetCost;

      if(i===0){
        dp[i][j]=local;
        continue;
      }

      for(let k=0;k<rows[i-1].length;k++){
        if(!Number.isFinite(dp[i-1][k])) continue;

        const prev=rows[i-1][k];
        const dt=cur.time-prev.time;
        if(dt<=interval*.58 || dt>=interval*1.42) continue;

        const intervalCost=Math.abs(dt-interval)/(interval*.12+1e-9);

        const prevCorr=prev.time-initialBeats[i-1];
        const continuity=Math.abs(corr-prevCorr)/Math.max(.012,CFG.maxCorrectionStepSec);

        const cost=dp[i-1][k]+local+.28*intervalCost+.12*continuity;
        if(cost<dp[i][j]){
          dp[i][j]=cost;
          back[i][j]=k;
        }
      }
    }
  }

  if(!rows.length){
    return {times:[],selected:[]};
  }

  let j=0,best=Infinity;
  const last=dp.length-1;
  for(let k=0;k<dp[last].length;k++){
    if(dp[last][k]<best){
      best=dp[last][k];
      j=k;
    }
  }

  const selected=new Array(rows.length);
  for(let i=rows.length-1;i>=0;i--){
    selected[i]=rows[i][j]||rows[i].find(x=>x.fallback)||rows[i][0];
    j=back[i][j];
    if(i>0 && j<0){
      j=rows[i-1].findIndex(x=>x.fallback);
      if(j<0)j=0;
    }
  }

  return {
    times:selected.map(x=>x.time),
    selected
  };
}

function regularizeAligned(initial,aligned,selected,baseInterval){
  if(!aligned.length){
    return {beats:[],corrections:[],confidences:[]};
  }

  const rawCorr=aligned.map((t,i)=>
    clamp(t-initial[i],-CFG.maxPointCorrectionSec,CFG.maxPointCorrectionSec)
  );

  // mediana local para rejeitar correções pontuais inconsistentes
  const filtered=rawCorr.map((v,i)=>{
    const n=[];
    for(let k=Math.max(0,i-2);k<=Math.min(rawCorr.length-1,i+2);k++){
      n.push(rawCorr[k]);
    }
    return median(n);
  });

  const corr=new Array(filtered.length);
  corr[0]=filtered[0];

  for(let i=1;i<filtered.length;i++){
    corr[i]=corr[i-1]+clamp(
      filtered[i]-corr[i-1],
      -CFG.maxCorrectionStepSec,
      CFG.maxCorrectionStepSec
    );
  }

  let beats=initial.map((t,i)=>{
    const strength=selected[i]?.fallback
      ? 0
      : clamp(selected[i]?.normStrength||0,0,1);

    const blend=.46+.32*strength;
    return t+corr[i]*blend;
  });

  // intervalo não pode mudar abruptamente entre beats vizinhos
  for(let i=1;i<beats.length;i++){
    const prevInterval=i>1
      ? beats[i-1]-beats[i-2]
      : baseInterval;

    const dt=beats[i]-beats[i-1];
    const lo=prevInterval*(1-CFG.maxIntervalRatioChange);
    const hi=prevInterval*(1+CFG.maxIntervalRatioChange);
    beats[i]=beats[i-1]+clamp(dt,lo,hi);
  }

  const corrections=beats.map((t,i)=>t-initial[i]);

  const confidences=selected.map((s,i)=>{
    if(s.fallback) return .2;
    const proximity=1-clamp(
      Math.abs(s.time-initial[i])/CFG.maxPointCorrectionSec,
      0,1
    );
    return clamp(
      clamp(s.normStrength||0,0,1)*.62+
      proximity*.38,
      0,1
    );
  });

  return {beats,corrections,confidences};
}

function alignmentQuality(corrections,confidences,selected){
  if(!corrections.length){
    return {confidence:0,meanAbs:0,maxAbs:0,aligned:0,preserved:0};
  }

  const abs=corrections.map(Math.abs);
  const aligned=confidences.filter(v=>v>=.55).length;
  const preserved=selected.filter(s=>s.fallback).length;
  const smooth=1-clamp(stdev(corrections)/.035,0,1);
  const support=aligned/corrections.length;

  return {
    confidence:clamp(
      support*.58+
      smooth*.30+
      (1-preserved/corrections.length)*.12,
      0,1
    ),
    meanAbs:mean(abs),
    maxAbs:Math.max(...abs),
    aligned,
    preserved
  };
}

function detectCycle(onset,hopSec,beats){
  if(beats.length<12){
    return {length:4,confidence:.25};
  }

  const strengths=beats.map(t=>{
    const idx=Math.round(t/hopSec);
    let p=0;
    for(let k=-2;k<=2;k++) p=Math.max(p,onset[idx+k]||0);
    return p;
  });

  const candidates=[2,3,4,6,8];
  const scores=[];

  for(const len of candidates){
    if(beats.length<len*3) continue;

    let prev=null;
    const sims=[];

    for(let s=0;s+len<=strengths.length;s+=len){
      const v=strengths.slice(s,s+len);
      const m=mean(v);
      const sd=stdev(v)||1;
      const z=v.map(x=>(x-m)/sd);

      if(prev){
        let dot=0,aa=0,bb=0;
        for(let i=0;i<len;i++){
          dot+=prev[i]*z[i];
          aa+=prev[i]*prev[i];
          bb+=z[i]*z[i];
        }
        sims.push(dot/(Math.sqrt(aa*bb)+1e-9));
      }
      prev=z;
    }

    scores.push({
      length:len,
      score:sims.length?mean(sims):0
    });
  }

  scores.sort((a,b)=>b.score-a.score);
  const best=scores[0]||{length:4,score:0};
  const confidence=clamp((best.score+1)/2,0,1);

  return confidence<.58
    ? {length:4,confidence}
    : {length:best.length,confidence};
}


function eventStrengthNear(env,hopSec,time,windowSec){
  const c=Math.round(time/hopSec);
  const r=Math.max(1,Math.round(windowSec/hopSec));
  let best=0,bestTime=time;
  for(let i=Math.max(1,c-r);i<=Math.min(env.length-2,c+r);i++){
    const v=env[i]||0;
    if(v>best){
      best=v;
      bestTime=i*hopSec;
    }
  }
  return {strength:best,time:bestTime};
}

function buildSecondaryCandidates(features,primaryBeats,primaryInterval){
  if(primaryBeats.length<4){
    return {events:[],confidence:0,relation:'—'};
  }

  // Usa bandas separadas e procura regularidades temporais que não coincidam
  // com a grade principal. Não tenta identificar instrumento.
  const envs=[
    {name:'grave',env:features.onsetLow},
    {name:'médio',env:features.onsetMid},
    {name:'agudo',env:features.onsetHigh}
  ];

  const hypotheses=[];

  for(const ratio of CFG.secondaryCandidateRatios){
    const secInterval=primaryInterval*ratio;
    if(secInterval<.18 || secInterval>2.2) continue;

    for(const band of envs){
      let events=[];
      let strengths=[];
      let distances=[];

      // testa duas fases: no pulso e no meio do pulso; a hipótese que coincide
      // demais com o primário é penalizada.
      const phaseOffsets=[0, secInterval*.5];

      for(const phaseOffset of phaseOffsets){
        events=[];
        strengths=[];
        distances=[];

        const start=primaryBeats[0]+phaseOffset;
        const end=primaryBeats[primaryBeats.length-1];

        for(let t=start;t<=end;t+=secInterval){
          const w=clamp(secInterval*CFG.secondaryEventWindowRatio,.035,.09);
          const ev=eventStrengthNear(band.env,features.hopSec,t,w);

          // distância ao beat principal mais próximo
          let nearest=Infinity;
          const approx=Math.round((ev.time-primaryBeats[0])/primaryInterval);
          for(let k=Math.max(0,approx-2);k<=Math.min(primaryBeats.length-1,approx+2);k++){
            nearest=Math.min(nearest,Math.abs(ev.time-primaryBeats[k]));
          }

          if(nearest<CFG.secondaryMinSeparationSec) continue;

          events.push(ev.time);
          strengths.push(ev.strength);
          distances.push(nearest);
        }

        if(events.length<4) continue;

        const medStrength=median(strengths);
        const strongRatio=strengths.filter(v=>v>=Math.max(.35,medStrength*.65)).length/events.length;

        const intervals=[];
        for(let i=1;i<events.length;i++) intervals.push(events[i]-events[i-1]);
        const intervalMed=median(intervals)||secInterval;
        const intervalCv=stdev(intervals)/(intervalMed||1);
        const regularity=clamp(1-intervalCv*8,0,1);

        const separation=clamp(mean(distances)/(primaryInterval*.5),0,1);

        // periodicidade na própria banda
        const lag=Math.round(secInterval/features.hopSec);
        const periodicity=clamp(autocorrAt(band.env,lag),0,1);

        const confidence=clamp(
          strongRatio*.30+
          regularity*.30+
          periodicity*.25+
          separation*.15,
          0,1
        );

        hypotheses.push({
          band:band.name,
          ratio,
          interval:secInterval,
          events,
          confidence,
          regularity,
          periodicity,
          separation
        });
      }
    }
  }

  hypotheses.sort((a,b)=>b.confidence-a.confidence);
  const best=hypotheses[0];

  if(!best || best.confidence<CFG.secondaryMinConfidence){
    return {events:[],confidence:best?.confidence||0,relation:'não confirmada'};
  }

  let relation;
  if(Math.abs(best.ratio-.5)<.01) relation='2 eventos por pulso';
  else if(Math.abs(best.ratio-1)<.01) relation='1:1 deslocado';
  else if(Math.abs(best.ratio-1.5)<.01) relation='3:2';
  else if(Math.abs(best.ratio-2)<.01) relation='1 evento a cada 2 pulsos';
  else relation=`${best.ratio.toFixed(2)}×`;

  return {
    events:best.events,
    confidence:best.confidence,
    relation,
    band:best.band,
    interval:best.interval
  };
}


function spectralEnergyAtTime(features,time,windowSec=CFG.spectralWindowSec){
  const hop=features.hopSec;
  const center=Math.round(time/hop);
  const radius=Math.max(1,Math.round(windowSec/hop));

  let low=0,mid=0,high=0,count=0;

  for(let i=Math.max(0,center-radius);i<=Math.min(features.onset.length-1,center+radius);i++){
    // Peso triangular para privilegiar o centro do evento.
    const dist=Math.abs(i-center)/Math.max(1,radius);
    const w=1-dist*.65;

    low+=(features.onsetLow?.[i]||0)*w;
    mid+=(features.onsetMid?.[i]||0)*w;
    high+=(features.onsetHigh?.[i]||0)*w;
    count+=w;
  }

  if(count>0){
    low/=count;
    mid/=count;
    high/=count;
  }

  const total=low+mid+high+1e-9;

  return {
    low,
    mid,
    high,
    lowRatio:low/total,
    midRatio:mid/total,
    highRatio:high/total
  };
}

function characterizeRhythmLayer(features,eventTimes){
  if(!Array.isArray(eventTimes) || eventTimes.length<CFG.spectralMinEvents){
    return {
      low:0,mid:0,high:0,
      label:'evidência insuficiente',
      confidence:0,
      samples:eventTimes?.length||0
    };
  }

  const samples=eventTimes.map(t=>spectralEnergyAtTime(features,t));

  // Mediana reduz o efeito de ataques isolados muito fortes.
  const low=median(samples.map(s=>s.lowRatio));
  const mid=median(samples.map(s=>s.midRatio));
  const high=median(samples.map(s=>s.highRatio));

  const sum=low+mid+high||1;
  const ratios={
    low:low/sum,
    mid:mid/sum,
    high:high/sum
  };

  const sorted=Object.entries(ratios).sort((a,b)=>b[1]-a[1]);
  const first=sorted[0];
  const second=sorted[1];
  const dominance=first[1]-second[1];

  let label='equilibrado';
  if(dominance>=CFG.spectralDominanceThreshold){
    if(first[0]==='low') label='predominância grave';
    else if(first[0]==='mid') label='predominância média';
    else label='predominância aguda';
  }else{
    const pair=new Set([first[0],second[0]]);
    if(pair.has('low')&&pair.has('mid')) label='grave + médio';
    else if(pair.has('mid')&&pair.has('high')) label='médio + agudo';
    else if(pair.has('low')&&pair.has('high')) label='grave + agudo';
  }

  // Mede consistência da assinatura espectral entre eventos.
  const vectors=samples.map(s=>[s.lowRatio,s.midRatio,s.highRatio]);
  const means=[0,1,2].map(k=>mean(vectors.map(v=>v[k])));
  const variances=[0,1,2].map(k=>stdev(vectors.map(v=>v[k])));
  const dispersion=mean(variances);
  const consistency=clamp(1-dispersion/.28,0,1);

  return {
    low:ratios.low,
    mid:ratios.mid,
    high:ratios.high,
    label,
    confidence:consistency,
    samples:samples.length
  };
}


function transientShapeAt(features,time){
  const hop=features.hopSec;
  const center=Math.round(time/hop);
  const attackR=Math.max(1,Math.round(CFG.instrumentTransientWindowSec/hop));
  const tailR=Math.max(2,Math.round(CFG.instrumentTailWindowSec/hop));

  const env=features.onset;
  let peak=0;
  for(let i=Math.max(0,center-attackR);i<=Math.min(env.length-1,center+attackR);i++){
    peak=Math.max(peak,env[i]||0);
  }

  let tail=0,count=0;
  for(let i=Math.max(0,center+attackR);i<=Math.min(env.length-1,center+tailR);i++){
    tail+=(env[i]||0); count++;
  }
  tail=count?tail/count:0;

  const sharpness=peak/(tail+1e-6);
  return {peak,tail,sharpness};
}

function classifyInstrumentLayer(features,eventTimes,spectral){
  if(!spectral || !Array.isArray(eventTimes) || eventTimes.length<CFG.spectralMinEvents){
    return {label:'indeterminado',confidence:0};
  }

  const shapes=eventTimes.map(t=>transientShapeAt(features,t));
  const sharpness=median(shapes.map(s=>s.sharpness));
  const attack=median(shapes.map(s=>s.peak));
  const tail=median(shapes.map(s=>s.tail));

  const l=spectral.low||0;
  const m=spectral.mid||0;
  const h=spectral.high||0;

  // Heurísticas de classes amplas, não reconhecimento de instrumento exato.
  const candidates=[];

  // Kick / bumbo: grave dominante, ataque definido, pouca sustentação relativa.
  candidates.push({
    label:'bumbo / fonte grave percussiva',
    score:
      l*.58 +
      clamp((l-m),0,1)*.18 +
      clamp(sharpness/4,0,1)*.14 +
      clamp(1-h,0,1)*.10
  });

  // Snare/clap: médios/agudos presentes e ataque muito marcado.
  candidates.push({
    label:'caixa / palma / ataque médio-agudo',
    score:
      m*.34 +
      h*.30 +
      clamp(sharpness/5,0,1)*.24 +
      clamp(1-l,0,1)*.12
  });

  // Hi-hat/shaker: agudos predominantes e transiente curto.
  candidates.push({
    label:'chimbal / shaker / fonte aguda curta',
    score:
      h*.60 +
      clamp(h-m,0,1)*.16 +
      clamp(sharpness/5.5,0,1)*.18 +
      clamp(1-l,0,1)*.06
  });

  // Tom/conga: grave+médio, ataque menos seco e cauda um pouco maior.
  candidates.push({
    label:'tom / conga / fonte grave-média',
    score:
      (l+m)*.36 +
      clamp(1-Math.abs(l-m),0,1)*.16 +
      clamp(tail/(attack+1e-6)*4,0,1)*.20 +
      clamp(1-h,0,1)*.12
  });

  // Percussão média genérica.
  candidates.push({
    label:'percussão média',
    score:
      m*.52 +
      clamp(1-Math.abs(l-h),0,1)*.12 +
      clamp(sharpness/4.5,0,1)*.16
  });

  candidates.sort((a,b)=>b.score-a.score);
  const best=candidates[0];
  const second=candidates[1]||{score:0};

  // Confiança combina separação entre hipóteses e consistência espectral.
  const margin=clamp((best.score-second.score)/.25,0,1);
  const confidence=clamp(
    margin*.55 +
    (spectral.confidence||0)*.35 +
    clamp(eventTimes.length/24,0,1)*.10,
    0,1
  );

  if(confidence<CFG.instrumentMinConfidence){
    return {
      label:'classe instrumental incerta',
      confidence
    };
  }

  return {
    label:best.label,
    confidence,
    sharpness,
    attack,
    tail
  };
}

function renderInstrumentProfile(prefix,profile){
  const label=$(`${prefix}InstrumentLabel`);
  const confidence=$(`${prefix}InstrumentConfidence`);

  if(!label || !confidence)return;

  if(!profile){
    label.textContent='—';
    confidence.textContent='—';
    return;
  }

  label.textContent=profile.label||'indeterminado';
  confidence.textContent=fmtPct(profile.confidence||0);
}

function renderSpectralProfile(prefix,profile){
  const cap=s=>s.charAt(0).toUpperCase()+s.slice(1);

  const lowBar=$(`${prefix}LowBar`);
  const midBar=$(`${prefix}MidBar`);
  const highBar=$(`${prefix}HighBar`);

  const lowPct=$(`${prefix}LowPct`);
  const midPct=$(`${prefix}MidPct`);
  const highPct=$(`${prefix}HighPct`);
  const label=$(`${prefix}SpectralLabel`);

  if(!profile){
    if(label) label.textContent='—';
    return;
  }

  const values={
    low:Math.round((profile.low||0)*100),
    mid:Math.round((profile.mid||0)*100),
    high:Math.round((profile.high||0)*100)
  };

  if(lowBar) lowBar.style.width=`${values.low}%`;
  if(midBar) midBar.style.width=`${values.mid}%`;
  if(highBar) highBar.style.width=`${values.high}%`;

  if(lowPct) lowPct.textContent=`${values.low}%`;
  if(midPct) midPct.textContent=`${values.mid}%`;
  if(highPct) highPct.textContent=`${values.high}%`;

  if(label){
    label.textContent=profile.label||'—';
    label.title=`Consistência espectral: ${fmtPct(profile.confidence||0)} · amostras: ${profile.samples||0}`;
  }
}

function stabilityFromBeats(beats){
  if(beats.length<4) return 0;
  const ints=[];
  for(let i=1;i<beats.length;i++){
    ints.push(beats[i]-beats[i-1]);
  }
  const m=median(ints)||1;
  const mad=median(ints.map(v=>Math.abs(v-m)));
  return clamp(1-(mad/m)*14,0,1);
}

async function analyze(){
  await ensureCtx();

  setProgress(5,'Decodificando áudio…');
  const ab=await state.file.arrayBuffer();
  state.buffer=await state.ctx.decodeAudioData(ab.slice(0));

  const mono=downmix(state.buffer);

  setProgress(24,'Extraindo indícios rítmicos…');
  await new Promise(r=>setTimeout(r,10));
  const features=extractOnsetEnvelope(mono,state.buffer.sampleRate);

  setProgress(43,'Estimando BPM e fase inicial…');
  const tempo=estimateTempo(features,state.buffer.duration);
  const segmentSpectrumMap=tempo.segments;
  const phase=estimatePhaseSegmentAware(
    features,
    segmentSpectrumMap,
    tempo.bpm
  );
  const initial=buildInitialGrid(
    tempo.bpm,
    phase.phase,
    state.buffer.duration
  );

  setProgress(62,'Alinhando a grade com a música inteira…');
  await new Promise(r=>setTimeout(r,10));
  const aligned=alignGridGlobal(
    initial.beats,
    features,
    segmentSpectrumMap,
    initial.interval
  );

  setProgress(80,'Regularizando os tempos corrigidos…');
  const regularized=regularizeAligned(
    initial.beats,
    aligned.times,
    aligned.selected,
    initial.interval
  );

  setProgress(92,'Calculando confiança do alinhamento…');
  const quality=alignmentQuality(
    regularized.corrections,
    regularized.confidences,
    aligned.selected
  );

  const cycle=detectCycle(
    features.onset,
    features.hopSec,
    regularized.beats
  );

  const stability=stabilityFromBeats(regularized.beats);

  const secondary=buildSecondaryCandidates(
    features,
    regularized.beats,
    initial.interval
  );

  const primarySpectral=characterizeRhythmLayer(
    features,
    regularized.beats
  );

  const secondarySpectral=characterizeRhythmLayer(
    features,
    secondary.events||[]
  );

  const primaryInstrument=classifyInstrumentLayer(
    features,
    regularized.beats,
    primarySpectral
  );

  const secondaryInstrument=classifyInstrumentLayer(
    features,
    secondary.events||[],
    secondarySpectral
  );

  const localBpms=[];
  for(let i=1;i<regularized.beats.length;i++){
    const dt=regularized.beats[i]-regularized.beats[i-1];
    if(dt>.2&&dt<2) localBpms.push(60/dt);
  }

  state.analysis={
    bpm:tempo.bpm,
    interval:initial.interval,
    duration:state.buffer.duration,
    initialBeats:initial.beats,
    correctedBeats:regularized.beats,
    corrections:regularized.corrections,
    beatConfidences:regularized.confidences,
    alignment:quality,
    cycleLength:cycle.length,
    cycleConfidence:cycle.confidence,
    stability,
    tempoConfidence:clamp(
      (tempo.score+.05)/.65,
      0,1
    ),
    bpmVariation:stdev(localBpms),
    onset:features.onset,
    hopSec:features.hopSec,
    secondaryLayer:secondary,
    primarySpectral,
    secondarySpectral,
    primaryInstrument,
    secondaryInstrument,
    segmentSpectrumMap:segmentSpectrumMap.map(s=>({
      start:s.start,
      end:s.end,
      band:s.band,
      score:s.score
    }))
  };

  setProgress(100,'Grade rítmica corrigida antes da reprodução.');
  renderAnalysis();
}

function renderAnalysis(){
  const a=state.analysis;

  $('bpm').textContent=a.bpm.toFixed(1);
  $('confidence').textContent=fmtPct(a.tempoConfidence);
  $('stability').textContent=fmtPct(a.stability);
  $('interval').textContent=`${Math.round(a.interval*1000)} ms`;
  $('cycle').textContent=`${a.cycleLength} pulsos`;
  $('tempoVariation').textContent=`±${a.bpmVariation.toFixed(1)} BPM`;

  $('alignmentConfidence').textContent=fmtPct(a.alignment.confidence);
  $('meanAlignmentCorrection').textContent=`${(a.alignment.meanAbs*1000).toFixed(1)} ms`;
  $('maxAlignmentCorrection').textContent=`${(a.alignment.maxAbs*1000).toFixed(1)} ms`;
  $('alignedBeats').textContent=String(a.alignment.aligned);
  $('preservedBeats').textContent=String(a.alignment.preserved);
  $('gridMode').textContent='OFFLINE CORRIGIDA';

  const sec=a.secondaryLayer;
  $('secondaryRelation').textContent=sec?.relation||'—';
  $('secondaryConfidence').textContent=sec?.events?.length?fmtPct(sec.confidence):'não confirmada';
  $('secondaryEvents').textContent=String(sec?.events?.length||0);

  renderSpectralProfile('primary',a.primarySpectral);
  renderSpectralProfile(
    'secondary',
    sec?.events?.length ? a.secondarySpectral : null
  );

  renderInstrumentProfile('primary',a.primaryInstrument);
  renderInstrumentProfile(
    'secondary',
    sec?.events?.length ? a.secondaryInstrument : null
  );

  const badge=$('syncLock');
  badge.textContent=a.alignment.confidence>=.72?'PRONTA':'REVISAR';
  badge.className=a.alignment.confidence>=.72
    ? 'sync-badge ready'
    : 'sync-badge warn';

  const cls=a.alignment.confidence>=.72?'good':'warn';

  $('pedagogy').innerHTML=`
    <h3>Leitura pedagógica</h3>
    <p>
      O sistema estimou <strong>${a.bpm.toFixed(1)} BPM</strong> e alinhou a grade
      métrica aos eventos rítmicos mais coerentes da música antes da reprodução.
      A execução usa diretamente a grade corrigida, sem alterar BPM ou drift
      durante o play. A marcação dos pulsos utiliza, em cada segmento da faixa,
      o espectro de maior relevância rítmica entre graves, médios e agudos.
    </p>
    <div class="confidence-note ${cls}">
      Confiança do alinhamento: <strong>${fmtPct(a.alignment.confidence)}</strong>.
      Correção média: <strong>${(a.alignment.meanAbs*1000).toFixed(1)} ms</strong>.
    </div>`;

  $('playBtn').disabled=false;
  $('stopBtn').disabled=false;
  $('tapBtn').disabled=false;

  buildCountGrid();
  buildSecondaryGrid();
  updateDevicePanel();
}

function buildCountGrid(){
  const grid=$('countGrid');
  if(!grid) return;

  const count=state.analysis?.cycleLength||4;
  grid.innerHTML='';
  grid.style.gridTemplateColumns=`repeat(${count},1fr)`;

  for(let i=1;i<=count;i++){
    const el=document.createElement('div');
    el.className='beat';
    el.id=`beat-${i}`;
    el.innerHTML=`<span>${i}</span>${i<count?'<span class="sub">e</span>':''}`;
    grid.appendChild(el);
  }

  grid.classList.toggle(
    'show-sub',
    !!$('subdivisionToggle')?.checked
  );
}


function buildSecondaryGrid(){
  const wrap=$('secondaryLayerWrap');
  const grid=$('secondaryGrid');
  if(!wrap || !grid)return;

  const sec=state.analysis?.secondaryLayer;
  const enabled=$('secondaryToggle')?.checked!==false;

  if(!sec || !sec.events?.length || !enabled){
    wrap.style.display='none';
    grid.innerHTML='';
    return;
  }

  wrap.style.display='';
  grid.innerHTML='';

  const count=Math.min(8,Math.max(2,Math.round(
    (state.analysis.cycleLength||4) *
    (state.analysis.interval/(sec.interval||state.analysis.interval))
  )));

  grid.style.gridTemplateColumns=`repeat(${count},1fr)`;

  for(let i=1;i<=count;i++){
    const el=document.createElement('div');
    el.className='beat';
    el.id=`secondary-beat-${i}`;
    el.innerHTML=`<span>${i}</span>`;
    grid.appendChild(el);
  }
}

function flashSecondaryBeat(n){
  if(state.lastSecondaryVisual>0){
    $(`secondary-beat-${state.lastSecondaryVisual}`)?.classList.remove('active');
  }
  $(`secondary-beat-${n}`)?.classList.add('active');
  state.lastSecondaryVisual=n;
}

function estimatedAudioLatency(){
  const ctx=state.ctx;
  if(!ctx) return 0;

  if(Number.isFinite(ctx.outputLatency)&&ctx.outputLatency>=0){
    return clamp(ctx.outputLatency,0,.25);
  }

  if(Number.isFinite(ctx.baseLatency)&&ctx.baseLatency>=0){
    return clamp(ctx.baseLatency,0,.25);
  }

  return 0;
}

function estimateVisualLatencyFromFrames(){
  const arr=state.rafIntervals
    .slice(-CFG.visualCalibrationFrames)
    .filter(v=>v>5&&v<80);

  const frameMs=arr.length?median(arr):16.67;
  return clamp(frameMs/2000,0,.035);
}

function updateFrameCalibration(ts){
  if(state.lastRafTs){
    const dt=ts-state.lastRafTs;
    if(dt>3&&dt<100){
      state.rafIntervals.push(dt);
      if(state.rafIntervals.length>180){
        state.rafIntervals.shift();
      }
    }
  }

  state.lastRafTs=ts;

  if(
    !state.visualLatencyFrozen &&
    state.rafIntervals.length>=CFG.visualCalibrationFrames
  ){
    state.visualLatencySec=estimateVisualLatencyFromFrames();
    state.visualLatencyFrozen=true;
  }
}

function deviceVisualLead(){
  const visual=state.visualLatencyFrozen
    ? state.visualLatencySec
    : estimateVisualLatencyFromFrames();

  const audio=estimatedAudioLatency();

  return clamp(visual-audio,-.080,.080);
}

function updateDevicePanel(){
  const audio=estimatedAudioLatency();
  const visual=state.visualLatencyFrozen
    ? state.visualLatencySec
    : estimateVisualLatencyFromFrames();

  const arr=state.rafIntervals.slice(-90).filter(v=>v>5&&v<80);
  const hz=arr.length?1000/median(arr):0;

  $('audioLatency').textContent=`${(audio*1000).toFixed(1)} ms`;
  $('visualLatency').textContent=`${(visual*1000).toFixed(1)} ms`;
  $('refreshRate').textContent=hz?`${hz.toFixed(1)} Hz`:'—';
}

function scheduleClick(when,accent){
  if(!$('clickToggle')?.checked) return;

  const o=state.ctx.createOscillator();
  const g=state.ctx.createGain();

  o.frequency.value=accent?1320:920;
  g.gain.setValueAtTime(accent?.12:.07,when);
  g.gain.exponentialRampToValueAtTime(.001,when+.045);

  o.connect(g);
  g.connect(state.ctx.destination);

  o.start(when);
  o.stop(when+.05);
}

function flashBeat(n){
  if(state.lastVisual>0){
    $(`beat-${state.lastVisual}`)?.classList.remove('active');
  }

  $(`beat-${n}`)?.classList.add('active');
  state.lastVisual=n;
}

async function start(){
  if(!state.analysis||state.running) return;

  await ensureCtx();
  stop();

  state.running=true;
  state.beatIndex=0;
  state.secondaryIndex=0;
  state.lastVisual=-1;
  state.lastSecondaryVisual=-1;
  state.lastRafTs=0;
  state.rafIntervals=[];
  state.visualLatencyFrozen=false;
  state.visualLatencySec=0;

  state.hits=0;
  state.tapErrors=[];
  state.streak=0;
  state.tappedBeats.clear();
  updateTapStats();

  const src=state.ctx.createBufferSource();
  src.buffer=state.buffer;
  src.connect(state.ctx.destination);

  state.startAt=state.ctx.currentTime+.16;
  src.start(state.startAt);
  state.source=src;

  const cycle=state.analysis.cycleLength||4;

  // Clique pode ser pré-agendado porque correctedBeats não muda durante o play.
  for(let i=0;i<state.analysis.correctedBeats.length;i++){
    scheduleClick(
      state.startAt+state.analysis.correctedBeats[i],
      (i%cycle)===0
    );
  }

  await requestWakeLock();
  state.raf=requestAnimationFrame(loop);
}

function stop(){
  if(state.source){
    try{state.source.stop();}catch(_){}
    state.source=null;
  }

  state.running=false;
  cancelAnimationFrame(state.raf);

  if(state.lastVisual>0){
    $(`beat-${state.lastVisual}`)?.classList.remove('active');
  }
  if(state.lastSecondaryVisual>0){
    $(`secondary-beat-${state.lastSecondaryVisual}`)?.classList.remove('active');
  }

  state.lastVisual=-1;
  state.lastSecondaryVisual=-1;

  const fill=$('timelineFill');
  if(fill) fill.style.width='0%';

  releaseWakeLock();
}

function loop(ts){
  if(!state.running) return;

  updateFrameCalibration(ts);

  const elapsed=state.ctx.currentTime-state.startAt;
  const a=state.analysis;
  const beats=a.correctedBeats;
  const cycle=a.cycleLength||4;
  const visualLead=deviceVisualLead();

  while(state.beatIndex<beats.length){
    const target=beats[state.beatIndex]+visualLead;

    if(elapsed+.003<target) break;

    flashBeat((state.beatIndex%cycle)+1);
    state.beatIndex++;
  }

  const sec=a.secondaryLayer;
  if(sec?.events?.length && $('secondaryToggle')?.checked){
    const secGridCount=$('secondaryGrid')?.children.length||0;

    while(state.secondaryIndex<sec.events.length){
      const target=sec.events[state.secondaryIndex]+visualLead;
      if(elapsed+.003<target) break;

      if(secGridCount>0){
        flashSecondaryBeat((state.secondaryIndex%secGridCount)+1);
      }
      state.secondaryIndex++;
    }
  }

  $('timelineFill').style.width=
    `${clamp(elapsed/a.duration,0,1)*100}%`;

  updateDevicePanel();

  if(elapsed>=a.duration){
    stop();
    return;
  }

  state.raf=requestAnimationFrame(loop);
}

function nearestBeatError(elapsed){
  const beats=state.analysis.correctedBeats;

  let lo=0,hi=beats.length-1;
  while(lo<=hi){
    const mid=(lo+hi)>>1;
    if(beats[mid]<elapsed) lo=mid+1;
    else hi=mid-1;
  }

  let best=-1,d=Infinity;

  for(let i=Math.max(0,lo-3);i<=Math.min(beats.length-1,lo+3);i++){
    const diff=Math.abs(elapsed-beats[i]);
    if(diff<d){
      d=diff;
      best=i;
    }
  }

  return {index:best,error:d};
}

function tap(){
  if(!state.running) return;

  const elapsed=state.ctx.currentTime-state.startAt;
  const {index,error}=nearestBeatError(elapsed);

  if(index<0||state.tappedBeats.has(index)) return;

  const window=Math.min(.16,state.analysis.interval*.24);

  if(error<=window){
    state.tappedBeats.add(index);
    state.hits++;
    state.streak++;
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
    ? `${Math.round(mean(state.tapErrors)*1000)} ms`
    : '—';
}

const audioFileEl=$('audioFile');

if(audioFileEl){
  audioFileEl.addEventListener('change',async e=>{
    const f=e.target.files?.[0];
    if(!f) return;

    stop();

    state.file=f;
    $('fileName').textContent=f.name;
    $('playBtn').disabled=true;
    $('tapBtn').disabled=true;

    setProgress(3,'Preparando análise…');

    try{
      await analyze();
    }catch(err){
      console.error(err);
      setProgress(
        0,
        `Falha ao analisar: ${err?.message||err}`
      );
    }
  });
}

$('playBtn')?.addEventListener('click',start);
$('stopBtn')?.addEventListener('click',stop);
$('tapBtn')?.addEventListener('click',tap);
$('subdivisionToggle')?.addEventListener('change',buildCountGrid);
$('secondaryToggle')?.addEventListener('change',buildSecondaryGrid);
$('themeBtn')?.addEventListener(
  'click',
  ()=>document.body.classList.toggle('light')
);

document.addEventListener('visibilitychange',async()=>{
  if(document.visibilityState==='visible'&&state.running){
    await requestWakeLock();
  }
});

document.addEventListener('keydown',e=>{
  if(e.code==='Space'){
    e.preventDefault();
    if(state.running) tap();
  }
});

buildCountGrid();
})();
