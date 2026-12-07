const C=require('../core.js');
const rnd=n=>Array.from({length:n},(_,i)=>({raw:'p'+i,lat:43.18+Math.random()*0.12,lon:76.82+Math.random()*0.17}));
(async()=>{
 for(const [n,mode,label] of [[40,'car','40 точек, OSRM'],[100,'walk','100 точек, OSRM']]){
  const pts=rnd(n);const t=Date.now();const r=await C.buildRoute(pts,{mode,roundtrip:false,startFixed:true});
  console.log(label,(r.total/1000).toFixed(1),'км',C.fmtTime(r.totalDur),'trip',r.tripUsed,'approx',r.approx,((Date.now()-t)/1000).toFixed(1)+'с',r.notes);
 }
 // 130 точек (больше лимита сервиса) — локальный режим
 let pts=rnd(130);let t=Date.now();let r=await C.buildRoute(pts,{mode:'car',roundtrip:true,startFixed:true});
 console.log('130 точек (кольцо)',(r.total/1000).toFixed(1),'км','approx',r.approx,((Date.now()-t)/1000).toFixed(1)+'с',r.notes, 'порядок валиден:', new Set(r.order).size===130&&r.order[0]===0);
 // OSRM недоступен
 const of=global.fetch; global.fetch=async(u,o)=>{ if(/osrm|routing\.openstreetmap/.test(u)) throw new Error('offline'); return of(u,o); };
 pts=rnd(30);t=Date.now();r=await C.buildRoute(pts,{mode:'walk',roundtrip:false,startFixed:false});
 console.log('OSRM недоступен, 30 точек',(r.total/1000).toFixed(1),'км','approx',r.approx,((Date.now()-t)/1000).toFixed(1)+'с',r.notes);
})();
