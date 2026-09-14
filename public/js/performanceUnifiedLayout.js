const input=document.getElementById('videoInput');
const overlay=document.getElementById('videoUploader');
const title=document.getElementById('videoUploaderTitle');
const video=document.getElementById('video');
function hide(file){if(title&&file?.name)title.textContent=file.name;if(overlay){overlay.classList.add('is-hidden');overlay.setAttribute('aria-hidden','true')}}
function show(){if(title)title.textContent='Selecionar vídeo da performance';if(overlay){overlay.classList.remove('is-hidden');overlay.removeAttribute('aria-hidden')}}
input?.addEventListener('change',e=>{const f=e.target.files?.[0];f?hide(f):show()});
if(input?.files?.[0])hide(input.files[0]);
video?.addEventListener('error',()=>{if(!input?.files?.[0])show()});


// -----------------------------------------------------------------------------
// Espelho VISUAL do range temporal.
// O fpsCalculate.js continua sendo a fonte de verdade dos tempos e dos handles.
// -----------------------------------------------------------------------------
const rangeSelection = document.getElementById('performanceTimelineSelection');
const rangeBadge = document.getElementById('performanceRangeBadge');
const timelineTotal = document.getElementById('timelineTotal');
const timelineStartTime = document.getElementById('timelineStartTime');
const timelineEndTime = document.getElementById('timelineEndTime');
const timelineStartMarker = document.getElementById('timelineStartMarker');
const timelineEndMarker = document.getElementById('timelineEndMarker');

function parseTimelineSeconds(el) {
  if (!el) return 0;
  const n = parseFloat(String(el.textContent || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function syncPerformanceRangeVisual() {
  if (!rangeSelection) return;

  const total = Math.max(0, parseTimelineSeconds(timelineTotal));
  const start = Math.max(0, parseTimelineSeconds(timelineStartTime));
  const endRaw = parseTimelineSeconds(timelineEndTime);
  const end = total > 0 ? Math.max(start, Math.min(total, endRaw || total)) : endRaw;

  if (total > 0) {
    const left = Math.max(0, Math.min(100, start / total * 100));
    const right = Math.max(left, Math.min(100, end / total * 100));
    rangeSelection.style.left = `${left}%`;
    rangeSelection.style.width = `${Math.max(0, right - left)}%`;

    const full = start <= .02 && Math.abs(end - total) <= .02;
    if (rangeBadge) {
      rangeBadge.textContent = full
        ? `Vídeo completo · ${total.toFixed(2)}s`
        : `Trecho · ${Math.max(0, end - start).toFixed(2)}s`;
    }

    if (timelineStartMarker) {
      timelineStartMarker.setAttribute('aria-valuemin', '0');
      timelineStartMarker.setAttribute('aria-valuemax', String(end));
      timelineStartMarker.setAttribute('aria-valuenow', start.toFixed(3));
      timelineStartMarker.setAttribute('aria-valuetext', `${start.toFixed(2)} segundos`);
    }
    if (timelineEndMarker) {
      timelineEndMarker.setAttribute('aria-valuemin', String(start));
      timelineEndMarker.setAttribute('aria-valuemax', String(total));
      timelineEndMarker.setAttribute('aria-valuenow', end.toFixed(3));
      timelineEndMarker.setAttribute('aria-valuetext', `${end.toFixed(2)} segundos`);
    }
  } else {
    rangeSelection.style.left = '0%';
    rangeSelection.style.width = '100%';
    if (rangeBadge) rangeBadge.textContent = 'Vídeo completo';
  }
}

// O controller altera textContent/style durante carga e drag.
// MutationObserver apenas acompanha essas mudanças para refletir a faixa visual.
const rangeObserver = new MutationObserver(syncPerformanceRangeVisual);
[timelineStartTime, timelineEndTime, timelineTotal].forEach(el => {
  if (el) rangeObserver.observe(el, { childList:true, characterData:true, subtree:true });
});

// Também sincroniza enquanto handles se movem por style.left.
[timelineStartMarker, timelineEndMarker].forEach(el => {
  if (el) rangeObserver.observe(el, { attributes:true, attributeFilter:['style'] });
});

window.addEventListener('resize', syncPerformanceRangeVisual);
requestAnimationFrame(syncPerformanceRangeVisual);
