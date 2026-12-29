import {createContext,useContext,useEffect,useState} from 'react';
import {SCANNERS,type RawInputStatus,type ScannerId,type Snapshot,type Transaction} from '../electron/types';
import {money,productName,scannerName,transactionLabel} from './format';
import type {useKeyboardScanner} from './useKeyboardScanner';

export type ScanWarningSource=ScannerId|'UNASSIGNED';
export const ScanContext=createContext<{
 states?:Snapshot['states'];
 rawStatus?:RawInputStatus;
 pending?:Snapshot['pendingRefunds'];
 editing:boolean;
 protection:ReturnType<typeof useKeyboardScanner>['protection'];
 last?:Transaction;
 warnings:Partial<Record<ScanWarningSource,string>>;
 dismiss:(source:ScanWarningSource)=>void;
}|null>(null);

function Countdown({until}:{until:number}){
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),250);return()=>clearInterval(timer);},[]);
 return <span>{Math.max(0,Math.ceil((until-now)/1000))}s</span>;
}

/** Native modal dialogs sit above the page. Render the same live feedback inside them. */
export function ScanStatus({jump=false,inventory=false,inDialog=false}:{jump?:boolean;inventory?:boolean;inDialog?:boolean}){
 const data=useContext(ScanContext);
 if(!data)return null;
 const {states,rawStatus,pending,editing,last,warnings,dismiss}=data;
 const draft=data.protection.draft;
 const inventoryChannel=rawStatus?.active?(rawStatus.warehouseScanner??'SCANNER_2'):'KEYBOARD';
 const latest=last&&`${scannerName(last.scanner_id)} · 第 ${last.id} 笔 · ${last.is_voided?'已撤销':transactionLabel(last.tx_type,last.half_price)} · ${productName(last.name_snapshot)} ${last.sku_snapshot} × ${last.quantity} · ${money(last.subtotal_cents)}`;
 return <aside className="scan-status-bar no-print" aria-label="扫码状态">
  <div className="scan-status-line" role="status" aria-live="polite">
   {SCANNERS.map(id=>{
    const s=states?.[id];
    const name=scannerName(id);
    if(pending?.some(r=>r.scannerId===id))return <span key={id} className="refund-pending">{name} · 退款待确认</span>;
    if(inventory&&id===inventoryChannel)return <span key={id} className="refund-pending">{name} · 库存扫码</span>;
    if(s&&s.expiresAt!==null)return <span className="armed-pill" key={id}>
     {name}<b>{s.mode==='SALE'&&!s.halfPrice?`×${s.multiplier} 待命`:`${transactionLabel(s.mode,s.halfPrice)} ×${s.multiplier}`}</b>
     <Countdown until={s.expiresAt}/>
    </span>;
    if(id==='KEYBOARD')return rawStatus?.active?null:<span key={id} className="ready-mode">{editing?'编辑中 · F9 扫码':'键盘扫码 · 销售 ×1'}</span>;
    if(!rawStatus?.active)return null;
    return <span className="ready-mode" key={id}>{name} · {rawStatus.mappings[id]?'销售 ×1':'未绑定'}</span>;
   })}
   <span className="scan-latest" title={latest}>{latest??'等待扫码'}</span>
   {jump&&<button type="button" className="text-button" onClick={()=>{
    const list=document.querySelector<HTMLElement>('.recent-scans');
    list?.scrollIntoView({block:'start'});
    list?.focus({preventScroll:true});
   }}>查看流水</button>}
  </div>
  {/* Keep the editor focused until click. Hiding its hint on mousedown would
      resize a centered dialog under the pointer between press and release. */}
  {draft&&draft.inDialog===inDialog&&<div className="keyboard-draft" role="status" onMouseDown={e=>e.preventDefault()}>
   <span>已保留原值。如果是手动输入，请核对后采用。</span>
   <button type="button" onClick={()=>{draft.apply();dismiss('KEYBOARD');}}>采用手输 {draft.value}</button>
   <button type="button" onClick={draft.discard}>保留原值</button>
  </div>}
  <div className="scan-warning-list">{([...SCANNERS,'UNASSIGNED'] as const).map(source=>warnings[source]&&<div className="error" role="alert" key={source}>
   <span>{warnings[source]}</span>
   <button type="button" onClick={()=>dismiss(source)} aria-label="关闭提示">×</button>
  </div>)}</div>
 </aside>;
}
