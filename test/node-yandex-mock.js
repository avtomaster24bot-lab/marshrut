// Проверка логики Яндекс-этапа на заготовленных ответах (без ключа): точность exact/near/street, чужая улица, ошибка ключа
const C=require('../core.js');
const mk=(kind,precision,text,lon,lat)=>({GeoObject:{metaDataProperty:{GeocoderMetaData:{kind,precision,text}},name:text,Point:{pos:lon+' '+lat}}});
const resp=fm=>({ok:true,status:200,json:async()=>({response:{GeoObjectCollection:{featureMember:fm}}})});
const real=global.fetch; let mode='ok';
global.fetch=async(u,o)=>{
  if(!/geocode-maps\.yandex/.test(u)) return real(u,o);
  if(mode==='403') return {ok:false,status:403,json:async()=>({})};
  const q=decodeURIComponent(u.match(/geocode=([^&]+)/)[1]);
  if(/Алматы$/.test(q)) return resp([mk('locality','other','Казахстан, Алматы',76.9457,43.2364)]);
  if(/самал-2.*58/i.test(q)) return resp([mk('house','exact','Казахстан, Алматы, микрорайон Самал-2, 58',76.9553,43.2371)]);
  if(/Абая 150|абая, 150/i.test(q)) return resp([mk('house','near','Казахстан, Алматы, проспект Абая, 148',76.884,43.2375)]);
  if(/толе би 59/i.test(q)) return resp([mk('house','exact','Казахстан, Алматы, улица Байзакова, 59',76.94,43.25)]);   // чужая улица
  return resp([]);
};
(async()=>{
  const g=C.createGeocoder({yandexKey:'TEST',headers:{'User-Agent':'marshrut-test/1.0'}});
  const ci=await g.geocodeCity('Алматы'); console.log('город:',ci.name,!!ci.box);
  for(const a of ['мкр Самал-2, 58','пр. Абая 150','ул. Толе би 59']){const r=await g.geocode(a,'Алматы',ci);console.log(a,'→',r?`${r.src} exact=${r.exact} ${r.name}`:'не найден');}
  console.log('запросов к Яндексу:',g.stats.yandex);
  mode='403'; const g2=C.createGeocoder({yandexKey:'BAD'}); const ci2=await g2.geocodeCity('Алматы'); await g2.geocode('мкр Самал-2, 58','Алматы',ci2).catch(()=>{});
  console.log('после 403:',g2.isYandex(),g2.yandexError);
})();
