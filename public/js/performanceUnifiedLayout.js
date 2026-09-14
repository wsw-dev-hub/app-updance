const input=document.getElementById('videoInput');
const overlay=document.getElementById('videoUploader');
const title=document.getElementById('videoUploaderTitle');
const video=document.getElementById('video');
function hide(file){if(title&&file?.name)title.textContent=file.name;if(overlay){overlay.classList.add('is-hidden');overlay.setAttribute('aria-hidden','true')}}
function show(){if(title)title.textContent='Selecionar vídeo da performance';if(overlay){overlay.classList.remove('is-hidden');overlay.removeAttribute('aria-hidden')}}
input?.addEventListener('change',e=>{const f=e.target.files?.[0];f?hide(f):show()});
if(input?.files?.[0])hide(input.files[0]);
video?.addEventListener('error',()=>{if(!input?.files?.[0])show()});
