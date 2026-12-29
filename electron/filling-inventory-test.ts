import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Ledger,LEDGER_SCHEMA_VERSION} from './database';
import {validateBackup} from './backup';
import {clearTransactions} from './demo';
import {
 adjustFilling,
 confirmFillingSale,
 reviewFillingSale,
 fillingInventory,
 isKnownFillingBarcode,
 openFilling,
 receiveFilling,
 saveFilling,
 undoFillingMovement
} from './filling-inventory';

const ledger=new Ledger(':memory:');
const db=ledger.db;
const bun=ledger.product('B001')!;
const smallBun=ledger.product('B002')!;
const otherProduct=ledger.product('S001')!;
const barcode='095678901234';
const at=(seconds:number)=>new Date(Date.UTC(2026,10,30,14,0,seconds));
const option={name:'鲜肉馅',barcode,productIds:[bun.id,smallBun.id]};

try{
 assert.deepEqual(fillingInventory(db),{fillings:[],lots:[],alerts:[],movements:[]});
 assert.throws(()=>saveFilling(db,{...option,barcode:bun.sku}),/已被收银商品使用/);
 assert.throws(()=>saveFilling(db,{...option,barcode:'act-undo'}),/收银操作/);
 const saved=saveFilling(db,option);
 assert.deepEqual(saved.fillings[0].productIds,[bun.id,smallBun.id]);
 assert.deepEqual(saved.alerts.map(alert=>alert.level),[0]);
 assert.deepEqual(saveFilling(db,{...option,id:saved.fillings[0].id}).alerts,saved.alerts);
 assert.throws(()=>saveFilling(db,{...option,barcode:'OTHER'}),/已对应另一种馅料/);
 assert.throws(()=>receiveFilling(db,{barcode:'MISSING',bags:2}),/未找到/);
 assert.throws(()=>receiveFilling(db,{barcode,bags:1.5}),/整袋数量/);

 const oldest=receiveFilling(db,{barcode,bags:2},at(1)).lots[0];
 const newer=receiveFilling(db,{barcode,bags:3},at(2)).lots[0];
 ledger.record(bun,'KEYBOARD',1,'SALE',at(0));
 ledger.record(otherProduct,'KEYBOARD',1,'SALE',at(3));
 ledger.record(bun,'KEYBOARD',1,'GIFT',at(3));
 assert.ok(fillingInventory(db).lots.every(lot=>lot.firstSale===null));

 ledger.record(smallBun,'KEYBOARD',1,'SALE',at(4));
 assert.ok(fillingInventory(db).lots.every(lot=>lot.firstSale===null));
 openFilling(db,{barcode,bags:1,lotId:oldest.id},at(5));
 const first=ledger.record(smallBun,'KEYBOARD',1,'SALE',at(6));
 const firstMatch=fillingInventory(db);
 assert.deepEqual(firstMatch.lots[1].firstSale,{
  id:first.id,createdAt:first.created_at,productName:smallBun.name
 });
 assert.equal(firstMatch.lots[0].firstSale,null);
 assert.equal(firstMatch.fillings[0].sealedBags,4);
 const second=ledger.record(smallBun,'KEYBOARD',1,'SALE',at(7));
 assert.equal(fillingInventory(db).lots[0].firstSale,null);
 assert.equal(fillingInventory(db).lots[0].sealedBags,3);
 openFilling(db,{barcode,bags:1,lotId:newer.id},at(8));
 const newerSale=ledger.record(bun,'KEYBOARD',1,'SALE',at(9));
 assert.equal(fillingInventory(db).lots[0].firstSale?.id,newerSale.id);
 ledger.void(first.id,at(10));
 assert.equal(fillingInventory(db).lots[1].firstSale?.id,second.id);
 ledger.void(second.id,at(11));
 assert.equal(fillingInventory(db).lots[1].firstSale,null);
 assert.equal(fillingInventory(db).lots[0].firstSale?.id,newerSale.id);

 assert.throws(()=>openFilling(db,{barcode,bags:6},at(12)),/只有 3 袋/);
 assert.equal(fillingInventory(db).fillings[0].sealedBags,3);
 const beforeSplit=fillingInventory(db);
 assert.throws(()=>openFilling(db,{barcode,bags:2},at(12)),/分.*登记/);
 assert.deepEqual(fillingInventory(db),beforeSplit);
 openFilling(db,{barcode,bags:1},at(12));
 const low=openFilling(db,{barcode,bags:1},at(12));
 assert.equal(low.fillings[0].sealedBags,1);
 assert.deepEqual(low.lots.map(lot=>[lot.id,lot.sealedBags]),[[newer.id,1],[oldest.id,0]]);
 assert.deepEqual(low.alerts.map(alert=>alert.level),[1]);
 ledger.void(newerSale.id,at(13));
 const afterSplit=ledger.record(bun,'KEYBOARD',1,'SALE',at(14));
 assert.equal(fillingInventory(db).lots[0].firstSale?.id,afterSplit.id);
 assert.equal(fillingInventory(db).lots[1].needsReview,true);
 assert.throws(()=>reviewFillingSale(db,oldest.id,afterSplit.id),/请核对/);

 const zero=openFilling(db,{barcode,bags:1},at(18));
 assert.equal(zero.fillings[0].sealedBags,0);
 assert.deepEqual(zero.alerts.map(alert=>alert.level),[0]);
 assert.deepEqual(fillingInventory(db).alerts,zero.alerts);
 const partialRestock=receiveFilling(db,{barcode,bags:1},at(20));
 assert.deepEqual(partialRestock.alerts.map(alert=>alert.level),[1]);
 const oneBagLot=partialRestock.lots[0].id;
 const restock=receiveFilling(db,{barcode,bags:2},at(21));
 assert.deepEqual(restock.alerts,[]);
 const twoBagLot=restock.lots[0].id;
 assert.throws(()=>openFilling(db,{barcode,bags:2,lotId:oneBagLot},at(22)),/这批馅料只剩 1 袋/);
 const overridden=openFilling(db,{barcode,bags:1,lotId:twoBagLot},at(22));
 assert.equal(overridden.lots.find(lot=>lot.id===oneBagLot)?.sealedBags,1);
 assert.equal(overridden.lots.find(lot=>lot.id===twoBagLot)?.sealedBags,1);
 assert.deepEqual(openFilling(db,{barcode,bags:1},at(23)).alerts.map(alert=>alert.level),[1]);
 assert.deepEqual(receiveFilling(db,{barcode,bags:2},at(24)).alerts,[]);

 clearTransactions(ledger);
 const afterClear=fillingInventory(db);
 assert.equal(afterClear.fillings[0].sealedBags,3);
 assert.ok(afterClear.lots.every(lot=>lot.firstSale===null));
 assert.equal(afterClear.lots.find(lot=>lot.id===oldest.id)?.awaitingFirstSale,false);
 assert.equal(afterClear.lots.find(lot=>lot.id===oneBagLot)?.awaitingFirstSale,false);
 assert.equal(afterClear.lots.find(lot=>lot.id===twoBagLot)?.awaitingFirstSale,true);
 ledger.record(bun,'KEYBOARD',1,'SALE',at(25));
 assert.ok(fillingInventory(db).lots.every(lot=>lot.firstSale===null));
 openFilling(db,{barcode,bags:1,lotId:twoBagLot},at(26));
 const saleAfterClear=ledger.record(bun,'KEYBOARD',1,'SALE',at(27));
 assert.deepEqual(fillingInventory(db).lots.filter(lot=>lot.firstSale?.id===saleAfterClear.id).map(lot=>lot.id),[twoBagLot]);
 const secondBarcode='PORK/2026.01+X';
 assert.throws(()=>saveFilling(db,{name:'新品馅料',barcode:'鲜肉码',productIds:[otherProduct.id]}),/英文键盘/);
 saveFilling(db,{name:'新品馅料',barcode:secondBarcode,productIds:[otherProduct.id]});
 const firstReceipt=receiveFilling(db,{barcode:secondBarcode,bags:1},at(27));
 assert.deepEqual(firstReceipt.alerts.map(({fillingName,level})=>[fillingName,level]),[['新品馅料',1]]);
 assert.deepEqual(receiveFilling(db,{barcode:secondBarcode,bags:1},at(28)).alerts,[]);
 assert.deepEqual(db.pragma('foreign_key_check'),[]);
}finally{
 ledger.close();
}

// Recreate the ambiguous movement saved by older versions. Never guess its first sales.
const legacyBatches=new Ledger(':memory:');
try{
 const {db}=legacyBatches;
 const stock=saveFilling(db,option).fillings[0];
 const a=receiveFilling(db,{barcode,bags:1},at(1)).lots[0];
 const b=receiveFilling(db,{barcode,bags:1},at(2)).lots[0];
 const opened=db.prepare("INSERT INTO filling_movements(filling_id,kind,delta,before_bags,after_bags,created_at) VALUES(?,'open',-2,2,0,?)")
  .run(stock.id,at(3).toISOString()).lastInsertRowid;
 for(const lot of [a,b]){
  db.prepare('UPDATE filling_lots SET sealed_bags=0 WHERE id=?').run(lot.id);
  db.prepare('INSERT INTO filling_movement_lots VALUES(?,?,-1)').run(opened,lot.id);
 }
 const sale=legacyBatches.record(bun,'SCANNER_1',1,'SALE',at(4));
 assert(fillingInventory(db).lots.every(lot=>lot.needsReview&&!lot.firstSale));
 const wrong=legacyBatches.record(otherProduct,'SCANNER_2',1,'SALE',at(4));
 assert.throws(()=>reviewFillingSale(db,a.id,wrong.id),/请核对/);
 const checked=reviewFillingSale(db,a.id,sale.id);
 assert.throws(()=>confirmFillingSale(db,a.id,sale.id,'stale',checked.openingId),/已变化/);
 const linked=confirmFillingSale(db,a.id,sale.id,sale.tx_uid,checked.openingId);
 assert.equal(linked.lots.find(lot=>lot.id===a.id)?.firstSale?.id,sale.id);
 assert.throws(()=>reviewFillingSale(db,b.id,sale.id),/请核对/);
 legacyBatches.void(sale.id,at(5));
 assert(fillingInventory(db).lots.every(lot=>lot.needsReview&&!lot.firstSale));
 assert.equal(fillingInventory(db).fillings[0].sealedBags,0);
}finally{legacyBatches.close();}

const adjustmentLedger=new Ledger(':memory:');
try{
 const inventoryDb=adjustmentLedger.db;
 const product=adjustmentLedger.product('B001')!;
 const initial=saveFilling(inventoryDb,{name:'实盘馅料',barcode,productIds:[product.id]}).fillings[0];
 const current=()=>fillingInventory(inventoryDb).fillings[0];
 const adjustmentContext=()=>{
  const stock=current();
  return {fillingId:stock.id,expectedBags:stock.sealedBags,expectedRevision:stock.revision,reason:'收档核对',operator:'店员甲'};
 };
 const undo=(movementId:number,second:number)=>undoFillingMovement(inventoryDb,{
  movementId,expectedRevision:current().revision,reason:'撤回误操作',operator:'店员乙'
 },at(second));
 const receipt=receiveFilling(inventoryDb,{barcode,bags:2,operator:'店员甲'},at(1));
 const receiptMovement=receipt.movements[0];
 assert.deepEqual([receiptMovement.kind,receiptMovement.beforeBags,receiptMovement.afterBags,receiptMovement.operator],
  ['receipt',0,2,'店员甲']);
 const opening=openFilling(inventoryDb,{barcode,bags:1},at(2));
 assert.deepEqual(opening.alerts.map(alert=>alert.level),[1]);
 assert.throws(()=>undo(receiptMovement.id,3),/已有出库或销售/);

 const oldContext=adjustmentContext();
 const verified=adjustFilling(inventoryDb,{...oldContext,kind:'stocktake',countedBags:1},at(4));
 const verifiedMovement=verified.movements[0];
 assert.deepEqual([verifiedMovement.kind,verifiedMovement.delta,verifiedMovement.reason,verifiedMovement.operator],
  ['stocktake',0,'收档核对','店员甲']);
 assert.throws(()=>adjustFilling(inventoryDb,{...oldContext,kind:'stocktake',countedBags:1},at(5)),/库存已变化/);
 assert.throws(()=>undo(opening.movements[0].id,5),/之后已有实盘/);
 undo(verifiedMovement.id,6);
 const openUndone=undo(opening.movements[0].id,7);
 assert.equal(openUndone.fillings[0].sealedBags,2);
 assert.equal(openUndone.movements[0].reversesId,opening.movements[0].id);
 assert.equal(openUndone.movements.find(movement=>movement.id===opening.movements[0].id)?.reversedById,openUndone.movements[0].id);
 assert.throws(()=>undo(opening.movements[0].id,7),/已冲销/);
 assert.deepEqual(openUndone.alerts,[]);

 const receiptUndone=undo(receiptMovement.id,8);
 assert.equal(receiptUndone.fillings[0].sealedBags,0);
 assert.deepEqual(receiptUndone.alerts.map(alert=>alert.level),[0]);
 assert.equal(receiptUndone.lots.find(lot=>lot.id===receipt.lots[0].id)?.awaitingFirstSale,false);
 const found=adjustFilling(inventoryDb,{...adjustmentContext(),kind:'stocktake',countedBags:4},at(9));
 assert.equal(found.lots[0].source,'stocktake');
 assert.equal(found.lots[0].awaitingFirstSale,false);
 assert.deepEqual(found.alerts,[]);
 adjustmentLedger.record(product,'KEYBOARD',1,'SALE',at(10));
 assert.ok(fillingInventory(inventoryDb).lots.every(lot=>lot.firstSale===null));

 const explicitReceipt=receiveFilling(inventoryDb,{barcode,bags:2},at(11));
 const explicitLot=explicitReceipt.lots[0].id;
 const damaged=adjustFilling(inventoryDb,{...adjustmentContext(),kind:'damage',bags:2,lotId:explicitLot},at(12));
 assert.equal(damaged.lots.find(lot=>lot.id===explicitLot)?.awaitingFirstSale,false);
 adjustmentLedger.record(product,'KEYBOARD',1,'SALE',at(13));
 assert.ok(fillingInventory(inventoryDb).lots.every(lot=>lot.firstSale===null));
 undo(damaged.movements[0].id,14);
 const firstOpen=openFilling(inventoryDb,{barcode,bags:1,lotId:explicitLot},at(15));
 const matched=adjustmentLedger.record(product,'KEYBOARD',1,'SALE',at(16));
 assert.equal(fillingInventory(inventoryDb).lots.find(lot=>lot.id===explicitLot)?.firstSale?.id,matched.id);
 assert.throws(()=>undo(firstOpen.movements[0].id,17),/后续用量或销售/);
 assert.throws(()=>undo(explicitReceipt.movements[0].id,17),/已有出库或销售/);
 const smallerCount=adjustFilling(inventoryDb,{...adjustmentContext(),kind:'stocktake',countedBags:1},at(18));
 assert.equal(smallerCount.fillings[0].sealedBags,1);
 assert.equal(smallerCount.lots.find(lot=>lot.id===found.lots[0].id)?.sealedBags,0);
 assert.equal(smallerCount.lots.find(lot=>lot.id===explicitLot)?.sealedBags,1);
 assert.equal(smallerCount.movements[0].delta,-4);
 assert.deepEqual(smallerCount.alerts.map(alert=>alert.level),[1]);
 assert.equal(undo(smallerCount.movements[0].id,19).fillings[0].sealedBags,5);
 const summary=fillingInventory(inventoryDb,false);
 assert.equal(summary.fillings.find(filling=>filling.id===initial.id)?.sealedBags,5);
 assert.deepEqual([summary.lots,summary.movements],[[],[]]);
 assert.deepEqual(inventoryDb.pragma('foreign_key_check'),[]);
}finally{
 adjustmentLedger.close();
}

const aliasLedger=new Ledger(':memory:');
try{
 const aliasDb=aliasLedger.db;
 const firstProduct=aliasLedger.product('B001')!;
 const anotherProduct=aliasLedger.product('B002')!;
 const firstBarcode='000111222333';
 const secondBarcode='PACK-FRESH-2026';
 const thirdBarcode='PACK-FRESH-2027';
 const fourthBarcode='PACK-FRESH-2028';
 const original={name:'鲜肉馅',barcode:firstBarcode,productIds:[firstProduct.id]};
 const initial=saveFilling(aliasDb,{...original,addBarcodes:[` ${secondBarcode.toLowerCase()} `,fourthBarcode]});
 const id=initial.fillings[0].id;
 assert.deepEqual(initial.fillings[0].barcodes,[firstBarcode,secondBarcode,fourthBarcode]);
 assert.equal(isKnownFillingBarcode(aliasDb,` ${secondBarcode.toLowerCase()} `),true);
 assert.throws(()=>saveFilling(aliasDb,{name:'另一种馅料',barcode:'OTHER',productIds:[anotherProduct.id],addBarcodes:[secondBarcode]}),
  /对应另一种馅料/);
 assert.throws(()=>saveFilling(aliasDb,{...original,id,addBarcodes:['NEW-ALIAS',anotherProduct.sku]}),/收银商品使用/);
 assert.equal(isKnownFillingBarcode(aliasDb,'NEW-ALIAS'),false);
 assert.throws(()=>saveFilling(aliasDb,{...original,id,addBarcodes:['ACT-UNDO']}),/收银操作/);
 assert.throws(()=>aliasLedger.saveProduct({sku:secondBarcode,name:'新鲜肉包',category:'包子',price:'4',sort_order:0,is_active:1}),
  /已登记为馅料条码/);

 const firstLot=receiveFilling(aliasDb,{barcode:secondBarcode,bags:3},at(1)).lots[0];
 const opened=openFilling(aliasDb,{barcode:firstBarcode,bags:1},at(2));
 assert.equal(opened.lots[0].id,firstLot.id);
 assert.equal(opened.fillings[0].sealedBags,2);
 assert.throws(()=>saveFilling(aliasDb,{...original,id,barcode:thirdBarcode,removeBarcodes:[firstBarcode]}),/先保存新的主条码/);
 const renamed=saveFilling(aliasDb,{...original,id,barcode:thirdBarcode});
 assert.deepEqual(renamed.fillings[0].barcodes,[thirdBarcode,firstBarcode,secondBarcode,fourthBarcode]);
 assert.equal(receiveFilling(aliasDb,{barcode:firstBarcode,bags:1},at(3)).fillings[0].sealedBags,3);
 assert.equal(openFilling(aliasDb,{barcode:thirdBarcode,bags:1},at(4)).fillings[0].sealedBags,2);
 const promoted=saveFilling(aliasDb,{...original,id,barcode:secondBarcode});
 assert.deepEqual(promoted.fillings[0].barcodes,[secondBarcode,firstBarcode,thirdBarcode,fourthBarcode]);
 const removed=saveFilling(aliasDb,{...original,id,barcode:secondBarcode,removeBarcodes:[firstBarcode]});
 assert.deepEqual(removed.fillings[0].barcodes,[secondBarcode,thirdBarcode,fourthBarcode]);
 assert.equal(removed.fillings[0].sealedBags,2);
 assert.equal(isKnownFillingBarcode(aliasDb,firstBarcode),false);
 assert.throws(()=>openFilling(aliasDb,{barcode:firstBarcode,bags:1},at(5)),/未找到/);
 assert.throws(()=>saveFilling(aliasDb,{...original,id,barcode:secondBarcode,removeBarcodes:[secondBarcode]}),/先保存新的主条码/);
 assert.deepEqual(aliasDb.pragma('foreign_key_check'),[]);
}finally{
 aliasLedger.close();
}

const testFolder=path.resolve('.cache','tests');
fs.mkdirSync(testFolder,{recursive:true});
const upgradeFolder=fs.mkdtempSync(path.join(testFolder,'filling-upgrade-'));
const file=path.join(upgradeFolder,'ledger.db');
let previous:Ledger|undefined;
try{
 previous=new Ledger(file);
 const existingSale=previous.record(previous.product('B001')!,'KEYBOARD',2,'SALE',at(0));
 previous.db.exec('DROP TABLE filling_sale_lots; DROP TABLE filling_barcodes; DROP TABLE filling_movement_lots; DROP TABLE filling_movements; DROP TABLE filling_openings; DROP TABLE filling_alerts; DROP TABLE filling_lots; DROP TABLE filling_products; DROP TABLE filling_types; PRAGMA user_version=7;');
 previous.close();
 assert.equal(validateBackup(file),7);
 previous=new Ledger(file);
 assert.equal(validateBackup(file),LEDGER_SCHEMA_VERSION);
 assert.deepEqual(previous.get(existingSale.id),existingSale);
 assert.deepEqual(fillingInventory(previous.db),{fillings:[],lots:[],alerts:[],movements:[]});
 const safetyBackup=fs.readdirSync(path.join(upgradeFolder,'backups')).find(name=>name.includes('_pre-upgrade-safety_'));
 assert(safetyBackup);
 assert.equal(validateBackup(path.join(upgradeFolder,'backups',safetyBackup)),7);

 const product=previous.product('B001')!;
 const registered=previous.record(product,'KEYBOARD',1,'SALE',at(31));
 const wasVoided=previous.record(product,'KEYBOARD',1,'SALE',at(33));
 previous.void(wasVoided.id,at(34));
 previous.record(product,'KEYBOARD',1,'SALE',at(35));
 const fillingId=saveFilling(previous.db,{name:'旧馅料',barcode,productIds:[product.id]}).fillings[0].id;
 previous.db.exec(`
  DROP TABLE filling_sale_lots;
  DROP TABLE filling_barcodes;
  DROP TABLE filling_movement_lots;
  DROP TABLE filling_movements;
  DROP TABLE filling_openings;
  DROP TABLE filling_lots;
  CREATE TABLE filling_lots(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   filling_id INTEGER NOT NULL REFERENCES filling_types(id),
   received_at TEXT NOT NULL,
   received_bags INTEGER NOT NULL,
   sealed_bags INTEGER NOT NULL,
   staged_at TEXT,
   first_sale_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
   CHECK((staged_at IS NULL AND first_sale_id IS NULL) OR sealed_bags<received_bags)
  );
  CREATE INDEX idx_filling_lots_sealed ON filling_lots(filling_id,id) WHERE sealed_bags>0;
  CREATE UNIQUE INDEX idx_filling_lots_staged ON filling_lots(filling_id) WHERE staged_at IS NOT NULL;
  CREATE TABLE filling_openings(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   lot_id INTEGER NOT NULL REFERENCES filling_lots(id),
   bags INTEGER NOT NULL,
   opened_at TEXT NOT NULL
  );
  PRAGMA user_version=8;
 `);
 const insertLot=previous.db.prepare('INSERT INTO filling_lots(id,filling_id,received_at,received_bags,sealed_bags,staged_at,first_sale_id) VALUES(?,?,?,3,?,?,?)');
 insertLot.run(41,fillingId,at(30).toISOString(),2,null,registered.id);
 insertLot.run(42,fillingId,at(31).toISOString(),2,at(32).toISOString(),null);
 insertLot.run(43,fillingId,at(32).toISOString(),2,null,wasVoided.id);
 const insertOpening=previous.db.prepare('INSERT INTO filling_openings(id,lot_id,bags,opened_at) VALUES(?,?,1,?)');
 insertOpening.run(57,41,at(31).toISOString());
 insertOpening.run(58,42,at(32).toISOString());
 insertOpening.run(59,43,at(33).toISOString());
 previous.close();
 assert.equal(validateBackup(file),8);

 previous=new Ledger(file);
 assert.equal(validateBackup(file),LEDGER_SCHEMA_VERSION);
 const migrated=fillingInventory(previous.db);
 assert.equal(migrated.fillings[0].sealedBags,6);
 assert.deepEqual(migrated.lots.map(lot=>[lot.id,lot.firstSale?.id]),[[43,undefined],[42,undefined],[41,registered.id]]);
 assert.deepEqual(previous.db.prepare('SELECT id,lot_id FROM filling_openings ORDER BY id').all(),
  [{id:57,lot_id:41},{id:58,lot_id:42},{id:59,lot_id:43}]);
 assert.equal(migrated.movements.length,6);
 assert.equal(migrated.movements[0].afterBags,6);
 assert.deepEqual(previous.db.pragma('foreign_key_check'),[]);
 openFilling(previous.db,{barcode,bags:1,lotId:42},at(36));
 const linkedAfterMigration=previous.record(product,'KEYBOARD',1,'SALE',at(37));
 assert.equal(fillingInventory(previous.db).lots.find(lot=>lot.id===42)?.firstSale?.id,linkedAfterMigration.id);
 previous.db.exec(`
  DROP TABLE filling_sale_lots;
  DROP TABLE filling_barcodes;
  DROP TABLE filling_movement_lots;
  DROP TABLE filling_movements;
  DROP INDEX idx_filling_lots_unlinked;
  ALTER TABLE filling_lots DROP COLUMN source;
  ALTER TABLE filling_lots DROP COLUMN sale_eligible;
  PRAGMA user_version=9;
 `);
 previous.close();
 assert.equal(validateBackup(file),9);

 previous=new Ledger(file);
 assert.equal(validateBackup(file),LEDGER_SCHEMA_VERSION);
 const migratedFromNine=fillingInventory(previous.db);
 assert.equal(migratedFromNine.fillings[0].sealedBags,5);
 assert.equal(migratedFromNine.movements.length,7);
 assert.equal(migratedFromNine.lots.find(lot=>lot.id===42)?.firstSale?.id,linkedAfterMigration.id);
 assert.deepEqual(previous.db.pragma('foreign_key_check'),[]);

 previous.db.exec('DROP TABLE filling_barcodes; PRAGMA user_version=10;');
 previous.close();
 assert.equal(validateBackup(file),10);
 previous=new Ledger(file);
 assert.equal(validateBackup(file),LEDGER_SCHEMA_VERSION);
 assert.deepEqual(fillingInventory(previous.db),migratedFromNine);
 assert.equal(isKnownFillingBarcode(previous.db,barcode),true);
 assert.equal(isKnownFillingBarcode(previous.db,'PREVIOUSLY-OVERWRITTEN-CODE'),false);
 assert.deepEqual(previous.db.pragma('foreign_key_check'),[]);
 const legacyCode='老包装';
 const emptyProduct=previous.product('B002')!;
 const emptyId=saveFilling(previous.db,{name:'登记后未入库',barcode:'EMPTY-OLD',productIds:[emptyProduct.id]}).fillings.at(-1)!.id;
 const unopened=receiveFilling(previous.db,{barcode,bags:1},at(38)).lots[0];
 const wronglyLinked=previous.record(product,'KEYBOARD',1,'SALE',at(39));
 previous.db.exec('DROP TABLE filling_sale_lots; PRAGMA user_version=11;');
 previous.db.prepare('UPDATE filling_lots SET first_sale_id=? WHERE id=?').run(wronglyLinked.id,unopened.id);
 previous.db.prepare('INSERT INTO filling_barcodes(barcode,filling_id) VALUES(?,?)').run(legacyCode,emptyId);
 previous.db.prepare('DELETE FROM filling_alerts WHERE filling_id=?').run(emptyId);
 previous.close();
 assert.equal(validateBackup(file),11);
 previous=new Ledger(file);
 assert.equal(validateBackup(file),LEDGER_SCHEMA_VERSION);
 const upgraded=fillingInventory(previous.db);
 const upgradedEmpty=upgraded.fillings.find(filling=>filling.id===emptyId)!;
 assert.equal(upgraded.lots.find(lot=>lot.id===unopened.id)?.firstSale,null);
 assert.equal(upgraded.lots.find(lot=>lot.id===unopened.id)?.sealedBags,1);
 assert.equal(upgraded.lots.find(lot=>lot.id===42)?.firstSale?.id,linkedAfterMigration.id);
 assert(upgraded.alerts.some(alert=>alert.fillingId===emptyId&&alert.level===0));
 assert(upgradedEmpty.barcodes.includes(legacyCode));
 assert.equal(receiveFilling(previous.db,{barcode:legacyCode,bags:1},at(40)).fillings.find(filling=>filling.id===emptyId)?.sealedBags,1);
 const migrationVersions=fs.readdirSync(path.join(upgradeFolder,'backups'))
  .filter(name=>name.includes('_pre-upgrade-safety_'))
  .map(name=>validateBackup(path.join(upgradeFolder,'backups',name)));
 assert.ok(migrationVersions.includes(8));
 assert.ok(migrationVersions.includes(9));
 assert.ok(migrationVersions.includes(10));
 assert.ok(migrationVersions.includes(11));
}finally{
 if(previous?.db.open)previous.close();
 fs.rmSync(upgradeFolder,{recursive:true,force:true});
}
console.log('PASS: filling barcode aliases, stocktake, movement audits and reversal, FIFO receipt allocation, replenishment, sale links, and legacy ledger upgrades.');
