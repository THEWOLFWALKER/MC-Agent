// Linux-only lab instrumentation, never imported from the production runtime.
import {readFileSync,readdirSync} from 'node:fs';
import {randomBytes,verify} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
const check=(ok,why)=>{if(!ok)throw Error(why);};
const read=path=>readFileSync(path,'utf8');
export function tree(roots){
  const pending=new Set(roots),result=[];
  for(const pid of pending){
    check(Number.isSafeInteger(pid) && pid>0,'bad-pid');
    const root=`/proc/${pid}`;
    const parts=read(root+'/stat').split(/\) (?=[A-Z] )/).at(-1).trim().split(/\s+/);
    const status=read(root+'/status');
    const cpus=status.match(/^Cpus_allowed_list:\s*(.*)$/m)?.[1];
    const rss=Number(status.match(/^VmRSS:\s*(\d+) kB$/m)?.[1])*1024;
    const cpu=Number(parts[11])+Number(parts[12]),reaped=Number(parts[13])+Number(parts[14]);
    const start=Number(parts[19]);
    check(cpus && [rss,cpu,reaped,start].every(n=>Number.isSafeInteger(n) && n>=0) && start>0 && rss>0,'process-unreadable');
    result.push({pid,ppid:Number(parts[1]),start,cpu,reaped,rss,cpus});
    // Children can be spawned by a non-leader thread. Only follow the
    // explicitly owned roots; never log command lines or environments.
    for(const tid of readdirSync(root+'/task')){
      const children=read(`${root}/task/${tid}/children`).trim();
      if(children)for(const child of children.split(/\s+/))pending.add(Number(child));
    }
  }
  return result;
}
export function verifyProbe(key,{payload,signature},{nonce,entity,pos,lastTick,sent,received}){
  check(typeof payload==='string' && payload.length<=1024 && typeof signature==='string' && signature.length===88
    && verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')),'invalid-signature');
  const p=JSON.parse(payload);
  check(p.nonce===nonce && p.probe===true && p.world==='lab-vanilla-261' && p.player==='FecProbe26' && p.dimension==='minecraft:overworld'
    && p.entity===entity && p.ground===true && Number.isSafeInteger(p.tick) && p.tick>lastTick
    && Number.isSafeInteger(p.at) && p.at>=sent && p.at<=received && Array.isArray(p.pos) && p.pos.length===3 && p.pos.every(Number.isFinite)
    && Math.hypot(...p.pos.map((v,i)=>v-pos[i]))<.025,'probe-mismatch');
  return p;
}
export function summarize(rows,hz){
  check(rows.length>=2 && Number.isSafeInteger(hz) && hz>0,'missing-window');
  const ages=[],identities=new Map(),root=rows[0].processes[0];
  let peakRss=0,firstCpu,lastCpu;
  for(const [i,s] of rows.entries()){
    check(Number.isFinite(s.ms) && (!i || Math.abs((s.ms-rows[i-1].ms)-1000)<200),'sampling-gap');
    if(i){check(Number.isFinite(s.age) && s.age>=0,'unknown-frame-age');ages.push(s.age);}
    const ps=s.processes;
    check(ps.length && ps[0].pid===root.pid && new Set(ps.map(p=>p.pid)).size===ps.length,'missing-root');
    let rss=0,total=0;
    for(const p of ps){
      check(p.cpus==='0-3' && Number.isSafeInteger(p.rss) && p.rss>0 && Number.isSafeInteger(p.cpu) && p.cpu>=0
        && Number.isSafeInteger(p.start) && (!identities.has(p.pid)||identities.get(p.pid)===p.start),'process-changed');
      identities.set(p.pid,p.start);rss+=p.rss;total+=p.cpu+(p.reaped??0);
    }
    check(!i || total>=lastCpu,'lost-cpu-accounting');
    firstCpu??=total;lastCpu=total;peakRss=Math.max(peakRss,rss);
  }
  ages.sort((a,b)=>a-b);
  const seconds=(rows.at(-1).ms-rows[0].ms)/1000,cpuPercent=100*(lastCpu-firstCpu)/(seconds*hz),p95=ages[Math.ceil(.95*ages.length)-1];
  return {seconds,cpuPercent,peakRss,p95,maxAge:ages.at(-1),stale:ages.filter(a=>a>500).length,full:seconds>=600 && ages.length>=600,
    within:peakRss<=2**30 && cpuPercent<=100 && p95<=500};
}

// The separate witness process and game tunnel are accounted alongside the
// agent tree. A passive position probe is not a dig-capable world frame.
export function monitor({roots,key,record,clockHz},cancel){
  check(roots.length===2 && new Set([process.pid,...roots]).size===3 && clockHz===100,'bad-sampling-scope');
  let timer,phase='approach',latest,lastTick=0,started,limit,anchor,serial=0;
  const rows=[];
  function sample(){
    const now=performance.now();
    const processes=tree([process.pid,...roots]);
    check(processes.every(p=>p.cpus==='0-3'),'affinity-escaped');
    const row={ms:now-started,phase,age:latest===undefined?null:now-latest,tick:lastTick,serial,processes};
    rows.push(row);record({type:'sample',...row});
  }
  function schedule(){
    const due=started+rows[0].ms+rows.length*1000;
    const delay=due-performance.now();
    timer=setTimeout(()=>{
      try{
        if(performance.now()<due){schedule();return;}
        sample();if(rows.length<=limit)schedule();
      }catch(e){record({type:'failed',reason:e.message});cancel();}
    },Math.max(1,delay));
  }
  return {
    start(day){
      check(Number.isSafeInteger(day) && day>=0 && day<12400,'unsafe-day');
      started=performance.now();limit=Math.min(600,Math.floor((12400-day)/20));
      check(limit>10,'insufficient-day');record({type:'start',day,limit,bootMs:process.uptime()*1000,clockHz});sample();schedule();
    },
    phase(name){phase=name;},
    frame(sent,reply){
      check(verify(null,Buffer.from(reply.payload),key,Buffer.from(reply.signature,'base64')),'unverified-motion-frame');
      const p=JSON.parse(reply.payload);
      check(Number.isSafeInteger(p.tick) && p.tick>lastTick,'stale-motion-frame');
      latest=sent;anchor=p;lastTick=p.tick;serial++;
      record({type:'action-frame',serial,tick:lastTick,sent:sent-started,ms:performance.now()-started});
    },
    close(){clearTimeout(timer);},
    async observe(query,signal,audit){
      check(anchor?.block==='air' && anchor.ground,'not-collected');
      phase='observe';
      let next=performance.now()+110,count=0;
      const end=started+1000*limit;
      while(next<end-300){
        await wait(Math.max(0,next-performance.now()),undefined,{signal});audit();
        const sent=performance.now(),wall=Date.now();
        if(sent>=end-300)break;
        const nonce=randomBytes(32).toString('hex');
        check(++count<=2500,'probe-budget');
        const reply=await query({probe:true,nonce},signal);
        const p=verifyProbe(key,reply,{nonce,entity:anchor.entity,pos:anchor.pos,lastTick,sent:wall,received:Date.now()});
        latest=sent;lastTick=p.tick;serial++;
        record({type:'probe',serial,tick:lastTick,sent:sent-started,ms:performance.now()-started,wall,received:Date.now(),...reply});
        audit();next=Math.max(sent+257,performance.now()+205);
      }
      while(rows.length<=limit){
        check(performance.now()<end+200,'missed-deadline');await wait(10,undefined,{signal});
      }
      audit();record({type:'summary',count,...summarize(rows,clockHz)});
    },
  };
}
