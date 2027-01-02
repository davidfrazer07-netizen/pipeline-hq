// Team map. Every dot is a real message or update from the last 24 hours; a dashed line means
// one agent named another in an update during the last 7 days. Nothing here is made up.
{
const $=id=>document.getElementById(id),NS='http://www.w3.org/2000/svg';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const calm=matchMedia('(prefers-reduced-motion: reduce)');
const box=$('flow'),svg=box.querySelector('svg'),log=$('flowlog');
let pos={},lines={},events=[],dots=[],next=0,wait=0,sig='';

const clock=ts=>new Date(ts).toLocaleString('en-IN',Date.now()-ts<72e6?{hour:'numeric',minute:'2-digit'}:{day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
const plain=s=>String(s||'').replace(/[*#|`_]/g,'').replace(/\s+/g,' ').trim().slice(0,90);

function read(){
  const S=window.hqState||{},team=[...(S.team||[])].sort((a,b)=>(a.order??99)-(b.order??99));
  if(!team.length)return null;
  const ids=new Set(team.map(a=>a.id)),inbox=S.inbox||[],ups=S.updates||[];
  let ev=[];
  for(const m of inbox){
    const hand=/^On the Mac mini:/.test(m.body||''),text=plain(String(m.body||'').replace(/^On the Mac mini:\s*/,''));
    if(hand&&ids.has(m.to))ev.push({ts:m.ts,from:m.to,to:'mac',text,open:m.to});
    else if(m.to==='all')ev.push({ts:m.ts,from:'me',to:'all',text,open:null});
    else if(ids.has(m.to))ev.push({ts:m.ts,from:'me',to:m.to,text,open:m.to});
  }
  for(const u of ups)if(ids.has(u.agent))ev.push({ts:u.ts,from:u.agent,to:'me',text:plain(u.title),open:u.agent,uid:u.id});
  ev.sort((a,b)=>b.ts-a.ts);
  const all=ev.filter(e=>Date.now()-e.ts<864e5),day=all.slice(0,30);
  const named={};
  for(const u of ups){
    if(Date.now()-u.ts>7*864e5||!ids.has(u.agent))continue;
    const t=(u.title||'')+' '+(u.body||'');
    for(const a of team)if(a.id!==u.agent&&a.name&&new RegExp('\\b'+a.name.replace(/[^\w ]/g,'')+'\\b').test(t)){const k=[u.agent,a.id].sort().join('~');named[k]=(named[k]||0)+1}
  }
  // only the 8 pairs who name each other most, so the map stays readable
  const peers=new Set(Object.keys(named).sort((a,b)=>named[b]-named[a]).slice(0,8));
  return {team,ev:day.length?day:ev.slice(0,10),today:!!day.length,count:all.length,peers,inbox,ups};
}

function curve(a,b,bend){const p=pos[a],q=pos[b],mx=(p.x+q.x)/2,my=(p.y+q.y)/2,c=pos.me;
  return `M${p.x} ${p.y} Q${mx+(c.x-mx)*bend} ${my+(c.y-my)*bend} ${q.x} ${q.y}`}
function line(a,b,cls){const k=[a,b].sort().join('~');if(lines[k])return lines[k];
  const el=document.createElementNS(NS,'path');el.setAttribute('d',curve(a,b,a==='me'||b==='me'?0:.35));if(cls)el.setAttribute('class',cls);svg.appendChild(el);return lines[k]=el}

function draw(){
  const d=read();if(!d)return;
  const w=box.clientWidth,h=box.clientHeight;if(!w)return;
  const key=[w,h,d.ev.map(e=>e.ts).join(),[...d.peers].join(),d.inbox.filter(m=>!m.read).length,d.ups.filter(u=>u.needsDave&&!u.done).length].join('|');
  if(key===sig)return;sig=key;

  const ring=[...d.team.map(a=>a.id)];ring.splice(Math.ceil(ring.length/2),0,'mac');
  const rx=w/2-Math.max(38,Math.min(90,w*.08)),top=34,bottom=h-56,cy=(top+bottom)/2,ry=(bottom-top)/2;
  pos={me:{x:w/2,y:cy}};
  ring.forEach((id,i)=>{const t=-Math.PI/2+i*2*Math.PI/ring.length;pos[id]={x:Math.round(w/2+rx*Math.cos(t)),y:Math.round(cy+ry*Math.sin(t))}});

  svg.textContent='';lines={};dots=[];next=0;wait=0;
  svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
  ring.forEach(id=>line('me',id));
  d.peers.forEach(k=>{const [a,b]=k.split('~');if(pos[a]&&pos[b])line(a,b,'peer')});

  box.querySelectorAll('.node').forEach(n=>n.remove());
  const node=(id,cls,mono,name,sub,badge)=>{
    const b=document.createElement('button');b.type='button';b.className='node '+cls;b.dataset.n=id;b.style.left=pos[id].x+'px';b.style.top=pos[id].y+'px';
    b.innerHTML=`<span class="mono">${esc(mono)}${badge?`<span class="n">${badge}</span>`:''}</span><span>${esc(name)}</span><small>${esc(sub)}</small>`;
    b.setAttribute('aria-label',`${name}, ${sub}${badge?`, ${badge} waiting on you`:''}`);box.appendChild(b)};
  const need=d.ups.filter(u=>u.needsDave&&!u.done);
  node('me','me','You','','',need.length);
  for(const a of d.team){
    const task=d.inbox.some(m=>!m.read&&m.to===a.id),n=need.filter(u=>u.agent===a.id).length;
    node(a.id,(a.kind==='specialist'?'spec ':'')+(task||a.status==='working'?'busy':''),(a.name||a.id)[0],a.name||a.id,task?'has a task':a.status==='working'?'working':a.status==='blocked'?'blocked':a.kind==='specialist'?'Specialist':String(a.id).toUpperCase(),n);
  }
  const mq=d.inbox.filter(m=>m.mac&&!m.read).length;
  node('mac','mac'+(mq?' busy':''),'M','Mac mini',mq?mq+' queued':'idle');

  const name=id=>id==='me'?'You':id==='all'?'Everyone':id==='mac'?'Mac mini':(d.team.find(a=>a.id===id)?.name||id);
  events=d.ev.slice().reverse();
  log.innerHTML=d.ev.slice(0,9).map(e=>`<li data-ts="${e.ts}"><button type="button" data-open="${esc(e.open||'')}" data-uid="${esc(e.uid||'')}"><b>${esc(name(e.from))} to ${esc(name(e.to))}</b> · ${esc(clock(e.ts))}<span>${esc(e.text)}</span></button></li>`).join('')||'<li class="empty">No activity yet.</li>';
  $('flowct').textContent=d.today?`· ${d.count} handovers in 24 h`:'· quiet today, showing the latest';
}

function launch(e,now){
  const pairs=e.to==='all'?Object.keys(pos).filter(k=>k!=='me'&&k!=='mac').map(k=>['me',k]):[[e.from,e.to]];
  for(const [a,b] of pairs){
    if(!pos[a]||!pos[b])continue;
    const path=line(a,b),c=document.createElementNS(NS,'circle');c.setAttribute('r',5);svg.appendChild(c);
    const back=Math.hypot(path.getPointAtLength(0).x-pos[a].x,path.getPointAtLength(0).y-pos[a].y)>2;
    path.classList.add('on');dots.push({c,path,back,t0:now,len:path.getTotalLength(),to:b});
  }
  box.querySelector(`[data-n="${CSS.escape(e.from)}"]`)?.classList.add('hit');
  setTimeout(()=>box.querySelector(`[data-n="${CSS.escape(e.from)}"]`)?.classList.remove('hit'),700);
  log.querySelectorAll('li').forEach(li=>li.classList.toggle('on',li.dataset.ts==e.ts));
}

let last=0;
function tick(now){
  requestAnimationFrame(tick);
  const dt=Math.min(100,now-(last||now));last=now;
  if(calm.matches||document.hidden)return;
  wait-=dt;
  if(wait<=0&&events.length){launch(events[next],now);next=(next+1)%events.length;wait=next?1100:3500}
  dots=dots.filter(d=>{
    const k=(now-d.t0)/1500;
    if(k>=1){d.c.remove();if(!dots.some(o=>o!==d&&o.path===d.path&&now-o.t0<1500))d.path.classList.remove('on');
      const n=box.querySelector(`[data-n="${CSS.escape(d.to)}"]`);n?.classList.add('hit');setTimeout(()=>n?.classList.remove('hit'),600);return false}
    const e=k<.5?2*k*k:1-(-2*k+2)**2/2,p=d.path.getPointAtLength(d.len*(d.back?1-e:e));
    d.c.setAttribute('cx',p.x);d.c.setAttribute('cy',p.y);return true});
}

const open=(id,uid)=>{if(id)window.hqOpenChat?.(id,uid||undefined)};
box.addEventListener('click',e=>{const n=e.target.closest('.node');if(!n)return;
  if(n.dataset.n==='me')$('needs').scrollIntoView({behavior:'smooth',block:'center'});else if(n.dataset.n!=='mac')open(n.dataset.n)});
log.addEventListener('click',e=>{const b=e.target.closest('[data-open]');if(b)open(b.dataset.open,b.dataset.uid)});
window.hqFlow=()=>requestAnimationFrame(draw);
new ResizeObserver(window.hqFlow).observe(box);
requestAnimationFrame(tick);
window.hqFlow();
}
