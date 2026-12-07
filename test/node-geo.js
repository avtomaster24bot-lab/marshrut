const C=require('../core.js');
const cases=[['Алматы',['ул. Абая 150','Абая 150','мкр. Самал-2 д.58','Достык 240 кв 5','ул. Жандосова, 55','5 мкр 10','Мега Алматы','микрорайон Каменка, 20']],
 ['Астана',['пр. Туран 37','ул. Кенесары 40','мкр Самал-2, 5']],['Караганда',['пр. Бухар-жырау 53','ул. Ерубаева 50']],['Шымкент',['ул. Байтурсынова 10','пр. Тауке хана 50']]];
(async()=>{const g=C.createGeocoder({headers:{'User-Agent':'marshrut-test/1.0'}});
for(const [city,list] of cases){const ci=await g.geocodeCity(city);console.log('##',city,ci&&ci.name);
 for(const a of list){const r=await g.geocode(a,city,ci);console.log(r?(r.exact?'OK   ':'ПРИБЛ ')+a+' → '+r.name.slice(0,85)+' ['+r.src+']':'НЕТ  '+a);}}})();
