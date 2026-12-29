import type Database from 'better-sqlite3';
import {businessTime} from './time';
import {addDays} from './ranges';
import type {PreparationDayStatus,PreparationProduct,PreparationResult,PreparationReview,PreparationReviewTotals,Product} from './types';

type CalendarDay = {date:string;status:PreparationDayStatus;completed:number};
type SalesDay = {date:string;productId:number;units:number;halfPriceUnits:number};
type PreparationNote = {date:string;productId:number;stockout:number;prepared:number|null;remaining:number|null};
type Observation = {date:string;weekday:number;units:number;promotionHeavy:boolean;note:PreparationNote|undefined};

const weekday = (date:string) => new Date(date+'T12:00:00Z').getUTCDay();
const ceilUnits = (units:number) => Math.ceil(Number(units.toFixed(8)));
const averageSales = (days:Observation[]) =>
 days.length ? days.reduce((sum,day)=>sum+day.units,0)/days.length : null;

function median(values:number[]){
 const sorted=[...values].sort((a,b)=>a-b);
 const middle=Math.floor(sorted.length/2);
 return (sorted[middle]+sorted[Math.floor((sorted.length-1)/2)])/2;
}

function planningAverage(days:Observation[]){
 if(days.length<3)return averageSales(days);
 const typical=median(days.map(day=>day.units));
 if(typical===0)return averageSales(days);
 const deviation=median(days.map(day=>Math.abs(day.units-typical)));
 const ceiling=typical+Math.max(4,typical*.5,3*deviation);
 return days.reduce((total,day)=>total+Math.min(day.units,ceiling),0)/days.length;
}

function weekdayBaseline(days:Observation[], targetWeekday:number, recentWeekStart:string){
 const salesByWeekday=Array.from({length:7},()=>[] as number[]);
 for(const day of days)salesByWeekday[day.weekday].push(day.units);

 const typicalSales=salesByWeekday.map(sales=>sales.length>=3 ? median(sales) : null);
 const typicalTarget=typicalSales[targetWeekday];
 // Keep the average-based estimate for intermittent items whose median is zero.
 if(typicalTarget===null||typicalTarget===0)return null;

 const comparableWeekdays=typicalSales.filter(value=>value!==null);
 if(comparableWeekdays.length<2)return null;
 const typicalDay=median(comparableWeekdays);
 const comparisons=days.flatMap(day=>{
  const typical=typicalSales[day.weekday];
  return typical===null ? [] : [{date:day.date,change:day.units-typical}];
 });
 // Look for a recurring difference large enough to stand out from day-to-day noise.
 const noise=median(comparisons.map(day=>Math.abs(day.change)));
 const minGap=Math.max(1,typicalDay*.2,noise*3);
 const hasWeekdayPattern=salesByWeekday.some(sales=>
  sales.filter(units=>units>typicalDay+minGap).length>=3||
  sales.filter(units=>units<typicalDay-minGap).length>=3);
 if(!hasWeekdayPattern)return null;

 // Compare each recent day with its own weekday so a normal peak is not mistaken for growth.
 const changes=comparisons.filter(day=>day.date>=recentWeekStart).map(day=>day.change);
 return Math.max(0,typicalTarget+(changes.length>=3 ? median(changes) : 0));
}

function levelEstimate(normal:Observation[],recent:number,matching:number|null){
 const combined=matching===null?recent:matching*.6+recent*.4;
 if(normal.length<21)return combined;
 const previous=normal.slice(0,-7);
 const past=planningAverage(previous)!;
 // Require a sustained move as well as a gap larger than counting noise.
 // A single exceptional day or a regular weekend should not change the level.
 const gap=recent-past;
 const threshold=Math.max(.25*past,1.5*Math.sqrt(past*(1/7+1/previous.length)));
 const consistent=normal.slice(-7).filter(d=>gap*(d.units-past)>0).length>=5;
 if(Math.abs(gap)>threshold&&consistent)return recent;
 // With few units, a single weekday's count is particularly noisy.
 if(combined<6)return .3*combined+.7*planningAverage(normal)!;
 if(matching!==null&&Math.abs(matching-recent)>recent*.2)return .3*matching+.7*recent;
 return combined;
}

type ShopPattern={
 ratio:number; products:Set<number>; scale?:number; declining:boolean;
 prior?:{sales:Map<number,number>;volumeRatio:number};
 recentShare?:number;
 transition?:boolean; isolatedDip?:boolean; earlyDecline?:boolean; deep?:boolean; rising?:boolean;
 wideRange?:boolean; sustainedDip?:boolean;
 extendedHistory?:boolean;
 // Set only if fewer than eight comparable items were continuously in stock.
 shortages?:{byWeekday:number[];growth:number;severity:number;growingShortage:boolean;expanding:boolean;lowerDemand?:Map<number,number>};
};

// Compare product shares after normalizing for total sales in each
// period. A single outlier cannot establish a shop-wide change.
function changedMix(first:number[],second:number[],ratio:number,conservative=true){
 let score=0;
 for(let i=0;i<first.length;i++){
  const delta=first[i]-ratio*second[i];
  const variance=ratio*(first[i]+second[i]);
  if(variance>0)score+=Math.min(16,delta*delta/variance);
 }
 return score>Math.max(32,first.length*(conservative?2:1.8));
}

// Estimate unmet demand only on recorded sell-outs. Never rewrite sales.
function adjustedSales(days:Observation[],factor:number){
 return days.reduce((sum,d)=>sum+d.units+(d.note?.stockout?factor*Math.sqrt(d.units):0),0);
}

// Compare four like weeks, including shops with a regular day off. Use the
// actual target weekday: an unfinished day may fall between it and the window.
function shopPattern(history:ReturnType<typeof loadHistory>,start:string,end:string,target:number):ShopPattern|undefined{
 const dates=history.operatingDays.filter(d=>d.date>=start&&d.date<=end);
 const weekSize=dates.length/4;
 if(weekSize<5||!Number.isInteger(weekSize)||!dates.some(d=>d.weekday===target))return;
 if(dates.some((d,i)=>i>=weekSize&&addDays(dates[i-weekSize].date,7)!==d.date))return;
 // Prefer a basket with no supply constraints. When almost every item
 // has sold out at least once, keep track of lost availability separately.
 const candidates=history.items.flatMap(({product,days})=>{
  const past=days.filter(d=>d.date>=start&&d.date<=end);
  if(past.length!==dates.length||past.some(d=>d.promotionHeavy||d.note?.prepared===0))return [];
  const [peak,second]=past.map(d=>d.units).sort((a,b)=>b-a);
  if(!peak||peak>second+Math.max(5,second))return [];
  return [{id:product.id,days,past,limited:past.some(d=>d.note?.stockout)}];
 });
 const inStock=candidates.filter(item=>!item.limited);
 const constrained=inStock.length<8;
 const basket=constrained?candidates:inStock;
 const totals=dates.map(()=>0);
 const stockouts=dates.map(()=>0);
 const products=new Set<number>();
 for(const {id,past} of basket){
  products.add(id);
  past.forEach((day,i)=>{
   totals[i]+=day.units;
   if(day.note?.stockout)stockouts[i]++;
  });
 }
 if(products.size<8||Math.min(...totals)<20)return;

 // Remove recurring weekday peaks before comparing traffic levels.
 const ratios=Array.from({length:7},()=>[] as number[]);
 for(let offset=0;offset<dates.length;offset+=weekSize){
  const mean=totals.slice(offset,offset+weekSize).reduce((a,b)=>a+b)/weekSize;
  for(let i=offset;i<offset+weekSize;i++)ratios[dates[i].weekday].push(totals[i]/mean);
 }
 const factors=ratios.map(values=>values.filter(r=>r>1.08).length>=3||values.filter(r=>r<.92).length>=3?median(values):1);
 const ratio=factors[target];
 const levels=totals.map((v,i)=>v/factors[dates[i].weekday]);
 const last=levels.slice(-3);
 const latest=last[2];
 const earlier=levels.slice(0,-3);
 const typical=median(earlier);
 // A single busy day cannot create a recurring peak. Require three
 // like weekdays with a sell-out share at least ten points above normal.
 let shortages:ShopPattern['shortages'];
 if(constrained){
  const shares=stockouts.map(n=>n/products.size);
  const usual=median(shares);
  const byWeekday=ratios.map((_,weekday)=>{
   const samples=shares.filter((_,i)=>dates[i].weekday===weekday);
   if(samples.filter(v=>v>usual+.1).length<3)return 0;
   return Math.min(.5,median(samples)-usual);
  });
  const growth=Math.min(.5,Math.max(0,median(last)/typical-1));
  // More sell-outs without higher sales can mean a delivery shortfall.
  // Require both signals before increasing a recently sold-out item.
  const growingShortage=growth>.1&&median(shares.slice(-3))-usual>.1;
  // Growing stores can count the same lost sale twice when a larger
  // plan becomes tomorrow's supply. Check the same basket against
  // earlier trading days before easing that allowance.
  const priorStart=addDays(start,-28);
  const prior=history.operatingDays.filter(d=>d.date>=priorStart&&d.date<start);
  const pairs=new Map<number,[number,number]>();
  let priorUnits=0;
  const comparable=dates.slice(-weekSize).map(()=>0);
  for(const {id,days,past} of basket){
   const records=days.filter(d=>d.date>=priorStart&&d.date<start);
   if(records.length!==prior.length||records.some(d=>d.promotionHeavy||d.note?.prepared===0))continue;
   priorUnits+=records.reduce((n,d)=>n+d.units,0);
   past.slice(-weekSize).forEach((d,i)=>{comparable[i]+=d.units/factors[d.weekday]});
   pairs.set(id,[adjustedSales(records,.7),adjustedSales(past,.7)]);
  }
  const comparableHistory=prior.length>=weekSize&&pairs.size>=8&&priorUnits>0;
  const previousAverage=priorUnits/Math.max(1,prior.length);
  const recentLevel=median(comparable);
  const expanding=comparableHistory&&recentLevel>previousAverage;
  // After a sustained decline the last four weeks can be entirely
  // low-volume. Restore item shares on a common volume scale so that a
  // low plan followed by another sell-out does not perpetuate itself.
  let lowerDemand:Map<number,number>|undefined;
  if(comparableHistory&&recentLevel<.8*previousAverage){
   const earlier:number[]=[],recent:number[]=[];
   for(const [a,b] of pairs.values()){earlier.push(a);recent.push(b);}
   const ratio=recent.reduce((a,b)=>a+b)/earlier.reduce((a,b)=>a+b);
   if(!changedMix(recent,earlier,ratio)){
    // As the shop slows, recent counts become noisier. Normalize the
    // earlier basket before pooling it with the more recent product mix.
    const weight=1/(1+2*Math.sqrt(recentLevel/previousAverage));
    lowerDemand=new Map();
    for(const [id,[a,b]] of pairs)lowerDemand.set(id,(a*ratio*weight+b*(1-weight))/dates.length);
   }
  }
  shortages={byWeekday,growth,severity:0,growingShortage,expanding,lowerDemand};
 }
 // Ignore isolated dips. A return to a previously observed level after
 // several low days can be recognized sooner than a brand-new peak.
 // Separate modest traffic changes only when the comparison basket was
 // continuously in stock. Keep the wider band for censored observations.
 const tolerance=constrained ? .22 : .17;
 const closeTo=(n:number,reference:number)=>Math.abs(n-reference)<=Math.max(tolerance*reference,3*Math.sqrt(reference));
 const recovering=latest>1.25*last[0]&&earlier.filter(n=>closeTo(n,latest)).length>=4&&
  levels.slice(-6,-1).filter(n=>n*1.25<latest).length>=3;
 const lowerPair=last[1]<.8*typical&&closeTo(latest,last[1]);
 const isolatedDip=levels.filter(v=>v<typical*.8).length===1;
 const transition=recovering||lowerPair;
 const current=recovering?latest:median(last);
 const nearCurrent=(n:number)=>closeTo(n,current);
 const similar=levels.filter(nearCurrent);
 if(!transition&&similar.length<levels.length-3&&!last.every(nearCurrent))return {ratio,products,shortages,declining:false};
 // A widespread simultaneous sell-out can depress observed sales
 // even when demand is high. Do not label that a fall in traffic.
 const supplyShock=constrained&&median(stockouts.slice(-3))>Math.max(.3*products.size,median(stockouts)+.1*products.size);
 const declining=!supplyShock&&(lowerPair||last.every(nearCurrent))&&levels.filter(v=>v>current&&!nearCurrent(v)).length>=4;
 let level=similar.reduce((a,b)=>a+b)/similar.length;
 // Temper the first rebound. Retain some of the earlier volume when
 // only two or three days support the lower estimate.
 if(shortages&&declining){
  // Bound the effect of old, busier days on a partially observed
  // basket. Keep a small reserve as uncertainty rises in a steep fall.
  const drop=1-current/Math.max(...levels);
  shortages.severity=Math.min(1,Math.max(0,(drop-.25)/.4));
  level=Math.min(level,current*(1+.1*shortages.severity**2));
 }
 if(recovering)level=(level+Math.min(level,median(levels)))/2;
 const earlyDecline=lowerPair&&similar.length<=3;
 if(earlyDecline)level+=(typical-level)/4;
 // A prolonged fall leaves fewer comparable days. Allow for uncertainty
 // in their mean, shrinking the reserve as the sample grows. Require
 // four busier days so one exceptional order cannot trigger it.
 const deep=declining&&!constrained&&levels.filter(n=>current<.7*n).length>=4;
 if(deep&&similar.length>=7&&ratio===1)level+=2/3*Math.sqrt(level/similar.length);
 // Use the middle half of daily levels to distinguish a prolonged
 // change from a brief downturn. A single moderate dip needs normal
 // days on both sides before it can justify a longer history.
 const sorted=levels.slice().sort((a,b)=>a-b);
 const upper=sorted[Math.floor(sorted.length*.75)];
 const lower=sorted[Math.ceil(sorted.length*.25)-1];
 const wideRange=upper>1.4*lower;
 const index=levels.indexOf(sorted[0]);
 const singleDip=index>0&&index+1<levels.length&&levels[index-1]>.9*upper&&levels[index+1]>.9*upper&&
  sorted[0]>=.75*upper&&sorted[0]<.82*upper&&sorted[1]>=.82*upper;
 // Require four consecutive slow trading days. A long string of
 // ordinary days can otherwise hide a real dip in the quartiles.
 let streak=0;
 for(const n of levels){
  streak=n<.7*upper ? streak+1 : 0;
  if(streak>=4)break;
 }
 const sustainedDip=streak>=4;
 const extendedHistory=!declining&&(singleDip||wideRange);
 const volume=totals.reduce((a,b)=>a+b);
 let recentShare:number|undefined;
 if(!constrained&&ratio===1&&dates.length===28){
  // Use complete weeks so ordinary weekend peaks occur equally often.
  const week=totals.slice(-7).reduce((a,b)=>a+b);
  const recent=basket.map(({past})=>past.slice(-7).reduce((n,d)=>n+d.units,0));
  const previous=basket.map(({past})=>past.slice(0,-7).reduce((n,d)=>n+d.units,0));
  if(changedMix(recent,previous,week/(volume-week),wideRange))recentShare=week/volume;
 }
 const scale=level*ratio/volume;
 // Convert the comparable-day average back to the current trading
 // level once. Use actual open days for shops that close every week.
 if(declining&&shortages?.lowerDemand){
  for(const [id,n] of shortages.lowerDemand)shortages.lowerDemand.set(id,n*dates.length*scale);
 }
 return {ratio,products,scale,declining,recentShare,sustainedDip,
  transition,isolatedDip,shortages,deep,earlyDecline,wideRange,extendedHistory,rising:current>typical*1.25};
}

// For stable supply, only the margin uses older sales. Compare in-stock
// items on both sides of the cutoff so a change in footfall or menu size
// does not look like a change in one product's share.
function priorMix(history:ReturnType<typeof loadHistory>,market:ShopPattern,start:string,end:string){
 if(!market.scale||market.shortages||market.ratio!==1||market.recentShare)return;
 const since=addDays(start,market.extendedHistory?-56:-28);
 const priorDay=(d:{date:string})=>d.date>=since&&d.date<start;
 const count=history.operatingDays.filter(priorDay).length;
 if(count<7)return;
 const sales=new Map<number,number>();
 const month:number[]=[];
 let earlier=0,current=0;
 for(const {product,days} of history.items){
  if(!market.products.has(product.id))continue;
  const past=days.filter(priorDay);
  if(past.length!==count||past.some(d=>d.note?.stockout||d.note?.prepared===0||d.promotionHeavy))continue;
  const [peak,second]=past.map(d=>d.units).sort((a,b)=>b-a);
  if(peak>second+Math.max(6,second))continue;
  const sold=past.reduce((n,d)=>n+d.units,0);
  sales.set(product.id,sold);
  earlier+=sold;
  const total=days.reduce((n,d)=>d.date>=start&&d.date<=end?n+d.units:n,0);
  month.push(total);
  current+=total;
 }
 if(sales.size<8||earlier<=0||current<=0)return;
 const volumeRatio=earlier/current;
 if(!changedMix([...sales.values()],month,volumeRatio))return {sales,volumeRatio};
}

// Rank the fixed shop margin separately from the base recommendation.
// When daily sales vary widely, even infrequent items can have a stable
// share of the shop basket. Retain the item estimate on a large mix shift.
function marginAdjustment(market:ShopPattern,id:number,sold:number,baseline:number,pooled:boolean){
 const {prior,scale,wideRange,declining,extendedHistory,sustainedDip}=market;
 if(!prior||!scale)return 0;
 const earlier=prior.sales.get(id);
 if(earlier===undefined)return 0;
 const ratio=prior.volumeRatio;
 const delta=earlier-ratio*sold;
 if(Math.abs(delta)>=3*Math.sqrt(Math.max(1,ratio*(sold+earlier))))return 0;
 const adjust=(weight:number)=>scale*delta*weight/(1+weight*ratio);
 const ordinary=pooled ? adjust(wideRange&&!declining ? .65 : .8) : 0;
 if(!wideRange&&!sustainedDip&&!extendedHistory)return ordinary;
 const weight=wideRange ? .65 : extendedHistory ? 1 : .8;
 const fromShare=sold*scale+adjust(weight)-baseline;
 return ordinary+(wideRange ? .75 : .5)*(fromShare-ordinary);
}

function floorAfterStockout(peak:number,buffer:number){
 return peak>0 ? peak+Math.max(1,ceilUnits(peak*Math.max(.1,buffer))) : null;
}

type Estimate=PreparationProduct&{baseUnits:number|null;mixAdjustment:number;regularUnits:number|null;unrounded:number;basis:'weekday'|'recent'};
function recommendProduct(product:Product, days:Observation[], targetWeekday:number, recentWeekStart:string, targetClosed:boolean, buffer:number,market?:ShopPattern):Estimate {
 const normal=days.filter(({units,note,promotionHeavy})=>!promotionHeavy&&!note?.stockout&&(units>0||note?.prepared!==0));
 const recent=normal.slice(-7);
 const matching=normal.filter(day=>day.weekday===targetWeekday);
 const recentAverage=averageSales(recent);
 const weekdayAverage=averageSales(matching);
 // A single bulk order can still move a rounded result after clipping.
 // Preserve actual counts for display and backtests. Exclude only an
 // isolated extreme observation from an established item's estimates.
 let training=normal;
 if(normal.length>=14){
  const [peak,second]=normal.map(d=>d.units).sort((a,b)=>b-a);
  if(peak>Math.max(3*second,second+20))training=normal.filter(d=>d.units!==peak);
 }
 const comparable=training.filter(day=>day.weekday===targetWeekday);
 const matchingBaseline=comparable.length>=2?planningAverage(comparable):null;
 const recentBaseline=planningAverage(training.slice(-7));
 const seasonal=comparable.length>=3 ? weekdayBaseline(training,targetWeekday,recentWeekStart) : null;
 // A stockout can leave very few observations for a particular weekday.
 // Blend the last seven in-stock days with the whole in-stock window
 // unless an actual weekday pattern is present. Keep the sell-out floor.
 const censored=days.some(d=>d.note?.stockout&&!d.promotionHeavy);
 const smoothStockouts=censored&&seasonal===null&&training.length>=7;
 const fallback=recentBaseline===null||matchingBaseline===null?recentBaseline:matchingBaseline*.6+recentBaseline*.4;
 let baseline=seasonal??(censored||recentBaseline===null?fallback:levelEstimate(training,recentBaseline,matchingBaseline));
 if(smoothStockouts)baseline=(recentBaseline!+planningAverage(training)!)/2;
 if(!censored&&seasonal===null&&normal.length>=21&&days.length<28&&baseline!==null){
  // A shortened calendar leaves very few comparable weekdays.
  baseline=.65*baseline+.35*planningAverage(training)!;
 }
 // Sell-outs are lower bounds. Only borrow a common trend if the
 // product has a regular history and no stronger weekday pattern.
 const pressure=market?.products.has(product.id)?market.shortages:undefined;
 // A varying recorded offer lets us distinguish an old sell-out
 // from a fixed supply ceiling. Never infer it from missing records.
 const offers=pressure?days.flatMap(d=>d.note?.prepared?[d.note.prepared]:[]):[];
 const variableOffer=offers.length>=7&&new Set(offers).size>1;
 const weeklyPeak=!!pressure?.byWeekday.some(v=>v>0);
 const busyDay=pressure?.byWeekday[targetWeekday]??0;
 const recentOperatingDays=days.slice(-7);
 if(pressure&&smoothStockouts&&baseline!==null){
  // Use a count-scale allowance for unobserved sales only in the
  // forecast. Never inflate the ledger, reported sales or stock.
  if(pressure.growingShortage&&baseline>=4&&recentOperatingDays.some(d=>d.note?.stockout)){
   const estimate=adjustedSales(days,.8)/days.length*(1+.35*pressure.growth);
   baseline=Math.max(baseline,estimate);
  }else if(market?.declining&&market.scale!==undefined){
   let expected=adjustedSales(days,1)*market.scale;
   const pooled=pressure.lowerDemand?.get(product.id);
   if(pooled!==undefined)expected+=(pooled-expected)/3;
   baseline=expected+(.35+.15*pressure.severity)*Math.sqrt(expected);
  }else if(busyDay){
   baseline*=1+.8*busyDay;
  }else if(variableOffer&&weeklyPeak){
   // On an ordinary day, do not extrapolate a recurring peak. Give
   // recent ordinary sell-outs some weight instead of discarding them.
   const ordinary=days.filter(d=>!pressure.byWeekday[d.weekday]).slice(-7);
   if(ordinary.length===7){
    const recentDemand=adjustedSales(ordinary,.7)/ordinary.length;
    baseline=Math.max(1,baseline+(recentDemand-baseline)*.5-.25);
   }
  }else if(pressure.growth>.15){
   baseline*=1+.05*pressure.growth;
  }else if(variableOffer){
   // Clean days alone are biased low if inventory is set from the
   // previous day's estimate. Avoid adding a full extra unit on top
   // of the sell-out allowance when recent sales are already higher.
   const allowance=pressure.lowerDemand?.has(product.id) ? .7 : pressure.growth>0&&pressure.expanding ? .5 : .95;
   const adjusted=adjustedSales(days,allowance)/days.length;
   baseline=Math.max(1,adjusted-Math.min(.25,2*pressure.growth));
  }else if(baseline>0&&weeklyPeak){
   // On non-peak days avoid a full extra unit from a small fraction.
   baseline=Math.max(1,baseline-.25);
  }
 }
 // For frequently sold items, a four-week share of similar trading days
 // is less noisy than a handful of low daily counts. Keep the item's
 // estimate when it has a distinct weekday pattern or an unusual jump.
 let protectLowVolume=false,mixAdjustment=0;
 if(!censored&&market?.products.has(product.id)&&baseline!==null){
  const overall=planningAverage(normal)!;
  const ownPattern=matching.every(d=>d.units===matching[0].units)||
   matching.filter(d=>(d.units-overall)*(market.ratio-1)<0).length>=3;
  if(!ownPattern&&market.ratio!==1)baseline=.45*baseline+.55*overall*market.ratio;
  // Four observations of a weekday are noisy. With a full, regularly
  // supplied month, prefer the product's share of shop sales unless
  // there is a distinct weekday effect or a product-specific shift.
  const regular=normal.filter(d=>d.units>0).length>=normal.length/2;
  const pool=regular&&normal.length===28&&market.ratio===1&&!market.shortages&&
   normal.some(d=>d.units!==normal[0].units)&&(!ownPattern||seasonal===null)&&
   matching.filter(d=>Math.abs(d.units-overall)>Math.max(2,2*Math.sqrt(overall))).length<3&&
   (market.declining||market.transition||Math.abs(recentBaseline!-overall)<Math.max(.6*overall,Math.sqrt(overall)));
  const sold=normal.reduce((s,d)=>s+d.units,0);
  if(regular&&(!ownPattern||pool)&&market.scale!==undefined){
   let expected=sold*market.scale;
   if(pool&&market.recentShare){
    // A widespread change in item choice is distinct from a drop in
    // traffic. Favor the new mix, keeping the same shop volume estimate.
    const latest=recent.reduce((n,d)=>n+d.units,0)*market.scale/market.recentShare;
    expected+=.75*(latest-expected);
   }
   const similar=Math.abs(expected-baseline)<=Math.max(2,Math.sqrt(expected)*1.8);
   if(pool||(sold<=overall*normal.length*1.08&&(market.transition||similar))){
    // Give a shorter trading calendar less influence. In a downturn,
    // temper a cut by the extra sampling noise of the shorter history.
    // This safeguard can never raise a recommendation above its prior.
    const coverage=normal.length/28;
    const change=(pool||market.isolatedDip?1:.9)*coverage*coverage*(expected-baseline);
    const uncertainty=Math.sqrt(expected)*(1/Math.sqrt(coverage)-1);
    baseline+=market.declining&&change<0?Math.min(0,change+uncertainty):change;
    protectLowVolume=market.declining&&expected>=1;
   }
  }
  mixAdjustment=marginAdjustment(market,product.id,sold,baseline,pool);
 }
 // A tiny fraction above a whole unit should not add a full item to a
 // stable four-week forecast. Keep extra protection during declines.
 const stable=market?.products.has(product.id)&&!market.declining&&normal.length===28;
 let regularUnits:number|null=null;
 if(baseline!==null){
  if(!protectLowVolume&&!censored&&normal.length>=21&&baseline>0&&baseline<6){
   regularUnits=Math.max(1,Math.round(baseline));
  }else if(protectLowVolume&&normal.length===28&&!pressure&&!market?.deep){
   // Ignore at most a tenth of a unit before adding the shop margin.
   regularUnits=Math.max(1,ceilUnits(baseline-.1));
  }else if(stable&&baseline>=6){
   // The common growth estimate already raises the base on a surge.
   regularUnits=ceilUnits(market?.rising?baseline-.15:Number(baseline.toFixed(1)));
  }else regularUnits=ceilUnits(baseline);
 }
 const normalRecommendation=normal.length<7&&baseline!==null?ceilUnits(baseline*(1+buffer)):regularUnits;

 const shortagesByWeekday=Array.from({length:7},()=>0);
 for(const day of days)if(day.note?.stockout&&!day.promotionHeavy)shortagesByWeekday[day.weekday]++;
 // A prior sell-out on a different weekday can become stale when
 // lower sales are followed by confirmed leftovers. Missing data and
 // days with a restock after selling out are never clearance evidence.
 const ordinaryOffer=variableOffer&&!busyDay;
 let needed:number|null=null;
 if(pressure){
  if(market?.declining||(ordinaryOffer&&weeklyPeak))needed=2;
  else if(pressure.growth>.15)needed=3;
  else if(ordinaryOffer)needed=2;
 }
 const stockouts=recentOperatingDays.filter(day=>{
  if(!day.note?.stockout||day.promotionHeavy)return false;
  if(day.weekday===targetWeekday)return true;
  if(needed&&training.length>=7&&baseline!==null&&day.units>baseline){
   const lower=training.filter(d=>d.date>day.date&&d.units<day.units&&(d.note?.remaining??0)>0);
   if(lower.length>=needed)return false;
  }
  // Above-normal sales on a proven shop-wide peak are not a fair
  // comparison for a non-peak day. Always keep the same-weekday floor.
  if(!busyDay&&pressure?.byWeekday[day.weekday]&&training.length>=7&&day.units>recentBaseline!)return false;
  // Repeated sell-outs can leave no clean observations from a peak weekday.
  return seasonal===null&&(matching.length<2||shortagesByWeekday[day.weekday]<2);
 });
 // Sales on a sold-out day only show how much demand was served.
 const peakStockoutSales=Math.max(0,...stockouts.map(day=>day.units));
 const stockoutFloor=floorAfterStockout(peakStockoutSales,buffer);
 // The absolute error in a replay uses the 0% plan. Both plans share
 // the history and regular estimate, only their sell-out floors differ.
 const floorAtZero=buffer<=.1 ? stockoutFloor : floorAfterStockout(peakStockoutSales,0);
 const baseUnits=floorAtZero===null ? regularUnits : Math.max(regularUnits??0,floorAtZero);
 const useFloor=stockoutFloor!==null&&(normalRecommendation===null||stockoutFloor>normalRecommendation);

 let recordedDays=0,preparedTotal=0,remainingTotal=0;
 for(const {note} of recentOperatingDays){
  if(!note?.prepared||note.remaining===null||note.stockout)continue;
  recordedDays++;
  preparedTotal+=note.prepared;
  remainingTotal+=note.remaining;
 }
 const highLeftovers=recordedDays>=2&&remainingTotal/preparedTotal>=.2;
 const advice=stockouts.length ? 'increase' : highLeftovers ? 'reduce' : recordedDays ? 'steady' : 'unknown';

 const basis=matchingBaseline!==null&&!smoothStockouts?'weekday':'recent';
 return {
  id:product.id,sku:product.sku,name:product.name,category:product.category,baseUnits,regularUnits,mixAdjustment,unrounded:baseline??0,basis,
  observedDays:normal.length,recentDays:recent.length,weekdayDays:matching.length,
  recentAverage,weekdayAverage,
  recommended:targetClosed ? 0 : useFloor ? stockoutFloor : normalRecommendation,
  method:useFloor ? 'stockout' : basis,
  confidence:normal.length>=14&&matchingBaseline!==null ? 'regular' : normal.length>=7 ? 'limited' : 'insufficient',
  stockoutDays:stockouts.length,stockoutFloor,recordedDays,
  promotionDays:days.filter(day=>day.promotionHeavy).length,
  preparedAverage:recordedDays ? preparedTotal/recordedDays : null,
  remainingAverage:recordedDays ? remainingTotal/recordedDays : null,
  advice
 };
}

// Keep the shop-wide margin and Webster tie order fixed across percentages.
// With enough variable history, use a sublinear volume weight between
// square-root and proportional allocation. Credit stock already added by
// rounding and keep a positive minimum for small items.
// Start near the divisor solution so cost doesn't grow with sales volume.
function distributeBuffer(items:Estimate[],percent:number,market?:ShopPattern){
 const eligible=items.filter(p=>p.observedDays>=7&&p.regularUnits);
 const total=eligible.reduce((n,p)=>n+p.regularUnits!,0);
 if(!total||!percent)return;
 const target=Math.ceil(total*percent/100);
 const variable=eligible.some(p=>p.observedDays>=14&&Math.abs(p.unrounded-p.regularUnits!)>1e-8);
 // With widespread sell-outs, give volume slightly more weight.
 // Eligibility is independent of the selected buffer percentage.
 const exponent=eligible.filter(p=>p.stockoutFloor!==null).length>=8 ? .7 : .6;
 // Only reallocate a fixed margin. No new sell-out floors, and no
 // changes to the 0% recommendation or reported four-week averages.
 const useMix=eligible.length>=8&&eligible.some(p=>p.mixAdjustment!==0)&&
  eligible.every(p=>p.stockoutFloor===null);
 // Give regular sellers more weight during a prolonged downturn.
 // The ranking never depends on the chosen margin.
 const volumePower=market?.earlyDecline ? .85 : market?.wideRange ? (market.declining ? .65 : .6) : .55;
 const pooled=market?.shortages?.lowerDemand;
 const seats=eligible.map(p=>{
  const units=p.regularUnits!;
  const scaled=pooled?.get(p.id);
  if(useMix||scaled!==undefined){
   const demand=scaled??(p.unrounded+p.mixAdjustment);
   return {p,weight:Math.pow(Math.max(.5,demand),useMix?volumePower:.55),credit:units-demand,extra:0};
  }
  const weight=variable?Math.max(.25,Math.pow(p.unrounded,exponent)-2*(units-p.unrounded))
   :market?.declining?Math.sqrt(units):units;
  return {p,weight,credit:0,extra:0};
 });
 // Solve the continuous allocation with a zero lower bound first.
 // This keeps the integer correction bounded by the number of products,
 // even if a large item already has more than its estimated share.
 let active=seats;
 while(active.length){
  const quota=(target+active.reduce((n,x)=>n+x.credit,0))/active.reduce((n,x)=>n+x.weight,0);
  const next=active.filter(x=>x.weight*quota>x.credit);
  if(next.length===active.length){
   for(const x of active)x.extra=Math.round(x.weight*quota-x.credit);
   break;
  }
  active=next;
 }
 let remaining=target-seats.reduce((n,s)=>n+s.extra,0);
 while(remaining){
  const direction=Math.sign(remaining);
  let best:typeof seats[number]|undefined;
  for(const s of seats){
   if(direction<0&&!s.extra)continue;
   if(!best){best=s;continue;}
   const gap=s.weight*(2*(best.extra+best.credit)+direction)-best.weight*(2*(s.extra+s.credit)+direction);
   if(direction*gap>0||gap===0&&direction*(best.p.id-s.p.id)>0)best=s;
  }
  best!.extra+=direction;remaining-=direction;
 }
 for(const {p,extra} of seats){
  const planned=p.regularUnits!+extra;
  p.recommended=Math.max(planned,p.stockoutFloor??0);
  p.method=(p.stockoutFloor??0)>planned?'stockout':p.basis;
 }
}

function validateBuffer(bufferPercent:number){
 if(!Number.isInteger(bufferPercent)||bufferPercent<0||bufferPercent>50)throw Error('备货余量请输入 0～50 的整数百分比。');
}

// Read the window once. A historical replay must use exactly the same observations
// and exclusions as a live recommendation, without 28 repeated ledger queries.
function loadHistory(db:Database.Database,start:string,end:string){
 const calendar=db.prepare(`
  SELECT business_date AS date,status,completed FROM preparation_days
  WHERE business_date BETWEEN ? AND ?
 `).all(start,end) as CalendarDay[];
 const closed=new Set(calendar.filter(day=>day.status==='closed').map(day=>day.date));
 const completed=new Set(calendar.filter(day=>day.completed===1&&day.status!=='closed').map(day=>day.date));
 const recordedOpenDays=calendar.filter(day=>day.status==='open'||day.completed===1);

 const sales=db.prepare(`
  SELECT business_date AS date,product_id AS productId,sum(quantity) AS units,
   sum(CASE WHEN half_price=1 THEN quantity ELSE 0 END) AS halfPriceUnits
  FROM transactions
  WHERE business_date BETWEEN ? AND ? AND is_voided=0 AND tx_type='SALE'
  GROUP BY business_date,product_id
 `).all(start,end) as SalesDay[];
 const notes=db.prepare(`
  SELECT business_date AS date,product_id AS productId,stockout,prepared,remaining
  FROM preparation_items WHERE business_date BETWEEN ? AND ?
 `).all(start,end) as PreparationNote[];
 const dates=new Set([...sales,...notes,...recordedOpenDays].map(day=>day.date));
 const operatingDays=[...dates].filter(date=>!closed.has(date)).sort().map(date=>({date,weekday:weekday(date)}));
 const dailySales=new Map(sales.map(row=>[`${row.productId}/${row.date}`,row]));
 const dailyNotes=new Map(notes.map(row=>[`${row.productId}/${row.date}`,row]));

 // Begin zero-day observations after regular sales or a record of stock being offered.
 const products=db.prepare(`
  SELECT p.*,
   (SELECT t.business_date FROM transactions t
    WHERE t.product_id=p.id AND t.business_date<=? AND t.is_voided=0 AND t.tx_type='SALE'
    AND NOT EXISTS (SELECT 1 FROM preparation_days d WHERE d.business_date=t.business_date AND d.status='closed')
    GROUP BY t.business_date
    HAVING 2*sum(CASE WHEN t.half_price=1 THEN t.quantity ELSE 0 END)<sum(t.quantity)
    ORDER BY t.business_date LIMIT 1) AS firstSale,
   (SELECT i.business_date FROM preparation_items i
    WHERE i.product_id=p.id AND i.business_date<=? AND (i.prepared IS NOT 0 OR i.stockout=1)
    AND NOT EXISTS (SELECT 1 FROM preparation_days d WHERE d.business_date=i.business_date AND d.status='closed')
    ORDER BY i.business_date LIMIT 1) AS firstNote
  FROM products p WHERE p.is_active=1 ORDER BY p.category,p.sort_order,p.id
 `).all(end,end) as (Product&{firstSale:string|null;firstNote:string|null})[];
 const items=products.map(({firstSale,firstNote,...product})=>{
  const first=firstSale&&firstNote ? (firstSale<firstNote ? firstSale : firstNote) : firstSale??firstNote;
  const days=operatingDays.flatMap(day=>{
   const key=`${product.id}/${day.date}`;
   const sales=dailySales.get(key);
   const units=sales?.units??0;
   const promotionHeavy=!!sales&&sales.halfPriceUnits*2>=units;
   if(!promotionHeavy&&(!first||day.date<first))return [];
   return [{...day,units,promotionHeavy,note:dailyNotes.get(key)}];
  });
  return {product,days};
 });
 const demoData=db.prepare("SELECT value FROM settings WHERE key='demo_seeded'").pluck().get()==='1';
 return {closed,completed,operatingDays,items,demoData};
}

function referenceWindow(history:ReturnType<typeof loadHistory>,today:string){
 const targetDate=addDays(today,1);
 const includesToday=history.completed.has(today);
 const end=includesToday?today:addDays(today,-1);
 const start=addDays(end,-27);
 const recentWeekStart=addDays(end,-6);
 const targetClosed=history.closed.has(targetDate);
 const targetWeekday=weekday(targetDate);
 const inWindow=(date:string)=>date>=start&&date<=end;
 const market=shopPattern(history,start,end,targetWeekday);
 if(market)market.prior=priorMix(history,market,start,end);
 return {targetDate,includesToday,end,start,recentWeekStart,targetClosed,targetWeekday,inWindow,market};
}

function planForWindow(history:ReturnType<typeof loadHistory>,window:ReturnType<typeof referenceWindow>,percent:number){
 const {inWindow,targetClosed,targetWeekday,recentWeekStart,market}=window;
 const estimates=history.items.map(({product,days})=>recommendProduct(
  product,days.filter(day=>inWindow(day.date)),targetWeekday,recentWeekStart,targetClosed,percent/100,market
 ));
 if(!targetClosed)distributeBuffer(estimates,percent,market);
 return estimates;
}

export function recommendPreparation(db:Database.Database,bufferPercent=10,now=new Date()):PreparationResult {
 validateBuffer(bufferPercent);
 const today=businessTime(now).date;
 const history=loadHistory(db,addDays(today,-84),addDays(today,1));
 const window=referenceWindow(history,today);
 const {targetDate,includesToday,end,start,targetClosed,inWindow,market}=window;
 const estimates=planForWindow(history,window,bufferPercent);
 const products=estimates.map(({baseUnits,regularUnits,mixAdjustment,unrounded,basis,...p})=>p);
 return {
  today,targetDate,start,end,bufferPercent,includesToday,targetClosed,products,
  salesDecline:!targetClosed&&!!market?.declining,
  operatingDays:history.operatingDays.filter(day=>inWindow(day.date)).length,
  closedDays:[...history.closed].filter(inWindow).length,
  total:products.reduce((sum,item)=>sum+(item.recommended??0),0),demoData:history.demoData
 };
}

function emptyTotals():PreparationReviewTotals {
 return {samples:0,sold:0,absoluteError:0,short:0,extra:0};
}

// Simulate the previous evening using the current ledger's historical day flags.
// This is a rolling backtest, not a record of what was originally shown or ordered.
export function reviewPreparation(db:Database.Database,bufferPercent=10,now=new Date()):PreparationReview {
 validateBuffer(bufferPercent);
 const today=businessTime(now).date,start=addDays(today,-28),end=addDays(today,-1);
 const history=loadHistory(db,addDays(start,-85),end);
 const totals=emptyTotals();
 const perProduct=new Map<number,PreparationReview['products'][number]>();
 let days=0;
 for(const {date} of history.operatingDays){
  if(date<start)continue;
  const window=referenceWindow(history,addDays(date,-1));
  const before=totals.samples;
  // Allocate before looking at target-day availability. Excluding today's
  // sold-out products from yesterday's budget would leak future information.
  const estimates=planForWindow(history,window,bufferPercent);
  for(const [index,{product,days:observations}] of history.items.entries()){
   const actual=observations.find(o=>o.date===date);
   if(!actual||actual.promotionHeavy||actual.note?.stockout||(!actual.units&&actual.note?.prepared===0))continue;
   const {baseUnits,observedDays,recommended:amount}=estimates[index];
   if(observedDays<7||baseUnits===null||amount===null)continue;
   const entry=perProduct.get(product.id)??{id:product.id,sku:product.sku,name:product.name,...emptyTotals()};
   perProduct.set(product.id,entry);
   for(const row of [totals,entry]){
    row.samples++;
    row.sold+=actual.units;
    row.absoluteError+=Math.abs(baseUnits-actual.units);
    row.short+=Math.max(0,actual.units-amount);
    row.extra+=Math.max(0,amount-actual.units);
   }
  }
  if(totals.samples>before)days++;
 }
 return {...totals,start,end,days,demoData:history.demoData,bufferPercent,
  products:[...perProduct.values()].sort((a,b)=>b.absoluteError-a.absoluteError||a.id-b.id)};
}
