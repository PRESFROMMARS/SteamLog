import {useEffect,useState} from 'react';
import type {PreparationReview as Review,PreparationReviewTotals} from '../electron/types';
import {readableError} from '../electron/errors';
import {productName} from './format';

const mean=(r:PreparationReviewTotals)=>(r.absoluteError/r.samples).toFixed(1);
const percentage=(r:PreparationReviewTotals)=>r.sold?(100*r.absoluteError/r.sold).toFixed(1)+'%':'—';

export function PreparationReview({buffer,revision,today}:{buffer:number;revision:number;today:string}){
 const [open,setOpen]=useState(false);
 const [review,setReview]=useState<Review>();
 const [error,setError]=useState('');
 useEffect(()=>{
  if(!open)return;
  let current=true;
  setError('');
  window.steam.preparationReview(buffer).then(r=>{if(current)setReview(r);})
   .catch(e=>{if(current)setError(readableError(e));});
  return()=>{current=false;};
 },[open,buffer,revision,today]);
 return <details className="preparation-review" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>近 28 天备货回测</summary>
  {open&&(error?<p className="error" role="alert">{error}</p>:!review||review.bufferPercent!==buffer?
   <p role="status">逐日核对中…</p>:<>
    <p className="note">{review.start} 至 {review.end} · 以各日前一晚为起点，按账本现有记录重算。只比较当前启用的商品。</p>
    {review.demoData&&<p className="notice">本次回测含演示数据，不能代表门店实际表现。</p>}
    {review.samples?<div aria-live="polite">
     <p><strong>{review.days} 个营业日，共 {review.samples} 条商品记录</strong> · 不加余量时平均每款每天相差 <b>{mean(review)} 件</b>{review.sold>0&&<span>，总绝对误差占销量 {percentage(review)}</span>}</p>
     <p>按 {buffer}% 余量试算，建议量低于销量的合计差 {review.short} 件，高于销量的合计多 {review.extra} 件。</p>
     <div className="table-wrap"><table>
      <thead><tr><th>商品</th><th>可比天数</th><th>实售</th><th>日均绝对误差</th><th>少备推算</th><th>多备推算</th></tr></thead>
      <tbody>{review.products.map(row=><tr key={row.id}><td>{productName(row.name)}<small>{row.sku}</small></td>
       <td>{row.samples}</td><td>{row.sold} 件</td><td>{mean(row)} 件</td><td>{row.short} 件</td><td>{row.extra} 件</td></tr>)}</tbody>
     </table></div>
    </div>:<p role="status">暂无可比记录。商品积累至少 7 个常规营业日后，才会核对后续日期的建议和实售。</p>}
    <p className="note">每款每天算一条，先用此前至少 7 天的常规记录估算。跳过休息日、缺货日、半价销量占比达到一半的日期，以及明确未备货且未售出的记录。误差按 0% 余量计算，保留缺货下限。多备和少备是与实售量的差距，实际剩余和缺货请看补录。</p>
   </>)}
 </details>;
}
