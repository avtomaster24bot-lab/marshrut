// Сравнение Яндекс Геокодера и OSM (Nominatim/Photon) на 14 адресах Алматы. Нужен YANDEX_MAPS_API_KEY.
const C=require('../core.js');
const KEY=process.env.YANDEX_MAPS_API_KEY; if(!KEY){console.log('нет YANDEX_MAPS_API_KEY');process.exit(2);}
const list=`ул. Толе би 59
пр. Абая 150
пр. Аль-Фараби 77/7
ул. Розыбакиева 247
мкр Самал-2, 58
мкр Орбита-1, 24
ул Тимирязева 42
Достык 240
ул. Жандосова 55
мкр Аксай-4, 10
ул. Сатпаева 90
пр. Райымбека 212
мкр Мамыр-4, 100
ул. Навои 208`.split('\n');
const H={headers:{'User-Agent':'marshrut-test/1.0'}};
(async()=>{
 const gy=C.createGeocoder({yandexKey:KEY,...H}), go=C.createGeocoder(H);
 const cy=await gy.geocodeCity('Алматы'), co=await go.geocodeCity('Алматы');
 let n=0,ex=0;
 for(const a of list){
  const y=await gy.geocode(a,'Алматы',cy), o=await go.geocode(a,'Алматы',co);
  const d=y&&o?Math.round(C.haversine(y,o)):null; if(y){n++;if(y.exact)ex++;}
  console.log(a.padEnd(24),'Яндекс:',y?(y.exact?'точно':'ПРИБЛ'):'нет','|','OSM:',o?(o.exact?'точно':'ПРИБЛ'):'нет','| расхождение, м:',d,'|',y&&y.name.slice(0,60));
 }
 console.log(`Яндекс нашёл ${n}/${list.length}, точно: ${ex}; запросов Яндекса: ${gy.stats.yandex}; ошибка: ${gy.yandexError||'нет'}`);
})();
