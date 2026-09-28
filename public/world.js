/* AnimeX Scroll World — free code-built diorama fly-through */
(function(){
"use strict";
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches){
  document.body.innerHTML = '<div style="padding:60px 26px;max-width:640px"><h1 style="font-size:40px;margin-bottom:14px">ANIME<span style="color:#FF6B00">X</span></h1><p style="color:#9aa3b5;line-height:1.7">Everything we love about anime, in one place — worlds, watch-alongs, and new drops. Reduced-motion mode is on, so here is the story instead of the fly-through.</p><a href="./" style="display:inline-block;margin-top:18px;background:#FF6B00;color:#0a0e1a;font-weight:800;padding:13px 26px;border-radius:12px;text-decoration:none">Browse Anime →</a></div>';
  return;
}
var stage = document.getElementById('stage');
var prog = document.getElementById('prog');
var rail = document.querySelectorAll('.rail a');

/* ---------------- content ---------------- */
var scenes = [
 {name:'Vault', eyebrow:'The AnimeX Cloud', title:'Every world, one library.',
  body:'Our vault stores every episode, every world — ready the moment you press play.',
  tags:['1200+ episodes','Instant resume','One library'],
  items:function(o){ // server towers
    var colors=['#1b2440','#1e2a4a','#182038'];
    for(var i=0;i<5;i++){
      var t=el('div','tower'); t.style.left=(8+i*16)+'%'; t.style.bottom=(6+i*3)+'%';
      t.style.width=(9+i)+'%'; t.style.height=(26+i*9)+'%';
      t.style.background='linear-gradient(180deg,'+colors[i%3]+',#0d1326)';
      var g=el('div','glow'); g.style.left=(20+i*14)+'%'; g.style.bottom=(30+i*8)+'%';
      g.style.width=(10+i*4)+'%'; g.style.height=(14+i*4)+'%'; g.style.background='rgba(65,214,224,.4)'; o.appendChild(g);
      o.appendChild(t);
    }
  }},
 {name:'Shelf', eyebrow:'Recommended Anime', title:'Pick your world.',
  body:'Fresh picks every week — the worlds our fans cannot stop talking about.',
  tags:['Solo Leveling','Dragon Ball Ultra Instinct','Trending now'],
  items:function(o){
    var shelf=el('div','shelf'); shelf.style.left='30%'; shelf.style.bottom='8%'; shelf.style.width='40%'; shelf.style.height='46%'; o.appendChild(shelf);
    var picks=[['Solo Leveling','#1e4d4d'],['DB Ultra Instinct','#6b2a2a'],['Jujutsu Kaisen','#2a2a6b'],['Frieren','#4d3a1e']];
    for(var i=0;i<picks.length;i++){
      var p=el('div','shelf'); p.style.left=(34+i*13)+'%'; p.style.bottom=(30+i*12)+'%';
      p.style.width='11%'; p.style.height=(24-i*3)+'%';
      p.style.background='linear-gradient(180deg,'+picks[i][1]+',#0d1326)';
      p.style.borderRadius='4px'; p.style.boxShadow='0 8px 0 rgba(0,0,0,.4)';
      var c=el('div','chip'); c.style.left=0; c.style.top='-20px'; c.textContent=picks[i][0]; p.appendChild(c);
      o.appendChild(p);
    }
  }},
 {name:'Signal', eyebrow:'The Signal', title:'Stream everywhere, any device.',
  body:'Episodes beam from the vault to your phone, tablet, TV — in 4K with subs & dubs.',
  tags:['4K quality','Subs & dubs','Offline mode'],
  items:function(o){
    var t=el('div','tower'); t.style.left='44%'; t.style.bottom='6%'; t.style.width='12%'; t.style.height='46%'; o.appendChild(t);
    var beam=el('div'); beam.style.left='45%'; beam.style.bottom='52%'; beam.style.width='10%'; beam.style.height='20%';
    beam.style.background='linear-gradient(180deg,rgba(255,107,0,0),rgba(255,176,92,.5))'; beam.style.clipPath='polygon(35% 0,65% 0,100% 100%,0 100%)'; o.appendChild(beam);
    ['12%','40%','68%','84%'].forEach(function(x,y){var d=el('div','tv');d.style.left=x;d.style.bottom=(6+y*8)+'%';d.style.width='8%';d.style.height='12%';d.style.transform='rotate('+(y%2?8:-6)+'deg)';var s=el('div');s.style.position='absolute';s.style.inset='18%';s.style.background='radial-gradient(circle,#41D6E0,transparent 70%)';d.appendChild(s);o.appendChild(d);});
  }},
 {name:'Den', eyebrow:'The Den', title:'Your seat in the cloud.',
  body:'A warm corner, a big screen, and every episode queued up for you.',
  tags:['Watch parties','Continue watching','Your list'],
  items:function(o){
    var tv=el('div','tv'); tv.style.left='24%'; tv.style.bottom='20%'; tv.style.width='34%'; tv.style.height='34%';
    var s=el('div'); s.style.position='absolute'; s.style.inset='16%'; s.style.background='radial-gradient(circle,#3a1f4d 0%,#0a0f22 70%)'; tv.appendChild(s); o.appendChild(tv);
    var l=el('div','lamp'); l.style.left='66%'; l.style.bottom='18%'; l.style.width='22%'; l.style.height='26%'; o.appendChild(l);
    var sofa=el('div'); sofa.style.left='20%'; sofa.style.bottom='8%'; sofa.style.width='40%'; sofa.style.height='14%'; sofa.style.background='linear-gradient(180deg,#1e2a4a,#0d1326)'; sofa.style.borderRadius='40px 40px 10px 10px'; o.appendChild(sofa);
  }},
 {name:'Plaza', eyebrow:'The Fandom Plaza', title:'Join the fandom.',
  body:'Where fans meet — chat, rankings, and events that turn watching into belonging.',
  tags:['Fandom chat','Weekly rankings','Watch events'],
  items:function(o){
    var colors=['#ff7a9e','#ffb98a','#41d6e0','#ff6b00','#f4e8d7'];
    for(var i=0;i<10;i++){var d=el('div');d.style.position='absolute';d.style.left=(6+Math.random()*86)+'%';d.style.bottom=(4+Math.random()*40)+'%';d.style.width=(1.5+Math.random()*2.5)+'%';d.style.height='4%';d.style.background=colors[i%5];d.style.borderRadius='4px';d.style.opacity='0.85';o.appendChild(d);}
    var a=el('div');a.style.left='40%';a.style.bottom='46%';a.style.width='20%';a.style.height='16%';a.style.background='radial-gradient(circle,#2a3560,#0d1326)';a.style.borderRadius='50%';o.appendChild(a);
  }},
 {name:'Hero', eyebrow:'AnimeX', title:'Start watching free.',
  body:'Join the world. Your next favourite show is one scroll away.',
  tags:['Free to start','New drops weekly'],
  cta:['Browse Anime →','./'],
  items:function(o){
    ['#1e4d4d','#6b2a2a'].forEach(function(c,i){
      var p=el('div');p.style.position='absolute';p.style.left=(14+i*16)+'%';p.style.bottom='12%';p.style.width='24%';p.style.height='30%';p.style.background='linear-gradient(180deg,'+c+',#0d1326)';p.style.borderRadius='10px';p.style.boxShadow='0 12px 0 rgba(0,0,0,.45)';p.style.border='2px solid rgba(255,185,138,.25)';
      var t=el('div','chip');t.style.left='10%';t.style.bottom='10%';t.style.fontSize='14px';t.textContent=i?'DB Ultra Instinct':'Solo Leveling';p.appendChild(t);o.appendChild(p);
    });
  }}
];

/* ---------------- build ---------------- */
function el(tag,cls){var d=document.createElement(tag);if(cls)d.className=cls;return d;}
scenes.forEach(function(s,i){
  var sc=el('section','scene'); sc.id='s'+i;
  var di=el('div','diorama');
  // orbs bg per scene
  for(var oi=0;oi<6;oi++){var orb=el('div','orb');orb.style.left=(Math.random()*100)+'%';orb.style.top=(Math.random()*100)+'%';orb.style.width=(6+Math.random()*14)+'vh';orb.style.height=orb.style.width;orb.style['--sz']=orb.style.width;di.appendChild(orb);}
  s.items(di);
  sc.appendChild(di);
  var cp=el('div','copy');
  var eb=el('div','eyebrow'); eb.textContent=s.eyebrow; cp.appendChild(eb);
  var h=el('h1'); h.textContent=s.title; cp.appendChild(h);
  var b=el('p'); b.textContent=s.body; cp.appendChild(b);
  var tg=el('div','tags'); s.tags.forEach(function(t){var sp=el('span');sp.textContent=t;tg.appendChild(sp);}); cp.appendChild(tg);
  if(s.cta){var a=el('a','cta');a.href=s.cta[1];a.textContent=s.cta[0];cp.appendChild(a);} else {var hx=el('p');hx.style.marginTop='18px';hx.style.color='var(--muted)';hx.style.fontSize='13px';hx.textContent='scroll →';cp.appendChild(hx);}
  sc.appendChild(cp);
  stage.appendChild(sc);
});
if(window.matchMedia('(max-width:760px)').matches){
  // on small screens stack copy above diorama, not beside
  var cs=document.querySelectorAll('.scene'); for(var i=0;i<cs.length;i++){var c=cs[i].querySelector('.copy');c.style.margin='0 auto';c.style.textAlign='left';c.style.top='18vh';}
}

/* ---------------- scroll engine ----------------
   The camera "flies": scene zooms in as you enter, holds, then zooms out toward the next. */
var N=scenes.length;
var scenesEl=document.querySelectorAll('.scene');
var dioramas=document.querySelectorAll('.diorama');
var copies=document.querySelectorAll('.copy');
var orbs=document.querySelectorAll('.orb');
var raf=null;

function ease(x){return x<0?0:x>1?1:x;}
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
function map(p,a,b){return ease((p-a)/(b-a));}

function frame(){
  var h=document.documentElement.scrollHeight-window.innerHeight;
  var p=clamp(window.scrollY/h,0,1)*N; // in scene units 0..N
  // progress bar + rail
  prog.style.width=(p/N*100)+'%';
  var active=Math.min(N-1,Math.floor(p));
  rail.forEach(function(a,i){a.classList.toggle('on',i===active);});
  for(var i=0;i<N;i++){
    var sc=scenesEl[i], di=dioramas[i], cp=copies[i];
    var center=i+0.5;
    var inP=map(p,i,i+0.65);        // enter phase
    var outP=1-map(p,i+0.35,i+1);   // exit phase
    var vis=Math.min(inP,outP);
    var local=clamp(p-i,0,1);
    // camera zoom: pull in then push out; spiral drift
    var scale=1.24-0.24*Math.sin(Math.PI*clamp(local,0,1));
    var driftY=-50*(local-0.5);
    di.style.transform='scale('+scale+') translateY('+driftY+'px)';
    di.style.opacity=vis;
    // copy fade in/out
    var cvis=Math.min(map(p,i+0.08,i+0.45),1-map(p,i+0.55,i+0.95));
    cp.style.opacity=clamp(cvis,0,1);
    cp.style.transform='translateY('+(20-20*cvis+6)+'px)';
  }
  // orbs parallax drift
  for(var o=0;o<orbs.length;o++){var orb=orbs[o];orb.style.transform='translateY('+(-(p*12)%80)+'px)';}
}
function onScroll(){ if(raf)return; raf=requestAnimationFrame(function(){raf=null;frame();}); }
window.addEventListener('scroll',onScroll,{passive:true});
window.addEventListener('resize',onScroll,{passive:true});
frame();
})();
