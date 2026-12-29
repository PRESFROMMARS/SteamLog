import {useEffect,useState} from 'react';
import type {PreparationProduct,PreparationResult} from '../electron/types';
import {readableError} from '../electron/errors';
import {productName} from './format';
import {DailyPreparation} from './DailyPreparation';
import {PreparationReview} from './PreparationReview';

function preparationDetail(product:PreparationProduct){
 const notes:string[]=[];
 if(product.method==='stockout'&&product.stockoutFloor!==null)notes.push(`缺货销量下限调整至 ${product.stockoutFloor} 件`);
 else if(product.recommended!==null)notes.push(product.method==='weekday'?'同星期与近期销量综合':'参考近期常规销量');
 if(product.promotionDays>0)notes.push(`排除 ${product.promotionDays} 天半价销量占半数及以上的记录`);
 if(product.remainingAverage!==null)notes.push(`未缺货日均剩余 ${product.remainingAverage.toFixed(1)} 件（${product.recordedDays} 天）`);
 return notes.join(' · ');
}

export function Preparation({today,revision,dirty,onDirty}:{today:string;revision:number;dirty:boolean;onDirty:(dirty:boolean)=>void}){
 const [buffer,setBuffer]=useState(10),[forecast,setForecast]=useState<PreparationResult>(),[error,setError]=useState(''),[busy,setBusy]=useState(true);
 const result=forecast?.today===today&&forecast.bufferPercent===buffer?forecast:undefined;
 const productCount=result?.products.length??0;
 const pendingCount=result?.products.filter(product=>product.recommended===null).length??0;
 const suggestedCount=productCount-pendingCount;
 const [supplementOpen,setSupplementOpen]=useState(false);
 const [confirmDiscard,setConfirmDiscard]=useState(false);

 useEffect(()=>{
  let alive=true;
  setBusy(true);
  setError('');
  window.steam.preparation(buffer).then(value=>{if(alive)setForecast(value);})
    .catch(error=>{if(alive)setError(readableError(error));})
    .finally(()=>{if(alive)setBusy(false);});
  return()=>{alive=false;};
 },[buffer,revision,today]);

 const toggleSupplement=()=>{
  if(supplementOpen&&dirty){setConfirmDiscard(true);return;}
  setSupplementOpen(!supplementOpen);
 };
 const average=(n:number|null)=>n===null?'暂无':`${n.toFixed(1)} 件`;

 return <div className="preparation-page">
  <div className="page-title">
   <h1>明日备货</h1>
   <button type="button" className="text-button preparation-supplement-toggle" aria-expanded={supplementOpen}
    aria-controls={supplementOpen?'preparation-supplement':undefined} onClick={toggleSupplement}>
    {supplementOpen?'收起补录':'补录缺货或休息日'}
   </button>
  </div>
  {supplementOpen&&<section id="preparation-supplement" className="panel preparation-supplement" aria-label="补录缺货或休息日">
   {confirmDiscard&&<div className="backup-warning" role="alert">还有未保存的补录。
    <button type="button" onClick={()=>{setConfirmDiscard(false);onDirty(false);setSupplementOpen(false);}}>放弃修改并收起</button>
    <button type="button" onClick={()=>setConfirmDiscard(false)}>继续填写</button>
   </div>}
   <DailyPreparation today={today} revision={revision} onDirty={onDirty} onSaved={()=>{onDirty(false);setConfirmDiscard(false);}}/>
  </section>}
  <section className="preparation" aria-label="明日备货建议" aria-busy={busy}>
  <div className="preparation-tools"><div><h3>{result?`${result.targetDate} · ${new Intl.DateTimeFormat('zh-CN',{weekday:'long',timeZone:'Asia/Taipei'}).format(new Date(result.targetDate+'T12:00:00+08:00'))}`:'正在读取历史销量…'}</h3><p className="note">{result?.includesToday?'今日记录已纳入推荐。':'今日未纳入推荐。可在补录里勾选纳入今日销量，首次日结会自动纳入营业日。'}</p></div><label>多备余量<select value={buffer} onChange={e=>setBuffer(Number(e.target.value))}>{[0,5,10,15,20,30,50].map(n=><option key={n} value={n}>{n}%{n===10?'（默认）':''}</option>)}</select></label></div>
  {error?<p className="error" role="alert">{error}</p>:!result?<p role="status">正在计算备货数量…</p>:<>
   {result.targetClosed&&<p className="notice">明天已标记为休息日，建议备货为 0。可在「补录缺货或休息日」选择明天修改。</p>}
   {result.salesDecline&&<p className="notice" role="status">近几天全店销量偏低。请核对常卖品和近期售罄商品，若明天客流可能回升，可适当调高余量。</p>}
   <div className="preparation-summary">
    {suggestedCount>0
     ? <strong>建议备货合计 <b>{result.total.toLocaleString()}</b> 件</strong>
     : <strong>暂无备货建议</strong>}
    {productCount>0&&<span className="preparation-coverage">
     已给出 {suggestedCount} / {productCount} 款商品的建议{pendingCount>0&&` · ${pendingCount} 款待积累`}
    </span>}
    <span>参考 {result.start} 至 {result.end} · {result.operatingDays} 个营业日 · 已排除 {result.closedDays} 个休息日</span>
   </div>
   {!result.operatingDays&&!result.targetClosed&&<p className="notice">还没有可参考的历史记录。先按经验少量备货，记录真实销售后，这里会自动给出建议。</p>}
  </>}
  <PreparationReview today={today} revision={revision} buffer={buffer}/>
  {result&&!error&&<>
   <div className="table-wrap preparation-table"><table><thead><tr><th>商品</th><th className="numeric">近期日均</th><th className="numeric">同星期日均</th><th className="numeric">建议备货</th><th>备货提示</th></tr></thead><tbody>{result.products.map(p=><tr key={p.id} data-product-id={p.id}><td className="product-name">{productName(p.name)}<small>{p.category}</small></td><td className="numeric">{average(p.recentAverage)}<small>{p.recentDays} 个常规营业日</small></td><td className="numeric">{average(p.weekdayAverage)}<small>{p.weekdayDays} 次常规记录</small></td><td className="numeric preparation-quantity">{p.recommended===null?'待积累':`${p.recommended} 件`}</td><td><span className={p.advice==='increase'?'stockout-advice':''}>{result.targetClosed?'明天休息':p.advice==='increase'?`近期 ${p.stockoutDays} 天缺货，可考虑增量`:p.advice==='reduce'?'近期剩余较多，可考虑减量':p.recommended===null?(p.promotionDays?'常规样本不足，按经验试备':'暂无销量，按经验试备'):p.confidence==='insufficient'?'数据较少，先少量试备':'按历史销量参考'}</span><small>{preparationDetail(p)}</small></td></tr>)}</tbody></table>{!result.products.length&&<p className="empty">暂无启用的商品，请先在「商品与条码板」添加商品。</p>}</div>
   <details className="preparation-method"><summary>推荐怎么算？</summary><p>参考近 28 天，排除标记的休息日。自动判断时，有销售或每日备货记录才算营业。明确标记「正常营业」的日期也会纳入，即使销量为 0。商品明确记录备货为 0 且无销售的日期会跳过。首次日结会纳入当天销量，重新备份保留补录时的选择。</p><p>缺货日的销量只作为需求下限。同星期的高峰或低谷重复出现时，优先参考该星期销量排序后居中的水平，并结合最近一周各营业日相对平时的变化调整。星期规律不明显或历史较少时，结合近期销量估算，并限制单次大单对建议的影响。积累 14 天常规记录后，会跳过明显高于其他日期的孤立大单，展示的日均销量仍保留该笔。某商品一天的销量有一半或以上以半价成交时，该商品当天记录不用于常规备货基线。满 3 周后，近期多数日期的销量持续上升或下降时优先参考近期水平。连续 4 周营业日相同时，会根据稳定供应的商品区分星期规律和全店销量变化。常卖品也会参考它在全店的销量占比，规律不同的商品保留自身估计。</p><p>可比商品连续两天销量偏低时，会适度下调部分常卖品的建议。只有两三天低位样本时会留出回升余量。销售明显回到原有水平时，会及时回调。曾缺货且没有明显星期规律的商品，满 7 天常规记录后会兼顾近期和近 28 天内的常规销量。若不足 8 款商品一直有货，会在可比商品充足时结合全店售罄比例和销量变化估计，避免把集中缺货误判为客流下降。</p><p>基础件数主要看近 28 天。经常售罄且备货量变化时，会核对前四周同款销量，减少重复加备或连续卖断造成的低估。常规记录满 7 天的商品合计计算余量。供应稳定时，分配余量一般还会参考此前 28 天的同款销量占比。连续多天低迷时，也会核对低销量商品的占比。较长低谷后回升或单日异常时，可再往前参考最多 56 天。合计余量保持不变。多款商品的销量占比明显改变时，会停用更早的占比，优先参考最近一周的变化。历史记录充足时，分配会兼顾销量和取整时已补足的部分，减少重复加备。样本不足 7 天时仍逐款向上取整。</p><p>最近 7 个营业日有可比较的缺货时，建议至少为其中最高缺货销量加 10%（至少加 1 件）。星期规律明显时，只用与明天同星期的缺货记录。明天对应的星期已有至少两次常规销量时，其他星期反复缺货也不会抬高建议。全店同一星期几反复集中缺货时，记录充足的商品在该高峰日高于平常的缺货销量不抬高普通日下限。若一直有货的商品不足 8 款，客流变化或普通日有多次不同备货量记录时，售罄后有 2 天销量较低且有余货，原来的高销量可能不再抬高其他星期的建议。客流明显上升时通常需 3 天。明天同星期的缺货下限仍保留。所选余量高于 10% 时采用该余量，不重复叠加。这只是试备下限，无法精确推断流失的订单。</p><p>最近 7 个营业日内，若至少 2 天未缺货、记录了备货和收工剩余，且这些天合计剩余占备货的 20% 或以上，会显示减量提示。推荐件数仍按销量计算。退款、赠送、报损不当作销售。展开「近 28 天备货回测」可查看建议与实售的差距。现存库存、节假日、天气和团购需按实际情况调整。</p></details>
  </>}
 </section></div>;
}
