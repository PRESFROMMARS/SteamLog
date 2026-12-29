import Database from 'better-sqlite3';
import {bucket,bucketKeys,dayCount,validateHistory,validateRange} from './ranges';
import type {AnalyticsRequest,DateRange,HistoryResult,HourActivity,RangeProduct,RangeSummary,TrendBucket} from './types';

const netUnits=(prefix='')=>`CASE WHEN ${prefix}is_voided=0 THEN CASE ${prefix}tx_type WHEN 'SALE' THEN ${prefix}quantity WHEN 'REFUND' THEN -${prefix}quantity ELSE 0 END ELSE 0 END`;
const netRevenue='CASE WHEN is_voided=0 THEN subtotal_cents ELSE 0 END';

export function queryRangeSummary(db:Database.Database,range:DateRange):RangeSummary {
 const {start,end}=validateRange(range);
 return db.prepare(`SELECT coalesce(sum(${netRevenue}),0) revenue,coalesce(sum(${netUnits()}),0) units,
 coalesce(sum(is_voided=0),0) validTransactions,coalesce(sum(is_voided),0) voids,coalesce(sum(CASE WHEN is_voided=1 THEN item_value_cents ELSE 0 END),0) voidValue,
 coalesce(sum(CASE WHEN is_voided=0 AND tx_type='SALE' THEN item_value_cents ELSE 0 END),0) gross,
 ${['REFUND','GIFT','WASTE'].map(type=>['Count','Units','Value'].map((suffix,i)=>`coalesce(sum(CASE WHEN is_voided=0 AND tx_type='${type}' THEN ${['1','quantity','item_value_cents'][i]} ELSE 0 END),0) ${type.toLowerCase()}${suffix}`).join(',')).join(',')}
 FROM transactions WHERE business_date BETWEEN ? AND ?`).get(start,end) as RangeSummary;
}

export function queryRangeProducts(db:Database.Database,range:DateRange):RangeProduct[] {
 const {start,end}=validateRange(range);
 const products=db.prepare(`SELECT p.id,p.sku,p.name,p.category,p.price_cents,p.is_active,
 coalesce(sum(${netUnits('t.')}),0) units,
 coalesce(sum(CASE WHEN t.is_voided=0 THEN t.subtotal_cents ELSE 0 END),0) revenue,
 coalesce(sum(CASE WHEN t.is_voided=0 AND t.tx_type='SALE' THEN t.item_value_cents ELSE 0 END),0) gross,
 ${['REFUND','GIFT','WASTE'].map(type=>['Units','Value'].map((suffix,i)=>`coalesce(sum(CASE WHEN t.is_voided=0 AND t.tx_type='${type}' THEN ${['t.quantity','t.item_value_cents'][i]} ELSE 0 END),0) ${type.toLowerCase()}${suffix}`).join(',')).join(',')}
 FROM products p LEFT JOIN transactions t ON t.product_id=p.id AND t.business_date BETWEEN ? AND ? GROUP BY p.id ORDER BY units DESC,revenue DESC,p.id`).all(start,end) as Omit<RangeProduct,'unitShare'|'revenueShare'|'peakHour'>[];
 const volume=products.reduce((n,p)=>n+Math.max(0,p.units),0);
 const revenue=products.reduce((n,p)=>n+Math.max(0,p.revenue),0);
 return products.map(p=>({...p,
  unitShare:volume?Math.max(0,p.units)/volume*100:0,
  revenueShare:revenue?Math.max(0,p.revenue)/revenue*100:0,
  peakHour:null
 }));
}

function totals():RangeSummary{
 return {units:0,revenue:0,gross:0,validTransactions:0,voids:0,voidValue:0,
  refundCount:0,refundUnits:0,refundValue:0,giftCount:0,giftUnits:0,giftValue:0,
  wasteCount:0,wasteUnits:0,wasteValue:0};
}
type Activity={sum:RangeSummary;hours:Map<number,HourActivity>};
type DayVersion={date:string;count:number;voids:number;lastId:number};
type DailyActivity=DayVersion&{items:Map<number,Activity>};
type CatalogRow=Pick<RangeProduct,'id'|'name'|'sku'|'price_cents'|'category'|'is_active'>;
type LedgerRow=[number,number,string,number,number,number,number];

// Rows can only be appended or voided. Clearing does not reset AUTOINCREMENT,
// and replacement ledgers get a new connection. Never reuse a rolled-back draft.
const cacheByLedger=new WeakMap<Database.Database,Map<string,DailyActivity>>();
function historyCache(owner:Database.Database){
 if(owner.inTransaction)return new Map<string,DailyActivity>();
 let cache=cacheByLedger.get(owner);
 if(!cache){cache=new Map();cacheByLedger.set(owner,cache);}
 return cache;
}

function* loadDays(db:Database.Database,cache:Map<string,DailyActivity>,range:DateRange){
 // This is a covering scan of idx_tx_date_void. Only changed days need row reads.
 const versions=db.prepare(`SELECT business_date date,count(*) count,sum(is_voided) voids,max(id) lastId
  FROM transactions WHERE business_date BETWEEN ? AND ? GROUP BY business_date ORDER BY business_date`
 ).all(range.start,range.end) as DayVersion[];
 const rows=db.prepare(`SELECT product_id,hour_bucket,tx_type,quantity,subtotal_cents,item_value_cents,is_voided
  FROM transactions WHERE business_date=?`).raw();
 for(const v of versions){
  const cached=cache.get(v.date);
  if(cached&&cached.count===v.count&&cached.voids===v.voids&&cached.lastId===v.lastId){
   yield cached;
   continue;
  }
  const day:DailyActivity={...v,items:new Map()};
  let count=0;
  for(const [id,hour,kind,qty,cents,value,voided] of rows.iterate(v.date) as Iterable<LedgerRow>){
   if(++count%1024===0)yield null;
   let item=day.items.get(id);
   if(!item){item={sum:totals(),hours:new Map()};day.items.set(id,item);}
   let h=item.hours.get(hour);
   if(!h){h={hour,quantity:0,revenue:0};item.hours.set(hour,h);}
   const s=item.sum;
   if(voided){s.voids++;s.voidValue+=value;continue;}
   s.validTransactions++;
   s.revenue+=cents;h.revenue+=cents;
   if(kind==='SALE'){s.units+=qty;s.gross+=value;h.quantity+=qty;}
   if(kind==='REFUND'){s.units-=qty;s.refundCount++;s.refundUnits+=qty;s.refundValue+=value;h.quantity-=qty;}
   if(kind==='GIFT'){s.giftCount++;s.giftUnits+=qty;s.giftValue+=value;}
   if(kind==='WASTE'){s.wasteCount++;s.wasteUnits+=qty;s.wasteValue+=value;}
  }
  cache.set(day.date,day);
  if(cache.size>400)cache.delete(cache.keys().next().value!);
  yield day;
 }
}

function* historySteps(db:Database.Database,request:AnalyticsRequest,cache:Map<string,DailyActivity>):Generator<void,HistoryResult>{
 const {start,end,granularity}=validateHistory(request);
 const keys=bucketKeys(request,granularity,4001);
 if(keys.length>4000)throw Error('统计范围过长，请改用按周或按月查看。');
 const index=new Map(keys.map((key,i)=>[key,i]));
 const summary=totals();
 const catalog=db.prepare('SELECT id,sku,name,category,price_cents,is_active FROM products').all() as CatalogRow[];
 const hours=emptyHours();
 const productTrends:HistoryResult['productTrends']={},productHours:HistoryResult['productHours']={};
 const emptyTrend=()=>keys.map(key=>({key,units:0,revenue:0}));
 const trend=emptyTrend();
 const byProduct=new Map<number,RangeProduct>();
 for(const p of catalog){
  byProduct.set(p.id,{...p,units:0,revenue:0,gross:0,giftUnits:0,giftValue:0,wasteUnits:0,wasteValue:0,refundUnits:0,refundValue:0,unitShare:0,revenueShare:0,peakHour:null});
  productHours[p.id]=emptyHours();
  productTrends[p.id]=emptyTrend();
 }
 for(const day of loadDays(db,cache,{start,end})){
  yield;
  if(!day)continue;
  const i=index.get(bucket(day.date,granularity))!;
  for(const [id,{sum:s,hours:activity}] of day.items){
   const p=byProduct.get(id)!;
   summary.validTransactions+=s.validTransactions;
   summary.voids+=s.voids;summary.voidValue+=s.voidValue;
   summary.refundCount+=s.refundCount;summary.giftCount+=s.giftCount;summary.wasteCount+=s.wasteCount;
   for(const field of ['units','revenue','gross','giftUnits','giftValue','wasteUnits','wasteValue','refundUnits','refundValue'] as const){
    summary[field]+=s[field];p[field]+=s[field];
   }
   const t=productTrends[id][i];
   // Preserve the original grouped rows, including their product identifiers.
   Object.assign(t,{product_id:id});
   t.units+=s.units;t.revenue+=s.revenue;
   trend[i].units+=s.units;trend[i].revenue+=s.revenue;
   for(const [hour,h] of activity){
    const target=productHours[id][hour];
    Object.assign(target,{product_id:id});
    target.quantity+=h.quantity;target.revenue+=h.revenue;
    hours[hour].quantity+=h.quantity;hours[hour].revenue+=h.revenue;
   }
  }
 }
 const products=[...byProduct.values()].sort((a,b)=>b.units-a.units||b.revenue-a.revenue||a.id-b.id);
 const volume=products.reduce((n,p)=>n+Math.max(0,p.units),0);
 const revenue=products.reduce((n,p)=>n+Math.max(0,p.revenue),0);
 for(const p of products){
  p.unitShare=volume?Math.max(0,p.units)/volume*100:0;
  p.revenueShare=revenue?Math.max(0,p.revenue)/revenue*100:0;
  p.peakHour=productHours[p.id].filter(h=>h.quantity>0).sort((a,b)=>b.quantity-a.quantity||b.revenue-a.revenue||a.hour-b.hour)[0]?.hour??null;
 }
 const active=products.filter(p=>p.is_active);
 const min=active.reduce((least,p)=>Math.min(least,p.units),Infinity);
 return {start,end,granularity,days:dayCount(request),summary,products,trend,productTrends,productHours,hours,
  topUnits:products.find(p=>p.units>0)?.id??null,
  topRevenue:[...products].sort((a,b)=>b.revenue-a.revenue||a.id-b.id).find(p=>p.revenue>0)?.id??null,
  worstIds:active.filter(p=>p.units===min).map(p=>p.id),
  earliest:db.prepare('SELECT min(business_date) FROM transactions').pluck().get() as string|null};
}

function emptyHours():HourActivity[]{
 return Array.from({length:24},(_,hour)=>({hour,quantity:0,revenue:0}));
}

export function queryHistory(db:Database.Database,request:AnalyticsRequest):HistoryResult {
 const steps=historySteps(db,request,historyCache(db));
 let result=steps.next();
 while(!result.done)result=steps.next();
 return result.value;
}

// A separate, read-only WAL snapshot lets new sales commit while a large
// report yields to the Electron loop. Maintenance drains readers before restore.
export class HistoryReader {
 private tail:Promise<void>=Promise.resolve();
 idle(){return this.tail;}
 query(owner:Database.Database,request:AnalyticsRequest){
  const task=this.tail.then(()=>this.read(owner,request));
  this.tail=task.then(()=>{},()=>{});
  return task;
 }
 private async read(owner:Database.Database,request:AnalyticsRequest){
  validateHistory(request);
  if(owner.memory)return queryHistory(owner,request);
  const reader=new Database(owner.name,{readonly:true,fileMustExist:true});
  try{
   reader.exec('BEGIN');
   const steps=historySteps(reader,request,historyCache(owner));
   let slice=performance.now();
   for(;;){
    const next=steps.next();
    if(next.done)return next.value;
    if(performance.now()-slice>=5){
     await new Promise<void>(resolve=>setImmediate(resolve));
     slice=performance.now();
    }
   }
  }finally{reader.close();}
 }
}
