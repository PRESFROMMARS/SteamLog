/** Real-window acceptance on a disposable ledger. */
import {app,dialog,Notification,type BrowserWindow,type MessageBoxOptions} from 'electron';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {Snapshot,SystemInfo} from './types';
import {WinRawScannerService} from './win-raw-scanner';

const cache=path.resolve('.cache');
fs.mkdirSync(cache,{recursive:true});
const root=fs.mkdtempSync(path.join(cache,'filling-inventory-ui-'));
process.env.STEAMLOG_TEST_DATA=root;

// Keep keyboard fallback available on Windows when this hardware-free test runs there.
WinRawScannerService.prototype.start=()=>{};
Notification.isSupported=()=>false;

const showMessageBox=dialog.showMessageBox.bind(dialog);
dialog.showMessageBox=((...args:Parameters<typeof showMessageBox>)=>{
 const options=args.at(-1) as MessageBoxOptions;
 if(options.message==='确认恢复这个备份？')return Promise.resolve({response:1,checkboxChecked:false});
 return showMessageBox(...args);
}) as typeof dialog.showMessageBox;

const deadline=setTimeout(()=>{console.error('Filling inventory UI timed out');app.exit(1);},45_000);
app.once('browser-window-created',(_event,window)=>{
 void acceptance(window).catch(error=>{console.error(error);app.exit(1);});
});

async function acceptance(window:BrowserWindow){
 await once(window.webContents,'did-finish-load');
 window.focus();
 const evaluate=<T>(source:string)=>window.webContents.executeJavaScript(source) as Promise<T>;
 let focusLosses=0;
 window.on('blur',()=>{focusLosses++;});
 const snapshot=()=>evaluate<Snapshot>('window.steam.snapshot()');
 const inventory=async()=>(await snapshot()).fillingInventory;
 const scan=(channel:'SCANNER_1'|'SCANNER_2',barcode:string)=>
  evaluate(`window.steam.scan(${JSON.stringify(channel)},${JSON.stringify(barcode)},'manual')`);
 const saleScan=(barcode:string)=>scan('SCANNER_1',barcode);
 const warehouseScan=(barcode:string)=>scan('SCANNER_2',barcode);
 const keyScan=(barcode:string)=>evaluate(`(()=>{
  document.activeElement.blur();
  for(const key of ${JSON.stringify([...barcode,'Enter'])}){
   document.body.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  }
 })()`);
 const waitFor=async(condition:string)=>{
  for(let attempt=0;attempt<100;attempt++){
   if(await evaluate<boolean>(condition))return;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  const state=await evaluate(`({
   focused:document.hasFocus(), modal:!!document.querySelector('dialog[open]'),
   barcode:document.querySelector('.filling-bags-form [name=barcode]')?.value,
   alerts:[...document.querySelectorAll('dialog[open] [role=alert]')].map(a=>a.textContent),
   bags:document.querySelector('.filling-bags-form [name=bags]')?.value,
   active:document.activeElement?.getAttribute('name'), lastScan:window.inventoryTestEvent
  })`);
  throw Error(`UI condition not reached: ${condition} ${JSON.stringify({nativeFocus:window.isFocused(),focusLosses,state})}`);
 };
 // A DOM input can remain active while the native window is in the
 // background. Only initiate simulated keyboard input in the foreground.
 const foreground=async()=>{
  // During a macOS app switch, focusing a window alone may leave its
  // application inactive. Activate the test app before touching the field.
  if(!window.isFocused()||!await evaluate<boolean>('document.hasFocus()')){
   if(process.platform==='darwin')app.focus();
   window.focus();
  }
  await waitFor('document.hasFocus()');
  assert(window.isFocused(),'Inventory test window lost focus before input');
 };
 const click=async(label:string,scope='button')=>{
  const control=`[...document.querySelectorAll(${JSON.stringify(scope)})].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled)`;
  await waitFor(`!!(${control})`);
  await evaluate(`${control}.click()`);
 };
 const edit=(selector:string,value:string)=>evaluate(`(()=>{
  const input=document.querySelector(${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
  input.dispatchEvent(new Event('input',{bubbles:true}));
 })()`);
 const select=(selector:string,value:string)=>evaluate(`(()=>{
  const input=document.querySelector(${JSON.stringify(selector)});
  input.value=${JSON.stringify(value)};
  input.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
 const openDialogAlert=(message:string)=>`[...document.querySelectorAll('dialog[open] [role=alert]')].some(
  alert=>alert.textContent.includes(${JSON.stringify(message)}))`;

 const initial=await snapshot();
 const product=initial.products.find(item=>item.sku==='B001');
 assert(product);
 assert.equal((await evaluate<{warehouseScanner:string}>('window.steam.rawInputInfo()')).warehouseScanner,'SCANNER_2');
 const barcode='6901234567893';
 const barcodeField='.filling-bags-form [name=barcode]';
 await evaluate(`window.steam.onEvent(e=>{
  if(e.scannerId)window.inventoryTestEvent={id:e.scannerId,code:e.code,message:e.message};
 });true`);
 const startBagOperation=async(action:'入库'|'拆袋',enter:(code:string)=>Promise<unknown>,code=barcode)=>{
  await click(`扫码${action}`);
  // Inventory scans are deliberately rejected outside a focused modal.
  // Mounting the React form can precede showModal and native activation.
  await waitFor(`!!document.querySelector('dialog[open] ${barcodeField}:enabled')`);
  await foreground();
  await enter(code);
  await waitFor(`document.querySelector('${barcodeField}')?.value===${JSON.stringify(code)}`);
 };
 const confirmBags=async(action:'入库'|'拆袋',bags:number)=>{
  await edit('.filling-bags-form [name=bags]',String(bags));
  await click(`确认${action}`,'.filling-bags-form button');
  await waitFor("!document.querySelector('.filling-bags-form')");
 };

 await saleScan('B001');
 const beforeReceipt=(await snapshot()).recent[0];
 assert.equal(beforeReceipt.sku_snapshot,'B001');
 await click('馅料库存','nav button');
 await startBagOperation('入库',warehouseScan);
 await click('登记该条码','.filling-bags-form button');
 await waitFor(`document.querySelector('.filling-setup-form [name=barcode]')?.value===${JSON.stringify(barcode)}`);
 await edit('.filling-setup-form [name=name]','鲜肉馅');
 await evaluate(`document.querySelector('.filling-setup-form input[value="${product.id}"]').click()`);
 await click('保存馅料','.filling-setup-form button');
 await waitFor(`document.querySelector('${barcodeField}')?.value===${JSON.stringify(barcode)}`);
 assert.deepEqual((await inventory()).fillings[0].productIds,[product.id]);
 assert.deepEqual((await inventory()).alerts.map(alert=>alert.level),[0]);
 await edit('.filling-bags-form [name=bags]','4');
 const receiptDraft=()=>evaluate<boolean>(`document.querySelector('${barcodeField}')?.value===${JSON.stringify(barcode)}
  && document.querySelector('.filling-bags-form [name=bags]')?.value==='4'`);
 await saleScan('NOT-A-SALE');
 await waitFor(openDialogAlert('未识别条码'));
 assert(await receiptDraft());
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),[beforeReceipt.id]);
 await saleScan('B002');
 const counterWhileReceiving=(await snapshot()).recent[0];
 assert.equal(counterWhileReceiving.sku_snapshot,'B002');
 assert.equal(counterWhileReceiving.scanner_id,'SCANNER_1');
 assert.equal(counterWhileReceiving.tx_type,'SALE');
 assert(await receiptDraft());
 await warehouseScan('B001');
 await waitFor(openDialogAlert('正在处理库存'));
 assert(await receiptDraft());
 // Real character events reach the input before the terminating key identifies the scan.
 const bagsField='.filling-bags-form [name=bags]';
 for(const [code,suffix] of [['B001','Enter'],['12345678','Tab']]){
  await foreground();
  await evaluate(`document.querySelector('${bagsField}').focus()`);
  await waitFor(`document.hasFocus()&&document.activeElement===document.querySelector('${bagsField}')`);
  for(const keyCode of [...code,suffix]){
   window.webContents.sendInputEvent({type:'keyDown',keyCode});
   if(keyCode.length===1)window.webContents.sendInputEvent({type:'char',keyCode});
   window.webContents.sendInputEvent({type:'keyUp',keyCode});
  }
  await waitFor(openDialogAlert('输入框中的键盘扫码未记账'));
  assert(await receiptDraft());
  await evaluate("[...document.querySelectorAll('dialog .scan-status-bar .error')].find(e=>e.textContent.includes('键盘扫码未记账')).querySelector('button').click()");
 }
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),[counterWhileReceiving.id,beforeReceipt.id]);
 await click('确认入库','.filling-bags-form button');
 await waitFor("!document.querySelector('.filling-bags-form')");

 let stock=await inventory();
 const fillingId=stock.fillings[0].id;
 const receiptLotId=stock.lots[0].id;
 assert.equal(stock.fillings[0].sealedBags,4);
 assert.equal(stock.lots.length,1);
 assert.equal(stock.lots[0].receivedBags,4);
 assert.equal(stock.lots[0].firstSale,null);
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),[counterWhileReceiving.id,beforeReceipt.id]);
 await waitFor("document.querySelector('.filling-lots')?.textContent.includes('待拆袋')");
 assert.equal(await evaluate("[...document.querySelectorAll('.filling-lots button')].some(button=>['准备首卖','切换首卖','取消等待'].includes(button.textContent.trim()))"),false);
 await click('今日看板','nav button');
 await saleScan('B002');
 await saleScan('MOD-GIFT');
 await saleScan('B001');
 assert.equal((await inventory()).lots[0].firstSale,null);

 await waitFor("document.querySelector('.last-scan .scan-label')?.textContent==='赠送'");
 await saleScan('B001');
 assert.equal((await inventory()).lots[0].firstSale,null);
 await click('馅料库存','nav button');
 await startBagOperation('拆袋',warehouseScan);
 await confirmBags('拆袋',1);
 await waitFor("document.querySelector('.filling-lots')?.textContent.includes('已拆袋 · 待关联销售')");
 await click('今日看板','nav button');
 await keyScan('B001');
 await waitFor("document.querySelector('.last-scan .scan-label')?.textContent==='刚刚扫入'");
 const afterSale=await snapshot();
 const firstSale=afterSale.fillingInventory.lots[0].firstSale;
 assert(firstSale);
 assert.equal(firstSale.id,afterSale.recent[0].id);
 assert.equal(afterSale.recent[0].scanner_id,'KEYBOARD');
 assert.equal(firstSale.createdAt,afterSale.recent[0].created_at);
 assert.equal(firstSale.productName,product.name);
 assert.equal(afterSale.fillingInventory.lots[0].sealedBags,3);
 assert.equal(afterSale.fillingInventory.fillings[0].sealedBags,3);
 await saleScan('B001');
 assert.deepEqual((await inventory()).lots[0].firstSale,firstSale);

 await click('按原流水退款');
 const refundSearch='dialog[open] input[type=search]';
 await waitFor(`!!document.querySelector(${JSON.stringify(refundSearch)})`);
 await edit(refundSearch,'鲜肉');
 await evaluate(`document.querySelector(${JSON.stringify(refundSearch)}).focus()`);
 const editorScan=(prefix:boolean)=>evaluate<boolean[]>(`(()=>{
  const editor=document.querySelector(${JSON.stringify(refundSearch)});
  return ${JSON.stringify(prefix?['F9',...'B001','Enter']:[...'B001','Enter'])}.map(key=>
   !editor.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})));
 })()`);
 const salesBeforeRefundSearch=(await snapshot()).recent.map(row=>row.id);
 const plainKeys=await editorScan(false);
 assert.equal(plainKeys.at(-1),true);
 await waitFor(openDialogAlert('未记账'));
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),salesBeforeRefundSearch);
 const prefixedKeys=await editorScan(true);
 assert(prefixedKeys.every(Boolean));
 await waitFor(openDialogAlert('先确认或取消'));
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),salesBeforeRefundSearch);
 await saleScan('B001');
 const salesWhileSearching=(await snapshot()).recent;
 assert.deepEqual(salesWhileSearching.slice(1).map(row=>row.id),salesBeforeRefundSearch);
 assert.equal(salesWhileSearching[0].scanner_id,'SCANNER_1');
 assert.equal(salesWhileSearching[0].sku_snapshot,'B001');
 assert.equal(salesWhileSearching[0].tx_type,'SALE');
 assert.equal(await evaluate(`document.querySelector(${JSON.stringify(refundSearch)}).value`),'鲜肉');
 await click('取消','dialog[open] button');
 await waitFor(`!document.querySelector(${JSON.stringify(refundSearch)})`);

 await click('馅料库存','nav button');
 await waitFor(`document.querySelector('.filling-lots')?.textContent.includes('第 ${firstSale.id} 笔')`);
 await startBagOperation('拆袋',keyScan);
 await confirmBags('拆袋',2);
 stock=await inventory();
 assert.equal(stock.fillings[0].sealedBags,1);
 assert.equal(stock.lots[0].sealedBags,1);
 assert(stock.alerts.some(alert=>alert.level===1));

 const auditOperator='早班店员';
 const adjustmentForm='.filling-adjustment-form';
 await click('库存盘点');
 await waitFor(`!!document.querySelector('${adjustmentForm} [name=fillingId]')`);
 await select(`${adjustmentForm} [name=fillingId]`,String(fillingId));
 await edit(`${adjustmentForm} [name=countedBags]`,'3');
 await edit(`${adjustmentForm} [name=operator]`,auditOperator);
 await edit(`${adjustmentForm} [name=reason]`,'开店盘点');
 assert.deepEqual(await evaluate(`[...document.querySelectorAll('${adjustmentForm} .filling-difference strong')].map(n=>n.textContent)`),
  ['1 袋','3 袋','+2 袋']);
 await click('确认盘点',`${adjustmentForm} button`);
 await waitFor(`!document.querySelector('${adjustmentForm}')`);
 stock=await inventory();
 const stocktake=stock.movements[0];
 assert.equal(stocktake.kind,'stocktake');
 assert.equal(stocktake.beforeBags,1);
 assert.equal(stocktake.afterBags,3);
 assert.equal(stocktake.delta,2);
 assert.equal(stocktake.operator,auditOperator);
 assert.equal(stocktake.reason,'开店盘点');
 assert.equal(stock.fillings[0].sealedBags,3);
 assert(stock.lots.some(lot=>lot.source==='stocktake'&&!lot.awaitingFirstSale));
 const stocktakeRow=`.filling-movements [data-movement-id="${stocktake.id}"]`;
 await waitFor(`document.querySelector(${JSON.stringify(stocktakeRow)})?.textContent.includes('开店盘点')`);
 await click('撤销',`${stocktakeRow} button`);
 const undoForm='.filling-undo-form';
 await waitFor(`!!document.querySelector('${undoForm} [name=reason]')`);
 assert.equal(await evaluate(`document.querySelector('${undoForm} [name=operator]').value`),auditOperator);
 await edit(`${undoForm} [name=reason]`,'盘错货架');
 await click('确认撤销',`${undoForm} button`);
 await waitFor(`!document.querySelector('${undoForm}')`);
 stock=await inventory();
 assert.equal(stock.fillings[0].sealedBags,1);
 const reversal=stock.movements[0];
 assert.equal(reversal.kind,'reversal');
 assert.equal(reversal.delta,-2);
 assert.equal(reversal.reversesId,stocktake.id);
 assert.equal(reversal.reason,'盘错货架');
 assert.equal(stock.movements.find(item=>item.id===stocktake.id)?.reversedById,reversal.id);
 await waitFor(`document.querySelector(${JSON.stringify(stocktakeRow)})?.textContent.includes('已撤销')`);

 await click('今日看板','nav button');
 await waitFor("[...document.querySelectorAll('.filling-stock-warning')].some(b=>b.textContent.includes('鲜肉馅')&&b.textContent.includes('1 袋'))");

 await evaluate('window.steam.backupNow()');
 const backedUpMovements=(await inventory()).movements;
 const backup=(await evaluate<SystemInfo>('window.steam.systemInfo()')).backups.find(item=>item.trigger==='manual');
 assert(backup);
 await click('馅料库存','nav button');
 await startBagOperation('拆袋',warehouseScan);
 await confirmBags('拆袋',1);
 assert.equal((await inventory()).fillings[0].sealedBags,0);
 assert((await inventory()).alerts.some(alert=>alert.level===0));
 await click('今日看板','nav button');
 const zeroWarning="[...document.querySelectorAll('.filling-stock-warning')].some(b=>b.textContent.includes('鲜肉馅')&&b.textContent.includes('0 袋')&&b.textContent.includes('补货'))";
 await waitFor(zeroWarning);

 assert.equal(await evaluate(`window.steam.restoreBackup(${JSON.stringify(backup.filename)})`),true);
 stock=await inventory();
 assert.equal(stock.fillings[0].sealedBags,1);
 assert.deepEqual(stock.lots.find(lot=>lot.id===receiptLotId)?.firstSale,firstSale);
 assert.deepEqual(stock.movements,backedUpMovements);
 assert(!stock.alerts.some(alert=>alert.level===0));
 await waitFor(`!(${zeroWarning})`);

 await click('馅料库存','nav button');
 const replacement='6901234567894';
 const anotherPackage='PORK/2026.01+X';
 await click('修改','.filling-stock button');
 await edit('.filling-setup-form [name=barcode]',replacement);
 await edit('.filling-setup-form [name=aliasBarcode]',anotherPackage);
 await click('添加条码','.filling-setup-form button');
 await click('保存馅料','.filling-setup-form button');
 await waitFor("!document.querySelector('.filling-setup-form')");
 assert.equal((await inventory()).fillings[0].barcode,replacement);
 assert.deepEqual((await inventory()).fillings[0].barcodes,[replacement,barcode,anotherPackage]);
 // Send the scan in the click's own turn. Waiting for the form before
 // sending the scan would hide a race with the sales channel.
 const beforeImmediate=(await snapshot()).recent.map(row=>row.id);
 for(const [action,code] of [['入库',barcode],['拆袋',replacement],['入库',anotherPackage]]){
  await waitFor("!document.querySelector('dialog[open]')");
  await foreground();
  await evaluate(`(()=>{
   const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='扫码${action}'&&!b.disabled);
   button.click();
   return window.steam.scan('SCANNER_2',${JSON.stringify(code)},'manual');
  })()`);
  await waitFor(`document.querySelector('dialog[open] ${barcodeField}')?.value===${JSON.stringify(code)}`);
  assert.equal(await evaluate("window.inventoryTestEvent.code"),'FILLING_BARCODE_CAPTURED');
  await click('取消','dialog .filling-bags-form button');
  await waitFor("!document.querySelector('.filling-bags-form')");
 }
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),beforeImmediate);
 assert.equal((await inventory()).fillings[0].sealedBags,1);
 await startBagOperation('入库',warehouseScan,barcode);
 await confirmBags('入库',2);
 await startBagOperation('拆袋',keyScan,replacement);
 await confirmBags('拆袋',1);
 await startBagOperation('拆袋',keyScan,anotherPackage);
 await confirmBags('拆袋',1);
 stock=await inventory();
 assert.equal(stock.fillings.length,1);
 assert.equal(stock.fillings[0].sealedBags,1);
 const unregisteredPackage='6901234567896';
 await startBagOperation('入库',warehouseScan,unregisteredPackage);
 await edit('.filling-bags-form [name=bags]','2');
 await select('.filling-bags-form select[aria-label="关联现有馅料"]',String(fillingId));
 await click('保存馅料','.filling-setup-form button');
 await waitFor(`document.querySelector('${barcodeField}')?.value===${JSON.stringify(unregisteredPackage)}
  && document.querySelector('.filling-bags-form [name=bags]')?.value==='2'`);
 await confirmBags('入库',2);
 stock=await inventory();
 assert.equal(stock.fillings.length,1);
 assert.equal(stock.fillings[0].sealedBags,3);
 assert(stock.fillings[0].barcodes.includes(unregisteredPackage));
 const emptyProduct=initial.products.find(item=>item.sku==='B002')!;
 await click('登记馅料');
 await edit('.filling-setup-form [name=barcode]','EMPTY/2026');
 await edit('.filling-setup-form [name=name]','未到货馅料');
 await evaluate(`document.querySelector('.filling-setup-form input[value="${emptyProduct.id}"]').click()`);
 await click('保存馅料','.filling-setup-form button');
 await click('今日看板','nav button');
 await waitFor("document.querySelector('.filling-stock-warning')?.textContent.includes('未到货馅料整袋库存为 0 袋')");
 await click('馅料库存','nav button');
 window.setSize(960,720);
 await waitFor('innerWidth<=960 && document.documentElement.scrollWidth<=innerWidth');
 fs.writeFileSync(path.join(root,'filling-inventory-small.png'),(await window.webContents.capturePage()).toPNG());
 // A short registered code can arrive much slower than a normal scanner.
 for(const sku of ['7','96'])await evaluate(`window.steam.saveProduct({name:'短码',sku:'${sku}',category:'测试',price:'1',sort_order:55,is_active:1})`);
 await waitFor("!!document.querySelector('.filling-inventory')||!!document.querySelector('.filling-lots')");
 const focusBags=async()=>{
  await waitFor(`!!document.querySelector('dialog[open] ${bagsField}:enabled')`);
  await foreground();
  // Model the operator touching this field. Programmatic focus alone
  // leaves the previous scanner's trailing-key suppression active.
  await evaluate(`(()=>{
   const input=document.querySelector('${bagsField}');
   input.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
   input.focus();
  })()`);
  await waitFor(`document.hasFocus()&&document.activeElement===document.querySelector('${bagsField}')`);
 };
 const sendKey=(keyCode:string)=>{
   window.webContents.sendInputEvent({type:'keyDown',keyCode});
   if(keyCode.length===1)window.webContents.sendInputEvent({type:'char',keyCode});
   window.webContents.sendInputEvent({type:'keyUp',keyCode});
 };
 const originalBags=`document.querySelector('${bagsField}')?.value==='1'`;
 const guardedEntry=async(code:string,terminator:string,delay=125)=>{
  for(let attempt=0;attempt<2;attempt++){
   await focusBags();
   const epoch=focusLosses;
   for(const key of [...code,terminator]){
    if(!window.isFocused()||epoch!==focusLosses)break;
    sendKey(key);
    if(key!==terminator&&delay)await new Promise(resolve=>setTimeout(resolve,delay));
   }
   if(epoch===focusLosses&&window.isFocused()){
    await waitFor("!!document.querySelector('dialog .keyboard-draft')||!document.hasFocus()");
    if(epoch===focusLosses&&window.isFocused()){
     assert(await evaluate<boolean>(originalBags));
     return;
    }
   }
   // Only a real OS focus change can interrupt this trial. Assert rollback
   // before allowing the same complete scan again. No timeout is retried.
   assert(focusLosses>epoch);
   await waitFor(`${originalBags}&&!document.querySelector('dialog .keyboard-draft')`);
   console.log(`Interrupted ${code}, verified rollback before foreground rescan`);
  }
  throw Error(`Repeated window focus loss during ${code}`);
 };
 const recordedBefore=(await snapshot()).recent.map(row=>row.id);
 await click('扫码入库');
 await guardedEntry('7','Enter');
 await click('保留原值','dialog .keyboard-draft button');
 // The numeric guard must already know the saved SKU and package alias
 // before the next full snapshot, even for a single digit and Enter.
 await evaluate("window.steam.saveProduct({name:'新短码',sku:'8',category:'测试',price:'1',sort_order:56,is_active:1})");
 await guardedEntry('8','Enter',0);
 await click('保留原值','dialog .keyboard-draft button');
 // A programmatic focus change inside a still-active window can occur
 // between the digit and the scanner's delayed Enter or Tab.
 for(const move of ['blur','focus']){
  await focusBags();
  sendKey('8');
  await waitFor(`document.querySelector('${bagsField}').value==='18'`);
  await evaluate(`(()=>{
   const field=document.querySelector('${bagsField}');
   ${move==='blur'?'field.blur()':"document.querySelector('dialog [data-initial-focus]').focus()"};
   field.focus();
  })()`);
  await waitFor(originalBags);
  await new Promise(resolve=>setTimeout(resolve,250));
  sendKey(move==='blur'?'Enter':'Tab');
  await waitFor(openDialogAlert('疑似扫码的数字已还原'));
  assert(await evaluate<boolean>(originalBags));
  assert.equal(await evaluate("!!document.querySelector('dialog .keyboard-draft')"),false);
 }
 // Verify the next manual entry starts with the original count even
 // when the native window lost focus after the rollback above.
 window.blur();
 await waitFor('!document.hasFocus()');
 assert(!window.isFocused());
 assert(await evaluate<boolean>(originalBags));
 // A deliberate click to finish an ordinary manual count keeps it.
 await focusBags();
 assert(await evaluate<boolean>(originalBags));
 sendKey('8');
 await waitFor(`document.querySelector('${bagsField}').value==='18'`);
 await evaluate(`(()=>{
  const next=document.querySelector('dialog [data-initial-focus]');
  next.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
  next.focus();
 })()`);
 assert.equal(await evaluate("document.querySelector('dialog input[name=bags]').value"),'18');
 await evaluate("document.querySelector('dialog .icon-button').click()");
 await waitFor("!document.querySelector('dialog[open]')");
 await click('扫码入库');
 await evaluate(`window.steam.saveFilling({id:${fillingId},name:'鲜肉馅',barcode:'${replacement}',productIds:[${product.id}],addBarcodes:['6']})`);
 await guardedEntry('6','Tab',0);
 await click('保留原值','dialog .keyboard-draft button');
 // Interrupt a registered code both before and after the last digit.
 // Sending its delayed Tab must not apply the digits or submit a receipt.
 for(const partial of ['9','96']){
  await focusBags();
  for(const digit of partial)sendKey(digit);
  await waitFor(`document.querySelector('${bagsField}').value==='1${partial}'`);
  await evaluate("window.dispatchEvent(new Event('blur'))");
  await waitFor(originalBags);
  await waitFor(openDialogAlert('疑似扫码的数字已还原'));
  sendKey('Tab');
  assert(await evaluate<boolean>(originalBags));
  assert.equal(await evaluate("!!document.querySelector('dialog .keyboard-draft')"),false);
 }
 await guardedEntry('96','Tab');
 const position=await evaluate<{x:number;y:number}>(`(()=>{
  const rect=document.querySelector('dialog .keyboard-draft button').getBoundingClientRect();
  return {x:Math.round(rect.x+10),y:Math.round(rect.top+rect.height/2)};
 })()`);
 for(const type of ['mouseMove','mouseDown','mouseUp'] as const){
  window.webContents.sendInputEvent({type,...position,button:'left',clickCount:1});
 }
 await waitFor(`document.querySelector('${bagsField}').value==='196'`);
 await evaluate("document.querySelector('dialog .icon-button').click()");
 await click('备份与设置','nav button');
 await waitFor("!!document.querySelector('.numeric-guard input')");
 await evaluate("document.querySelector('.numeric-guard input').click()");
 await waitFor("localStorage.getItem('steamlog.strictNumericInput')==='1'");
 await click('馅料库存','nav button');
 await click('扫码入库');
 await guardedEntry('54','Tab');
 await click('保留原值','dialog .keyboard-draft button');
 await guardedEntry('3','Enter');
 assert.deepEqual((await snapshot()).recent.map(row=>row.id),recordedBefore);
 await evaluate("document.querySelector('dialog .icon-button').click()");
 clearTimeout(deadline);
 console.log('PASS filling inventory UI: isolated scanners, keyboard refund-dialog guard, automatic first sale, stocktake/reversal, alerts, backup restore, and shared stock after changing the package barcode.');
 console.log(`Acceptance data: ${root}`);
 app.quit();
}

require('./main');
