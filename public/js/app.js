/* CIPHER ACADEMY — MUSICALITY DRILLS v12.1 — PERSISTÊNCIA RESILIENTE
   Fluxo único: áudio do usuário -> identificação -> cache JSON -> análise DSP quando necessária.
   A grade beatTimes[] continua sendo a fonte temporal dos sinais, PULSO e scoring. */
'use strict';

const E_MARKER_MAP = ['a0','a1','a2','a3','b0','b1','b2','b3'];
const BEATS_PER_BAR = 4;
const PADS_PER_CYCLE = 8;
const W_PERFECT = 0.09;
const W_HIT = 0.22;
const LEAD_IN = 1.0;

const TRACKS = [];

let state = {
  phase: 'idle', // idle|loading|analyzing|ready|countdown|playing|finished| error
  running:false, countdown:false, starting:false, analyzing:false,
  currentTrackIdx:0, runId:0,
  audioCtx:null, masterGain:null, audioStartTime:0, audioSource:null,
  hits:0, missedBeats:0, wrongHits:0, misses:0, streak:0, maxStreak:0, // wrongHits/misses = somente PULSO/Espaço fora do tempo
  pulseAssists:0, pulseErrorSum:0,
  processedBeats:new Set(), scheduledBeats:[], subdivisions:[],
  nextBeatFxIdx:0, nextSubdivisionFxIdx:0, nextBeatVisualIdx:0, nextSubdivisionVisualIdx:0,
  animFrame:null, timelineDuration:0, totalDuration:0,
  feedbackTimeout:null, padTimers:[], worker:null, selectedFile:null,
  uploadedTrack:null, musicCatalog:null, currentFingerprint:null,
  persistenceMode:'unknown', lastPersistenceError:null,
  syncCal:{displayLatencyMs:8.3,manualGridOffsetMs:0,autoDisplay:true},
  gridDiag:{available:false,globalOffsetMs:0,residualMeanAbsMs:0,residualJitterMs:0,meanAbsCorrectionMs:0,maxCorrectionMs:0,suspicious:0,total:0,anchors:0,rejected:0,trackerConfidence:0,searchWindowMs:0,quality:'—'},
  rhythmTracker:{active:false,phaseMs:0,targetPhaseMs:0,maxStepMs:5,confidence:0,anchors:[],lastBeatIdx:-1},
  syncDiag:{
    active:false, samples:[], frameSamples:[], beatsObserved:0,
    signedSumMs:0, absSumMs:0, maxAbsMs:0, lastErrorMs:0,
    lastFrameTs:null, frameSumMs:0, frameCount:0, maxFrameMs:0, droppedFrames:0,
    lastUiUpdate:0
  }
};

function bpm2sec(bpm){ return 60/bpm; }
function windows(bpm){ const b=bpm2sec(bpm); return {perfect:W_PERFECT*b, hit:W_HIT*b, lead:LEAD_IN*b}; }
function currentTrack(){ return TRACKS[state.currentTrackIdx] || null; }
function currentWindows(){ const t=currentTrack(); return t ? windows(t.bpm) : {perfect:.06,hit:.12,lead:.5}; }
function beatIntervalAt(beats, idx, fallbackBpm){
  const fallback=bpm2sec(fallbackBpm);
  const prev=idx>0 ? beats[idx].time-beats[idx-1].time : NaN;
  const next=idx<beats.length-1 ? beats[idx+1].time-beats[idx].time : NaN;
  const vals=[prev,next].filter(v=>Number.isFinite(v)&&v>.12&&v<3);
  if(!vals.length) return fallback;
  return vals.reduce((a,b)=>a+b,0)/vals.length;
}
function windowsForBeat(beats,idx,bpm){
  const b=beatIntervalAt(beats,idx,bpm);
  return {
    perfect:Math.min(.090,Math.max(.040,W_PERFECT*b)),
    hit:Math.min(.160,Math.max(.085,W_HIT*b)),
    lead:Math.min(1.25,Math.max(.22,LEAD_IN*b))
  };
}
function now(){
  return state.audioCtx ? state.audioCtx.currentTime-state.audioStartTime : 0;
}
function padTimer(fn,ms){ state.padTimers.push(setTimeout(fn,ms)); }

async function ensureAudio(){
  if(!state.audioCtx) state.audioCtx = new (window.AudioContext||window.webkitAudioContext)();
  if(state.audioCtx.state==='suspended') await state.audioCtx.resume();
}

function openBus(){
  const ctx=state.audioCtx;
  if(state.masterGain){ try{state.masterGain.disconnect();}catch(_){} }
  state.masterGain=ctx.createGain(); state.masterGain.gain.setValueAtTime(1,ctx.currentTime); state.masterGain.connect(ctx.destination);
}
function closeBus(){
  if(!state.masterGain) return;
  const g=state.masterGain, ctx=state.audioCtx, t=ctx.currentTime;
  try{g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value,t); g.gain.linearRampToValueAtTime(0,t+.04);}catch(_){}
  setTimeout(()=>{try{g.disconnect();}catch(_){}},120); state.masterGain=null;
}
function bus(){ return state.masterGain||state.audioCtx.destination; }

function playKick(when){const c=state.audioCtx,t=when??c.currentTime,o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(bus());o.frequency.setValueAtTime(160,t);o.frequency.exponentialRampToValueAtTime(40,t+.08);g.gain.setValueAtTime(1,t);g.gain.exponentialRampToValueAtTime(.001,t+.28);o.start(t);o.stop(t+.29);}
function playSnare(when){const c=state.audioCtx,t=when??c.currentTime,b=c.createBuffer(1,Math.floor(c.sampleRate*.12),c.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/d.length,1.5);const s=c.createBufferSource(),g=c.createGain();s.buffer=b;s.connect(g);g.connect(bus());g.gain.setValueAtTime(.65,t);g.gain.exponentialRampToValueAtTime(.001,t+.12);s.start(t);}
function playHat(when){const c=state.audioCtx,t=when??c.currentTime,b=c.createBuffer(1,Math.floor(c.sampleRate*.05),c.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/d.length,2);const s=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();f.type='highpass';f.frequency.value=6000;s.buffer=b;s.connect(f);f.connect(g);g.connect(bus());g.gain.setValueAtTime(.3,t);g.gain.exponentialRampToValueAtTime(.001,t+.05);s.start(t);}
function playBeat(type,when){if(type==='kick')playKick(when);else if(type==='snare')playSnare(when);else playHat(when);}
function playClick(when,accent=false){const c=state.audioCtx,t=when??c.currentTime,o=c.createOscillator(),g=c.createGain();o.frequency.value=accent?1600:1100;o.connect(g);g.connect(bus());g.gain.setValueAtTime(accent?.18:.10,t);g.gain.exponentialRampToValueAtTime(.001,t+.04);o.start(t);o.stop(t+.05);}
function playESubdivision(when){const c=state.audioCtx,t=when??c.currentTime,o=c.createOscillator(),g=c.createGain();o.frequency.value=2200;o.connect(g);g.connect(bus());g.gain.setValueAtTime(.055,t);g.gain.exponentialRampToValueAtTime(.001,t+.025);o.start(t);o.stop(t+.03);}
function playHitFeedback(perfect){const c=state.audioCtx,t=c.currentTime,o=c.createOscillator(),g=c.createGain();o.frequency.value=perfect?1320:880;o.connect(g);g.connect(c.destination);g.gain.setValueAtTime(.22,t);g.gain.exponentialRampToValueAtTime(.001,t+.07);o.start(t);o.stop(t+.08);}
function playMissFeedback(){const c=state.audioCtx,t=c.currentTime,o=c.createOscillator(),g=c.createGain();o.type='sawtooth';o.frequency.value=180;o.connect(g);g.connect(c.destination);g.gain.setValueAtTime(.18,t);g.gain.exponentialRampToValueAtTime(.001,t+.10);o.start(t);o.stop(t+.11);}

function realWaveform(track,W=400,H=40){
  const a=track.waveform||[]; if(!a.length) return `M0,${H/2} L${W},${H/2}`;
  let p=''; for(let x=0;x<W;x++){const v=a[Math.min(a.length-1,Math.floor(x/W*a.length))]||0;const y=H/2-v*(H*.44);p+=`${x?'L':'M'}${x},${y} `;} return p;
}
function buildWaveformSVG(track){
  const W=400,H=40,p=realWaveform(track,W,H);
  let ticks=''; for(const b of track.pattern){const x=b.time/track.duration*W,tickH=b.beatInBar===1?10:6;ticks+=`<line x1="${x}" y1="${H/2-tickH}" x2="${x}" y2="${H/2+tickH}" stroke="${track.color}" stroke-width="1.4" opacity="${b.beatInBar===1?.58:.28}"/>`;}
  return `<svg class="md-track-wave" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="${p}" fill="none" stroke="${track.color}" stroke-width="1.35"/>${ticks}</svg>`;
}



function buildTracks(){
  const c=document.getElementById('md-tracks'); c.innerHTML='';
  c.hidden = TRACKS.length === 0;
  TRACKS.forEach((track,idx)=>{const d=document.createElement('div');d.className='md-track custom-track'+(idx===state.currentTrackIdx?' active-track':'');d.id=`md-track-${idx}`;d.setAttribute('aria-label',track.name);d.innerHTML=buildWaveformSVG(track)+`<div class="md-track-label">UP</div><div class="md-track-cursor" id="md-cursor-${idx}" style="left:0%"></div>`;c.appendChild(d);});
}

function resetTransport(){
  state.padTimers.forEach(clearTimeout); state.padTimers=[];
  document.getElementById('md-progress').style.width='0%';
  document.querySelectorAll('.md-track-cursor').forEach(c=>c.style.left='0%');
  document.querySelectorAll('.md-hit-marker').forEach(e=>e.remove());
  /*document.querySelectorAll('.md-e-marker').forEach(e=>e.classList.remove('e-pulse'));
  document.getElementById('md-pulse-btn').classList.remove('pulse-on','armed','pulse-miss');*/
    document.getElementById('md-pulse-btn').classList.remove('pulse-on','pulse-miss');
  const ind=document.getElementById('md-beat-indicator');ind.textContent='BEAT —/—';ind.classList.remove('active');
  document.getElementById('md-hint').textContent='Aperte START e toque nos beats no tempo certo';
  for(let i=1;i<=8;i++)setPadState(i,'idle');
}
function selectTrack(idx){
  if(!TRACKS.length) return;
  if(state.countdown)cancelCountdown(); if(state.running)stopDrill(false); resetTransport(); state.currentTrackIdx=idx;
  const t=currentTrack(); if(!t) return;
  document.getElementById('md-track-name').textContent=t.name; document.getElementById('md-bpm-badge').textContent=`${t.bpm.toFixed(1)} BPM`;
  document.querySelectorAll('.md-track').forEach((el,i)=>el.classList.toggle('active-track',i===idx));
  document.getElementById('md-mode-badge').textContent=t.analysis?.cacheHit?'MAPA REUTILIZADO':'ÁUDIO ANALISADO';
  document.getElementById('md-btn-start').disabled=false;
}

async function sha256Hex(arrayBuffer){
  if(!globalThis.crypto?.subtle) throw new Error('SHA-256 indisponível neste navegador. Execute via localhost/HTTPS.');
  const hash=await crypto.subtle.digest('SHA-256',arrayBuffer);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
const RHYTHM_DB_NAME = 'musicality-drills-rhythm-cache';
const RHYTHM_DB_VERSION = 1;
const RHYTHM_STORE = 'tracks';

function openRhythmDb(){
  return new Promise((resolve,reject)=>{
    if(!('indexedDB' in globalThis)) return reject(new Error('IndexedDB indisponível neste navegador.'));
    let req;
    try{ req=indexedDB.open(RHYTHM_DB_NAME,RHYTHM_DB_VERSION); }
    catch(err){ reject(err); return; }
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains(RHYTHM_STORE)) db.createObjectStore(RHYTHM_STORE,{keyPath:'fingerprint'});
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error||new Error('Falha ao abrir IndexedDB.'));
    req.onblocked=()=>reject(new Error('IndexedDB bloqueado por outra aba.'));
  });
}
async function idbGetAllTracks(){
  const db=await openRhythmDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(RHYTHM_STORE,'readonly');
      const req=tx.objectStore(RHYTHM_STORE).getAll();
      req.onsuccess=()=>resolve(Array.isArray(req.result)?req.result:[]);
      req.onerror=()=>reject(req.error||new Error('Falha ao ler cache IndexedDB.'));
    });
  }finally{ db.close(); }
}
async function idbPutTrack(record){
  const db=await openRhythmDb();
  try{
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(RHYTHM_STORE,'readwrite');
      tx.objectStore(RHYTHM_STORE).put({...record,_localCachedAt:new Date().toISOString()});
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(tx.error||new Error('Falha ao gravar cache IndexedDB.'));
      tx.onabort=()=>reject(tx.error||new Error('Gravação IndexedDB abortada.'));
    });
  }finally{ db.close(); }
}
function recordTime(entry){
  const t=Date.parse(entry?.updatedAt||entry?._localCachedAt||entry?.createdAt||'');
  return Number.isFinite(t)?t:0;
}
function mergeCatalogTracks(serverTracks=[],localTracks=[]){
  const map=new Map();
  for(const raw of serverTracks){
    if(!raw?.fingerprint) continue;
    map.set(raw.fingerprint,{...raw,cacheStorage:'json'});
  }
  for(const raw of localTracks){
    if(!raw?.fingerprint) continue;
    const previous=map.get(raw.fingerprint);
    if(!previous || recordTime(raw)>recordTime(previous)) map.set(raw.fingerprint,{...raw,cacheStorage:'indexeddb'});
  }
  return [...map.values()];
}
async function fetchJsonCatalog(){
  const controller='AbortController' in globalThis?new AbortController():null;
  const timer=controller?setTimeout(()=>controller.abort(),2500):null;
  try{
    // GET /api/music-tracks é servido pelo worker (protegido por m_session).
    // credentials:'same-origin' garante que o cookie de sessão viaje mesmo em
    // navegadores que não enviam credenciais por padrão em fetch same-origin
    // (Safari antigo). ts= evita cache intermediário do próprio worker.
    const r=await fetch(`/api/music-tracks?ts=${Date.now()}`,{
      cache:'no-store',
      credentials:'same-origin',
      headers:{'Accept':'application/json'},
      signal:controller?.signal
    });
    if(!r.ok) throw new Error(`/api/music-tracks retornou HTTP ${r.status}.`);
    const data=await r.json();
    if(!data||!Array.isArray(data.tracks)) throw new Error('/api/music-tracks devolveu payload inválido.');
    return data.tracks;
  }finally{ if(timer)clearTimeout(timer); }
}
async function loadMusicCatalog(){
  let serverTracks=[], localTracks=[], serverError=null, localError=null;
  try{ serverTracks=await fetchJsonCatalog(); }catch(err){ serverError=err; console.warn('Catálogo JSON indisponível.',err); }
  try{ localTracks=await idbGetAllTracks(); }catch(err){ localError=err; console.warn('Cache IndexedDB indisponível.',err); }
  const tracks=mergeCatalogTracks(serverTracks,localTracks);
  state.musicCatalog={version:1,tracks};
  state.persistenceMode=serverError?(localError?'memory':'indexeddb'):'server';
  state.lastPersistenceError=serverError||localError||null;
  return state.musicCatalog;
}
function validCachedRhythm(entry){
  return !!entry && /^[a-f0-9]{64}$/.test(entry.fingerprint||'') && Number(entry.bpm)>0 &&
    Array.isArray(entry.beats) && entry.beats.length>=4 && entry.beats.every(v=>Number.isFinite(Number(v))&&Number(v)>=0);
}
function findCachedTrack(fingerprint){return state.musicCatalog?.tracks?.find(t=>t.fingerprint===fingerprint)||null;}
function resultFromCache(entry){
  return {
    bpm:Number(entry.bpm),
    beats:entry.beats.map(Number),
    rawBeats:Array.isArray(entry.rawBeats)&&entry.rawBeats.length===entry.beats.length?entry.rawBeats.map(Number):entry.beats.map(Number),
    confidence:Number(entry.confidence)||0,
    tempoStability:Number(entry.tempoStability)||0,
    tempoCandidates:Array.isArray(entry.tempoCandidates)?entry.tempoCandidates.map(c=>typeof c==='number'?{bpm:c,score:0}:c):[],
    refinement:entry.refinement||null,
    source:entry.cacheStorage==='indexeddb'?'indexeddb':'music-tracks-json',
    cacheStorage:entry.cacheStorage||'json',cacheHit:true
  };
}
function upsertCatalogMemory(record,cacheStorage='indexeddb'){
  if(!state.musicCatalog||!Array.isArray(state.musicCatalog.tracks)) state.musicCatalog={version:1,tracks:[]};
  const i=state.musicCatalog.tracks.findIndex(t=>t.fingerprint===record.fingerprint);
  const normalized={...record,cacheStorage};
  if(i>=0)state.musicCatalog.tracks[i]=normalized;else state.musicCatalog.tracks.push(normalized);
}
async function postMusicReference(record){
  let r;
  try{
    r=await fetch('/api/music-tracks',{
      method:'POST',
      credentials:'same-origin',
      headers:{'Content-Type':'application/json','Accept':'application/json'},
      body:JSON.stringify({track:record})
    });
  }catch(err){
    throw new Error(`Servidor de persistência indisponível (${err.message||'falha de rede'}).`);
  }
  const raw=await r.text();
  let body={};try{body=raw?JSON.parse(raw):{};}catch(_){body={};}
  if(!r.ok){
    const detail=body.error||raw.slice(0,160)||r.statusText||'sem detalhes';
    throw new Error(`POST /api/music-tracks retornou HTTP ${r.status}: ${detail}`);
  }
  return body;
}
async function saveMusicReference(record){
  let serverResult=null, serverError=null, idbError=null;
  try{
    serverResult=await postMusicReference(record);
    state.persistenceMode='server';
  }catch(err){ serverError=err; console.warn('Persistência no servidor falhou; usando IndexedDB.',err); }

  // Sempre mantemos uma cópia no navegador. Isso permite reutilização imediata
  // mesmo se o projeto for aberto depois por Live Server ou hospedagem estática.
  try{
    await idbPutTrack(record);
    upsertCatalogMemory(record,'indexeddb');
  }catch(err){ idbError=err; console.warn('Persistência IndexedDB falhou.',err); }

  if(serverResult){
    // Se o endpoint funcionou, o JSON é a cópia canônica; a cópia IndexedDB é redundância.
    upsertCatalogMemory(record,'json');
    state.lastPersistenceError=idbError;
    return {ok:true,storage:idbError?'server':'server+indexeddb',server:serverResult,warning:idbError?.message||null};
  }
  if(!idbError){
    state.persistenceMode='indexeddb';
    state.lastPersistenceError=serverError;
    return {ok:true,storage:'indexeddb',serverError:serverError?.message||null};
  }

  // Último fallback: mantém o mapa em memória para que o treino atual não quebre.
  upsertCatalogMemory(record,'memory');
  state.persistenceMode='memory';
  state.lastPersistenceError=new Error(`${serverError?.message||'Servidor indisponível'} | ${idbError?.message||'IndexedDB indisponível'}`);
  return {ok:false,storage:'memory',error:state.lastPersistenceError.message};
}
function activateAnalyzedTrack(file,audioBuffer,waveform,result){
  const raw=Array.isArray(result.rawBeats)&&result.rawBeats.length===result.beats.length?result.rawBeats:result.beats;
  const pattern=result.beats.map((time,i)=>({time:Number(time),originalTime:Number(raw[i]??time),pad:(i%8)+1,beatInBar:(i%4)+1}));
  const uploaded={id:`local:${state.currentFingerprint||Date.now()}`,kind:'uploaded',name:`${stripExt(file.name)} · ${result.bpm.toFixed(1)} BPM`,bpm:result.bpm,color:'#ffb800',pattern,duration:audioBuffer.duration,audioBuffer,waveform,analysis:result};
  TRACKS.length=0;TRACKS.push(uploaded);state.uploadedTrack=uploaded;state.currentTrackIdx=0;
  buildTracks();selectTrack(0);renderAnalysis(result);state.phase='ready';
}
async function handleFileSelected(file){
  state.selectedFile=file||null;state.currentFingerprint=null;
  const n=document.getElementById('md-file-name');
  clearAnalysisUi();
  document.getElementById('md-result-overlay').classList.remove('show'); // <— fecha overlay pendente
  if(!file){n.textContent='Selecionar música';document.getElementById('md-mode-badge').textContent='AGUARDANDO ÁUDIO';return;}
  if(state.running)stopDrill(false);if(state.countdown)cancelCountdown();
  TRACKS.length=0;state.uploadedTrack=null;state.currentTrackIdx=0;buildTracks();resetTransport();
  document.getElementById('md-track-name').textContent='Reconhecendo música selecionada…';
  document.getElementById('md-bpm-badge').textContent='— BPM';
  document.getElementById('md-mode-badge').textContent='RECONHECENDO';
  document.getElementById('md-btn-start').disabled=true;
  n.textContent=file.name;
  await recognizeSelectedFile();
}
async function recognizeSelectedFile(){
  // Cancela análise anterior em curso: encerra worker, marca a corrida como
  // obsoleta e libera a flag para que esta chamada assuma o arquivo atual.
  if(state.analyzing){
    if(state.worker){ try{state.worker.terminate();}catch(_){ } state.worker=null; }
    state.analyzing=false;
  }
  const file=state.selectedFile;if(!file)return;
  const localRunId=++state.runId;
  state.analyzing=true;state.phase='loading';
  try{
    await ensureAudio();setAnalysisStatus('Lendo e identificando o arquivo…');setAnalysisProgress(2);
    const arr=await file.arrayBuffer();
    state.currentFingerprint=await sha256Hex(arr);
    setAnalysisStatus('Decodificando áudio…');setAnalysisProgress(5);
    const audioBuffer=await state.audioCtx.decodeAudioData(arr);
    if(audioBuffer.duration<3)throw new Error('O trecho precisa ter pelo menos 3 segundos.');
    const mono=mixToMono(audioBuffer),waveform=makeWaveformOverview(mono,1200);
    let cached=null;
    await loadMusicCatalog();cached=findCachedTrack(state.currentFingerprint);
    if(validCachedRhythm(cached) && Math.abs((Number(cached.duration)||audioBuffer.duration)-audioBuffer.duration)<0.75){
      const result=resultFromCache(cached);
      const baseBeats=Array.isArray(result.rawBeats)&&result.rawBeats.length===result.beats.length?result.rawBeats:result.beats;
      const refined=refineBeatGrid(mono,audioBuffer.sampleRate,baseBeats,result.bpm,result.tempoStability);
      result.rawBeats=[...baseBeats];result.beats=refined.beats;result.refinement=refined.diagnostic;setGridDiagnostic(refined.diagnostic);
      activateAnalyzedTrack(file,audioBuffer,waveform,result);
      setAnalysisProgress(100);setAnalysisStatus(`Música reconhecida · mapa rítmico reutilizado e estabilizado (${result.beats.length} beats)`,'ok');
      document.getElementById('md-analysis-detail').textContent=`Mapa reutilizado de ${result.cacheStorage==='indexeddb'?'IndexedDB':'music-tracks.json'} · ${result.beats.length} beats · ID ${state.currentFingerprint.slice(0,12)}…`;
      return;
    }
    setAnalysisStatus('Faixa nova · analisando transientes e periodicidade…');setAnalysisProgress(8);state.phase='analyzing';
    const result=await runRhythmWorker(mono,audioBuffer.sampleRate);
    if(localRunId!==state.runId) return;   // <— guarda de obsolescência
    result.rawBeats=[...result.beats];
    const refined=refineBeatGrid(mono,audioBuffer.sampleRate,result.rawBeats,result.bpm,result.tempoStability);
    result.beats=refined.beats;result.refinement=refined.diagnostic;setGridDiagnostic(refined.diagnostic);
    activateAnalyzedTrack(file,audioBuffer,waveform,result);
    document.getElementById('md-mode-badge').textContent='REGISTRANDO MAPA';
    setAnalysisStatus('Análise concluída · registrando dados da música…');
    const record={
      fingerprint:state.currentFingerprint,fileName:file.name,title:stripExt(file.name),mimeType:file.type||'',fileSize:file.size,
      lastModified:file.lastModified||0,duration:audioBuffer.duration,bpm:result.bpm,beats:result.beats,rawBeats:result.rawBeats||result.beats,
      confidence:result.confidence,tempoStability:result.tempoStability,tempoCandidates:result.tempoCandidates,refinement:result.refinement||state.gridDiag,
      status:'ready',source:'local-dsp',updatedAt:new Date().toISOString()
    };
    const saved=await saveMusicReference(record);
    if(saved.storage==='server+indexeddb'){
      document.getElementById('md-mode-badge').textContent='MAPA REGISTRADO';
      setAnalysisStatus(`Análise concluída · mapa salvo no JSON e no navegador · ${result.beats.length} beats`,'ok');
      document.getElementById('md-analysis-detail').textContent=`Persistência redundante: servidor + IndexedDB · ID ${state.currentFingerprint.slice(0,12)}…`;
    }else if(saved.storage==='server'){
      document.getElementById('md-mode-badge').textContent='MAPA REGISTRADO';
      setAnalysisStatus(`Análise concluída · mapa salvo em music-tracks.json · ${result.beats.length} beats`,'ok');
      document.getElementById('md-analysis-detail').textContent=`Servidor ativo · IndexedDB indisponível (${saved.warning||'sem detalhes'}) · ID ${state.currentFingerprint.slice(0,12)}…`;
    }else if(saved.storage==='indexeddb'){
      document.getElementById('md-mode-badge').textContent='MAPA LOCAL';
      setAnalysisStatus(`Análise concluída · servidor de persistência indisponível; mapa salvo no navegador · ${result.beats.length} beats`,'ok');
      document.getElementById('md-analysis-detail').textContent=`Fallback IndexedDB ativo · ${saved.serverError||'endpoint /api indisponível'} · ID ${state.currentFingerprint.slice(0,12)}…`;
    }else{
      document.getElementById('md-mode-badge').textContent='SESSÃO ATUAL';
      setAnalysisStatus(`Análise concluída · persistência indisponível; mapa mantido apenas nesta sessão`,'error');
      document.getElementById('md-analysis-detail').textContent=`${saved.error||'Servidor e IndexedDB indisponíveis'} · o treino permanece liberado.`;
    }
  }catch(err){
    console.error(err);state.phase='error';setAnalysisStatus(err.message||String(err),'error');setAnalysisProgress(0);
    document.getElementById('md-mode-badge').textContent='ERRO';document.getElementById('md-btn-start').disabled=true;
  }finally{state.analyzing=false;}
}

function mixToMono(buffer){
  const len=buffer.length,out=new Float32Array(len),ch=buffer.numberOfChannels;
  for(let c=0;c<ch;c++){const d=buffer.getChannelData(c);for(let i=0;i<len;i++)out[i]+=d[i]/ch;} return out;
}
function makeWaveformOverview(samples,bins){
  const out=new Float32Array(bins),step=samples.length/bins;let max=1e-9;
  for(let b=0;b<bins;b++){const a=Math.floor(b*step),z=Math.min(samples.length,Math.floor((b+1)*step));let peak=0;for(let i=a;i<z;i++)peak=Math.max(peak,Math.abs(samples[i]));out[b]=peak;max=Math.max(max,peak);}for(let i=0;i<out.length;i++)out[i]/=max;return Array.from(out);
}

// V4 — Grade rítmica simplificada e metricamente estável.
// O áudio complexo é usado somente como EVIDÊNCIA auxiliar para localizar a fase do pulso.
// Timbres, acentos, hi-hats, ghost notes e outros transientes não viram eventos pedagógicos.
// A saída permanece uma grade repetitiva simples: pulso + subdivisão opcional.
function median(values){
  if(!values.length)return 0;const a=[...values].sort((x,y)=>x-y),m=Math.floor(a.length/2);
  return a.length%2?a[m]:(a[m-1]+a[m])/2;
}
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
function meanAbs(values){return values.length?values.reduce((a,b)=>a+Math.abs(b),0)/values.length:0;}
function stddev(values){if(!values.length)return 0;const m=values.reduce((a,b)=>a+b,0)/values.length;return Math.sqrt(values.reduce((a,b)=>a+(b-m)*(b-m),0)/values.length);}
function weightedMedian(items){
  if(!items.length)return 0;
  const a=[...items].sort((x,y)=>x.value-y.value),total=a.reduce((s,x)=>s+x.weight,0);
  let acc=0;for(const x of a){acc+=x.weight;if(acc>=total/2)return x.value;}return a[a.length-1].value;
}
function refineBeatGrid(samples,sampleRate,beats,bpm,tempoStability=0){
  const empty={available:false,version:4,globalOffsetMs:0,residualMeanAbsMs:0,residualJitterMs:0,meanAbsCorrectionMs:0,maxCorrectionMs:0,suspicious:0,total:beats?.length||0,anchors:0,rejected:0,trackerConfidence:0,searchWindowMs:0,quality:'—',appliedCorrectionsMs:[],metricPeriodMs:0,metricVariationMs:0};
  if(!samples?.length||!Array.isArray(beats)||beats.length<4||!Number.isFinite(sampleRate)||sampleRate<=0)return {beats:[...(beats||[])],diagnostic:empty};

  // Envelope de energia em baixa taxa: suficiente para achar ataques, sem tentar identificar instrumentos.
  const targetHz=250,hop=Math.max(1,Math.round(sampleRate/targetHz)),n=Math.ceil(samples.length/hop);
  const env=new Float32Array(n);
  for(let i=0;i<n;i++){
    const a=i*hop,z=Math.min(samples.length,a+hop);let sum=0;
    for(let j=a;j<z;j++){const v=samples[j];sum+=v*v;}
    env[i]=Math.sqrt(sum/Math.max(1,z-a));
  }
  const smooth=new Float32Array(n),radius=2;
  for(let i=0;i<n;i++){let sum=0,c=0;for(let j=Math.max(0,i-radius);j<=Math.min(n-1,i+radius);j++){sum+=env[j];c++;}smooth[i]=sum/c;}
  const onset=new Float32Array(n),back=Math.max(1,Math.round(.032*targetHz));
  for(let i=1;i<n;i++){let base=0,c=0;for(let j=Math.max(0,i-back);j<i;j++){base+=smooth[j];c++;}base/=Math.max(1,c);onset[i]=Math.max(0,smooth[i]-base);}

  // Mede a consistência métrica da grade-base. Não substituímos o tempo por ataques locais.
  const intervals=[];
  for(let i=1;i<beats.length;i++){
    const d=Number(beats[i])-Number(beats[i-1]);
    if(Number.isFinite(d)&&d>.16&&d<3)intervals.push(d*1000);
  }
  const fallbackPeriodMs=60000/Math.max(1,Number(bpm)||1);
  const metricPeriodMs=intervals.length?median(intervals):fallbackPeriodMs;
  const metricVariationMs=intervals.length?median(intervals.map(v=>Math.abs(v-metricPeriodMs))):0;

  const stability=clamp(Number(tempoStability)||0,0,1);
  // Quanto mais estável o detector, menos liberdade damos aos transientes do áudio.
  const searchWindowMs=clamp(30-(stability*10),18,30);
  const searchBins=Math.max(2,Math.round(searchWindowMs/1000*targetHz));
  const observations=[];let rejected=0;

  for(let k=0;k<beats.length;k++){
    const bt=Number(beats[k]);if(!Number.isFinite(bt)){observations.push(null);rejected++;continue;}
    const center=Math.round(bt*targetHz),a=Math.max(1,center-searchBins),z=Math.min(n-2,center+searchBins);
    let localMean=0,count=0;
    for(let i=a;i<=z;i++){localMean+=onset[i];count++;}
    localMean/=Math.max(1,count);
    let best=center,bestScore=-Infinity,bestStrength=0;
    for(let i=a;i<=z;i++){
      const offsetMs=(i-center)/targetHz*1000;
      const proximity=Math.exp(-Math.pow(offsetMs/(Math.max(8,searchWindowMs*.48)),2));
      const strength=onset[i]/Math.max(1e-7,localMean);
      // Proximidade pesa mais que intensidade: um transiente forte longe do pulso não deve puxar a grade.
      const score=(.62*proximity)+(.38*clamp((strength-1)/2.2,0,1));
      if(score>bestScore){bestScore=score;best=i;bestStrength=strength;}
    }
    const corrMs=(best-center)/targetHz*1000;
    const confidence=clamp((bestStrength-1.12)/1.8,0,1)*clamp(1-Math.abs(corrMs)/(searchWindowMs*1.25),.15,1);
    if(bestStrength<1.34||confidence<.42){observations.push({corrMs:0,confidence:0,rejected:true});rejected++;}
    else observations.push({corrMs,confidence,rejected:false});
  }

  const accepted=observations.filter(o=>o&&!o.rejected&&o.confidence>=.42);
  // Offset global robusto: remove deslocamento sistemático sem deformar beat a beat.
  const globalOffsetMs=accepted.length?weightedMedian(accepted.map(o=>({value:o.corrMs,weight:.25+o.confidence*.75}))):0;

  // Cria referências MÉTRICAS por bloco (8 beats). Só um consenso de várias observações pode mudar a fase local.
  const blockSize=8,anchors=[];
  for(let blockStart=0;blockStart<beats.length;blockStart+=blockSize){
    const block=[];
    const blockEnd=Math.min(beats.length,blockStart+blockSize);
    for(let i=blockStart;i<blockEnd;i++){
      const o=observations[i];
      if(o&&!o.rejected&&o.confidence>=.50){
        block.push({index:i,residual:o.corrMs-globalOffsetMs,confidence:o.confidence});
      }
    }
    // Pelo menos 3 evidências no bloco e maioria apontando para região semelhante.
    if(block.length<3)continue;
    const med=median(block.map(x=>x.residual));
    const coherent=block.filter(x=>Math.abs(x.residual-med)<=10);
    if(coherent.length<Math.max(3,Math.ceil(block.length*.6)))continue;
    const residualMs=clamp(weightedMedian(coherent.map(x=>({value:x.residual,weight:x.confidence}))),-12,12);
    const centerIndex=Math.round(coherent.reduce((s,x)=>s+x.index,0)/coherent.length);
    const conf=coherent.reduce((s,x)=>s+x.confidence,0)/coherent.length;
    anchors.push({index:centerIndex,time:Number(beats[centerIndex]),residualMs,confidence:conf});
  }

  function residualAt(index){
    if(!anchors.length)return 0;
    let left=null,right=null;
    for(const a of anchors){if(a.index<=index)left=a;if(a.index>=index){right=a;break;}}
    if(!left)return right.residualMs;
    if(!right)return left.residualMs;
    if(left.index===right.index)return left.residualMs;
    const u=(index-left.index)/(right.index-left.index);
    // smoothstep evita mudanças angulares bruscas entre blocos.
    const q=u*u*(3-2*u);
    return left.residualMs+(right.residualMs-left.residualMs)*q;
  }

  const refined=[],appliedCorrectionsMs=[];let prevResidual=0,maxCorrectionMs=0;
  const maxResidualStepMs=2.5; // mudança máxima por beat: preserva sensação de padrão repetitivo.
  const minSpacing=Math.max(.16,(metricPeriodMs/1000)*.42);
  for(let i=0;i<beats.length;i++){
    const bt=Number(beats[i]);if(!Number.isFinite(bt))continue;
    const targetResidual=clamp(residualAt(i),-12,12);
    const residual=clamp(targetResidual,prevResidual-maxResidualStepMs,prevResidual+maxResidualStepMs);
    prevResidual=residual;
    const applied=globalOffsetMs+residual;
    appliedCorrectionsMs.push(applied);maxCorrectionMs=Math.max(maxCorrectionMs,Math.abs(applied));
    let candidate=bt+applied/1000;
    if(refined.length&&candidate-refined[refined.length-1]<minSpacing){candidate=bt+globalOffsetMs/1000;prevResidual=0;}
    refined.push(candidate);
  }

  const residualAccepted=accepted.map(o=>o.corrMs-globalOffsetMs);
  // Diagnóstico mede a dispersão das evidências, não afirma que cada ataque é um beat.
  const residualMeanAbsMs=meanAbs(residualAccepted),residualJitterMs=stddev(residualAccepted);
  const meanAbsCorrectionMs=meanAbs(appliedCorrectionsMs);
  const suspicious=residualAccepted.filter(v=>Math.abs(v)>14).length;
  const metricScore=1-clamp(metricVariationMs/Math.max(10,metricPeriodMs*.035),0,1);
  const anchorScore=clamp(anchors.length/Math.max(1,Math.ceil(beats.length/blockSize)*.45),0,1);
  const evidenceScore=1-clamp(residualJitterMs/30,0,1);
  const trackerConfidence=clamp(metricScore*.50+anchorScore*.25+evidenceScore*.25,0,1);
  let quality='ÓTIMO';
  if(metricScore<.55||trackerConfidence<.50)quality='ATENÇÃO';
  else if(metricScore<.78||trackerConfidence<.72)quality='BOM';

  return {beats:refined,diagnostic:{available:true,version:4,globalOffsetMs,residualMeanAbsMs,residualJitterMs,meanAbsCorrectionMs,maxCorrectionMs,suspicious,total:refined.length,anchors:anchors.length,rejected,trackerConfidence,searchWindowMs,quality,appliedCorrectionsMs,anchorCorrections:anchors,metricPeriodMs,metricVariationMs}};
}
function setGridDiagnostic(diag){
  state.gridDiag={available:false,globalOffsetMs:0,residualMeanAbsMs:0,residualJitterMs:0,meanAbsCorrectionMs:0,maxCorrectionMs:0,suspicious:0,total:0,anchors:0,rejected:0,trackerConfidence:0,searchWindowMs:0,quality:'—',metricPeriodMs:0,metricVariationMs:0,...(diag||{})};
  state.rhythmTracker={active:false,phaseMs:0,targetPhaseMs:0,maxStepMs:2.5,confidence:Number(state.gridDiag.trackerConfidence)||0,anchors:Array.isArray(state.gridDiag.anchorCorrections)?state.gridDiag.anchorCorrections:[],lastBeatIdx:-1};
  renderGridDiagnostic();
}
function renderGridDiagnostic(){
  const d=state.gridDiag||{},set=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v;};
  set('md-grid-offset',d.available?`${d.globalOffsetMs>=0?'+':''}${d.globalOffsetMs.toFixed(1)} ms`:'—');
  set('md-grid-mean',d.available?`${d.metricVariationMs.toFixed(1)} ms`:'—');
  set('md-grid-max',d.available?`${d.metricPeriodMs.toFixed(1)} ms`:'—');
  set('md-grid-suspicious',d.available?String(d.anchors):'—');
  set('md-grid-rejected',d.available?`${d.rejected} / ${d.total}`:'—');
  set('md-grid-confidence',d.available?`${Math.round((d.trackerConfidence||0)*100)}%`:'—');
  const st=document.getElementById('md-grid-status');if(st){st.textContent=d.quality||'—';st.dataset.level=d.quality==='ÓTIMO'?'great':d.quality==='BOM'?'good':d.quality==='ATENÇÃO'?'warn':'idle';}
  const detail=document.getElementById('md-grid-detail');if(detail)detail.textContent=d.available
    ? `Grade rítmica simplificada v4 · janela auxiliar ±${d.searchWindowMs.toFixed(0)} ms · offset global ${d.globalOffsetMs>=0?'+':''}${d.globalOffsetMs.toFixed(1)} ms · referências por blocos de 8 beats · correção local limitada a ±12 ms e 2,5 ms/beat. Transientes secundários são ignorados.`
    : 'A consistência da grade rítmica será estimada após a análise ou reutilização do mapa.';
}
function runRhythmWorker(mono,sampleRate){
  return new Promise((resolve,reject)=>{
    if(state.worker){try{state.worker.terminate()}catch(_){}}
    let worker;try{worker=new Worker('/js/rhythm-worker.js');}catch(e){reject(new Error('Não foi possível iniciar o analisador. Execute o projeto via localhost/HTTPS.'));return;}
    state.worker=worker;
    worker.onmessage=e=>{const m=e.data||{};if(m.type==='progress'){setAnalysisProgress(m.value);setAnalysisStatus(m.message+'…');}else if(m.type==='result'){worker.terminate();state.worker=null;resolve(m.result);}else if(m.type==='error'){worker.terminate();state.worker=null;reject(new Error(m.message));}};
        worker.onerror=(err)=>{
      // ErrorEvent vazio em Chrome tipicamente indica: (a) script 404, (b) MIME
      // não-JS, (c) violação de CSP worker-src. filename/lineno chegam vazios
      // no caso (a), mas presentes em (b) e (c). Logamos o cru para diagnóstico.
      const detail = err && (err.message || err.filename || err.type)
        ? `${err.message || 'sem mensagem'} @ ${err.filename || '?'}:${err.lineno || '?'}`
        : 'erro desconhecido (provável 404, MIME não-JS ou CSP em rhythm-worker.js)';
      console.error('[runRhythmWorker] onerror:', err);
      reject(new Error(`Falha no Worker: ${detail}`));
      worker.terminate();
      state.worker=null;
    };
    worker.postMessage({samples:mono,sampleRate},[mono.buffer]);
  });
}
function syncDiagEl(id){return document.getElementById(id);}
function resetSyncDiagnostic(){
  state.syncDiag={active:false,samples:[],frameSamples:[],beatsObserved:0,signedSumMs:0,absSumMs:0,maxAbsMs:0,lastErrorMs:0,lastFrameTs:null,frameSumMs:0,frameCount:0,maxFrameMs:0,droppedFrames:0,lastUiUpdate:0};
  const values={
    'md-sync-status':'AGUARDANDO','md-sync-audio-latency':'—','md-sync-visual-offset':'—',
    'md-sync-jitter':'—','md-sync-refresh':'—','md-sync-beats':'0','md-sync-max':'—'
  };
  Object.entries(values).forEach(([id,v])=>{const el=syncDiagEl(id);if(el)el.textContent=v;});
  const status=syncDiagEl('md-sync-status');if(status)status.dataset.level='idle';
  const detail=syncDiagEl('md-sync-detail');if(detail)detail.textContent='O diagnóstico inicia automaticamente durante a reprodução.';
}
function syncDiagnosticSnapshot(){
  const d=state.syncDiag,ctx=state.audioCtx;
  const audioLatencyMs=visualOutputLatency()*1000;
  const displayLatencyMs=estimatedDisplayLatencyMs();
  const avgAbs=d.beatsObserved?d.absSumMs/d.beatsObserved:0;
  const avgSigned=d.beatsObserved?d.signedSumMs/d.beatsObserved:0;
  const meanFrame=d.frameCount?d.frameSumMs/d.frameCount:0;
  const hz=meanFrame>0?1000/meanFrame:0;
  let variance=0;
  if(d.samples.length){const mean=d.samples.reduce((a,b)=>a+b,0)/d.samples.length;variance=d.samples.reduce((a,b)=>a+(b-mean)*(b-mean),0)/d.samples.length;}
  const jitter=Math.sqrt(variance);
  let level='idle',label='AGUARDANDO';
  if(d.beatsObserved>=3){
    if(avgAbs<=12&&jitter<=8&&d.maxAbsMs<=30){level='great';label='ÓTIMO';}
    else if(avgAbs<=24&&jitter<=16&&d.maxAbsMs<=55){level='good';label='BOM';}
    else if(avgAbs<=45&&jitter<=28&&d.maxAbsMs<=90){level='warn';label='ATENÇÃO';}
    else{level='bad';label='INSTÁVEL';}
  }
  return {audioLatencyMs,displayLatencyMs,avgAbs,avgSigned,jitter,hz,maxAbs:d.maxAbsMs,beats:d.beatsObserved,dropped:d.droppedFrames,level,label,outputLatencySupported:Number.isFinite(ctx?.outputLatency)};
}
function renderSyncDiagnostic(force=false){
  const d=state.syncDiag,nowMs=performance.now();if(!force&&nowMs-d.lastUiUpdate<350)return;d.lastUiUpdate=nowMs;
  const s=syncDiagnosticSnapshot();
  const set=(id,v)=>{const el=syncDiagEl(id);if(el)el.textContent=v;};
  set('md-sync-audio-latency',`${s.audioLatencyMs.toFixed(1)} ms`);
  set('md-sync-display-latency',`${s.displayLatencyMs.toFixed(1)} ms`);
  set('md-sync-net-comp',`${(s.audioLatencyMs-s.displayLatencyMs+state.syncCal.manualGridOffsetMs).toFixed(1)} ms`);
  set('md-sync-visual-offset',s.beats?`${s.avgSigned>=0?'+':''}${s.avgSigned.toFixed(1)} ms`:'—');
  set('md-sync-jitter',s.beats?`±${s.jitter.toFixed(1)} ms`:'—');
  set('md-sync-refresh',s.hz?`${s.hz.toFixed(1)} Hz`:'—');
  set('md-sync-beats',String(s.beats));set('md-sync-max',s.beats?`${s.maxAbs.toFixed(1)} ms`:'—');
  const status=syncDiagEl('md-sync-status');if(status){status.textContent=s.label;status.dataset.level=s.level;}
  const detail=syncDiagEl('md-sync-detail');
  if(detail){
    const latSource=s.outputLatencySupported?'outputLatency':'baseLatency/fallback';
    detail.textContent=s.beats
      ? `Atraso visual médio absoluto ${s.avgAbs.toFixed(1)} ms · pico ${s.maxAbs.toFixed(1)} ms · ${s.dropped} frame(s) longo(s) · latência via ${latSource}.`
      : `Latência de áudio estimada em ${s.audioLatencyMs.toFixed(1)} ms via ${latSource}. Aguardando beats para medir o sinal luminoso.`;
  }
}
function observeSyncFrame(ts){
  const d=state.syncDiag;if(!d.active)return;
  if(d.lastFrameTs!=null){
    const delta=ts-d.lastFrameTs;if(Number.isFinite(delta)&&delta>0&&delta<250){
      d.frameSamples.push(delta);if(d.frameSamples.length>240)d.frameSamples.shift();
      d.frameSumMs+=delta;d.frameCount++;d.maxFrameMs=Math.max(d.maxFrameMs,delta);
      if(delta>34)d.droppedFrames++;
    }
  }
  d.lastFrameTs=ts;renderSyncDiagnostic(false);
}
function observeVisualBeat(visualElapsed,beatTime){
  const d=state.syncDiag;if(!d.active)return;
  const errMs=(visualElapsed-beatTime)*1000;if(!Number.isFinite(errMs))return;
  d.beatsObserved++;d.lastErrorMs=errMs;d.signedSumMs+=errMs;d.absSumMs+=Math.abs(errMs);d.maxAbsMs=Math.max(d.maxAbsMs,Math.abs(errMs));
  d.samples.push(errMs);if(d.samples.length>160)d.samples.shift();renderSyncDiagnostic(false);
}
function clearAnalysisUi(){setGridDiagnostic(null);['md-analysis-bpm','md-analysis-confidence','md-analysis-stability'].forEach(id=>document.getElementById(id).textContent='—');setAnalysisProgress(0);setAnalysisStatus('Selecione uma música para iniciar o reconhecimento automático.');document.getElementById('md-analysis-detail').textContent='Reconhecimento e registro automáticos · sem limite máximo imposto pelo projeto';resetSyncDiagnostic();}
function renderAnalysis(r){document.getElementById('md-analysis-bpm').textContent=r.bpm.toFixed(1);document.getElementById('md-analysis-confidence').textContent=Math.round(r.confidence*100)+'%';document.getElementById('md-analysis-stability').textContent=Math.round(r.tempoStability*100)+'%';document.getElementById('md-analysis-detail').textContent=`${r.beats.length} beats · candidatos: ${r.tempoCandidates.slice(0,3).map(c=>c.bpm.toFixed(1)).join(' / ')} BPM`;setAnalysisProgress(100);renderSyncDiagnostic(true);}
function setAnalysisStatus(text,cls=''){const el=document.getElementById('md-analysis-text');el.textContent=text;el.className='md-analysis-text'+(cls?' '+cls:'');}
function setAnalysisProgress(v){document.getElementById('md-analysis-progress-fill').style.width=Math.max(0,Math.min(100,v))+'%';}
function stripExt(n){return n.replace(/\.[^.]+$/,'')}
function formatTime(s){const m=Math.floor(s/60),sec=Math.floor(s%60);return `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;}

let countdownTimeouts=[];
function toggleDrill(){if(state.running)stopDrill(false);else if(state.countdown)cancelCountdown();else if(currentTrack())beginCountdown();else setAnalysisStatus('Selecione uma música e aguarde o reconhecimento antes de iniciar.','error');}
function playCountdownTick(go){const c=state.audioCtx;if(!c)return;const t=c.currentTime,o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(c.destination);o.frequency.value=go?880:660;g.gain.setValueAtTime(.22,t);g.gain.exponentialRampToValueAtTime(.001,t+.12);o.start(t);o.stop(t+.13);}
async function beginCountdown(){
  if(state.starting||state.countdown||state.running||state.analyzing||!currentTrack())return;state.starting=true;
  try{await ensureAudio();state.countdown=true;state.phase='countdown';const overlay=document.getElementById('md-countdown-overlay'),num=document.getElementById('md-countdown-number'),hint=document.getElementById('md-countdown-hint'),btn=document.getElementById('md-btn-start');btn.textContent='...';btn.classList.add('running');overlay.classList.add('show');
    const steps=[['3','sinta o ritmo',0],['2','prepare as mãos',1000],['1','quase lá…',2000],['GO','começa agora!',3000]];countdownTimeouts=[];
    steps.forEach(([val,h,delay],i)=>countdownTimeouts.push(setTimeout(()=>{if(!state.countdown)return;num.className='md-countdown-number';void num.offsetWidth;num.textContent=val;num.classList.add(i===3?'cd-go':'cd-tick');hint.textContent=h;playCountdownTick(i===3)},delay)));
    countdownTimeouts.push(setTimeout(()=>{if(!state.countdown)return;overlay.classList.remove('show');state.countdown=false;startDrill();},3700));
  }finally{state.starting=false;}
}
function cancelCountdown(){countdownTimeouts.forEach(clearTimeout);countdownTimeouts=[];state.countdown=false;state.phase='idle';document.getElementById('md-countdown-overlay').classList.remove('show');const b=document.getElementById('md-btn-start');b.textContent='START';b.classList.remove('running');}

function makeSubdivisions(beats){const out=[];for(let i=0;i<beats.length-1;i++)out.push({time:beats[i].time+(beats[i+1].time-beats[i].time)/2,index:i});return out;}
async function startDrill(){
  if(state.running||state.starting||!currentTrack())return;
  await ensureAudio();
  const t=currentTrack(),w=windows(t.bpm),ctx=state.audioCtx;
  resetTransport();state.running=true;state.phase='playing';state.runId++;
  resetSyncDiagnostic();state.syncDiag.active=true;renderSyncDiagnostic(true);
  state.hits=state.missedBeats=state.wrongHits=state.misses=0;state.streak=state.maxStreak=state.pulseAssists=state.pulseErrorSum=0;
  state.processedBeats=new Set();state.scheduledBeats=t.pattern.map((b,i)=>({...b,index:i,phase:null,playerHit:false}));state.subdivisions=makeSubdivisions(state.scheduledBeats);
  state.rhythmTracker.active=true;state.rhythmTracker.lastBeatIdx=-1;state.rhythmTracker.phaseMs=0;state.rhythmTracker.targetPhaseMs=0;
  state.nextBeatFxIdx=0;state.nextSubdivisionFxIdx=0;state.nextBeatVisualIdx=0;state.nextSubdivisionVisualIdx=0;
  state.timelineDuration=t.duration;const lastBeat=t.pattern[t.pattern.length-1]?.time||0,lastW=t.pattern.length?windowsForBeat(t.pattern,t.pattern.length-1,t.bpm):w;state.totalDuration=Math.max(t.duration,lastBeat+lastW.hit+.10);
  state.audioStartTime=ctx.currentTime+.06;openBus();
  const src=ctx.createBufferSource();src.buffer=t.audioBuffer;src.connect(bus());src.start(state.audioStartTime);state.audioSource=src;
  updateScore();setFeedback('');const btn=document.getElementById('md-btn-start');btn.textContent='STOP';btn.classList.add('running');
  document.getElementById('md-listen-dot').className='md-listen-dot';document.getElementById('md-listen-text').textContent='Música em reprodução';
  document.getElementById('md-hint').textContent='Os sinais luminosos marcam exatamente os tempos da referência rítmica';state.animFrame=requestAnimationFrame(drillLoop);
}
function stopDrill(finished=false){
  if(state.countdown)cancelCountdown();const t=currentTrack();state.running=false;state.runId++;cancelAnimationFrame(state.animFrame);state.syncDiag.active=false;state.rhythmTracker.active=false;renderSyncDiagnostic(true);
  if(state.audioSource){try{state.audioSource.stop()}catch(_){}state.audioSource=null;}
  closeBus();state.padTimers.forEach(clearTimeout);state.padTimers=[];for(let i=1;i<=8;i++)setPadState(i,'idle');document.getElementById('md-pulse-btn').classList.remove('pulse-on','pulse-miss');const btn=document.getElementById('md-btn-start');btn.textContent='START';btn.classList.remove('running');document.getElementById('md-listen-dot').className='md-listen-dot stopped';document.getElementById('md-listen-text').textContent='Listen & React';state.phase=finished?'finished':'idle';if(finished)setTimeout(showResult,320);else resetTransport();
}
function localBeatInterval(beats,idx,fallbackBpm){
  const prev=idx>0?beats[idx].time-beats[idx-1].time:null;
  const next=idx<beats.length-1?beats[idx+1].time-beats[idx].time:null;
  const vals=[prev,next].filter(v=>Number.isFinite(v)&&v>.12&&v<2.5);
  return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:bpm2sec(fallbackBpm);
}
function beatFlashDuration(beats,idx,fallbackBpm){
  // O flash representa apenas o instante temporal do beat. A duração é uma fração
  // pequena do intervalo local, sem qualquer relação com intensidade/acento.
  const interval=localBeatInterval(beats,idx,fallbackBpm);
  return Math.round(Math.max(72,Math.min(128,interval*1000*.16)));
}
function flashTemporalBeat(beat,idx){
  const duration=beatFlashDuration(state.scheduledBeats,idx,currentTrack().bpm);
  const pad=document.getElementById(`md-pad-${beat.pad}`),cell=document.getElementById(`md-padcell-${beat.pad}`);
  if(pad){
    pad.classList.remove('rhythm-pulse');
    void pad.offsetWidth;
    pad.classList.add('rhythm-pulse');
    padTimer(()=>pad.classList.remove('rhythm-pulse'),duration);
  }
  if(cell){
    cell.classList.remove('rhythm-pulse');
    void cell.offsetWidth;
    cell.classList.add('rhythm-pulse');
    padTimer(()=>cell.classList.remove('rhythm-pulse'),duration);
  }
  return duration;
}
function visualOutputLatency(){
  const ctx=state.audioCtx;
  if(!ctx)return 0;
  // outputLatency é a melhor aproximação do atraso até a saída física; baseLatency
  // funciona como fallback. Limite defensivo para evitar valores anômalos.
  const latency=Number.isFinite(ctx.outputLatency)&&ctx.outputLatency>=0?ctx.outputLatency:
                Number.isFinite(ctx.baseLatency)&&ctx.baseLatency>=0?ctx.baseLatency:0;
  return Math.max(0,Math.min(.25,latency));
}

function estimatedDisplayLatencyMs(){
  const d=state.syncDiag;
  if(state.syncCal.autoDisplay&&d?.frameCount){
    const mean=d.frameSumMs/d.frameCount;
    if(Number.isFinite(mean)&&mean>3&&mean<50)state.syncCal.displayLatencyMs=Math.max(4,Math.min(20,mean*.5));
  }
  return Number(state.syncCal.displayLatencyMs)||0;
}
function targetVisualTime(beatTime){
  const audioLatency=visualOutputLatency();
  const displayLatency=estimatedDisplayLatencyMs()/1000;
  const manualGrid=(Number(state.syncCal.manualGridOffsetMs)||0)/1000;
  return beatTime+audioLatency-displayLatency+manualGrid;
}
function scheduleRhythmFx(elapsed){
  const ctx=state.audioCtx,look=.12,clickOn=document.getElementById('md-opt-click').checked,eOn=document.getElementById('md-opt-e').checked;
  while(state.nextBeatFxIdx<state.scheduledBeats.length){
    const b=state.scheduledBeats[state.nextBeatFxIdx],when=state.audioStartTime+b.time;
    if(when>=ctx.currentTime+look)break;if(when>=ctx.currentTime-.03&&clickOn)playClick(when,b.beatInBar===1);state.nextBeatFxIdx++;
  }
  while(state.nextSubdivisionFxIdx<state.subdivisions.length){
    const sub=state.subdivisions[state.nextSubdivisionFxIdx],when=state.audioStartTime+sub.time;
    if(when>=ctx.currentTime+look)break;if(when>=ctx.currentTime-.03&&eOn)playESubdivision(when);state.nextSubdivisionFxIdx++;
  }
}
function syncVisualRhythm(elapsed){
  // O flash é agendado contra o beat refinado e compensa duas cadeias distintas:
  // saída física do áudio (+) e atraso médio de apresentação do display (-).
  while(state.nextBeatVisualIdx<state.scheduledBeats.length){
    const idx=state.nextBeatVisualIdx,b=state.scheduledBeats[idx],target=targetVisualTime(b.time);
    if(elapsed+0.004<target)break;
    observeVisualBeat(elapsed,target);
    const duration=flashTemporalBeat(b,idx);
    const ind=document.getElementById('md-beat-indicator'),n=b.beatInBar;
    ind.textContent=`BEAT ${n}/${BEATS_PER_BAR}`;
    ind.classList.remove('beat-pulse');
    void ind.offsetWidth;
    ind.classList.add('active','beat-pulse');
    padTimer(()=>ind.classList.remove('active','beat-pulse'),duration);
    state.nextBeatVisualIdx++;
  }
  // Os marcadores "e" continuam estáticos; apenas avançamos sua referência temporal.
  while(state.nextSubdivisionVisualIdx<state.subdivisions.length){
    const sub=state.subdivisions[state.nextSubdivisionVisualIdx];
    if(elapsed+0.004<targetVisualTime(sub.time))break;
    state.nextSubdivisionVisualIdx++;
  }
}
function drillLoop(ts){
  if(!state.running)return;observeSyncFrame(Number.isFinite(ts)?ts:performance.now());const t=currentTrack(),elapsed=now();
  scheduleRhythmFx(elapsed);syncVisualRhythm(elapsed);
  const pct=Math.min(Math.max(elapsed,0)/state.timelineDuration,1)*100;document.getElementById('md-progress').style.width=pct+'%';const cur=document.getElementById(`md-cursor-${state.currentTrackIdx}`);if(cur)cur.style.left=pct+'%';
  // A janela de acerto continua existindo apenas para validação lógica. Não há mais
  // qualquer estado visual de preparação (cue) ou de janela ativa antes/depois do beat.
  // O único sinal luminoso automático é disparado por syncVisualRhythm() exatamente em beat.time.
  state.scheduledBeats.forEach((beat,idx)=>{
    if(state.processedBeats.has(idx))return;
    const w=windowsForBeat(state.scheduledBeats,idx,t.bpm),diff=elapsed-beat.time;
    if(diff>w.hit&&!beat.playerHit){
      state.processedBeats.add(idx);
      state.missedBeats++;
      state.streak=0;
      updateScore();
      setPadState(beat.pad,'idle');
    }
  });
  if(elapsed>=state.totalDuration){stopDrill(true);return;}state.animFrame=requestAnimationFrame(drillLoop);
}
function timelinePct(t){return Math.max(0,Math.min(1,t/state.timelineDuration))*100;}
function resolveBeat(elapsed,padFilter){let bestDiff=Infinity,bestIdx=-1;state.scheduledBeats.forEach((b,i)=>{if(state.processedBeats.has(i)||b.playerHit)return;if(padFilter!==null&&b.pad!==padFilter)return;const d=Math.abs(elapsed-b.time);if(d<bestDiff){bestDiff=d;bestIdx=i}});return{idx:bestIdx,diff:bestDiff};}
function registerHit(idx,diff,w,viaPulse){const b=state.scheduledBeats[idx];b.playerHit=true;state.processedBeats.add(idx);state.hits++;state.streak++;state.maxStreak=Math.max(state.maxStreak,state.streak);if(viaPulse){state.pulseAssists++;state.pulseErrorSum+=diff}const perfect=diff<w.perfect;updateScore();setPadState(b.pad,'hit');playHitFeedback(perfect);setFeedback(perfect?'PERFECT!':'GOOD!',perfect?'perfect-text':'hit-text');padTimer(()=>setPadState(b.pad,'idle'),200);}
function registerPulseError(){state.wrongHits++;state.misses=state.wrongHits;state.streak=0;updateScore();playMissFeedback();setFeedback('MISS!','miss-text');const b=document.getElementById('md-pulse-btn');b.classList.add('pulse-miss');padTimer(()=>b.classList.remove('pulse-miss'),300)}
function registerPadOutsideWindow(padNum){setPadState(padNum,'miss');padTimer(()=>setPadState(padNum,'idle'),180)}
function handlePulseHit(){if(!state.running){if(currentTrack()&&!state.countdown)beginCountdown();return}const elapsed=now(),btn=document.getElementById('md-pulse-btn');btn.classList.remove('pulse-on');void btn.offsetWidth;btn.classList.add('pulse-on');padTimer(()=>btn.classList.remove('pulse-on'),120);const{idx,diff}=resolveBeat(elapsed,null),t=currentTrack(),w=idx!==-1?windowsForBeat(state.scheduledBeats,idx,t.bpm):currentWindows();const hit=idx!==-1&&diff<=w.hit;if(hit)registerHit(idx,diff,w,true);else registerPulseError();addTrackMarker(timelinePct(elapsed),hit?'ok':'bad');}
function handlePadClick(n){
  if(!state.running){if(currentTrack()&&!state.countdown)beginCountdown();return}
  const elapsed=now(),{idx,diff}=resolveBeat(elapsed,n),t=currentTrack(),w=idx!==-1?windowsForBeat(state.scheduledBeats,idx,t.bpm):currentWindows();
  const hit=idx!==-1&&diff<=w.hit;
  if(hit)registerHit(idx,diff,w,false);else registerPadOutsideWindow(n);
  addTrackMarker(timelinePct(elapsed),hit?'ok':'bad');
}
function setPadState(n,cls){const p=document.getElementById(`md-pad-${n}`);if(!p)return;const safeCls=(cls==='hit'||cls==='miss')?cls:'idle';p.className=`md-pad ${safeCls}`;const c=document.getElementById(`md-padcell-${n}`);if(c){c.classList.remove('pad-cue','pad-active','pad-hit','pad-miss');if(safeCls==='hit')c.classList.add('pad-hit');if(safeCls==='miss')c.classList.add('pad-miss')}}
function updateScore(){document.getElementById('md-score-hits').textContent=state.hits;document.getElementById('md-score-misses').textContent=state.misses;document.getElementById('md-score-streak').textContent=state.streak;}
function setFeedback(text,cls=''){const e=document.getElementById('md-feedback');e.className='md-feedback-text';e.textContent=text;if(text){void e.offsetWidth;e.className=`md-feedback-text show ${cls}`;clearTimeout(state.feedbackTimeout);state.feedbackTimeout=setTimeout(()=>e.classList.remove('show'),700)}}
function addTrackMarker(pct,type){const t=document.getElementById(`md-track-${state.currentTrackIdx}`);if(!t)return;const m=document.createElement('div');m.className=`md-hit-marker ${type}`;m.style.left=`${pct}%`;t.appendChild(m);setTimeout(()=>m.remove(),800)}
function showResult(){const total=state.scheduledBeats.length,cov=total?state.hits/total:0,clean=(state.hits+state.wrongHits)?state.hits/(state.hits+state.wrongHits):1,acc=Math.round(cov*clean*100),pulseMs=state.pulseAssists?Math.round(state.pulseErrorSum/state.pulseAssists*1000):null;let grade,label,color;if(acc>=95){grade='S';label='RITMO PERFEITO';color='var(--volt)'}else if(acc>=80){grade='A';label='ÓTIMO TIMING';color='var(--emerald)'}else if(acc>=65){grade='B';label='BOM FLUXO';color='#0098EA'}else if(acc>=45){grade='C';label='CONTINUE TREINANDO';color='var(--gold)'}else{grade='F';label='FORA DO TEMPO';color='var(--crimson)'}document.getElementById('md-result-grade').textContent=grade;document.getElementById('md-result-grade').style.color=color;document.getElementById('md-result-label').textContent=label;const t=currentTrack(),analysis=t.analysis?`<br>Detector: <strong>${Math.round(t.analysis.confidence*100)}% confiança</strong>`:'';document.getElementById('md-result-stats').innerHTML=`Beats acertados: <strong>${state.hits} / ${total}</strong><br>Tempos não acionados: <strong>${state.missedBeats}</strong><br>Erros PULSO/Espaço: <strong>${state.wrongHits}</strong><br>Maior sequência: <strong>${state.maxStreak}</strong><br>${state.pulseAssists?`Via PULSO: <strong>${state.pulseAssists}</strong> <span style="opacity:.6">(desvio médio ±${pulseMs} ms)</span><br>`:''}Precisão final: <strong>${acc}%</strong>${analysis}`;document.getElementById('md-result-overlay').classList.add('show');}
function retryDrill(){document.getElementById('md-result-overlay').classList.remove('show');setTimeout(beginCountdown,100)}
function closeResult(){document.getElementById('md-result-overlay').classList.remove('show');resetTransport()}

const KEY_MAP={'1':1,'2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'q':1,'w':2,'r':3,'t':4,'a':5,'s':6,'d':7,'f':8};
document.addEventListener('keydown',e=>{if(e.repeat)return;const k=e.key.toLowerCase();if(KEY_MAP[k]!==undefined){e.preventDefault();handlePadClick(KEY_MAP[k]);return}if(e.code==='Space'){e.preventDefault();document.activeElement?.blur?.();handlePulseHit();return}if(e.key==='Escape'&&(state.running||state.countdown))stopDrill(false)});

window.toggleDrill=toggleDrill;window.handlePadClick=handlePadClick;window.handlePulseHit=handlePulseHit;window.retryDrill=retryDrill;window.closeResult=closeResult;

document.getElementById('md-audio-file').addEventListener('change',e=>{
  const f=e.target.files?.[0];
  e.target.value=''; // permite reselecionar o mesmo arquivo posteriormente
  void handleFileSelected(f);
});
buildTracks();updateScore();clearAnalysisUi();document.getElementById('md-btn-start').disabled=true;
