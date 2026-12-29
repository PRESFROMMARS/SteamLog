import {readableError} from '../electron/errors';
import React,{memo,useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {FillingInventorySnapshot} from '../electron/filling-inventory-types';
import {type Snapshot,type SteamAPI,type Transaction} from '../electron/types';
import {play,unlockAudio} from './sound';
import {Dashboard,type RunAction} from './Dashboard';
import {Products} from './Products';
import {Analytics} from './Analytics';
import {System} from './System';
import {presetRange} from './HistoryControls';
import type {AnalyticsRequest} from '../electron/types';
import {taipeiClock,taipeiHour,scannerName} from './format';
import {Dialog} from './Dialog';
import {Preparation} from './Preparation';
import {FillingInventory} from './FillingInventory';
import {RefundDialog} from './RefundDialog';
import {useKeyboardScanner} from './useKeyboardScanner';
import {ScanContext,ScanStatus,type ScanWarningSource} from './ScanStatus';
import './style.css';
declare global {interface Window {steam:SteamAPI}}
type Tab='live'|'analytics'|'products'|'system'|'preparation'|'inventory';
const tabs:[Tab,string][]=[['live','今日看板'],['analytics','销售统计'],['products','商品与条码板'],['inventory','馅料库存'],['preparation','明日备货'],['system','备份与设置']];
const scanWarningCodes=new Set(['ERROR_UNKNOWN_SKU','UNDO_NOT_FOUND','UNDO_SCANNER_UNAVAILABLE','SCAN_NOT_RECORDED']);
function App(){
 const initialToday=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(Date.now());
 const [historyRequest,setHistoryRequest]=useState<AnalyticsRequest>(()=>({...presetRange('30',initialToday,null),granularity:'daily'})),[historyPreset,setHistoryPreset]=useState('30'),[earliest,setEarliest]=useState<string|null>(null);
 const updateEarliest=useCallback((value:string|null)=>setEarliest(value),[]);
 useEffect(()=>{window.steam.historyBounds().then(value=>setEarliest(value.earliest)).catch(()=>{});},[]);
 const [data,setData]=useState<Snapshot>(),[revision,setRevision]=useState(0),[tab,setTab]=useState<Tab>('live');
 const [inventoryScan,setInventoryScan]=useState<{barcode:string;revision:number}>();
 const updateFillingInventory=useCallback((fillingInventory:FillingInventorySnapshot)=>setData(current=>current&&({...current,fillingInventory})),[]);
 const [reportRevision,setReportRevision]=useState(0),[sheetBusy,setSheetBusy]=useState(false);
 const currentRevision=useRef(revision),reportTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 currentRevision.current=revision;
 useEffect(()=>{
  if(revision===reportRevision||reportTimer.current!==null)return;
  reportTimer.current=setTimeout(()=>{reportTimer.current=null;setReportRevision(currentRevision.current);},250);
 },[revision,reportRevision]);
 useEffect(()=>()=>{if(reportTimer.current!==null)clearTimeout(reportTimer.current);reportTimer.current=null;},[]);
 const [muted,setMuted]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const [backupNotice,setBackupNotice]=useState(''),[fullscreen,setFullscreen]=useState(false);
 const [lastTransaction,setLastTransaction]=useState<Transaction>();
 const [scanStates,setScanStates]=useState<Snapshot['states']>();
 const refund=data?.pendingRefunds[0];
 const [scanWarnings,setScanWarnings]=useState<Partial<Record<ScanWarningSource,string>>>({});
 const dismissScanWarning=useCallback((source:ScanWarningSource)=>setScanWarnings(previous=>{
  if(!previous[source])return previous;
  const next={...previous};
  delete next[source];
  return next;
 }),[]);
 const [preparationDirty,setPreparationDirty]=useState(false),[pendingTab,setPendingTab]=useState<Tab|null>(null);
 const updatePreparationDirty=useCallback((dirty:boolean)=>{
  setPreparationDirty(dirty);
  window.steam.setPreparationDirty(dirty);
 },[]);
 const selectTab=(next:Tab)=>{
  if(next===tab||sheetBusy)return;
  if(tab==='inventory')setInventoryScan(undefined);
  if(tab==='preparation'&&preparationDirty)setPendingTab(next);
  else setTab(next);
 };

 useEffect(()=>{if(historyPreset!=='custom'){const range=presetRange(historyPreset,data?.dashboard.businessDate??initialToday,earliest);setHistoryRequest(r=>r.start===range.start&&r.end===range.end?r:{...r,...range});}},[data?.dashboard.businessDate,historyPreset,earliest]);
 const muteRef=useRef(muted);muteRef.current=muted;
 const run:RunAction=useCallback(async fn=>{setError('');try{void unlockAudio().catch(()=>{});await fn();}catch(e){setError(readableError(e));}},[]);
 const scanKeyboard=useCallback((barcode:string,witness:boolean)=>{
  void window.steam.scan('KEYBOARD',barcode,witness?'witness':'keyboard').catch(error=>{
   setScanWarnings(previous=>({...previous,KEYBOARD:`键盘扫码未记录。${readableError(error)} 请重新扫描。`}));
   if(!muteRef.current)play('SCAN_FAILED');
  });
 },[]);
 const knownBarcodes=useRef(new Set<string>());
 const isKnownBarcode=useCallback((barcode:string,includePrefixes=false)=>{
  const code=barcode.trim().toUpperCase();
  if(includePrefixes&&code){
   for(const saved of knownBarcodes.current)if(saved.startsWith(code))return true;
  }
  return knownBarcodes.current.has(code)||/^(?:MUL|MOD|ACT)-|^X(?:2|3|5|10)$/.test(code);
 },[]);
 const warnKeyboard=useCallback((message:string)=>setScanWarnings(previous=>({...previous,KEYBOARD:'键盘未记账。'+message})),[]);
 const {rawStatus,editing,protection}=useKeyboardScanner(scanKeyboard,warnKeyboard,isKnownBarcode);
 useEffect(()=>window.steam.onFillingBarcode(barcode=>setInventoryScan(previous=>({barcode,revision:(previous?.revision??0)+1}))),[]);
 useEffect(()=>{
  let alive=true,requestVersion=0;
  let refreshTimer:ReturnType<typeof setTimeout>|undefined;
  const refresh=()=>{
   const version=++requestVersion;
   window.steam.snapshot().then(snapshot=>{
    if(!alive||version!==requestVersion)return;
    knownBarcodes.current=new Set([...snapshot.products.map(p=>p.sku),...snapshot.fillingInventory.fillings.flatMap(f=>f.barcodes)]);
    setData(snapshot);
    setRevision(value=>value+1);
   }).catch(error=>{if(alive)setError(readableError(error));});
  };
  const scheduleRefresh=()=>{
   if(refreshTimer!==undefined)return;
   refreshTimer=setTimeout(()=>{refreshTimer=undefined;refresh();},100);
  };
  const off=window.steam.onEvent(e=>{
   if(!alive)return;
   // The next keyboard scan can finish before the batched refresh. Cover
   // newly saved codes immediately and discard any older in-flight snapshot.
   if(e.savedBarcodes){
    requestVersion++;
    for(const code of e.savedBarcodes)knownBarcodes.current.add(code);
   }
   setScanStates(e.states);
   if(e.transaction||e.refresh)scheduleRefresh();
   const maintenanceFinished=e.message.startsWith('维护完成');
   if(e.code==='SCAN_DUPLICATE_IGNORED')setMessage(`已忽略${scannerName(e.scannerId??'KEYBOARD')}的极速重复扫码`);
   else if(e.transaction||e.cue==='MODIFIER_SET'||(e.code&&scanWarningCodes.has(e.code)))setMessage('');
   else setMessage(maintenanceFinished?'维护完成，已恢复扫码':e.message);

   if(e.message.startsWith('开机备份未完成'))setError(e.message);
   if(e.code&&scanWarningCodes.has(e.code)){
    const source=e.scannerId??'UNASSIGNED';
    setScanWarnings(previous=>({...previous,[source]:/未记账|未另记账|未记录|未记入/.test(e.message)?e.message:'本次未记账。'+e.message}));
   }else if((e.transaction||e.code==='FILLING_BARCODE_CAPTURED'||e.code==='REFUND_OPENED'||e.code==='REFUND_CANCELLED')&&e.scannerId){
    dismissScanWarning(e.scannerId);
   }
   if(e.transaction){
    const transaction=e.transaction;
    setLastTransaction(transaction);
    setEarliest(old=>!old||transaction.business_date<old?transaction.business_date:old);
   }else if(maintenanceFinished){
    setLastTransaction(undefined);
   }
   if(maintenanceFinished)void window.steam.historyBounds().then(bounds=>{if(alive)setEarliest(bounds.earliest);}).catch(()=>{});
   if(e.cue&&!muteRef.current)play(e.cue);
  });
  const systemStatus=(info:import('../electron/types').SystemInfo)=>{
   if(!alive)return;
   const notice=info.backupError?'本机备份未完成，请到「备份与设置」查看。'
    :info.mirrorError?'U盘副本未确认，请在「备份与设置」检查后重试。'
    :info.backupCleanupError?'本机备份已完成，旧自动备份暂未清理。':'';
   setBackupNotice(notice);
  };
  const offSystem=window.steam.onSystem(systemStatus);
  const fullStatus=(value:boolean)=>{if(alive)setFullscreen(value);};const offFullscreen=window.steam.onFullscreen(fullStatus);void window.steam.isFullscreen().then(fullStatus).catch(()=>{});void window.steam.systemInfo().then(systemStatus).catch(()=>{});
  refresh();let hourKey=taipeiHour.format(Date.now());
  // Only request fresh data when the Taipei hour/date changes, not on every clock tick.
  const timer=setInterval(()=>{const key=taipeiHour.format(Date.now());if(key!==hourKey){hourKey=key;refresh();}},1000);
  return()=>{alive=false;off();offSystem();offFullscreen();clearInterval(timer);clearTimeout(refreshTimer);};
 },[dismissScanWarning]);
 const latest=lastTransaction?.business_date===data?.dashboard.businessDate?lastTransaction:undefined;
 return <ScanContext.Provider value={{states:scanStates??data?.states,rawStatus,pending:data?.pendingRefunds,editing,protection,last:latest??data?.recent[0],warnings:scanWarnings,dismiss:dismissScanWarning}}>
 <main data-scan-editing={editing||undefined}><Telemetry muted={muted} toggleMute={()=>void run(async()=>setMuted(v=>!v))} fullscreen={fullscreen} toggleFullscreen={()=>void run(async()=>{await window.steam.toggleFullscreen();})} tab={tab} onTab={selectTab} navigationLocked={sheetBusy}/>
 <ScanStatus jump={tab==='live'&&!!data}/>
 <div className="workspace">{rawStatus?.platform==='win32'&&!rawStatus.active&&<div className="backup-warning no-print" role="status">扫码枪独立通道暂不可用。请在本窗口只用一把枪扫码；撤销请在「今日看板」点选流水。<details><summary>连接详情</summary>{rawStatus.message}</details></div>}{rawStatus?.active&&(!rawStatus.mappings.SCANNER_1||!rawStatus.mappings.SCANNER_2)&&<div className="backup-warning no-print" role="status">还有扫码枪尚未绑定。请到「备份与设置 → 扫码枪设置」绑定后试扫。</div>}{backupNotice&&<div className="backup-warning no-print" role="status">{backupNotice}</div>}{error&&<div className="error no-print" role="alert">操作未完成：{error}<button onClick={()=>setError('')} aria-label="关闭错误提示">×</button></div>}{(tab!=='live'||message.startsWith('已忽略'))&&message&&<p className="action-feedback no-print" role="status">{message}</p>}
 {tab!=='inventory'&&data&&data.fillingInventory.alerts.length>0&&<aside className="backup-warning filling-stock-warning no-print" aria-label="馅料补货提醒">
  <div role="status">{data.fillingInventory.alerts.map(alert=><p key={alert.id}><strong>{alert.fillingName}</strong>整袋库存为 {alert.level} 袋，{alert.level===0?'请补货。':'请安排补货。'}</p>)}</div>
  <button type="button" onClick={()=>selectTab('inventory')}>查看馅料库存</button>
 </aside>}
 {!data?<div className="loading-layout" role="status" aria-label="正在打开本机账本"><div className="skeleton hero-skeleton"/><div className="loading-cards">{[0,1,2].map(i=><div key={i} className="skeleton"/>)}</div><span>正在打开本机账本…</span></div>:<div className="tab-content" key={tab}>{tab==='live'?<Dashboard data={data.dashboard} recent={data.recent} revision={revision} last={latest} run={run} onRefund={()=>void run(()=>window.steam.openRefund())} onPreparation={()=>selectTab('preparation')}/>:tab==='products'?<Products products={data.products} run={run} sheetBusy={sheetBusy} onSheetBusy={setSheetBusy}/>:tab==='analytics'?<Analytics request={historyRequest} onChange={setHistoryRequest} preset={historyPreset} onPreset={setHistoryPreset} today={data.dashboard.businessDate} earliest={earliest} onEarliest={updateEarliest} revision={reportRevision} run={run}/>:tab==='inventory'?<FillingInventory inventory={data.fillingInventory} products={data.products} onChange={updateFillingInventory} scannedBarcode={inventoryScan} warehouseScannerLabel={rawStatus?.active?scannerName(rawStatus.warehouseScanner??'SCANNER_2'):'单枪模式'}/>:tab==='preparation'?<Preparation today={data.dashboard.businessDate} revision={reportRevision} dirty={preparationDirty} onDirty={updatePreparationDirty}/>:<System request={historyRequest} onChange={setHistoryRequest} preset={historyPreset} onPreset={setHistoryPreset} today={data.dashboard.businessDate} earliest={earliest} revision={reportRevision} run={run}/>}</div>}
 </div>{refund&&<RefundDialog key={refund.id} request={refund} today={data?.dashboard.businessDate??initialToday} pendingCount={data?.pendingRefunds.length??1}/>}
 {pendingTab&&<Dialog title="还有未保存的每日记录" onClose={()=>setPendingTab(null)}>
  <p>切换页面前，可以返回保存当前记录。</p>
  <div className="form-actions">
   <button type="button" onClick={()=>{updatePreparationDirty(false);setTab(pendingTab);setPendingTab(null);}}>放弃修改并切换</button>
   <button type="button" className="primary" data-initial-focus onClick={()=>setPendingTab(null)}>继续填写</button>
  </div>
 </Dialog>}</main></ScanContext.Provider>;
}
const Telemetry=memo(function Telemetry({muted,toggleMute,fullscreen,toggleFullscreen,tab,onTab,navigationLocked}:{muted:boolean;toggleMute:()=>void;fullscreen:boolean;toggleFullscreen:()=>void;tab:Tab;onTab:(tab:Tab)=>void;navigationLocked:boolean}){
 const [now,setNow]=useState(Date.now());useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),250);return()=>clearInterval(t);},[]);
 return <header className="app-header no-print"><div className="brand"><span className="wordmark">SteamLog</span><time>{taipeiClock.format(now)}</time></div><nav className="navigation" aria-label="主导航">{tabs.map(([id,label])=><button key={id} disabled={navigationLocked} aria-current={tab===id?'page':undefined} onClick={()=>onTab(id)}>{label}</button>)}</nav><div className="header-actions"><button className="header-icon" onClick={toggleMute} aria-pressed={muted} aria-label={muted?'开启声音':'静音'} title={muted?'开启声音':'静音'}>{muted?'🔇':'🔊'}</button><button className="header-icon fullscreen-button" onClick={toggleFullscreen} aria-pressed={fullscreen} aria-label={fullscreen?'退出全屏':'全屏模式'} title="全屏模式 (F11)">⛶</button></div></header>;
});
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
