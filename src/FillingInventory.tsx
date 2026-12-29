import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {readableError} from '../electron/errors';
import type {
 FillingInput, FillingInventorySnapshot, FillingLot, FillingMovement, FillingStock,
} from '../electron/filling-inventory-types';
import type {Product,Transaction} from '../electron/types';
import {Dialog} from './Dialog';
import {backupTime, money, productName, scannerName} from './format';
import './filling-inventory.css';

type BagOperation = {kind:'receive'|'open'; barcode:string; bags:string; lotId?:number};
type StockReference = Pick<FillingStock,'id'|'sealedBags'|'revision'>;
type AdjustmentOperation = {
 kind:'adjust';
 mode:'stocktake'|'return'|'damage';
 stock:StockReference|null;
 quantity:string;
 reason:string;
 lotId?:number;
};
type UndoOperation = {kind:'undo'; movement:FillingMovement; stock:StockReference; reason:string};
type SetupOperation = {
 kind:'setup';
 filling:FillingInput;
 originalBarcodes:string[];
 barcodes:string[];
 aliasInput:string;
 intake?:BagOperation;
};
type SaleReview = {kind:'review';lotId:number;number:string;sale?:Transaction&{openingId:number}};
type InventoryDialog = BagOperation | AdjustmentOperation | UndoOperation | SetupOperation | SaleReview;
type Props = {
 inventory:FillingInventorySnapshot;
 products:Product[];
 scannedBarcode?:{barcode:string; revision:number};
 warehouseScannerLabel?:string;
 onChange:(inventory:FillingInventorySnapshot)=>void;
};

const normalizeBarcode = (barcode:string) => barcode.trim().toUpperCase();
const validPackagingBarcode = (code:string) => !!code && code.length<=128 && !/[\s\p{Cc}]/u.test(code);
const movementNames = {receipt:'入库',open:'拆袋',stocktake:'盘点',damage:'破损报废',return:'退给供应商',reversal:'撤销'} as const;
const movementTime = new Intl.DateTimeFormat('zh-CN',{
 timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
 hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});
const signedBags = (delta:number) => `${delta>0?'+':''}${delta} 袋`;

function addPackagingBarcode(setup:SetupOperation,code:string):SetupOperation {
 const primary=normalizeBarcode(setup.filling.barcode);
 if(!primary)return {...setup,filling:{...setup.filling,barcode:code},aliasInput:''};
 const barcodes=code===primary||setup.barcodes.includes(code)?setup.barcodes:[...setup.barcodes,code];
 return {...setup,barcodes,aliasInput:''};
}

export function FillingInventory({inventory, products, scannedBarcode, warehouseScannerLabel, onChange}:Props) {
 const [dialog, setDialog] = useState<InventoryDialog|null>(null);
 const [productQuery, setProductQuery] = useState('');
 const [notice, setNotice] = useState('');
 const [error, setError] = useState('');
 const [busy, setBusy] = useState(false);
 const [operator, setOperator] = useState('');
 const writing = useRef(false);
 const scanInstruction = useRef<HTMLParagraphElement>(null);
 const lastScan = useRef(scannedBarcode?.revision);
 const capture = dialog?.kind === 'receive' || dialog?.kind === 'open' || dialog?.kind === 'setup';
 const byBarcode=useMemo(()=>new Map(inventory.fillings.flatMap(filling =>
  filling.barcodes.map(barcode => [barcode,filling] as const))),[inventory.fillings]);

 // Route the first scan before the newly mounted form is painted or can be used.
 useLayoutEffect(() => {
  if (!capture) return;
  window.steam.setFillingScanCapture(true);
  return () => window.steam.setFillingScanCapture(false);
 }, [capture]);

 useEffect(() => {
  if (!scannedBarcode || lastScan.current === scannedBarcode.revision) return;
  lastScan.current = scannedBarcode.revision;
  if (!capture || writing.current) return;
  const barcode = normalizeBarcode(scannedBarcode.barcode);
  if(!validPackagingBarcode(barcode)){
   setError('包装条码须为 1～128 个字符，且不能含空格。');
   return;
  }
  setError('');
  setDialog(current => {
   if (!current) return current;
   if (current.kind === 'setup') return addPackagingBarcode(current,barcode);
   if (current.kind !== 'receive' && current.kind !== 'open') return current;
   const last=normalizeBarcode(current.barcode);
   const stock=byBarcode.get(barcode);
   return last===barcode||(stock&&stock.id===byBarcode.get(last)?.id)
    ? {...current, barcode} : {...current, barcode, bags:'1', lotId:undefined};
  });
  // Keep a scanner's keyboard copy away from the count field and the confirmation button.
  scanInstruction.current?.focus();
 }, [capture, scannedBarcode, byBarcode]);

 const byFilling = new Map(inventory.fillings.map(filling => [filling.id, filling]));
 const byProduct = new Map(products.map(product => [product.id, product]));
 const operation = dialog?.kind === 'receive' || dialog?.kind === 'open' ? dialog : null;
 const setup = dialog?.kind === 'setup' ? dialog : null;
 const adjustment = dialog?.kind === 'adjust' ? dialog : null;
 const undo = dialog?.kind === 'undo' ? dialog : null;
 const review = dialog?.kind === 'review' ? dialog : null;
 const selectedStock = operation && byBarcode.get(normalizeBarcode(operation.barcode));
 const setupPrimary=setup?normalizeBarcode(setup.filling.barcode):'';
 const setupAliases=setup?.barcodes.filter(code=>code!==setupPrimary)??[];
 const openingLots = operation?.kind === 'open' && selectedStock
  ? inventory.lots.filter(lot => lot.fillingId === selectedStock.id && lot.sealedBags > 0) : [];
 const selectedLot = operation?.lotId ? openingLots.find(lot => lot.id === operation.lotId) : undefined;
 const unavailableLot = !!operation?.lotId && !selectedLot;
 const bags = Number(operation?.bags);
 const validCount = Number.isInteger(bags) && bags >= 1 && bags <= 9999;
 const availableBags = selectedLot?.sealedBags ?? selectedStock?.sealedBags ?? 0;
 const enoughStock = operation?.kind !== 'open' || bags <= availableBags;
 // The snapshot is newest first. Match the database's oldest-first FIFO order.
 const openingLot=selectedLot??openingLots.at(-1);
 const crossBatch=!!openingLot&&validCount&&enoughStock&&bags>openingLot.sealedBags;
 const allocation:string[]=[];
 if(crossBatch){
  let remaining=bags;
  for(const lot of [...openingLots].reverse()){
   const count=Math.min(remaining,lot.sealedBags);
   allocation.push(`#${lot.id} × ${count} 袋`);
   remaining-=count;
   if(!remaining)break;
  }
 }
 const target = adjustment?.stock ?? undo?.stock;
 const targetStock = target && byFilling.get(target.id);
 const changedStock = !!target && target.revision !== targetStock?.revision;
 const outbound = adjustment?.mode === 'return' || adjustment?.mode === 'damage';
 const adjustmentLots = outbound && targetStock
  ? inventory.lots.filter(lot => lot.fillingId === targetStock.id && lot.sealedBags > 0) : [];
 const adjustmentLot = adjustmentLots.find(lot => lot.id === adjustment?.lotId);
 const missingAdjustmentLot = !!adjustment?.lotId && !adjustmentLot;
 const quantity = Number(adjustment?.quantity);
 const validQuantity = !!adjustment?.quantity.trim() && Number.isSafeInteger(quantity)
  && (outbound ? quantity >= 1 && quantity <= 9999 : quantity >= 0 && quantity <= 1000000);
 const outboundAvailable = adjustmentLot?.sealedBags ?? target?.sealedBags ?? 0;
 const adjustmentDelta = outbound ? -quantity : quantity-(target?.sealedBags ?? 0);
 const overdrawn = outbound && validQuantity && quantity > outboundAvailable;
 const readyToAdjust = !!adjustment?.stock && !!adjustment.reason.trim() && !!operator.trim()
  && validQuantity && !changedStock && !missingAdjustmentLot && !overdrawn;
 const currentUndo = undo && inventory.movements.find(movement => movement.id === undo.movement.id);
 const blockedUndo = !!undo && (currentUndo?.undoBlockedReason ?? undo.movement.undoBlockedReason);
 const readyToUndo = !!undo && !!undo.reason.trim() && !!operator.trim() && !changedStock && !blockedUndo;
 const receiptLots = inventory.lots.filter(lot => lot.source === 'receipt');
 const scanHint = warehouseScannerLabel ? `请用${warehouseScannerLabel}扫包装条码，或手动输入条码。` : '请扫包装条码，或手动输入条码。';
 const productSearch = productQuery.trim().toUpperCase();
 const linkedElsewhere = new Set(inventory.fillings
  .filter(filling => filling.id !== setup?.filling.id)
  .flatMap(filling => filling.productIds));
 const productChoices = setup ? products.filter(product =>
  (product.is_active || setup.filling.productIds.includes(product.id))
  && !linkedElsewhere.has(product.id)
  && `${product.name} ${product.sku} ${product.category}`.toUpperCase().includes(productSearch)) : [];

 // Mount the form and send its capture change before the next scan can
 // follow the click. Otherwise a package can reach the sales handler.
 function showScanDialog(next:BagOperation|SetupOperation|null) {
  flushSync(()=>setDialog(next));
 }

 function startOperation(kind:BagOperation['kind']) {
  lastScan.current = scannedBarcode?.revision;
  setNotice('');
  setError('');
  showScanDialog({kind, barcode:'', bags:'1'});
 }

 function startSetup(filling?:FillingStock, intake?:BagOperation) {
  lastScan.current = scannedBarcode?.revision;
  setNotice('');
  setError('');
  setProductQuery('');
  const originalBarcodes=filling?.barcodes??[];
  const scanned=normalizeBarcode(intake?.barcode??'');
  const barcodes=scanned&&!originalBarcodes.includes(scanned)?[...originalBarcodes,scanned]:originalBarcodes;
  showScanDialog({
   kind:'setup',
   filling:filling
    ? {id:filling.id, name:filling.name, barcode:filling.barcode, productIds:filling.productIds}
    : {name:'', barcode:scanned, productIds:[]},
   originalBarcodes,barcodes,aliasInput:'',
   intake,
  });
 }

 function startAdjustment(mode:AdjustmentOperation['mode'],stock?:FillingStock) {
  setNotice('');
  setError('');
  setDialog({kind:'adjust',mode,stock:stock??null,quantity:'',reason:''});
 }

 function startUndo(movement:FillingMovement,stock:FillingStock) {
  setNotice('');
  setError('');
  setDialog({kind:'undo',movement,stock,reason:''});
 }

 function closeDialog() {
  if (writing.current) return;
  setError('');
  if(capture)showScanDialog(setup?.intake ?? null);
  else setDialog(null);
 }

 function updateSetup(fields:Partial<FillingInput>) {
  setError('');
  setDialog(current => current?.kind === 'setup'
   ? {...current, filling:{...current.filling, ...fields}} : current);
 }

 function addTypedBarcode() {
  if(!setup)return;
  const code=normalizeBarcode(setup.aliasInput);
  if(!validPackagingBarcode(code)){
   setError('包装条码须为 1～128 个字符，且不能含空格。');
   return;
  }
  setError('');
  setDialog(addPackagingBarcode(setup,code));
 }

 function updateOperation(fields:Partial<Pick<BagOperation, 'barcode'|'bags'|'lotId'>>) {
  setError('');
  setDialog(current => current?.kind === 'receive' || current?.kind === 'open' ? {...current, ...fields} : current);
 }

 function updateAdjustment(fields:Partial<AdjustmentOperation>) {
  setError('');
  setDialog(current => current?.kind === 'adjust' ? {...current,...fields} : current);
 }

 function updateOperator(value:string) {
  setError('');
  setOperator(value);
 }

 async function mutate(request:()=>Promise<FillingInventorySnapshot>, message:string, next:InventoryDialog|null) {
  if (writing.current) return;
  writing.current = true;
  setBusy(true);
  setError('');
  setNotice('');
  try {
   const result = await request();
   onChange(result);
   setDialog(next);
   setNotice(message);
  } catch (error) {
   setError(readableError(error));
  } finally {
   writing.current = false;
   setBusy(false);
  }
 }

 function saveBags() {
  if (!operation || !selectedStock || !validCount || !enoughStock || unavailableLot || crossBatch) return;
  const input = {barcode:normalizeBarcode(operation.barcode),bags,operator:operator.trim()||undefined};
  if (operation.kind === 'receive') {
   void mutate(() => window.steam.receiveFilling(input), `${selectedStock.name}已入库 ${bags} 袋。`, null);
  } else {
   void mutate(
    () => window.steam.openFilling({...input, lotId:openingLot?.id}),
    `${selectedStock.name}已拆 ${bags} 袋。`, null,
   );
  }
 }

 async function lookupSale(){
  if(!review||busy)return;
  setBusy(true);setError('');
  try{
   const sale=await window.steam.reviewFillingSale(review.lotId,Number(review.number));
   setDialog(current=>current===review?{...review,sale}:current);
  }catch(e){setError(readableError(e));}
  finally{setBusy(false);}
 }

 function saveSetup() {
  if (!setup) return;
  const {name,productIds}=setup.filling;
  if(!name.trim()||!productIds.length||setup.aliasInput.trim())return;
  if(!validPackagingBarcode(setupPrimary)){
   setError('主要包装条码须为 1～128 个字符，且不能含空格。');
   return;
  }
  const addBarcodes=setupAliases.filter(code=>!setup.originalBarcodes.includes(code));
  const removeBarcodes=setup.originalBarcodes.filter(code=>code!==setupPrimary&&!setup.barcodes.includes(code));
  void mutate(
   () => window.steam.saveFilling({...setup.filling,barcode:setupPrimary,addBarcodes,removeBarcodes}),
   `已保存${name.trim()}与商品的对应关系。`,
   setup.intake??null,
  );
 }

 function saveAdjustment() {
  if(!adjustment?.stock||!readyToAdjust)return;
  const {stock,mode,reason,lotId}=adjustment;
  const input={fillingId:stock.id,expectedBags:stock.sealedBags,expectedRevision:stock.revision,
   reason:reason.trim(),operator:operator.trim()};
  const request=mode==='stocktake'
   ? ()=>window.steam.adjustFilling({...input,kind:mode,countedBags:quantity})
   : ()=>window.steam.adjustFilling({...input,kind:mode,bags:quantity,lotId});
  const name=targetStock?.name??'馅料';
  const after=stock.sealedBags+adjustmentDelta;
  const message=adjustmentDelta===0
   ? `${name}盘点完成，账实一致，共 ${after} 袋。`
   : `${name}整袋库存已更新为 ${after} 袋。`;
  void mutate(request,message,null);
 }

 function saveUndo() {
  if(!undo||!readyToUndo)return;
  const input={movementId:undo.movement.id,expectedRevision:undo.stock.revision,
   reason:undo.reason.trim(),operator:operator.trim()};
  void mutate(()=>window.steam.undoFillingMovement(input),`已撤销第 ${input.movementId} 笔库存流水。`,null);
 }

 return <section className="filling-inventory" aria-labelledby="filling-inventory-title">
  <div className="filling-inventory-heading">
   <h1 id="filling-inventory-title">馅料库存</h1>
   <div className="filling-actions">
    <button type="button" className="primary" disabled={busy} onClick={() => startOperation('receive')}>扫码入库</button>
    <button type="button" disabled={busy || !inventory.fillings.some(filling => filling.sealedBags > 0)} onClick={() => startOperation('open')}>扫码拆袋</button>
    <button type="button" disabled={busy} onClick={() => startSetup()}>登记馅料</button>
   </div>
  </div>

  {notice && <p className="notice filling-notice" role="status">{notice}</p>}
  <section className="panel filling-panel" aria-labelledby="filling-stock-title">
   <div className="panel-heading filling-panel-heading">
    <h2 id="filling-stock-title">仓库整袋</h2>
    <div className="filling-actions">
     <button type="button" disabled={busy || !inventory.fillings.length}
      onClick={() => startAdjustment('stocktake')}>库存盘点</button>
     <button type="button" disabled={busy || !inventory.fillings.some(filling => filling.sealedBags > 0)}
      onClick={() => startAdjustment('return')}>退货与报损</button>
    </div>
   </div>
   {inventory.fillings.length ? <div className="table-wrap">
    <table className="filling-stock">
     <thead><tr><th scope="col">馅料</th><th scope="col">对应商品</th><th scope="col" className="numeric">剩余整袋</th><th scope="col">操作</th></tr></thead>
     <tbody>{inventory.fillings.map(filling => <tr key={filling.id}>
      <th scope="row" className="filling-row-heading">
       <strong>{filling.name}</strong>
       <code>{filling.barcode}</code>
       {filling.barcodes.length>1 && <details className="filling-stock-aliases">
        <summary>其他包装条码 · {filling.barcodes.length-1}</summary>
        {filling.barcodes.slice(1).map(code => <code key={code}>{code}</code>)}
       </details>}
      </th>
      <td className="filling-product-names">{filling.productIds.map(id => {
       const product = byProduct.get(id);
       return product ? <span key={id}>{productName(product.name)}{!product.is_active && '（已停用）'}</span> : null;
      })}</td>
      <td className={'numeric filling-count'+(filling.sealedBags <= 1 ? ' filling-count-low' : '')+(filling.sealedBags === 0 ? ' filling-count-empty' : '')}>
       <strong>{filling.sealedBags}</strong><span> 袋</span>
       {filling.sealedBags <= 1 && <small>{filling.sealedBags === 0 ? '需要补货' : '库存偏低'}</small>}
      </td>
      <td className="row-actions">
       <button type="button" aria-label={`盘点${filling.name}`} disabled={busy}
        onClick={() => startAdjustment('stocktake',filling)}>盘点</button>
       <button type="button" aria-label={`修改${filling.name}`} disabled={busy} onClick={() => startSetup(filling)}>修改</button>
      </td>
     </tr>)}</tbody>
    </table>
   </div> : <p className="empty">扫一袋馅料的包装条码，登记它对应的商品，再记录入库袋数。</p>}
  </section>

  {receiptLots.length > 0 && <section className="panel filling-panel" aria-labelledby="filling-lots-title">
   <div className="panel-heading"><h2 id="filling-lots-title">到货批次与首卖</h2></div>
   <p className="filling-section-note">一次登记一个批次。首笔销售会关联最近拆袋的到货批次，请核对后再拆下一批。</p>
   <div className="table-wrap">
    <table className="filling-lots">
     <thead><tr><th scope="col">到货批次</th><th scope="col" className="numeric">入库</th><th scope="col" className="numeric">剩余整袋</th><th scope="col">首卖记录</th></tr></thead>
     <tbody>{receiptLots.map(lot => {
      const filling = byFilling.get(lot.fillingId);
      const firstSale = lot.firstSale;
      return <tr key={lot.id}>
       <th scope="row" className="filling-row-heading">
        <strong>{filling?.name}</strong>
        <time dateTime={lot.receivedAt}>{backupTime.format(new Date(lot.receivedAt))} · #{lot.id}</time>
       </th>
       <td className="numeric">{lot.receivedBags} 袋</td>
       <td className="numeric">{lot.sealedBags} 袋</td>
       <td>
        {firstSale ? <div className="filling-first-sale">
         <time dateTime={firstSale.createdAt}>{backupTime.format(new Date(firstSale.createdAt))}</time>
         <small>{productName(firstSale.productName)} · 第 {firstSale.id} 笔</small>
        </div> : lot.needsReview?<><span>待人工核对</span> <button type="button" className="text-button" disabled={busy}
         onClick={()=>{setError('');setDialog({kind:'review',lotId:lot.id,number:''});}}>补录首卖</button></>
        : <span className="muted">{lot.awaitingFirstSale?(lot.hasOpening?'已拆袋 · 待关联销售':'待拆袋'):'—'}</span>}
       </td>
      </tr>;
     })}</tbody>
    </table>
   </div>
  </section>}

  <section className="panel filling-panel" aria-labelledby="filling-movements-title">
   <div className="panel-heading filling-panel-heading">
    <h2 id="filling-movements-title">库存流水</h2>
    {inventory.movements.length > 0 && <span className="muted">最近 {inventory.movements.length} 笔</span>}
   </div>
   {inventory.movements.length ? <div className="table-wrap">
    <table className="filling-movements">
     <thead><tr><th scope="col">时间与操作</th><th scope="col">馅料</th><th scope="col" className="numeric">整袋变动</th><th scope="col">操作人</th><th scope="col">原因</th><th scope="col">更正</th></tr></thead>
     <tbody>{inventory.movements.map(movement => {
      const filling = byFilling.get(movement.fillingId);
      return <tr key={movement.id} data-movement-id={movement.id}>
       <th scope="row" className="filling-row-heading">
        <strong>{movementNames[movement.kind]} · #{movement.id}</strong>
        <time dateTime={movement.createdAt}>{movementTime.format(new Date(movement.createdAt))}</time>
       </th>
       <td>{filling?.name}</td>
       <td className="numeric">
        <strong>{signedBags(movement.delta)}</strong>
        <small>{movement.beforeBags} → {movement.afterBags} 袋</small>
       </td>
       <td className="filling-movement-note">{movement.operator ?? '—'}</td>
       <td className="filling-movement-note">{movement.reason ?? '—'}</td>
       <td className="filling-movement-correction">
        {movement.reversesId!==null ? <span className="muted">原流水 #{movement.reversesId}</span>
         : movement.reversedById!==null ? <span className="muted">已撤销 · #{movement.reversedById}</span>
         : movement.undoBlockedReason ? <small>{movement.undoBlockedReason}</small>
         : filling && <button type="button" aria-label={`撤销第 ${movement.id} 笔库存流水`} disabled={busy}
          onClick={() => startUndo(movement,filling)}>撤销</button>}
       </td>
      </tr>;
     })}</tbody>
    </table>
   </div> : <p className="empty">入库、拆袋、盘点和更正会记录在这里。</p>}
  </section>

  {review&&<Dialog title={`核对批次 #${review.lotId} 的首卖`} onClose={closeDialog}>
   <p className="note">请核对实际用料，只关联已有销售。此操作不会新增流水或扣减库存。</p>
   <label>原销售流水号 <input type="number" min="1" data-initial-focus disabled={busy} value={review.number}
    onChange={e=>{setError('');setDialog({...review,number:e.target.value,sale:undefined});}}/></label>
   {review.sale&&<p className="notice">第 {review.sale.id} 笔 · {movementTime.format(new Date(review.sale.created_at))} · {scannerName(review.sale.scanner_id)}
    <br/>{review.sale.name_snapshot} · {review.sale.sku_snapshot} × {review.sale.quantity} · {money(review.sale.subtotal_cents)}</p>}
   {error&&<p className="error" role="alert">{error}</p>}
   <div className="form-actions">
    <button type="button" disabled={busy} onClick={closeDialog}>取消</button>
    {review.sale?<button type="button" className="primary" disabled={busy} onClick={()=>{
     const sale=review.sale!;
     void mutate(()=>window.steam.confirmFillingSale(review.lotId,sale.id,sale.tx_uid,sale.openingId),`已关联第 ${sale.id} 笔销售。`,null);
    }}>确认关联</button>:<button type="button" className="primary" disabled={busy||!review.number} onClick={()=>void lookupSale()}>查找流水</button>}
   </div>
  </Dialog>}

  {operation && <Dialog inventory title={operation.kind === 'receive' ? '扫码入库' : '扫码拆袋'} onClose={closeDialog}>
   <form className="filling-bags-form" onSubmit={event => event.preventDefault()}>
    <p className="filling-form-instruction" tabIndex={-1} data-initial-focus ref={scanInstruction}>{scanHint}</p>
    <fieldset className="filling-fields" disabled={busy}>
     <label>馅料条码<input name="barcode" value={operation.barcode} maxLength={128} autoComplete="off" spellCheck={false}
      onChange={event => updateOperation({barcode:event.target.value, lotId:undefined})}/></label>
     <label>{operation.kind === 'receive' ? '入库袋数' : '拆袋数量'}<input name="bags" type="number" min={1} max={9999} step={1} value={operation.bags}
      onChange={event => updateOperation({bags:event.target.value})}/></label>
     <OperatorField operator={operator} onChange={updateOperator} />
    </fieldset>
    {selectedStock && <p className="filling-selection"><strong>{selectedStock.name}</strong> · 当前有 {selectedStock.sealedBags} 袋未拆</p>}
    {(openingLots.length > 1 || operation.lotId) && <LotField label="拆袋批次" lots={openingLots} lotId={operation.lotId}
     className="filling-lot-picker" disabled={busy} onChange={lotId=>updateOperation({lotId})}/>}
    {unavailableLot && <p className="error" role="alert">这个批次已无整袋，请重新选择拆袋批次。</p>}
    {crossBatch?<p className="error" role="alert">本次涉及 {allocation.join('、')}。请分批登记，核对首卖后再拆下一批。</p>
     :openingLot&&!unavailableLot&&<p className="note">本次拆袋批次 #{openingLot.id} · 剩 {openingLot.sealedBags} 袋{openingLot.source==='stocktake'?' · 盘盈批次不关联首卖':''}</p>}
    {selectedStock && validCount && !enoughStock && <p className="error" role="alert">拆袋数量超过现有整袋库存，请改一下袋数。</p>}
    {operation.barcode.trim() && !selectedStock && <div className="filling-unregistered">
     <span>这个条码还没登记。</span>
     {operation.kind === 'receive' && <button type="button" disabled={busy} onClick={() => startSetup(undefined, operation)}>登记该条码</button>}
     {operation.kind === 'receive' && inventory.fillings.length>0 && <select aria-label="关联现有馅料" value="" disabled={busy}
      onChange={event => {
       const filling=byFilling.get(Number(event.target.value));
       if(filling)startSetup(filling,operation);
      }}>
      <option value="" disabled>关联现有馅料</option>
      {inventory.fillings.map(filling => <option key={filling.id} value={filling.id}>{filling.name}</option>)}
     </select>}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions">
     <button type="button" disabled={busy} onClick={closeDialog}>取消</button>
     <button type="button" className="primary" onClick={saveBags} disabled={busy || !selectedStock || !validCount || !enoughStock || unavailableLot || crossBatch}>
      {busy ? '正在保存…' : operation.kind === 'receive' ? '确认入库' : '确认拆袋'}
     </button>
    </div>
   </form>
  </Dialog>}

  {setup && <Dialog inventory title={setup.filling.id ? '修改馅料' : '登记馅料'} onClose={closeDialog}>
   <form className="filling-setup-form" onSubmit={event => event.preventDefault()}>
    <p className="filling-form-instruction" tabIndex={-1} data-initial-focus ref={scanInstruction}>{scanHint} 请选择使用这款馅料的商品。</p>
    <fieldset className="filling-fields" disabled={busy}>
     <label>馅料名称<input name="name" value={setup.filling.name} maxLength={80} onChange={event => updateSetup({name:event.target.value})}/></label>
     <label>主要包装条码<input name="barcode" value={setup.filling.barcode} maxLength={128} autoComplete="off" spellCheck={false}
      onChange={event => updateSetup({barcode:event.target.value})}/></label>
    </fieldset>
    <fieldset className="filling-barcode-editor" disabled={busy}>
     <legend>其他包装条码</legend>
     <p className="muted">继续扫码可添加条码，新旧包装共用整袋库存。</p>
     {setupAliases.length>0 && <ul className="filling-aliases">
      {setupAliases.map(code => <li key={code}>
       <code>{code}</code>
       <button type="button" aria-label={`移除包装条码 ${code}`} disabled={code===setup.originalBarcodes[0]}
        title={code===setup.originalBarcodes[0]?'更换主要条码后，原条码会保留。':undefined}
        onClick={() => {
         setError('');
         setDialog(current=>current?.kind==='setup'?{...current,barcodes:current.barcodes.filter(value=>value!==code)}:current);
        }}>移除</button>
      </li>)}
     </ul>}
     <div className="filling-alias-entry">
      <input name="aliasBarcode" aria-label="添加其他包装条码" value={setup.aliasInput}
       maxLength={128} autoComplete="off" spellCheck={false}
       onChange={event => {
        const aliasInput=event.target.value;
        setError('');
        setDialog(current=>current?.kind==='setup'?{...current,aliasInput}:current);
       }}/>
      <button type="button" disabled={!setup.aliasInput.trim()} onClick={addTypedBarcode}>添加条码</button>
     </div>
    </fieldset>
    <fieldset className="filling-product-picker" disabled={busy}>
     <legend>对应商品</legend>
     <input aria-label="搜索对应商品" placeholder="搜索商品名称或条码" value={productQuery} onChange={event => setProductQuery(event.target.value)}/>
     <div className="filling-product-choices">{productChoices.length ? productChoices.map(product =>
      <label key={product.id}><input type="checkbox" value={product.id} checked={setup.filling.productIds.includes(product.id)} onChange={event => updateSetup({
       productIds:event.target.checked
        ? [...setup.filling.productIds, product.id] : setup.filling.productIds.filter(id => id !== product.id),
      })}/><span>{productName(product.name)}{!product.is_active && '（已停用）'}</span><code>{product.sku}</code></label>
     ) : <p className="muted">没有可选商品。</p>}</div>
     <p className="muted">已选 {setup.filling.productIds.length} 款商品</p>
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions">
     <button type="button" disabled={busy} onClick={closeDialog}>取消</button>
     <button type="button" className="primary" onClick={saveSetup}
      disabled={busy || !setup.filling.name.trim() || !setupPrimary || !setup.filling.productIds.length || !!setup.aliasInput.trim()}>
      {busy ? '正在保存…' : '保存馅料'}
     </button>
    </div>
   </form>
  </Dialog>}

  {adjustment && <Dialog title={outbound?'退货与报损':'库存盘点'} onClose={closeDialog}>
   <form className="filling-adjustment-form" onSubmit={event => event.preventDefault()}>
    <p className="filling-form-instruction">{outbound?'记录已经退回供应商或报废的整袋馅料。':'只数架上未开封的整袋。实际没货时填写 0。'}</p>
    <fieldset className="filling-fields" disabled={busy}>
     <label>馅料
      <select name="fillingId" value={adjustment.stock?.id??''} data-initial-focus={!adjustment.stock||undefined}
       onChange={event => updateAdjustment({stock:byFilling.get(Number(event.target.value))??null,quantity:'',lotId:undefined})}>
       <option value="" disabled>请选择馅料</option>
       {inventory.fillings.map(filling => <option key={filling.id} value={filling.id}>{filling.name}</option>)}
      </select>
     </label>
     {outbound && <label>调整类型
      <select name="kind" value={adjustment.mode}
       onChange={event => updateAdjustment({mode:event.target.value==='damage'?'damage':'return'})}>
       <option value="return">退给供应商</option><option value="damage">破损报废</option>
      </select>
     </label>}
     <label>{outbound?'减少袋数':'实际整袋数'}
      <input name={outbound?'bags':'countedBags'} type="number" inputMode="numeric" step={1}
       min={outbound?1:0} max={outbound?9999:1000000} value={adjustment.quantity}
       data-initial-focus={!!adjustment.stock||undefined}
       onChange={event => updateAdjustment({quantity:event.target.value})}/>
     </label>
     {(adjustmentLots.length>1||adjustment.lotId) && <LotField label="调整批次" lots={adjustmentLots} lotId={adjustment.lotId}
      onChange={lotId => updateAdjustment({lotId})}/>}
     <OperatorField operator={operator} onChange={updateOperator} required/>
     <label className="filling-form-wide">原因
      <input name="reason" required maxLength={240} value={adjustment.reason}
       placeholder={adjustment.mode==='stocktake'?'例如例行盘点':adjustment.mode==='damage'?'例如包装破损':'例如发错品项'}
       onChange={event => updateAdjustment({reason:event.target.value})}/>
     </label>
    </fieldset>
    {target && <div className="filling-difference" aria-live="polite">
     <div><span>账面整袋</span><strong>{target.sealedBags} 袋</strong></div>
     <div><span>调整后整袋</span><strong>{validQuantity&&!overdrawn?`${target.sealedBags+adjustmentDelta} 袋`:'—'}</strong></div>
     <div><span>差异</span><strong>{validQuantity?signedBags(adjustmentDelta):'—'}</strong></div>
    </div>}
    {changedStock && <p className="error" role="alert">整袋库存已有变动，请重新核对。
     <button type="button" disabled={busy||!targetStock} onClick={() => updateAdjustment({
      stock:targetStock??null,quantity:'',lotId:undefined,
     })}>重新读取</button>
    </p>}
    {overdrawn && <p className="error" role="alert">最多可减少 {outboundAvailable} 袋，请核对数量。</p>}
    {missingAdjustmentLot && <p className="error" role="alert">这个批次已无整袋，请重新选择。</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions">
     <button type="button" disabled={busy} onClick={closeDialog}>取消</button>
     <button type="button" className="primary" disabled={busy||!readyToAdjust} onClick={saveAdjustment}>
      {busy?'正在保存…':outbound?'确认调整':'确认盘点'}
     </button>
    </div>
   </form>
  </Dialog>}

  {undo && <Dialog title="撤销库存流水" onClose={closeDialog}>
   <form className="filling-undo-form" onSubmit={event => event.preventDefault()}>
    <p className="filling-form-instruction">
     第 {undo.movement.id} 笔 · {targetStock?.name} · {movementNames[undo.movement.kind]} · {signedBags(undo.movement.delta)}
    </p>
    <p className="filling-form-instruction">撤销会追加一笔反向流水，并保留原记录。</p>
    <fieldset className="filling-fields" disabled={busy}>
     <OperatorField operator={operator} onChange={updateOperator} required/>
     <label>撤销原因<input name="reason" required maxLength={240} value={undo.reason} data-initial-focus
      onChange={event => {setError('');setDialog({...undo,reason:event.target.value});}}/></label>
    </fieldset>
    <div className="filling-difference">
     <div><span>账面整袋</span><strong>{undo.stock.sealedBags} 袋</strong></div>
     <div><span>撤销后整袋</span><strong>{undo.stock.sealedBags-undo.movement.delta} 袋</strong></div>
     <div><span>差异</span><strong>{signedBags(-undo.movement.delta)}</strong></div>
    </div>
    {changedStock && <p className="error" role="alert">整袋库存已有变动，请重新核对。
     <button type="button" disabled={busy||!targetStock||!currentUndo} onClick={() => {
      if(!targetStock||!currentUndo)return;
      setError('');
      setDialog({...undo,stock:targetStock,movement:currentUndo});
     }}>重新读取</button>
    </p>}
    {blockedUndo && <p className="error" role="alert">{blockedUndo}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions">
     <button type="button" disabled={busy} onClick={closeDialog}>取消</button>
     <button type="button" className="primary" disabled={busy||!readyToUndo} onClick={saveUndo}>
      {busy?'正在保存…':'确认撤销'}
     </button>
    </div>
   </form>
  </Dialog>}
 </section>;
}

function OperatorField({operator,onChange,required=false}:{operator:string;onChange:(value:string)=>void;required?:boolean}) {
 return <label>{required?'操作人':'操作人（选填）'}
  <input name="operator" required={required} maxLength={80} value={operator}
   onChange={event => onChange(event.target.value)}/>
 </label>;
}

function LotField({label,lots,lotId,className,disabled,onChange}:{
 label:string;lots:FillingLot[];lotId?:number;className?:string;disabled?:boolean;onChange:(lotId:number|undefined)=>void;
}) {
 return <label className={className}>{label}
  <select name="lotId" value={lotId??''} disabled={disabled} onChange={event => onChange(event.target.value?Number(event.target.value):undefined)}>
   <option value="">按入库顺序</option>
   {lotId&&!lots.some(lot => lot.id===lotId)&&<option value={lotId} disabled>#{lotId} · 已无整袋</option>}
   {lots.map(lot => <option key={lot.id} value={lot.id}>
    {backupTime.format(new Date(lot.receivedAt))} · #{lot.id} · 剩 {lot.sealedBags} 袋{lot.source==='stocktake'?' · 盘点':''}
   </option>)}
  </select>
 </label>;
}
