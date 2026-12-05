/* 用动作后的炮口比较敌车停车、前进、倒车和近期净位移，看是否先碰车而非墙。
   贴近时抢打中心线；若持续无枪，则逼向车尾再回正。失去射线时锁定墙端绕行。 */
const {sin, cos, atan2, sqrt, abs, min, max, round, PI} = Math;
const R = PI / 180;
const bearing = (x,y) => atan2(y,x)/R;
const delta = (a,b) => ((b-a+900)%360)-180;
const clamp = (x,l,h) => max(l,min(h,x));
const stop = () => ({up:false,down:false,left:false,right:false,fire:false});

function setup(o,s) {
  s.box = o.walls.map(([x,y,u,v]) => [min(x,u),min(y,v),max(x,u),max(y,v)]);
  s.w=o.arena.width; s.h=o.arena.height;
  s.pad=o.constants.WALL_THICKNESS/2; s.r=o.constants.TANK.radius;
  s.br=o.constants.BULLET.radius; s.bs=o.constants.BULLET.speed;
  s.bounces=o.constants.BULLET.maxBounces; s.nose=o.constants.TANK.muzzleOffset;
  s.speed=o.constants.TANK.speed; s.step=o.constants.TANK.turnSpeed/60;
  s.tick=0; s.track={};
}

// 射线与扩张墙盒求交；返回距离和反射轴，端点略作保守估算。
function cast(s,x,y,u,v,limit,r) {
  let d=limit, axis=0, wall=null;
  function hit(t,k) { if(t>=-0.001 && t<d) {d=max(0,t);axis=k;} }
  if(u>0) hit((s.w-r-x)/u,1); else if(u<0) hit((r-x)/u,1);
  if(v>0) hit((s.h-r-y)/v,2); else if(v<0) hit((r-y)/v,2);
  const p=s.pad+r, iu=abs(u)>1e-9?1/u:Infinity, iv=abs(v)>1e-9?1/v:Infinity;
  for(const b of s.box) {
    const l=b[0]-p-x,h=b[2]+p-x,t=b[1]-p-y,f=b[3]+p-y;
    if((l>0 && u<=0)||(h<0 && u>=0)||(t>0 && v<=0)||(f<0 && v>=0)) continue;
    const ax=iu===Infinity?-Infinity:(u>0?l:h)*iu;
    const ay=iv===Infinity?-Infinity:(v>0?t:f)*iv;
    const enter=max(ax,ay);
    if(enter<0 || enter>=d) continue;
    if((iu!==Infinity && enter>(u>0?h:l)*iu)||(iv!==Infinity && enter>(v>0?f:t)*iv)) continue;
    d=enter;axis=b[0]===b[2]?1:2;wall=b;
  }
  return [d,axis,wall];
}
function fits(s,x,y,r) {
  if(x<r||x>s.w-r||y<r||y>s.h-r) return false;
  const p=r+s.pad;
  for(const b of s.box) {
    const dx=max(0,b[0]-x,x-b[2]),dy=max(0,b[1]-y,y-b[3]);
    if(dx*dx+dy*dy<p*p) return false;
  }
  return true;
}
function trace(s,x,y,u,v,left,horizon,visit) {
  let t=0;
  for(let k=0;k<=left && t<horizon;k++) {
    const [d,axis]=cast(s,x,y,u,v,(horizon-t)*s.bs,s.br);
    const dt=d/s.bs;
    if(visit(x,y,u*s.bs,v*s.bs,t,dt,k) || !axis) break;
    x+=u*d; y+=v*d; t+=dt;
    if(axis===1) u=-u; else v=-v;
    x+=u*0.05; y+=v*0.05;
  }
}
function miss2(dx,dy,vx,vy,dt) {
  const t=clamp(-(dx*vx+dy*vy)/(vx*vx+vy*vy+1e-8),0,dt);
  dx+=vx*t;dy+=vy*t;return dx*dx+dy*dy;
}
// 先求圆与射线的首次接触，再与第一堵墙比较；擦边也算射机。
function directShot(s,e,x,y,u,v,reach,needAll) {
  function intersects(dx,dy,vx,vy) {
    const vv=vx*vx+vy*vy, dot=dx*vx+dy*vy;
    const off=dx*vy-dy*vx, disc=(s.r+s.br)**2*vv-off*off;
    if(disc<=0) return false;
    const chord=sqrt(disc);
    return dot+chord>=0 && max(0,(dot-chord)/vv)*s.bs<reach;
  }
  const dx=e.x-x,dy=e.y-y;
  const bx=u*s.bs,by=v*s.bs;
  const center=intersects(dx,dy,bx,by);
  const track=intersects(dx,dy,bx-e.vx,by-e.vy);
  if(!needAll && (track || (center && e.raw.distance<=200))) return true;
  const ax=s.speed*cos(e.raw.angle*R),ay=s.speed*sin(e.raw.angle*R);
  const forward=intersects(dx,dy,bx-ax,by-ay),reverse=intersects(dx,dy,bx+ax,by+ay);
  return needAll ? center && track && forward && reverse : Number(center)+Number(forward)+Number(reverse)>=2;
}

// 以相对速度评估整段弹道，不要求命中点恰好落在采样帧上。
function shot(s,m,e,a,x,y) {
  const u=cos(a*R),v=sin(a*R),mx=x+s.nose*u,my=y+s.nose*v;
  if(!fits(s,mx,my,s.br)) return -100;
  let best=-100;
  trace(s,mx,my,u,v,2,2.65,(bx,by,vx,vy,t,dt,k)=>{
    if(k && miss2(bx-x,by-y,vx,vy,dt)<23*23 && t<0.85) {best=-100;return true;}
    const dx=bx-e.x-e.vx*t,dy=by-e.y-e.vy*t;
    const mv=miss2(dx,dy,vx-e.vx,vy-e.vy,dt);
    const still=miss2(bx-e.x,by-e.y,vx,vy,dt);
    const err=min(sqrt(mv),sqrt(still)+(abs(e.vx)+abs(e.vy)>35?9:1));
    if(err<16.8) {
      const eta=t+clamp(-(dx*(vx-e.vx)+dy*(vy-e.vy))/((vx-e.vx)**2+(vy-e.vy)**2+1),0,dt);
      best=90-err*1.65-eta*12-6*k;return true;
    }
    return false;
  });
  return best;
}

function clearPath(s,x,y,gx,gy,r) {
  const dx=gx-x,dy=gy-y,d=sqrt(dx*dx+dy*dy);
  return d<1 || !cast(s,x,y,dx/d,dy/d,d,r)[1];
}

// 记住一个墙端外的落点；以是否能探出视线和路程打分。
function flank(s,m,e,b) {
  if(!b) return null;
  const vert=b[0]===b[2],side=(vert?m.x-b[0]:m.y-b[1])>=0?1:-1;
  let best=Infinity,goal=null;
  for(const end of [-1,1]) for(const gap of [35,92]) for(const face of [side,-side]) {
    const along=(vert?(end<0?b[1]:b[3]):(end<0?b[0]:b[2]))+end*gap;
    const across=(vert?b[0]:b[1])+face*28;
    const x=vert?across:along,y=vert?along:across;
    if(!fits(s,x,y,s.r+2)) continue;
    const walk=Math.hypot(x-m.x,y-m.y);
    if(walk<10) continue;
    const visible=clearPath(s,x,y,e.x,e.y,s.br);
    const path=clearPath(s,m.x,m.y,x,y,s.r+1);
    const retry=s.avoid && Math.hypot(s.avoid[0]-x,s.avoid[1]-y)<65?270:0;
    const cost=walk+.55*Math.hypot(e.x-x,e.y-y)+(visible?0:150)+(path?0:180)+retry;
    if(cost<best) {best=cost;goal=[x,y];}
  }
  return goal;
}

// 只保留在预测时间内可能接近车身的弹道段。
function threats(o,s,m,e) {
  const seg=[],h=1.5;
  for(const b of o.bullets) {
    const dx=b.x-m.x,dy=b.y-m.y;
    if(dx*dx+dy*dy>((s.bs+s.speed)*h+28)**2) continue;
    trace(s,b.x,b.y,b.vx/s.bs,b.vy/s.bs,b.bounces_left,h,(x,y,vx,vy,t,dt,k)=>{
      if(k===0 && b.owner===m.id && b.bounces_left===s.bounces) return false;
      // 极近且已无净空的来弹不可避，不让它夺走这一 tick 的抢射动作。
      const reaction=min(dt,.12);
      if(m.canFire && k===0 && miss2(x-m.x,y-m.y,vx,vy,reaction)<(s.r+s.br-reaction*s.speed)**2) return false;
      if(miss2(x-m.x,y-m.y,vx,vy,dt)<(s.speed*(t+dt)+39)**2)
        seg.push([x,y,vx,vy,t,t+dt,1]);
      return false;
    });
  }
  // 炮口已对准时，把尚未发出的直射弹作为较轻的预警。
  if(e.raw.canFire && (!m.canFire || e.raw.distance>200) && e.raw.distance<415) {
    const a=e.raw.angle*R,u=cos(a),v=sin(a),x=e.x+s.nose*u,y=e.y+s.nose*v;
    if(miss2(x-m.x,y-m.y,u*s.bs,v*s.bs,1.25)<40**2) {
      const [d]=cast(s,x,y,u,v,s.bs*1.25,s.br);
      seg.push([x,y,u*s.bs,v*s.bs,0,d/s.bs,0.34]);
    }
  }
  return seg;
}

function dodge(s,m,seg,drive,steer) {
  if(!seg.length) return [drive,steer];
  function cost(move,turn,steps) {
    let x=m.x,y=m.y,a=m.angle,worst=0,sum=0;
    for(let i=0;i<15;i++) {
      const t=i/10,ox=x,oy=y;
      if(i<steps) a+=turn*s.step*6;
      const u=move*s.speed*.1*cos(a*R),v=move*s.speed*.1*sin(a*R);
      if(move && fits(s,x+u,y+v,s.r)) {x+=u;y+=v;}
      else if(move) {if(fits(s,x+u,y,s.r)) x+=u;if(fits(s,x,y+v,s.r)) y+=v;}
      const vx=(x-ox)*10,vy=(y-oy)*10;
      for(const z of seg) {
        const lo=max(t,z[4]),hi=min(t+.1,z[5]);if(lo>=hi) continue;
        const dx=z[0]+z[2]*(lo-z[4])-ox-vx*(lo-t),dy=z[1]+z[3]*(lo-z[4])-oy-vy*(lo-t);
        const d2=miss2(dx,dy,z[2]-vx,z[3]-vy,hi-lo);
        if(d2>=36*36) continue;
        const gap=sqrt(d2);
        const p=z[6]*(max(0,36-gap)*1.4+max(0,22-gap)*7+(gap<18?95:0))/(0.45+lo);
        worst=max(worst,p);sum+=p;
      }
    }
    return worst+sum*.07;
  }
  let best=cost(drive,steer,2),out=[drive,steer];
  if(best<2) return out;
  for(const v of [1,-1,0]) for(const k of [0,-1,1]) {
    if(v===0 && k!==0) continue;
    const p=cost(v,k,4)+(v!==drive?2:0)+(k!==steer?1:0)+(v!==s.prevDrive?1:0);
    if(p<best) {best=p;out=[v,k];}
  }
  return out;
}

function decide(o,s) {
  const m=o.tanks.find(q=>q.me||q.id===o.me);
  if(!m||!m.alive||o.phase!=='playing') return stop();
  if(!s.box) setup(o,s);
  let e=null,priority=Infinity;
  for(const q of o.tanks) {
    if(q.id===m.id||!q.alive) continue;
    const v=s.track[q.id]||(s.track[q.id]={vx:0,vy:0});
    const vx=v.x==null?q.speed*cos(q.angle*R):clamp(60*(q.x-v.x),-s.speed,s.speed);
    const vy=v.y==null?q.speed*sin(q.angle*R):clamp(60*(q.y-v.y),-s.speed,s.speed);
    v.x=q.x;v.y=q.y;v.raw=q;
    // 用净位移估计提前量；急停或换向先收回瞄点，持续同向才逐渐领射。
    if(vx*v.vx+vy*v.vy<=0) {v.vx*=.25;v.vy*=.25;v.run=0;}
    v.run=(v.run||0)+1;
    v.vx+=.16*(vx-v.vx);v.vy+=.16*(vy-v.vy);
    const p=q.distance-(q.id===s.target?60:0)-(clearPath(s,m.x,m.y,q.x,q.y,s.br)?120:0);
    if(p<priority) {e=v;priority=p;}
  }
  if(!e) return stop();
  s.tick++;
  const changed=e.raw.id!==s.target;
  if(changed) {s.target=e.raw.id;s.flank=null;s.wp=null;s.avoid=null;s.quiet=0;s.relocate=null;}
  const dx=e.x-m.x,dy=e.y-m.y,d=max(.01,sqrt(dx*dx+dy*dy));
  const wall=cast(s,m.x,m.y,dx/d,dy/d,d,s.br);
  let a,drive=1;
  if(!wall[1]) {
    s.flank=null;s.wp=null;s.avoid=null;
    let t=max(0,(d-s.nose)/s.bs);
    for(let i=0;i<3;i++) t=max(0,(Math.hypot(dx+e.vx*t,dy+e.vy*t)-s.nose)/s.bs);
    t*=min(1,e.run/16)*clamp(((d-s.nose)*s.speed/s.bs-(s.r+s.br))/(2*s.r),0,1);
    if(!clearPath(s,e.x,e.y,e.x+e.vx*t,e.y+e.vy*t,s.r)) t=0;
    a=bearing(dx+e.vx*t,dy+e.vy*t);
    // 装填前半段斜切，不沿刚发出的弹道追；后半段留足回正时间。
    if(!m.canFire && s.tick-s.fired<14 && d>120) {
      const side=delta(e.raw.angle,bearing(-dx,-dy))>=0?1:-1;
      if(s.tick-s.fired<=2 || !s.cut) s.cut=side;
      const cut=a+s.cut*29,cu=cos(cut*R),cv=sin(cut*R);
      if(clearPath(s,m.x,m.y,m.x+cu*42,m.y+cv*42,s.r)) a=cut;
    }
    // 只走一段确定的路线，抵达后重新瞄准；本来就有直射时不偏转。
    s.quiet=d<=200?s.quiet+1:0;
    if(s.quiet>(o.time_left<10?78:126) && !s.relocate) {
      const ex=cos(e.raw.angle*R),ey=sin(e.raw.angle*R),gap=4*s.r;
      for(const sign of [-1,1]) {
        const gx=e.x+sign*gap*ex,gy=e.y+sign*gap*ey;
        if(fits(s,gx,gy,s.r) && clearPath(s,m.x,m.y,gx,gy,s.r)) {
          s.relocate=[gx,gy,s.tick+45];break;
        }
      }
      s.quiet=0;
    }
    if(s.relocate) {
      const [gx,gy,until]=s.relocate;
      if(s.tick>=until || Math.hypot(m.x-gx,m.y-gy)<s.r) s.relocate=null;
      else if(abs(delta(m.angle,bearing(dx,dy)))>s.step+Math.asin(min(1,(s.r+s.br)/d))/R) a=bearing(gx-m.x,gy-m.y);
    }
    // 近距离停车转身，不一边倒退一边追着目标的旧方位转。
    drive=abs(delta(m.angle,a))>58?0:1;
  } else {
    s.quiet=0;s.relocate=null;
    const f=s.flank, remaining=f?Math.hypot(m.x-f[0],m.y-f[1]):0;
    if(f && remaining+12<s.bestDist) {s.bestDist=remaining;s.progress=s.tick;}
    if(f && (remaining<9 || s.tick-s.progress>(o.time_left<10?68:110))) {
      s.avoid=f;s.flank=null;s.wp=null;
    }
    if(!s.flank) {
      s.flank=flank(s,m,e,wall[2]);s.progress=s.tick;s.bestDist=Infinity;
    }
    let [gx,gy]=s.flank||[e.x,e.y];
    if(!clearPath(s,m.x,m.y,gx,gy,s.r+1)) {
      if(!s.wp || s.tick%12===1 || Math.hypot(m.x-s.wp[0],m.y-s.wp[1])<8) {
        s.wp=nextWaypoint(gx,gy,2);
        if(s.wp && !clearPath(s,m.x,m.y,s.wp[0],s.wp[1],s.r)) s.wp=nextWaypoint(gx,gy,1);
      }
      if(s.wp) [gx,gy]=s.wp;
    } else s.wp=null;
    a=bearing(gx-m.x,gy-m.y);
    if(abs(delta(m.angle,a))>104) {a+=180;drive=-1;}
    if(abs(delta(m.angle,a))>52) drive=0;
  }
  let diff=delta(m.angle,a),steer=abs(diff)>s.step*.5?(diff>0?1:-1):0;
  [drive,steer]=dodge(s,m,threats(o,s,m,e),drive,steer);
  s.prevDrive=drive;
  const ang=m.angle+s.step*steer,n=ang*R,l=drive*s.speed/60;
  const nx=m.x+l*cos(n),ny=m.y+l*sin(n);
  const x=fits(s,nx,m.y,s.r)?nx:m.x, y=fits(s,x,ny,s.r)?ny:m.y;
  const u=cos(n),v=sin(n),mx=x+s.nose*u,my=y+s.nose*v;
  let fire=false;
  if(m.canFire && fits(s,mx,my,s.br) && clearPath(s,x,y,mx,my,s.br)) {
    const [reach,axis]=cast(s,mx,my,u,v,s.w+s.h,s.br);
    // 近墙折返：把反射后的短线段和按当前油门移动的自己对比。
    const sv=drive*s.speed,bt=reach/s.bs;
    const returns=axis && bt<.36 && miss2((s.nose+reach-sv*bt)*u,(s.nose+reach-sv*bt)*v,
      ((axis===1?-s.bs:s.bs)-sv)*u,((axis===2?-s.bs:s.bs)-sv)*v,.43)<(s.r+s.br+2)**2;
    for(const q of o.tanks) {
      if(q.alive && q.id!==m.id && directShot(s,s.track[q.id],mx,my,u,v,reach,returns)) {fire=true;break;}
    }
    // 仅顺路打可信的近程折射，不为试射停在掩体后。
    if(!fire && !returns && wall[1] && reach>50) fire=shot(s,m,e,ang,x,y)>62;
  }
  if(fire) {s.fired=s.tick;s.quiet=0;s.relocate=null;}
  return {up:drive===1,down:drive===-1,left:steer===-1,right:steer===1,fire};
}
