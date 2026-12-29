import assert from 'node:assert/strict';
import {Ledger} from './database';
import {recommendPreparation,reviewPreparation} from './preparation';
import {savePreparationDay} from './preparation-records';
import {readableError} from './errors';
import {addDays} from './ranges';

const ledger=new Ledger(':memory:');
const now=new Date('2026-10-18T08:00:00Z');
const p=ledger.product('B001')!,q=ledger.product('S001')!;
const record=(date:string,quantity:number,product=p,type:'SALE'|'REFUND'|'GIFT'|'WASTE'='SALE')=>ledger.record(product,'SCANNER_1',quantity,type,new Date(date+'T08:00:00+08:00'));
const item=(buffer=10)=>recommendPreparation(ledger.db,buffer,now).products.find(row=>row.id===p.id)!;
try{
 const empty=recommendPreparation(ledger.db,10,now);assert.equal(empty.targetDate,'2026-10-19');assert.equal(empty.operatingDays,0);assert.equal(empty.total,0);assert.equal(item().recommended,null);
 // Exactly 28 completed days. Mondays sell 20, other days 10.
 for(let i=0;i<28;i++){const date=addDays('2026-09-20',i);record(date,new Date(date+'T12:00:00Z').getUTCDay()===1?20:10);}
 const enough=item();assert.equal(enough.observedDays,28);assert.equal(enough.weekdayDays,4);assert.equal(enough.weekdayAverage,20);assert.equal(enough.recentAverage,80/7);assert.equal(enough.recommended,22);assert.equal(item(0).recommended,20);assert.equal(item(50).recommended,30);assert.equal(enough.confidence,'regular');
 const twoMondays=recommendPreparation(ledger.db,0,new Date('2026-10-04T08:00:00Z')).products.find(row=>row.id===p.id)!;
 assert.equal(twoMondays.weekdayDays,2);assert.equal(twoMondays.recommended,17);
 const before=item();record('2026-10-18',999);record('2026-10-19',999);record('2026-09-19',999);record('2026-10-17',100,p,'REFUND');record('2026-10-17',100,p,'GIFT');record('2026-10-17',100,p,'WASTE');const voided=record('2026-10-17',999);ledger.void(voided.id,now);assert.deepEqual(item(),before);
 const oneOff=record('2026-09-28',80);
 assert.equal(item(0).weekdayAverage,40);assert.equal(item(0).recommended,20);
 ledger.void(oneOff.id,now);
 for(let i=0;i<7;i++)record(addDays('2026-10-11',i),10);
 assert.equal(item(0).recommended,30);assert.equal(item().recommended,33);
 const steady=ledger.product('S002')!;
 for(let i=0;i<28;i++){
  const date=addDays('2026-09-20',i);
  record(date,29+(i%7===1?1:0)+(Math.floor(i/7)%2)*8,steady);
 }
 const weakPattern=recommendPreparation(ledger.db,0,now).products.find(row=>row.id===steady.id)!;
 assert.equal(weakPattern.weekdayDays,4);assert.equal(weakPattern.recommended,36);
 record('2026-10-17',3,q);const newly=recommendPreparation(ledger.db,10,now).products.find(row=>row.id===q.id)!;assert.equal(newly.observedDays,1);assert.equal(newly.recentAverage,3);assert.equal(newly.recommended,4);assert.equal(newly.confidence,'insufficient');assert.equal(newly.method,'recent');
 ledger.setProductActive(q.id,false);assert(!recommendPreparation(ledger.db,10,now).products.some(row=>row.id===q.id));
 const n=ledger.db.prepare('SELECT count(*) n FROM transactions').get();recommendPreparation(ledger.db,10,now);assert.deepEqual(ledger.db.prepare('SELECT count(*) n FROM transactions').get(),n);
 for(const bad of [-1,51,NaN,Infinity,1.5,'10',null])assert.throws(()=>recommendPreparation(ledger.db,bad as number,now),/0～50/);
 const midnight=recommendPreparation(ledger.db,10,new Date('2026-10-18T16:00:00Z'));assert.equal(midnight.today,'2026-10-19');assert.equal(midnight.end,'2026-10-18');assert.equal(midnight.targetDate,'2026-10-20');
 ledger.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_seeded','1')").run();assert(recommendPreparation(ledger.db,10,now).demoData);
 // Closed/unrecorded dates are excluded, but an observed day's unsold products count as zero.
 const sparse=new Ledger(':memory:');try{
  const a=sparse.product('B001')!,b=sparse.product('S001')!;
  sparse.record(a,'KEYBOARD',10,'SALE',new Date('2026-10-15T08:00:00+08:00'));
  sparse.record(b,'KEYBOARD',2,'SALE',new Date('2026-10-17T08:00:00+08:00'));
  const result=recommendPreparation(sparse.db,0,now);const value=result.products.find(row=>row.id===a.id)!;
  assert.equal(result.operatingDays,2);assert.equal(value.recentAverage,5);assert.equal(value.recommended,5);assert.equal(value.weekdayAverage,null);

  const c=sparse.product('B002')!;
  const save=(date:string,status:'auto'|'closed',products:Parameters<typeof savePreparationDay>[1]['products'])=>
   savePreparationDay(sparse.db,{date,status,completed:false,products},now);
  const stock=(productId:number,prepared:number,remaining:number)=>({productId,prepared,remaining,stockout:false});
  save('2026-10-15','auto',[stock(a.id,20,10),stock(c.id,0,0)]);
  save('2026-10-17','auto',[stock(a.id,0,0)]);
  sparse.record(c,'KEYBOARD',3,'SALE',new Date('2026-10-14T08:00:00+08:00'));
  save('2026-10-14','closed',[]);
  const revised=recommendPreparation(sparse.db,0,now);
  const available=revised.products.find(row=>row.id===a.id)!;
  assert.equal(revised.operatingDays,2);
  assert.equal(available.recentDays,1);
  assert.equal(available.recommended,10);
  assert.equal(available.recordedDays,1);
  assert.equal(available.advice,'steady');
  assert.equal(revised.products.find(row=>row.id===c.id)!.recommended,null);
 }finally{sparse.close();}
 // Promotions and weekday-specific shortages should not inflate routine days.
 const stockLedger=new Ledger(':memory:');
 try{
  const regularProduct=stockLedger.product('B001')!;
  const promotionOnly=stockLedger.product('B002')!;
  const dateAt=(date:string)=>new Date(date+'T18:00:00+08:00');
  for(let i=0;i<28;i++){
   const date=addDays('2026-09-22',i),monday=i%7===6;
   const sold=i===27?18:monday?20:10;
   stockLedger.record(regularProduct,'KEYBOARD',sold,'SALE',dateAt(date));
   if(i===4||i===14){
    stockLedger.record(regularProduct,'KEYBOARD',65,'SALE',dateAt(date),true);
    stockLedger.record(promotionOnly,'KEYBOARD',30,'SALE',dateAt(date),true);
   }
   savePreparationDay(stockLedger.db,{date,status:'open',completed:true,products:i===27?[{
    productId:regularProduct.id,stockout:true,prepared:sold,remaining:0
   }]:[]},dateAt(date));
  }
  const next=recommendPreparation(stockLedger.db,0,dateAt('2026-10-19'));
  const regular=next.products.find(row=>row.id===regularProduct.id)!;
  assert.equal(next.targetDate,'2026-10-20');
  assert.equal(regular.promotionDays,2);
  assert.equal(regular.recommended,10);
  assert.equal(regular.stockoutFloor,null);
  const onlyPromo=next.products.find(row=>row.id===promotionOnly.id)!;
  assert.equal(onlyPromo.promotionDays,2);
  assert.equal(onlyPromo.recommended,null);
 }finally{stockLedger.close();}
 // If every Monday sold out, no clean Monday sample remains to train the weekday baseline.
 const repeatedShortage=new Ledger(':memory:');
 try{
  const product=repeatedShortage.product('B001')!;
  const dateAt=(date:string)=>new Date(date+'T18:00:00+08:00');
  for(let i=0;i<28;i++){
   const date=addDays('2026-09-22',i),monday=i%7===6;
   const sold=monday?18:10;
   repeatedShortage.record(product,'KEYBOARD',sold,'SALE',dateAt(date));
   savePreparationDay(repeatedShortage.db,{date,status:'open',completed:true,products:monday?[{
    productId:product.id,stockout:true,prepared:sold,remaining:0
   }]:[]},dateAt(date));
  }
  const nextMonday=recommendPreparation(repeatedShortage.db,10,dateAt('2026-10-18')).products.find(row=>row.id===product.id)!;
  assert.equal(nextMonday.recommended,20);
  const nextTuesday=recommendPreparation(repeatedShortage.db,10,dateAt('2026-10-19')).products.find(row=>row.id===product.id)!;
  assert.equal(nextTuesday.weekdayDays,4);
  assert.equal(nextTuesday.weekdayAverage,10);
  assert.equal(nextTuesday.stockoutFloor,null);
  assert.equal(nextTuesday.recommended,11);
 }finally{repeatedShortage.close();}
 // Each historical target must use the previous evening, even when re-run
 // after the next day's sales. A stockout or promotion is not a demand label.
 const replay=new Ledger(':memory:');
 try{
  const db=replay.db,sku=replay.product('B001')!,other=replay.product('S001')!;
  const day=(n:number)=>addDays('2026-10-01',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  const sale=(n:number,count:number,p=sku,half=false)=>replay.record(p,'KEYBOARD',count,'SALE',at(n),half);
  assert.equal(reviewPreparation(db,10,now).samples,0);
  assert.throws(()=>reviewPreparation(db,51,now),/余量/);
  for(let i=0;i<7;i++){
   sale(i,10);sale(i,10,other);
   savePreparationDay(db,{date:day(i),completed:true,status:'open',products:[]},now);
  }
  assert.equal(reviewPreparation(db,10,at(7)).samples,0);
  assert.equal(recommendPreparation(db,10,at(6)).products.find(p=>p.id===sku.id)?.recommended,11);
  sale(7,15);sale(7,7,other);
  const summary=reviewPreparation(db,10,at(8));
  assert.equal(summary.days,1);assert.equal(summary.samples,2);
  assert.equal(summary.sold,22);assert.equal(summary.absoluteError,8);
  assert.equal(summary.short,4);assert.equal(summary.extra,4);
  assert.equal(reviewPreparation(db,0,at(8)).extra,3);
  const skipped=[sku,other].map(product=>({productId:product.id,stockout:true,prepared:12,remaining:0}));
  sale(8,12);sale(8,12,other);
  savePreparationDay(db,{date:day(8),status:'open',products:skipped},now);
  sale(9,100,sku,true);sale(9,100,other,true);
  sale(10,300);
  savePreparationDay(db,{date:day(10),status:'closed',products:[]},now);
  savePreparationDay(db,{date:day(11),status:'open',products:skipped.map(r=>({...r,stockout:false,prepared:0}))},now);
  sale(12,999);
  assert.deepEqual(reviewPreparation(db,10,at(8)),summary);
  assert.equal(reviewPreparation(db,10,at(12)).samples,2);
  const prior=db.prepare('SELECT total_changes()').pluck();
  const changes=prior.get();
  assert.equal(reviewPreparation(db,10,at(12)).absoluteError,8);
  assert.equal(prior.get(),changes);
 }finally{replay.close();}
 const shop=new Ledger(':memory:');
 try{
  const quantities=[62,18,15,9,13,14,8,5,9,7,6,6,4,5,4,25,21,12,9,3,7,2,2,3,5,1,10,5,3,2,1,7,5,10,8,6,5,2,2,12,5,9,44,12,7,2,2];
  const menu=shop.products();
  for(let i=1;i<=28;i++){
   const at=new Date(addDays('2026-10-18',-i)+'T08:00:00+08:00');
   menu.forEach((product,j)=>shop.record(product,'SCANNER_1',quantities[j],'SALE',at));
   savePreparationDay(shop.db,{date:addDays('2026-10-18',-i),status:'open',completed:true,products:[]},now);
  }
  let last=menu.map(()=>0);
  for(let percent=0;percent<=50;percent++){
   const plan=recommendPreparation(shop.db,percent,now);
   assert.equal(plan.total,434+Math.ceil(434*percent/100));
   const units=plan.products.map(row=>row.recommended!);
   assert(units.every((n,j)=>Number.isInteger(n)&&n>=last[j]));
   last=units;
  }
  const replay=reviewPreparation(shop.db,10,now);
  assert.equal(replay.absoluteError,0);assert.equal(replay.extra,44*21);
 }finally{shop.close();}
 // Common declines must persist. Never count a day the shop was closed,
 // a promotion, or a stockout as missing demand in the common series.
 for(const daysOff of [[],[6],[1,6]]){
  const falling=new Ledger(':memory:');
  try{
   const menu=falling.products().slice(0,13);
   const day=(n:number)=>addDays('2026-01-05',n);
   const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
   const sell=(n:number)=>{
    if(daysOff.includes(n%7)){
     savePreparationDay(falling.db,{date:day(n),status:'closed',products:[]},at(n));return;
    }
    const reduced=n>=28&&n<35;
    menu.forEach((p,i)=>{
     let qty=reduced?5:10;
     // Vary a previous Wednesday for the responsive item. Menu item 8
     // retains its constant weekday pattern and must stay at three.
     if(i===0&&n===9)qty=9;
     if(i===8)qty=3;
     if(i===9)qty=17;
     if(i===10)qty=75;
     if(i===11)qty=n===15?450:10;
     if(i===12)qty=reduced?2:4;
     falling.record(p,'KEYBOARD',qty,'SALE',at(n),i===10);
    });
    savePreparationDay(falling.db,{date:day(n),status:'open',completed:true,products:[
     {productId:menu[9].id,prepared:17,remaining:0,stockout:true}
    ]},at(n));
   };
   for(let n=0;n<=28;n++)sell(n);
   const plan=(n:number,percent=0)=>recommendPreparation(falling.db,percent,at(n));
   assert.equal(plan(28).salesDecline,false);
   sell(29);
   if(!daysOff.length){
    const pair=plan(29);
    assert(pair.salesDecline);
    assert.equal(pair.products.find(row=>row.id===menu[8].id)!.recommended,3);
    const estimate=pair.products.find(row=>row.id===menu[0].id)!.recommended!;
    assert(estimate>=5&&estimate<10);
   }
   sell(30);sell(31);sell(32);
   const low=plan(32);
   assert.equal(low.salesDecline,true);
   const read=(i:number)=>low.products.find(r=>r.id===menu[i].id)!;
   assert(read(0).recommended!>=5&&read(0).recommended!<10);
   assert.equal(read(8).recommended,3);
   assert.equal(read(9).recommended,19);
   assert.equal(read(10).recommended,null);
   assert.equal(read(11).recommended,10);
   assert(read(12).recommended!>=2);
   let last=low.products.map(x=>x.recommended??0);
   for(let b=1;b<=50;b++){
    const next=plan(32,b).products.map(x=>x.recommended??0);
    assert(next.every((v,i)=>Number.isInteger(v)&&v>=last[i]));last=next;
   }
   for(let n=33;n<=38;n++)sell(n);
   if(!daysOff.length){
    assert(!plan(35).salesDecline);
    assert(plan(35).products.find(row=>row.id===menu[0].id)!.recommended!>read(0).recommended!);
   }
   assert.equal(plan(38).salesDecline,false);
   assert.deepEqual(plan(32),low);
   assert(plan(38).products.find(p=>p.id===menu[0].id)!.recommended!>=9);
   savePreparationDay(falling.db,{date:day(33),status:'closed',products:[]},at(32));
   assert.equal(plan(32).salesDecline,false);assert.equal(plan(32).total,0);
  }finally{falling.close();}
 }
 // Two items round to five, but only the second rounded down. It should
 // get the first spare even when it comes later in the catalogue.
 const bufferShop=new Ledger(':memory:');
 try{
  const [a,b,c]=bufferShop.products().sort((u,v)=>u.id-v.id);
  const at=(n:number)=>new Date(addDays('2026-01-05',n)+'T19:00:00+08:00');
  for(let n=0;n<28;n++){
   const variation=n%7===2?1:0;
   bufferShop.record(a,'KEYBOARD',5-variation,'SALE',at(n));
   bufferShop.record(b,'KEYBOARD',5+variation,'SALE',at(n));
   savePreparationDay(bufferShop.db,{date:addDays('2026-01-05',n),status:'open',completed:true,products:[]},at(n));
  }
  const plan=(percent:number)=>recommendPreparation(bufferShop.db,percent,at(27));
  let previous=[5,5];
  for(let rate=0;rate<=50;rate++){
   const r=plan(rate);
   const units=[a,b].map(p=>r.products.find(x=>x.id===p.id)!.recommended!);
   assert.equal(r.total,10+Math.ceil(10*rate/100));
   assert(units.every((n,i)=>n>=previous[i]));
   if(rate===10)assert.deepEqual(units,[5,6]);
   previous=units;
  }
  for(let n=0;n<28;n++){
   bufferShop.record(c,'KEYBOARD',n===0?50:n<21?10:8,'SALE',at(n));
  }
  savePreparationDay(bufferShop.db,{date:'2026-01-05',status:'open',completed:true,
   products:[{productId:c.id,prepared:50,remaining:0,stockout:true}]},at(27));
  const result=plan(0).products.find(x=>x.id===c.id)!;
  assert.equal(result.observedDays,27);
  assert.equal(result.recommended,9);
  assert.equal(result.method,'recent');
  assert.equal(result.stockoutFloor,null);
 }finally{bufferShop.close();}
 // When no continuously supplied basket remains, a recurring peak
 // must not raise ordinary-day floors. Keep comparable shortages and
 // do not interpret a simultaneous supply cut as falling demand.
 const limitedShop=new Ledger(':memory:');
 try{
  const menu=limitedShop.products().slice(0,12);
  const day=(n:number)=>addDays('2026-01-05',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  for(let n=-1;n<30;n++){
   const sunday=(n+1)%7===0,cut=n>=28;
   const products=menu.map((p,i)=>{
    const stockout=cut||sunday&&(i>0||n===27);
    const sold=cut?5:stockout?16:10;
    limitedShop.record(p,'KEYBOARD',sold,'SALE',at(n));
    return {productId:p.id,prepared:sold+(stockout?0:1),remaining:stockout?0:1,stockout};
   });
   savePreparationDay(limitedShop.db,{date:day(n),status:'open',completed:true,products},at(n));
  }
  const plan=(n:number,rate=0)=>recommendPreparation(limitedShop.db,rate,at(n));
  const peak=plan(26).products.find(p=>p.id===menu[1].id)!;
  assert.equal(peak.stockoutFloor,18);
  assert(peak.recommended!>=18);
  const ordinary=plan(27).products.find(p=>p.id===menu[0].id)!;
  assert.equal(ordinary.stockoutFloor,null);
  assert.equal(ordinary.recommended,10);
  assert.equal(plan(29).salesDecline,false);
  assert.equal(plan(29).products.find(p=>p.id===menu[0].id)!.stockoutFloor,6);
  let previous=plan(29);
  for(let rate=1;rate<=50;rate++){
   const next=plan(29,rate);
   assert(next.products.every((p,i)=>(p.recommended??0)>=(previous.products[i].recommended??0)));
   previous=next;
  }
 }finally{limitedShop.close();}
 // One high sell-out must not set an unrelated weekday's floor forever.
 // Only confirmed later surplus counts, and a like weekday still wins.
 for(const rising of [false,true]){
  const shop=new Ledger(':memory:');
  try{
   const menu=shop.products().slice(0,12);
   const day=(n:number)=>addDays('2026-01-05',n);
   const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
   for(let n=0;n<28;n++){
    const products=menu.map((p,i)=>{
     const stockout=rising ? n>=26&&i!==1 : n===25||(n===21&&i===3);
     const sold=rising ? (stockout?(i===0?8:14):10) : stockout?12:n>=26?5:10;
     shop.record(p,'KEYBOARD',sold,'SALE',at(n));
     const remaining=stockout||(!rising&&n===26&&i===1)?0:2;
     if(!rising&&n===26&&i===2)return {productId:p.id,stockout:false,prepared:null,remaining:null};
     return {productId:p.id,prepared:sold+remaining,remaining,stockout};
    });
    savePreparationDay(shop.db,{date:day(n),status:'open',completed:true,products},at(n));
   }
   const plan=(n:number,rate=0)=>recommendPreparation(shop.db,rate,at(n));
   const product=(i:number,n=27)=>plan(n).products.find(r=>r.id===menu[i].id)!;
   if(rising){
    assert(!plan(27).salesDecline);
    assert(product(0).recommended!>10);
    assert.equal(product(1).recommended,10);
   }else{
    assert(plan(27).salesDecline);
    assert.equal(product(0,26).stockoutFloor,14);
    assert.equal(product(0).stockoutFloor,null);
    assert.equal(product(1).stockoutFloor,14);
    assert.equal(product(2).stockoutFloor,14);
    assert.equal(product(3).stockoutFloor,14);
   }
   let last=plan(27);
   for(let rate=1;rate<=50;rate++){
    const next=plan(27,rate);
    assert(next.products.every((p,i)=>(p.recommended??0)>=(last.products[i].recommended??0)));
    last=next;
   }
  }finally{shop.close();}
 }
 // Compare variable, fixed and unrecorded supply after the same sell-out.
 const variableShop=new Ledger(':memory:');
 try{
  const menu=variableShop.products().slice(0,12);
  const day=(n:number)=>addDays('2026-01-05',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  for(let n=0;n<28;n++){
   const products=menu.map((p,i)=>{
    const stockout=n===24;
    const sold=stockout?13:10;
    variableShop.record(p,'KEYBOARD',sold,'SALE',at(n));
    const prepared=i===2?null:stockout||i===1?13:12;
    return {productId:p.id,prepared,remaining:prepared===null?null:prepared-sold,stockout};
   });
   savePreparationDay(variableShop.db,{date:day(n),status:'open',completed:true,products},at(n));
  }
  const plan=(n:number)=>recommendPreparation(variableShop.db,0,at(n));
  const floor=(i:number,n=27)=>plan(n).products.find(p=>p.id===menu[i].id)!.stockoutFloor;
  assert(!plan(27).salesDecline);
  assert.equal(floor(0,25),15);
  assert.equal(floor(0),null);
  assert.equal(floor(1),15);
  assert.equal(floor(2),15);
 }finally{variableShop.close();}
 // Compare the same basket across months. One product with missing
 // supply must not turn off growth detection for the entire store.
 for(const complete of [12,8,7]){
  const growthShop=new Ledger(':memory:');
  try{
   const menu=growthShop.products().slice(0,12);
   const day=(n:number)=>addDays('2026-01-05',n);
   const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
   for(let n=0;n<56;n++){
    const products=menu.map((p,i)=>{
     if(i>=complete&&n===1)return {productId:p.id,prepared:0,remaining:0,stockout:false};
     const sold=n<28?8:n<53?10:11;
     const stockout=n>=28&&n<40;
     growthShop.record(p,'KEYBOARD',sold,'SALE',at(n));
     return {productId:p.id,prepared:stockout?sold:sold+1,remaining:stockout?0:1,stockout};
    });
    savePreparationDay(growthShop.db,{date:day(n),status:'open',completed:true,products},at(n));
   }
   const result=recommendPreparation(growthShop.db,0,at(55));
   const item=result.products.find(p=>p.id===menu[0].id)!;
   assert.equal(item.recommended,complete>=8?11:12);
  }finally{growthShop.close();}
 }
 // Without supply constraints, the older month can refine the margin only.
 // Compare identical recent histories, then add future sales and replay.
 const mixShop=new Ledger(':memory:');
 try{
  const menu=mixShop.products().slice(0,12);
  const day=(n:number)=>addDays('2026-01-05',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  const plan=(n:number,pct:number)=>recommendPreparation(mixShop.db,pct,at(n));
  const sell=(n:number)=>{
   const products=menu.map((p,i)=>{
    const previous=i===0?12:i===1?8:10;
    const quantity=n<28?previous:n>=56?11:((n+i)%2?9:11);
    mixShop.record(p,'KEYBOARD',quantity,'SALE',at(n));
    return {productId:p.id,prepared:quantity+1,remaining:1,stockout:false};
   });
   savePreparationDay(mixShop.db,{date:day(n),status:'open',completed:true,products},at(n));
  };
  for(let n=0;n<56;n++)sell(n);
  const original=plan(55,10);
  const units=(i:number)=>original.products.find(x=>x.id===menu[i].id)!;
  assert.equal(original.start,day(28));
  assert.equal(original.operatingDays,28);
  assert.equal(units(0).observedDays,28);
  assert(units(0).recommended!>units(1).recommended!);
  assert(original.products.every(x=>!('mixAdjustment' in x)&&!('baseUnits' in x)));
  let prev=plan(55,0);
  assert.equal(prev.total,120);
  for(let rate=1;rate<=50;rate++){
   const next=plan(55,rate);
   assert.equal(next.total,120+Math.ceil(120*rate/100));
   assert(next.products.every((p,i)=>Number.isInteger(p.recommended??0)&&(p.recommended??0)>=(prev.products[i].recommended??0)));
   prev=next;
  }
  const previousReview=reviewPreparation(mixShop.db,10,at(56));
  for(let n=56;n<60;n++)sell(n);
  assert.deepEqual(plan(55,10),original);
  assert.deepEqual(reviewPreparation(mixShop.db,10,at(56)),previousReview);
  const review=reviewPreparation(mixShop.db,10,at(57));
  const tracked=menu.map(p=>({id:p.id,short:0,extra:0,err:0}));
  for(let d=29;d<=56;d++){
   const replayed=plan(d-1,10),zero=plan(d-1,0);
   for(const [i,row] of tracked.entries()){
    const sold=d===56?11:(d+i)%2?9:11;
    const want=replayed.products.find(p=>p.id===row.id)!.recommended!;
    row.short+=Math.max(0,sold-want);
    row.extra+=Math.max(0,want-sold);
    row.err+=Math.abs(sold-zero.products.find(p=>p.id===row.id)!.recommended!);
   }
  }
  for(const row of tracked){
   const actual=review.products.find(x=>x.id===row.id)!;
   assert.deepEqual([actual.samples,actual.short,actual.extra,actual.absoluteError],[28,row.short,row.extra,row.err]);
  }
  savePreparationDay(mixShop.db,{date:day(60),status:'closed',products:[]},at(59));
  assert.equal(plan(59,50).total,0);
 }finally{mixShop.close();}
 // Total shop sales stay flat while customers switch between products.
 const changing=new Ledger(':memory:');
 try{
  const menu=changing.products().slice(0,12);
  const day=(n:number)=>addDays('2026-01-05',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  for(let n=0;n<56;n++){
   const products=menu.map((p,i)=>{
    const sold=n<49?10:i%2===0?14:6;
    changing.record(p,'KEYBOARD',sold,'SALE',at(n));
    return {productId:p.id,prepared:sold+1,remaining:1,stockout:false};
   });
   savePreparationDay(changing.db,{date:day(n),status:'open',completed:true,products},at(n));
  }
  const plan=recommendPreparation(changing.db,0,at(55));
  assert(!plan.salesDecline);
  for(const [i,p] of menu.entries()){
   const want=plan.products.find(x=>x.id===p.id)!.recommended!;
   assert(i%2===0?want>=13&&want<=14:want>=6&&want<=7);
  }
 }finally{changing.close();}
 // Vary just the oldest month. A sustained slump can justify an extended
 // comparison after the rebound. A short dip must keep the previous window.
 const rebound=(duration:number,swap:boolean)=>{
  const shop=new Ledger(':memory:');
  try{
   const menu=shop.products().slice(0,12);
   const day=(n:number)=>addDays('2026-01-05',n);
   const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
   const plan=(n:number,percent:number)=>recommendPreparation(shop.db,percent,at(n));
   const sell=(n:number)=>{
    const products=menu.map((p,i)=>{
     const low=n>=77-duration&&n<77;
     const shift=n<28&&i<2?(i===Number(swap)?4:-4):0;
     const sold=(low?5:10)+shift;
     shop.record(p,'KEYBOARD',sold,'SALE',at(n));
     return {productId:p.id,prepared:sold+1,remaining:1,stockout:false};
    });
    savePreparationDay(shop.db,{date:day(n),status:'open',completed:true,products},at(n));
   };
   for(let n=0;n<84;n++)sell(n);
   const zero=plan(83,0),current=plan(83,10);
   assert.equal(current.start,day(56));
   assert.equal(current.operatingDays,28);
   assert.equal(current.total,zero.total+Math.ceil(zero.total/10));
   assert.equal(current.products.find(p=>p.id===menu[0].id)!.observedDays,28);
   let last=zero;
   for(let rate=1;rate<=50;rate++){
    const next=plan(83,rate);
    assert(next.products.every((p,i)=>(p.recommended??0)>=(last.products[i].recommended??0)));
    last=next;
   }
   const check=reviewPreparation(shop.db,10,at(84));
   sell(84);
   assert.deepEqual(reviewPreparation(shop.db,10,at(84)),check);
   assert.deepEqual(plan(83,10),current);
   const replayed=reviewPreparation(shop.db,10,at(85));
   for(const p of menu.slice(0,2)){
    let short=0,extra=0;
    for(let n=57;n<=84;n++){
     const want=plan(n-1,10).products.find(x=>x.id===p.id)!.recommended!;
     const sold=n>=77-duration&&n<77?5:10;
     short+=Math.max(0,sold-want);
     extra+=Math.max(0,want-sold);
    }
    const row=replayed.products.find(x=>x.id===p.id)!;
    assert.deepEqual([row.samples,row.short,row.extra],[28,short,extra]);
   }
   return {zero:zero.total,total:current.total,units:menu.slice(0,2).map(p=>current.products.find(x=>x.id===p.id)!.recommended!)};
  }finally{shop.close();}
 };
 assert.deepEqual(rebound(3,false),rebound(3,true));
 const first=rebound(14,false),second=rebound(14,true);
 assert.equal(first.zero,second.zero);
 assert.equal(first.total,second.total);
 assert(first.units[0]>first.units[1]&&second.units[1]>second.units[0]);
 // Selling out at a lower volume still retains its same-weekday floor.
 const slower=new Ledger(':memory:');
 try{
  const menu=slower.products().slice(0,12);
  const day=(n:number)=>addDays('2026-01-05',n);
  const at=(n:number)=>new Date(day(n)+'T19:00:00+08:00');
  for(let n=0;n<56;n++){
   const products=menu.map((p,i)=>{
    const sold=n<28?16:8;
    const stockout=n>=28&&(n+i)%6===0;
    slower.record(p,'KEYBOARD',sold,'SALE',at(n));
    return {productId:p.id,prepared:sold+(stockout?0:2),remaining:stockout?0:2,stockout};
   });
   savePreparationDay(slower.db,{date:day(n),status:'open',completed:true,products},at(n));
  }
  let last=recommendPreparation(slower.db,0,at(55));
  assert.equal(last.products.find(p=>p.id===menu[5].id)!.stockoutFloor,9);
  for(let rate=1;rate<=50;rate++){
   const next=recommendPreparation(slower.db,rate,at(55));
   assert(next.products.every((p,i)=>(p.recommended??0)>=Math.max(p.stockoutFloor??0,last.products[i].recommended??0)));
   last=next;
  }
  // Replay each date at two different margins. The zero-margin error
  // must retain a sell-out floor even if the selected margin exceeds 10%.
  const totals={samples:0,short:0,extra:0,absoluteError:0};
  for(let n=28;n<56;n++){
   const zero=recommendPreparation(slower.db,0,at(n-1));
   const half=recommendPreparation(slower.db,50,at(n-1));
   for(const [i,p] of menu.entries()){
    if((n+i)%6===0)continue;
    const base=zero.products.find(x=>x.id===p.id)!.recommended!;
    const plan=half.products.find(x=>x.id===p.id)!.recommended!;
    totals.samples++;
    totals.short+=Math.max(0,8-plan);
    totals.extra+=Math.max(0,plan-8);
    totals.absoluteError+=Math.abs(base-8);
   }
  }
  const replay=reviewPreparation(slower.db,50,at(56));
  for(const k of Object.keys(totals) as (keyof typeof totals)[])assert.equal(replay[k],totals[k]);
  assert.equal(replay.absoluteError,reviewPreparation(slower.db,0,at(56)).absoluteError);
 }finally{slower.close();}
 // No native English or Electron invocation wrapper reaches user alerts.
 assert.equal(readableError(Error("Error invoking remote method 'products:save': Error: 请填写商品名称。")),'请填写商品名称。');
 assert.match(readableError(Error('ENOSPC: no space left on device')),/空间不足/);
 assert.match(readableError(Error('SQLITE_BUSY: database is locked')),/正在使用/);
 assert.match(readableError(Error('EACCES: permission denied')),/权限/);
 assert.match(readableError(Error('SQLITE_NOTADB: file is not a database')),/备份恢复/);
 assert.match(readableError(Error('Unexpected failure at 中文路径')),/^操作未完成/);
 console.log('PASS preparation/localization: sustained declines, short and long rebounds, historical replay, isolated SKUs, six-day calendar, monotone buffers, recurring weekday peaks, two-sample fallback, one-off spike resistance, recent level shift, buffers/ceil, 28-day window, unfinished/future/void/refund/gift/waste exclusions, cold start, new/disabled items, zero-fill/closed days, Taipei midnight, read-only query, demo warning and Chinese native/IPC errors.');
}finally{ledger.close();}
