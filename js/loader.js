(()=>{
/* ═══ [JS 1] CONFIG — lo que más vas a tocar ═══ */
const CONFIG={
 autoProgress:false,  // true = carga simulada · false = tú llamas EPPLoader.setProgress(n)
 hideOnDone:true,   // true = se desvanece y se borra al terminar (para usarlo en otros prototipos)
 hideDelay:4500,      // breve pausa para confirmar el estado listo.
 celebrate:true,     // explosión final automática al terminar de cargar
 slowRate:.45,       // velocidad base MIENTRAS carga (1 = normal)
 readyRate:1.6,      // velocidad base cuando YA cargó
 maxRate:2.3,        // velocidad máxima con el cursor encima
 nearK:.5, farK:4,   // distancias en "anchos de isotipo": dentro de nearK = máx · fuera de farK = nada
 threshold:.35,      // 0-1: proximidad mínima para empezar a acelerar (el UMBRAL)
 hotAt:.85,          // 0-1: proximidad a partir de la cual se acumula "calor" (hacia la explosión)
 heatUp:.55, heatDown:.45, // calor por segundo: sube / baja. Explota al llegar a 1 (~2 s de cursor encima)
 tapHeat:.34,        // calor que suma cada toque/clic.
 rebuildMs:2400,     // duración explosión + reconstrucción
 gyro:false,          // inclinar el isotipo con el movimiento del celular (giroscopio)
 gyroDeg:50,         // grados máximos de inclinación
 shakeHeat:.02,      // calor por sacudir el celular (más alto = explota con menos sacudida)
 quotes:[ // [JS 2] Frases. Añade o edita; se elige una al azar en cada recarga (sin repetir la anterior).
 "Lo que no está en tu mano, déjalo en visto. Lo que sí, investígalo a fondo.",
 "No controlas el chisme, pero sí las fuentes que eliges creer.",
 "Respira antes de compartir: la calma es el mejor filtro.",
 "Dudar un rato es de sabios; verificar, de valientes.",
 "Sigue el hilo, no el ruido: cada dato curioso es un tesoro.",
 "El algoritmo decide qué ves; tú decides qué entiendes.",
 "Un titular se lee en segundos; una idea se cultiva con calma.",
 "¿Hoy no entendiste algo? Felicidades, acabas de encontrar tu próxima búsqueda."],
 messages:[[0,"Calentando motores…"],[22,"Buscando fuentes confiables…"],[48,"Verificando datos…"],[74,"Repartiendo confeti…"],[94,"Casi, casi…"]]
};
const app=document.getElementById("epp"),$=id=>document.getElementById("epp-"+id);
const pageTheme=document.documentElement.dataset.theme;
if(pageTheme==="dark"||pageTheme==="light")app.dataset.theme=pageTheme;
const stage=$("stage"),iso=stage.querySelector(".iso"),reduce=matchMedia("(prefers-reduced-motion:reduce)").matches;
const lowEnd=(navigator.hardwareConcurrency>0&&navigator.hardwareConcurrency<=4)||(navigator.deviceMemory>0&&navigator.deviceMemory<=4)||(navigator.connection&&navigator.connection.saveData);
if(lowEnd||reduce)app.classList.add("epp-lite");
if(lowEnd){CONFIG.maxRate=1.35;CONFIG.celebrate=false;}
const S={rate:CONFIG.slowRate,heat:0,mx:null,my:0,ready:false,boom:false,prox:0}; // estado (visible en EPPLoader.state)
const emit=(n,d)=>document.dispatchEvent(new CustomEvent("epp:"+n,{detail:d}));
/* ═══ [JS 3] Frase aleatoria con animación de letras ═══ */
const Q=CONFIG.quotes,qEl=$("q"),qBox=$("quote");
let qi=Math.floor(Math.random()*Q.length);
try{const last=+localStorage.getItem("epp-q");if(qi===last)qi=(qi+1+Math.floor(Math.random()*(Q.length-1)))%Q.length;localStorage.setItem("epp-q",qi)}catch(e){}
let n=0;Q[qi].split(" ").forEach(w=>{const s=document.createElement("span");s.className="w";
 [...w].forEach(c=>{const l=document.createElement("span");l.className="l";l.textContent=c;l.style.setProperty("--i",n++);l.style.setProperty("--r",(Math.random()*16-8).toFixed(1)+"deg");s.append(l)});qEl.append(s)});
requestAnimationFrame(()=>qBox.classList.add("in"));
qEl.addEventListener("pointerdown",e=>{const l=e.target.closest(".l");if(!l)return;l.classList.remove("hit");void l.offsetWidth;l.classList.add("hit")}); // toque en móvil
/* ═══ [JS 4] Confeti (canvas) — burst(x,y,cantidad) ═══ */
const cv=$("cv"),cx=(!reduce&&!lowEnd)?cv.getContext("2d",{alpha:true}):null,COL=["#D86B93","#9b7bff","#ffb84d","#4ed1b4","#ff6b6b","#5aa9ff"];let P=[];
if(!cx)cv.remove();
const rs=()=>{if(!cx)return;const d=Math.min(devicePixelRatio||1,2);cv.width=innerWidth*d;cv.height=innerHeight*d;cx.setTransform(d,0,0,d,0,0)};rs();if(cx)addEventListener("resize",rs,{passive:true});
function burst(x,y,k=60){if(reduce||lowEnd||!cx)return;k=Math.min(k,60);for(let i=0;i<k;i++){const a=Math.random()*6.283,v=4+Math.random()*9;P.push({x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v-5,s:5+Math.random()*7,r:Math.random()*6,vr:Math.random()*.4-.2,c:COL[i%6],t:0,sh:i%3})}}
const center=()=>{const r=stage.getBoundingClientRect();return[r.left+r.width/2,r.top+r.height/2,r.width]};
/* ═══ [JS 5] EXPLOSIÓN: cada pieza (teléfono, burbuja, rayos, "E") sale disparada y se reconstruye ═══ */
const parts=[...iso.querySelectorAll(".phone,.bubble,.r1,.r2,.r3,.eletter")];
function explode(){
 if(S.boom)return;S.boom=true;S.heat=0;
 parts.forEach(p=>{const a=Math.random()*6.283,d=170+Math.random()*230,x=Math.cos(a)*d,y=Math.sin(a)*d,r=(Math.random()-.5)*600,away=`translate(${x}px,${y}px) rotate(${r}deg) scale(.5)`;
  p.animate([{transform:"none",easing:"cubic-bezier(.1,.9,.3,1)"},{transform:away,offset:.25},{transform:`translate(${x*.92}px,${y*.92}px) rotate(${r*1.05}deg) scale(.5)`,offset:.5,easing:"cubic-bezier(.3,1.5,.5,1)"},{transform:"none"}],{duration:CONFIG.rebuildMs})});
 stage.animate([{translate:"0 0"},{translate:"7px -5px"},{translate:"-6px 4px"},{translate:"4px 3px"},{translate:"0 0"}],{duration:320});
 const[x,y]=center();burst(x,y,110);setTimeout(()=>{S.boom=false},CONFIG.rebuildMs);
}
/* ═══ [JS 6] VELOCIDAD según cercanía del cursor (+ umbral + calor) ═══
   prox = 0 (lejos) … 1 (encima). Bajo CONFIG.threshold → velocidad base. Sobre el umbral → acelera hasta maxRate.
   Con prox ≥ hotAt se acumula "calor"; al llegar a 1 → explode(). Se aplica con playbackRate (sin saltos). */
let A=[],t0=performance.now();
if(!lowEnd&&!reduce){
 (function tick(t){
  if(!app.isConnected)return;
  const dt=Math.min(.05,(t-t0)/1000);t0=t;
  if(!A.length)A=iso.getAnimations({subtree:true}).filter(a=>a.animationName);
  let prox=0;
  if(S.mx!==null){const[x,y,w]=center(),d=Math.hypot(S.mx-x,S.my-y),near=w*CONFIG.nearK,far=w*CONFIG.farK;prox=Math.min(1,Math.max(0,(far-d)/(far-near)))}
  S.prox=prox;const base=S.ready?CONFIG.readyRate:CONFIG.slowRate,th=CONFIG.threshold;
  const target=prox>=th?base+(CONFIG.maxRate-base)*((prox-th)/(1-th)):base;
  S.rate+=(target-S.rate)*Math.min(1,dt*6);
  A.forEach(a=>a.updatePlaybackRate(S.rate));
  S.heat=Math.min(1,Math.max(0,S.heat+(prox>=CONFIG.hotAt&&!S.boom?CONFIG.heatUp:-CONFIG.heatDown)*dt));
  app.style.setProperty("--heat",S.heat.toFixed(3));
  if(S.heat>=1)explode();
  if(cx){
   cx.clearRect(0,0,innerWidth,innerHeight);P=P.filter(p=>p.t<110&&p.y<innerHeight+30);
   for(const p of P){p.t++;p.vx*=.985;p.vy+=.22;p.x+=p.vx;p.y+=p.vy;p.r+=p.vr;cx.save();cx.translate(p.x,p.y);cx.rotate(p.r);cx.globalAlpha=Math.min(1,(110-p.t)/30);cx.fillStyle=p.c;
    if(p.sh==1){cx.beginPath();cx.arc(0,0,p.s/2,0,6.283);cx.fill()}else cx.fillRect(-p.s/2,-p.s/4,p.s,p.s/2);cx.restore()}
  }
  requestAnimationFrame(tick)
 })(t0);
} else {
 iso.getAnimations({subtree:true}).filter(a=>a.animationName).forEach(a=>a.updatePlaybackRate(CONFIG.slowRate));
}
/* Entradas: solo el MOUSE mide cercanía/inclinación; el toque suma calor. */
addEventListener("pointermove",e=>{if(lowEnd||reduce||e.pointerType!=="mouse")return;S.mx=e.clientX;S.my=e.clientY;if(reduce)return;
 const r=stage.getBoundingClientRect();stage.style.transform=`rotateY(${(e.clientX-r.left-r.width/2)/innerWidth*40}deg) rotateX(${-(e.clientY-r.top-r.height/2)/innerHeight*30}deg)`});
document.addEventListener("mouseout",e=>{if(!e.relatedTarget)S.mx=null});
/* ═══ [JS 6b] INCLINACIÓN CON EL CELULAR (giroscopio) ═══
   Android: funciona directo. iPhone: iOS pide permiso, se solicita en el primer toque al isotipo.
   Inclinar = el isotipo se ladea en 3D. Sacudir fuerte el celular = suma calor → explosión. */
let gOn=false,gx=0,gy=0,pb=null,pg=null;
function onTilt(e){
 if(e.gamma==null||reduce)return;
 const tx=Math.max(-1,Math.min(1,e.gamma/40)),ty=Math.max(-1,Math.min(1,((e.beta||0)-50)/40)); // 50° = celular sostenido normal
 gx+=(tx-gx)*.2;gy+=(ty-gy)*.2; // suavizado
 stage.style.transform=`rotateY(${gx*CONFIG.gyroDeg}deg) rotateX(${-gy*CONFIG.gyroDeg*.8}deg)`;
 if(pb!==null&&!S.boom)S.heat=Math.min(1,S.heat+(Math.abs(e.beta-pb)+Math.abs(e.gamma-pg))*CONFIG.shakeHeat*.1);
 pb=e.beta;pg=e.gamma;
}
async function enableGyro(){
 if(!CONFIG.gyro||gOn||typeof DeviceOrientationEvent==="undefined")return;
 try{if(typeof DeviceOrientationEvent.requestPermission==="function"&&await DeviceOrientationEvent.requestPermission()!=="granted")return}catch(e){return}
 gOn=true;addEventListener("deviceorientation",onTilt);
}
// La inclinación del dispositivo está desactivada por defecto para proteger batería y privacidad.
stage.addEventListener("click",()=>{if(!lowEnd&&!reduce){enableGyro();S.heat=Math.min(1,S.heat+CONFIG.tapHeat);const[x,y]=center();burst(x,y,16)}});
/* ═══ [JS 7] PROGRESO — conecta aquí tu carga real ═══ */
const fill=$("fill"),pct=$("pct"),msg=$("msg");
function setProgress(v){
 if(S.ready)return;v=Math.min(100,Math.max(0,v));const p=Math.floor(v);
 fill.style.width=p+"%";pct.textContent=p+"%";
 for(const[k,m]of CONFIG.messages)if(p>=k)msg.textContent=m;
 emit("progress",p);if(p>=100)finish();
}
function finish(){ // fin de carga: pasa a "ready" (el isotipo deja de ir lento) y celebra
 if(S.ready)return;S.ready=true;fill.style.width="100%";pct.textContent="100%";msg.textContent="¡Listo!";app.dataset.state="ready";
 emit("done");if(CONFIG.celebrate)explode();
 if(CONFIG.hideOnDone)setTimeout(()=>{app.classList.add("hide");setTimeout(()=>app.remove(),700)},CONFIG.hideDelay);
}
if(CONFIG.autoProgress){let v=0;const iv=setInterval(()=>{v+=Math.random()*(v>80?1.2:3.2);if(v>=100){clearInterval(iv);v=100}setProgress(v)},110)}
/* Tema manual (◐). Por defecto sigue al dispositivo. Si tu prototipo ya tiene tema, borra este botón. */
$("tgl").onclick=()=>{const dark=matchMedia("(prefers-color-scheme:dark)").matches,cur=app.dataset.theme||(dark?"dark":"light");app.dataset.theme=cur==="dark"?"light":"dark"};
/* ═══ [JS 8] API pública ═══ */
window.EPPLoader={setProgress,finish,explode,config:CONFIG,state:S};
})();
