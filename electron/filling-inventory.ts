import type Database from 'better-sqlite3';
import type {FillingAdjustmentInput,FillingAlert,FillingBagsInput,FillingInput,FillingInventorySnapshot,FillingLot,FillingMovement,FillingMovementKind,FillingStock,FillingUndoInput} from './filling-inventory-types';
import type {Transaction} from './types';
import {isWindowsScannerBarcode} from './scan-barcode';

export function fillingInventorySchema(db:Database.Database){
 db.transaction(()=>{
 db.exec(`
  CREATE TABLE IF NOT EXISTS filling_types(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
   barcode TEXT NOT NULL UNIQUE CHECK(length(barcode) BETWEEN 1 AND 128 AND barcode=upper(barcode))
  );
  CREATE TABLE IF NOT EXISTS filling_barcodes(
   barcode TEXT PRIMARY KEY NOT NULL CHECK(length(barcode) BETWEEN 1 AND 128 AND barcode=upper(barcode)),
   filling_id INTEGER NOT NULL REFERENCES filling_types(id)
  );
  CREATE INDEX IF NOT EXISTS idx_filling_barcodes_filling ON filling_barcodes(filling_id,barcode);
  INSERT INTO filling_barcodes(barcode,filling_id)
   SELECT f.barcode,f.id FROM filling_types f WHERE NOT EXISTS (
    SELECT 1 FROM filling_barcodes b WHERE b.barcode=f.barcode AND b.filling_id=f.id
   );
  CREATE TABLE IF NOT EXISTS filling_products(
   product_id INTEGER PRIMARY KEY REFERENCES products(id),
   filling_id INTEGER NOT NULL REFERENCES filling_types(id)
  );
  CREATE INDEX IF NOT EXISTS idx_filling_products_filling ON filling_products(filling_id);
 `);
 const oldLots=db.prepare("SELECT 1 FROM pragma_table_info('filling_lots') WHERE name='staged_at'").get();
 if(oldLots)db.exec(`
  ALTER TABLE filling_openings RENAME TO filling_openings_v8;
  ALTER TABLE filling_lots RENAME TO filling_lots_v8;
 `);
 db.exec(`
  CREATE TABLE IF NOT EXISTS filling_lots(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   filling_id INTEGER NOT NULL REFERENCES filling_types(id),
   received_at TEXT NOT NULL,
   received_bags INTEGER NOT NULL CHECK(typeof(received_bags)='integer' AND received_bags BETWEEN 1 AND 9999),
   sealed_bags INTEGER NOT NULL CHECK(typeof(sealed_bags)='integer' AND sealed_bags BETWEEN 0 AND received_bags),
   source TEXT NOT NULL DEFAULT 'receipt' CHECK(source IN('receipt','stocktake')),
   sale_eligible INTEGER NOT NULL DEFAULT 1 CHECK(sale_eligible IN(0,1)),
   first_sale_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS filling_openings(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   lot_id INTEGER NOT NULL REFERENCES filling_lots(id),
   bags INTEGER NOT NULL CHECK(typeof(bags)='integer' AND bags BETWEEN 1 AND 9999),
   opened_at TEXT NOT NULL
  );
 `);
 if(oldLots)db.exec(`
  INSERT INTO filling_lots(id,filling_id,received_at,received_bags,sealed_bags,first_sale_id)
   SELECT lot.id,lot.filling_id,lot.received_at,lot.received_bags,lot.sealed_bags,sale.id
   FROM filling_lots_v8 lot LEFT JOIN transactions sale ON sale.id=lot.first_sale_id AND sale.is_voided=0;
  INSERT INTO filling_openings(id,lot_id,bags,opened_at)
   SELECT id,lot_id,bags,opened_at FROM filling_openings_v8;
  DROP TABLE filling_openings_v8;
  DROP TABLE filling_lots_v8;
 `);
 const lotColumns=db.pragma('table_info(filling_lots)') as {name:string}[];
 if(!lotColumns.some(column=>column.name==='source'))db.exec(`
  ALTER TABLE filling_lots ADD COLUMN source TEXT NOT NULL DEFAULT 'receipt' CHECK(source IN('receipt','stocktake'));
  ALTER TABLE filling_lots ADD COLUMN sale_eligible INTEGER NOT NULL DEFAULT 1 CHECK(sale_eligible IN(0,1));
 `);
 const needsMovementBackfill=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='filling_movements'").get();
 db.exec(`
  CREATE INDEX IF NOT EXISTS idx_filling_lots_sealed ON filling_lots(filling_id,id) WHERE sealed_bags>0;
  DROP INDEX IF EXISTS idx_filling_lots_unlinked;
  CREATE INDEX idx_filling_lots_unlinked ON filling_lots(filling_id,received_at,id)
   WHERE sale_eligible=1 AND first_sale_id IS NULL;
  CREATE TABLE IF NOT EXISTS filling_alerts(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   filling_id INTEGER NOT NULL REFERENCES filling_types(id),
   level INTEGER NOT NULL CHECK(level IN(0,1)),
   created_at TEXT NOT NULL,
   resolved_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_filling_alerts_current ON filling_alerts(filling_id) WHERE resolved_at IS NULL;
  CREATE TABLE IF NOT EXISTS filling_movements(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   filling_id INTEGER NOT NULL REFERENCES filling_types(id),
   kind TEXT NOT NULL CHECK(kind IN('receipt','open','stocktake','damage','return','reversal')),
   delta INTEGER NOT NULL CHECK(typeof(delta)='integer'),
   before_bags INTEGER NOT NULL CHECK(typeof(before_bags)='integer' AND before_bags>=0),
   after_bags INTEGER NOT NULL CHECK(typeof(after_bags)='integer' AND after_bags>=0 AND after_bags=before_bags+delta),
   created_at TEXT NOT NULL,
   reason TEXT,
   operator TEXT,
   reverses_id INTEGER UNIQUE REFERENCES filling_movements(id),
   CHECK((kind='reversal')=(reverses_id IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_filling_movements_filling ON filling_movements(filling_id,id);
  CREATE INDEX IF NOT EXISTS idx_filling_stocktakes ON filling_movements(filling_id,id) WHERE kind='stocktake';
  CREATE TABLE IF NOT EXISTS filling_movement_lots(
   movement_id INTEGER NOT NULL REFERENCES filling_movements(id),
   lot_id INTEGER NOT NULL REFERENCES filling_lots(id),
   delta INTEGER NOT NULL CHECK(typeof(delta)='integer' AND delta<>0),
   PRIMARY KEY(movement_id,lot_id)
  );
  CREATE INDEX IF NOT EXISTS idx_filling_movement_lots_lot ON filling_movement_lots(lot_id,movement_id);
 `);
 if(needsMovementBackfill)backfillFillingMovements(db);
 db.exec(`
  CREATE INDEX IF NOT EXISTS idx_filling_open_time ON filling_movements(filling_id,created_at,id) WHERE kind='open';
  CREATE TABLE IF NOT EXISTS filling_sale_lots(
   sale_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
   lot_id INTEGER NOT NULL REFERENCES filling_lots(id),
   opening_id INTEGER NOT NULL REFERENCES filling_movements(id),
   FOREIGN KEY(opening_id,lot_id) REFERENCES filling_movement_lots(movement_id,lot_id)
  );
  CREATE INDEX IF NOT EXISTS idx_filling_sale_lots_lot ON filling_sale_lots(lot_id,sale_id);
  CREATE INDEX IF NOT EXISTS idx_filling_sale_lots_opening ON filling_sale_lots(opening_id,sale_id);
 `);
 backfillVerifiedFirstSales(db);
 const stocks=db.prepare(`SELECT f.id, ${sealedBagsSQL} bags FROM filling_types f`).all() as {id:number;bags:number}[];
 const at=new Date().toISOString();
 for(const stock of stocks)updateFillingAlert(db,stock.id,at,stock.bags);
 })();
}

type LotRow=Omit<FillingLot,'firstSale'|'awaitingFirstSale'|'hasOpening'|'needsReview'>&{
 hasOpening:0|1;
 saleEligible:0|1;
 saleId:number|null;
 saleAt:string|null;
 saleProduct:string|null;
};

const sealedBagsSQL=`coalesce((SELECT sum(sealed_bags) FROM filling_lots WHERE filling_id=f.id AND sealed_bags>0),0)`;
const fillingRevisionSQL=`coalesce((SELECT max(id) FROM filling_movements WHERE filling_id=f.id),0)`;
const recordedOpeningSQL=`EXISTS(
 SELECT 1 FROM filling_movement_lots opened
 JOIN filling_movements movement ON movement.id=opened.movement_id
 LEFT JOIN filling_movements reversal ON reversal.reverses_id=movement.id
 WHERE opened.lot_id=l.id AND movement.kind='open' AND reversal.id IS NULL
)`;
const saleEligibleSQL=`l.sale_eligible=1 AND (l.sealed_bags>0 OR ${recordedOpeningSQL})`;

const movementSelect=`
 SELECT m.id,m.filling_id fillingId,m.kind,m.delta,m.before_bags beforeBags,m.after_bags afterBags,
  m.created_at createdAt,m.reason,m.operator,m.reverses_id reversesId,reversal.id reversedById,
  CASE WHEN m.kind='reversal' THEN '这笔记录是冲销记录。'
   WHEN reversal.id IS NOT NULL THEN '这笔记录已冲销。'
   WHEN m.kind='open' AND EXISTS(
    SELECT 1 FROM filling_sale_lots linked JOIN transactions sale ON sale.id=linked.sale_id
    WHERE linked.opening_id=m.id AND sale.is_voided=0
   ) THEN '这笔记录已关联后续用量或销售。'
   WHEN EXISTS(
    SELECT 1 FROM filling_movements count
     LEFT JOIN filling_movements count_reversal ON count_reversal.reverses_id=count.id
    WHERE count.filling_id=m.filling_id AND count.id>m.id AND count.kind='stocktake' AND count_reversal.id IS NULL
   ) THEN '这笔记录之后已有实盘，请以最近实盘为准。'
   WHEN EXISTS(
    SELECT 1 FROM filling_movement_lots allocation JOIN filling_lots lot ON lot.id=allocation.lot_id
    WHERE allocation.movement_id=m.id AND allocation.delta>0
     AND (allocation.delta>lot.sealed_bags OR lot.first_sale_id IS NOT NULL OR (m.kind='receipt' AND lot.sale_eligible=0))
   ) THEN '这批馅料已有出库或销售记录。'
   WHEN EXISTS(
    SELECT 1 FROM filling_movement_lots allocation JOIN filling_lots lot ON lot.id=allocation.lot_id
    LEFT JOIN transactions sale ON sale.id=lot.first_sale_id
    WHERE allocation.movement_id=m.id AND allocation.delta<0
     AND (lot.sealed_bags-allocation.delta>lot.received_bags
      OR (m.kind='open' AND (sale.created_at>=m.created_at OR (lot.source='receipt' AND lot.sale_eligible=0))))
   ) THEN '这笔记录已关联后续用量或销售。'
  END undoBlockedReason
 FROM filling_movements m LEFT JOIN filling_movements reversal ON reversal.reverses_id=m.id
`;

export function fillingInventory(db:Database.Database,includeDetail=true):FillingInventorySnapshot {
 return db.transaction(()=>{
  const productIds=new Map<number,number[]>();
  const mappings=db.prepare('SELECT filling_id fillingId, product_id productId FROM filling_products ORDER BY product_id').all() as {fillingId:number;productId:number}[];
  for(const {fillingId,productId} of mappings){
   const ids=productIds.get(fillingId);
   if(ids)ids.push(productId);
   else productIds.set(fillingId,[productId]);
  }
  const aliases=new Map<number,string[]>();
  const aliasRows=db.prepare(`SELECT b.filling_id fillingId,b.barcode
   FROM filling_barcodes b JOIN filling_types f ON f.id=b.filling_id
   WHERE b.barcode<>f.barcode ORDER BY b.filling_id,b.barcode`).all() as {fillingId:number;barcode:string}[];
  for(const {fillingId,barcode} of aliasRows){
   const codes=aliases.get(fillingId);
   if(codes)codes.push(barcode);
   else aliases.set(fillingId,[barcode]);
  }
  const stocks=db.prepare(`SELECT f.id,f.name,f.barcode,${sealedBagsSQL} sealedBags,${fillingRevisionSQL} revision
   FROM filling_types f ORDER BY f.id`).all() as Omit<FillingStock,'productIds'|'barcodes'>[];
  const rows=includeDetail?db.prepare(`
   WITH historical AS (
    SELECT l.id FROM filling_lots l WHERE l.sealed_bags=0 AND (l.first_sale_id IS NOT NULL OR NOT (${saleEligibleSQL}))
    ORDER BY l.id DESC LIMIT 50
   )
   SELECT l.id, l.filling_id fillingId, l.received_at receivedAt, l.received_bags receivedBags,
    l.sealed_bags sealedBags,l.source,(${recordedOpeningSQL}) hasOpening,(${saleEligibleSQL}) saleEligible,sale.id saleId,sale.created_at saleAt,
    sale.name_snapshot saleProduct
   FROM filling_lots l LEFT JOIN transactions sale ON sale.id=l.first_sale_id
   WHERE l.sealed_bags>0 OR (sale.id IS NULL AND ${saleEligibleSQL})
    OR l.id IN(SELECT id FROM historical)
   ORDER BY l.id DESC
  `).all() as LotRow[]:[];
  const activeLots=new Map<number,number|undefined>();
  const currentOpening=openingForSale(db);
  for(const row of rows){
   if(row.hasOpening&&row.saleEligible&&!row.saleId&&!activeLots.has(row.fillingId)){
    const opening=currentOpening.get(row.fillingId,'9999-12-31T23:59:59.999Z') as SaleOpening|undefined;
    activeLots.set(row.fillingId,opening?.lotId);
   }
  }
  const lots=rows.map(({saleId,saleAt,saleProduct,saleEligible,hasOpening,...lot})=>({
   ...lot,
   hasOpening:hasOpening===1,
   awaitingFirstSale:saleEligible===1&&saleId===null,
   needsReview:!!hasOpening&&!!saleEligible&&saleId===null&&activeLots.get(lot.fillingId)!==lot.id,
   firstSale:saleId===null?null:{id:saleId,createdAt:saleAt!,productName:saleProduct!}
  }));
  const alerts=db.prepare(`SELECT a.id, a.filling_id fillingId, f.name fillingName, a.level, a.created_at createdAt
   FROM filling_alerts a JOIN filling_types f ON f.id=a.filling_id
   WHERE a.resolved_at IS NULL ORDER BY a.id DESC`).all() as FillingAlert[];
  const movements=includeDetail?db.prepare(`${movementSelect} ORDER BY m.id DESC LIMIT 100`).all() as FillingMovement[]:[];
  return {fillings:stocks.map(row=>({...row,barcodes:[row.barcode,...(aliases.get(row.id)??[])],productIds:productIds.get(row.id)??[]})),
   lots,alerts,movements};
 })();
}

function validId(id:unknown):id is number {
 return typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
}

function isValidFillingBarcode(barcode:unknown):barcode is string {
 return typeof barcode==='string'&&barcode.length>0&&barcode.length<=128&&barcode===barcode.toUpperCase()&&!/[\s\p{Cc}]/u.test(barcode);
}

function isReservedFillingBarcode(barcode:string){
 return /^(MUL|MOD|ACT)-|^X(?:2|3|5|10)$/.test(barcode);
}

export function assertFillingBarcodeRegistry(db:Database.Database){
 const barcodeKey=db.prepare("SELECT name FROM pragma_table_info('filling_barcodes') WHERE pk>0 ORDER BY pk").pluck().all();
 if(barcodeKey.length!==1||barcodeKey[0]!=='barcode')throw Error('账本缺少馅料条码唯一性保护。');
 const missingPrimary=db.prepare(`SELECT 1 FROM filling_types f
  WHERE NOT EXISTS(SELECT 1 FROM filling_barcodes b WHERE b.barcode=f.barcode AND b.filling_id=f.id) LIMIT 1`).get();
 if(missingPrimary)throw Error('账本缺少馅料的主条码登记。');
 const overlap=db.prepare('SELECT 1 FROM filling_barcodes b JOIN products p ON p.sku=b.barcode LIMIT 1').get();
 const barcodes=db.prepare('SELECT barcode FROM filling_barcodes').pluck().all();
 if(overlap||barcodes.some(barcode=>!isValidFillingBarcode(barcode)||isReservedFillingBarcode(barcode)))
  throw Error('账本含有无效或冲突的馅料条码。');
}

function normalizeBarcode(value:unknown){
 const barcode=typeof value==='string'?value.trim().toUpperCase():'';
 if(!isValidFillingBarcode(barcode))throw Error('请扫描或填写有效的馅料条码，最多 128 个字符。');
 return barcode;
}

function normalizeBarcodeChanges(list:unknown){
 if(list===undefined)return [];
 if(!Array.isArray(list)||list.length>5000)throw Error('备用条码资料无效，请核对后重试。');
 return [...new Set(Array.from(list,normalizeBarcode))];
}

export function saveFilling(db:Database.Database,input:FillingInput){
 const name=typeof input?.name==='string'?input.name.trim():'';
 if(!name||name.length>80)throw Error('请填写馅料名称，最多 80 个字。');
 const barcode=normalizeBarcode(input.barcode);
 const barcodesToRegister=new Set([barcode,...normalizeBarcodeChanges(input.addBarcodes)]);
 const barcodesToRemove=normalizeBarcodeChanges(input.removeBarcodes);
 const productIds=input.productIds;
 if(!Array.isArray(productIds)||!productIds.length||productIds.length>5000||!productIds.every(validId)||new Set(productIds).size!==productIds.length)
  throw Error('请选择至少一个对应的包子商品。');
 const id=input.id;
 if(id!==undefined&&!validId(id))throw Error('馅料编号无效，请重新选择。');
 return db.transaction(()=>{
  const previousBarcode=id===undefined?undefined:db.prepare('SELECT barcode FROM filling_types WHERE id=?').pluck().get(id);
  if(id!==undefined&&previousBarcode===undefined)throw Error('找不到这个馅料，请刷新后重试。');
  const ownerByCode=db.prepare('SELECT filling_id FROM filling_barcodes WHERE barcode=?').pluck();
  const productByCode=db.prepare('SELECT 1 FROM products WHERE sku=?');
  for(const code of barcodesToRegister){
   if(isReservedFillingBarcode(code))throw Error(`条码「${code}」已保留给收银操作。`);
   if(productByCode.get(code))throw Error(`条码「${code}」已被收银商品使用。`);
   const owner=ownerByCode.get(code);
   if(owner!==undefined&&owner!==id)throw Error(`条码「${code}」已对应另一种馅料。`);
   if(owner===undefined&&!isWindowsScannerBarcode(code))throw Error('新包装条码须使用英文键盘可扫描的字母、数字或符号。可为这款馅料另贴一个条码。');
  }
  for(const code of barcodesToRemove){
   if(code===barcode||code===previousBarcode)throw Error('请先保存新的主条码，再移除原来的条码。');
   if(barcodesToRegister.has(code))throw Error(`条码「${code}」同时被添加和移除，请核对后重试。`);
   if(id===undefined||ownerByCode.get(code)!==id)throw Error(`备用条码「${code}」已变更，请刷新后重试。`);
  }
  const product=db.prepare(`SELECT p.name, fp.filling_id fillingId
   FROM products p LEFT JOIN filling_products fp ON fp.product_id=p.id WHERE p.id=?`);
  for(const productId of productIds){
   const match=product.get(productId) as {name:string;fillingId:number|null}|undefined;
   if(!match)throw Error('对应商品已变更，请刷新后重新选择。');
   if(match.fillingId!==null&&match.fillingId!==id)throw Error(`「${match.name}」已对应另一种馅料。`);
  }
  let fillingId=id;
  if(fillingId===undefined){
   fillingId=Number(db.prepare('INSERT INTO filling_types(name,barcode) VALUES(?,?)').run(name,barcode).lastInsertRowid);
   updateFillingAlert(db,fillingId,new Date().toISOString(),0);
  }
  else db.prepare('UPDATE filling_types SET name=?,barcode=? WHERE id=?').run(name,barcode,fillingId);
  const registerCode=db.prepare('INSERT INTO filling_barcodes(barcode,filling_id) VALUES(?,?) ON CONFLICT(barcode) DO NOTHING');
  for(const code of barcodesToRegister)registerCode.run(code,fillingId);
  const removeCode=db.prepare('DELETE FROM filling_barcodes WHERE barcode=? AND filling_id=?');
  for(const code of barcodesToRemove)removeCode.run(code,fillingId);
  const previous=db.prepare('SELECT product_id FROM filling_products WHERE filling_id=?').pluck().all(fillingId) as number[];
  if(previous.length!==productIds.length||previous.some(productId=>!productIds.includes(productId))){
   db.prepare('DELETE FROM filling_products WHERE filling_id=?').run(fillingId);
   const insert=db.prepare('INSERT INTO filling_products(product_id,filling_id) VALUES(?,?)');
   for(const productId of productIds)insert.run(productId,fillingId);
  }
  return fillingInventory(db);
 }).immediate();
}

function validateBags(input:FillingBagsInput){
 const barcode=normalizeBarcode(input?.barcode);
 const bags=input.bags;
 if(!Number.isSafeInteger(bags)||bags<1||bags>9999)throw Error('请输入 1～9999 之间的整袋数量。');
 const operator=input.operator===undefined||input.operator===''?null:requiredText(input.operator,80,'经手人');
 return {barcode,bags,operator};
}

function requiredText(value:unknown,max:number,label:string){
 const text=typeof value==='string'?value.trim():'';
 if(!text||text.length>max)throw Error(`请填写${label}，最多 ${max} 个字。`);
 return text;
}

function stockNumber(value:unknown):value is number {
 return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
}

function lookupFillingId(db:Database.Database,barcode:string){
 return db.prepare('SELECT filling_id FROM filling_barcodes WHERE barcode=?').pluck().get(barcode) as number|undefined;
}

export function isKnownFillingBarcode(db:Database.Database,rawBarcode:string){
 return typeof rawBarcode==='string'&&lookupFillingId(db,rawBarcode.trim().toUpperCase())!==undefined;
}

function fillingIdForBarcode(db:Database.Database,barcode:string){
 const id=lookupFillingId(db,barcode);
 if(id===undefined)throw Error('未找到这个馅料条码，请先在馅料库存里登记。');
 return id;
}

function readStock(db:Database.Database,fillingId:number){
 const row=db.prepare(`SELECT ${sealedBagsSQL} sealedBags,${fillingRevisionSQL} revision FROM filling_types f WHERE f.id=?`)
  .get(fillingId) as {sealedBags:number;revision:number}|undefined;
 if(!row)throw Error('找不到这款馅料，请刷新后重试。');
 return row;
}

function updateFillingAlert(db:Database.Database,fillingId:number,at:string,bags:number){
 const existing=db.prepare('SELECT level FROM filling_alerts WHERE filling_id=? AND resolved_at IS NULL').pluck().get(fillingId);
 const level=bags<=1?bags:undefined;
 if(level===existing)return;
 db.prepare('UPDATE filling_alerts SET resolved_at=? WHERE filling_id=? AND resolved_at IS NULL').run(at,fillingId);
 if(level!==undefined)db.prepare('INSERT INTO filling_alerts(filling_id,level,created_at) VALUES(?,?,?)').run(fillingId,level,at);
}

type LotAllocation={lotId:number;delta:number};
type MovementWrite={
 fillingId:number;kind:FillingMovementKind;delta:number;beforeBags:number;at:string;
 reason?:string;operator?:string|null;reversesId?:number;
};

function prepareMovementWrite(db:Database.Database){
 const movement=db.prepare(`INSERT INTO filling_movements(
  filling_id,kind,delta,before_bags,after_bags,created_at,reason,operator,reverses_id
 ) VALUES(?,?,?,?,?,?,?,?,?)`);
 const allocation=db.prepare('INSERT INTO filling_movement_lots(movement_id,lot_id,delta) VALUES(?,?,?)');
 return ({fillingId,kind,delta,beforeBags,at,reason,operator,reversesId}:MovementWrite,lots:LotAllocation[])=>{
  const {lastInsertRowid}=movement.run(fillingId,kind,delta,beforeBags,beforeBags+delta,at,reason??null,operator??null,reversesId??null);
  for(const {lotId,delta:lotDelta} of lots)allocation.run(lastInsertRowid,lotId,lotDelta);
 };
}

function backfillFillingMovements(db:Database.Database){
 const history=db.prepare(`
  SELECT filling_id fillingId,id lotId,'receipt' kind,received_bags delta,received_at at,received_at sortAt,0 kindOrder,id eventId
   FROM filling_lots WHERE source='receipt'
  UNION ALL
  SELECT lot.filling_id,opened.lot_id,'open',-opened.bags,opened.opened_at,max(opened.opened_at,lot.received_at),1,opened.id
   FROM filling_openings opened JOIN filling_lots lot ON lot.id=opened.lot_id
  ORDER BY sortAt,kindOrder,eventId
 `).all() as (LotAllocation&{fillingId:number;kind:'receipt'|'open';at:string})[];
 const totals=new Map<number,number>();
 const append=prepareMovementWrite(db);
 for(const {fillingId,kind,delta,at,lotId} of history){
  const beforeBags=totals.get(fillingId)??0;
  append({fillingId,kind,delta,beforeBags,at},[{lotId,delta}]);
  totals.set(fillingId,beforeBags+delta);
 }
}

function addFillingLots(db:Database.Database,fillingId:number,bags:number,source:FillingLot['source'],at:string){
 const insert=db.prepare(`INSERT INTO filling_lots(filling_id,received_at,received_bags,sealed_bags,source,sale_eligible)
  VALUES(?,?,?,?,?,?)`);
 const allocations:LotAllocation[]=[];
 for(let remaining=bags;remaining>0;){
  const received=Math.min(9999,remaining);
  const {lastInsertRowid}=insert.run(fillingId,at,received,received,source,source==='receipt'?1:0);
  allocations.push({lotId:Number(lastInsertRowid),delta:received});
  remaining-=received;
 }
 return allocations;
}

function removeFillingBags(db:Database.Database,fillingId:number,bags:number,before:number,lotId?:number){
 if(lotId!==undefined&&!validId(lotId))throw Error('请选择有效的进货批次。');
 if(bags>before)throw Error(`仓库只有 ${before} 袋完整馅料，请核对数量。`);
 const lots=(lotId===undefined
  ?db.prepare('SELECT id,sealed_bags sealedBags FROM filling_lots WHERE filling_id=? AND sealed_bags>0 ORDER BY id').all(fillingId)
  :db.prepare('SELECT id,sealed_bags sealedBags FROM filling_lots WHERE filling_id=? AND sealed_bags>0 AND id=?').all(fillingId,lotId)
 ) as {id:number;sealedBags:number}[];
 if(lotId!==undefined){
  if(!lots.length)throw Error('请选择这款馅料仍有整袋的进货批次。');
  if(bags>lots[0].sealedBags)throw Error(`这批馅料只剩 ${lots[0].sealedBags} 袋完整馅料，请核对数量。`);
 }
 const deduct=db.prepare('UPDATE filling_lots SET sealed_bags=sealed_bags-? WHERE id=?');
 const allocations:LotAllocation[]=[];
 let remaining=bags;
 for(const lot of lots){
  const quantity=Math.min(lot.sealedBags,remaining);
  deduct.run(quantity,lot.id);
  allocations.push({lotId:lot.id,delta:-quantity});
  remaining-=quantity;
  if(remaining===0)break;
 }
 return allocations;
}

function commitInventoryMovement(db:Database.Database,movement:MovementWrite,lots:LotAllocation[]){
 prepareMovementWrite(db)(movement,lots);
 updateFillingAlert(db,movement.fillingId,movement.at,movement.beforeBags+movement.delta);
 return fillingInventory(db);
}

export function receiveFilling(db:Database.Database,input:FillingBagsInput,now=new Date()){
 const {barcode,bags,operator}=validateBags(input);
 const at=now.toISOString();
 return db.transaction(()=>{
  const fillingId=fillingIdForBarcode(db,barcode);
  const {sealedBags:beforeBags}=readStock(db,fillingId);
  const lots=addFillingLots(db,fillingId,bags,'receipt',at);
  return commitInventoryMovement(db,{fillingId,kind:'receipt',delta:bags,beforeBags,at,operator},lots);
 }).immediate();
}

export function openFilling(db:Database.Database,input:FillingBagsInput,now=new Date()){
 const {barcode,bags,operator}=validateBags(input);
 const at=now.toISOString();
 return db.transaction(()=>{
  const fillingId=fillingIdForBarcode(db,barcode);
  const {sealedBags:beforeBags}=readStock(db,fillingId);
  const lots=removeFillingBags(db,fillingId,bags,beforeBags,input.lotId);
  // Roll back the entire FIFO deduction if the opening cannot identify a single lot.
  if(lots.length!==1)throw Error('一次拆袋只能登记一个批次。请按批次分别登记，核对首卖后再拆下一批。');
  const record=db.prepare('INSERT INTO filling_openings(lot_id,bags,opened_at) VALUES(?,?,?)');
  for(const {lotId,delta} of lots)record.run(lotId,-delta,at);
  return commitInventoryMovement(db,{fillingId,kind:'open',delta:-bags,beforeBags,at,operator},lots);
 }).immediate();
}

export function adjustFilling(db:Database.Database,input:FillingAdjustmentInput,now=new Date()){
 if(!input||!validId(input.fillingId)||!stockNumber(input.expectedBags)||!stockNumber(input.expectedRevision))
  throw Error('库存信息已变化，请刷新后重新操作。');
 const {fillingId,kind,expectedBags,expectedRevision}=input;
 const reason=requiredText(input.reason,240,'变动原因');
 const operator=requiredText(input.operator,80,'经手人');
 const at=now.toISOString();
 let delta:number;
 if(input.kind==='stocktake'){
  if(!stockNumber(input.countedBags)||input.countedBags>1_000_000)throw Error('请输入 0～1000000 之间的实盘整袋数量。');
  delta=input.countedBags-expectedBags;
 }else{
  if((input.kind!=='damage'&&input.kind!=='return')||!Number.isSafeInteger(input.bags)||input.bags<1||input.bags>9999)
   throw Error('请输入 1～9999 之间的出库整袋数量。');
  delta=-input.bags;
 }
 return db.transaction(()=>{
  const stock=readStock(db,fillingId);
  if(stock.revision!==expectedRevision||stock.sealedBags!==expectedBags)throw Error('库存已变化，请按最新账面数量重新核对。');
  const lots=delta===0?[]:delta>0?addFillingLots(db,fillingId,delta,'stocktake',at):
   removeFillingBags(db,fillingId,-delta,stock.sealedBags,input.kind==='stocktake'?undefined:input.lotId);
  return commitInventoryMovement(db,{fillingId,kind,delta,beforeBags:stock.sealedBags,at,reason,operator},lots);
 }).immediate();
}

export function undoFillingMovement(db:Database.Database,input:FillingUndoInput,now=new Date()){
 if(!input||!validId(input.movementId)||!stockNumber(input.expectedRevision))throw Error('请选择有效的库存记录。');
 const reason=requiredText(input.reason,240,'冲销原因');
 const operator=requiredText(input.operator,80,'经手人');
 const at=now.toISOString();
 return db.transaction(()=>{
  const movement=db.prepare(`${movementSelect} WHERE m.id=?`).get(input.movementId) as FillingMovement|undefined;
  if(!movement)throw Error('找不到这条库存记录，请刷新后重试。');
  const stock=readStock(db,movement.fillingId);
  if(stock.revision!==input.expectedRevision)throw Error('库存已变化，请按最新记录重新核对。');
  if(movement.undoBlockedReason)throw Error(movement.undoBlockedReason);
  const allocations=db.prepare('SELECT lot_id lotId,-delta delta FROM filling_movement_lots WHERE movement_id=?').all(movement.id) as LotAllocation[];
  const restore=db.prepare(`UPDATE filling_lots SET sealed_bags=sealed_bags+?,
   sale_eligible=CASE WHEN ? THEN 0 ELSE sale_eligible END WHERE id=?`);
  for(const {lotId,delta} of allocations)restore.run(delta,movement.kind==='receipt'?1:0,lotId);
  return commitInventoryMovement(db,{
   fillingId:movement.fillingId,kind:'reversal',delta:-movement.delta,beforeBags:stock.sealedBags,
   at,reason,operator,reversesId:movement.id
  },allocations);
 }).immediate();
}

function openingForSale(db:Database.Database){
 return db.prepare(`
  SELECT m.id openingId, min(l.id) lotId
  FROM filling_movements m
  JOIN filling_movement_lots allocation ON allocation.movement_id=m.id
  JOIN filling_lots l ON l.id=allocation.lot_id
  WHERE m.id=(
   SELECT opened.id FROM filling_movements opened
   WHERE opened.filling_id=? AND opened.kind='open' AND opened.created_at<=?
    AND NOT EXISTS(SELECT 1 FROM filling_movements reversed WHERE reversed.reverses_id=opened.id)
   ORDER BY opened.created_at DESC,opened.id DESC LIMIT 1
  )
  GROUP BY m.id
  HAVING count(*)=1 AND min(l.source)='receipt' AND min(l.sale_eligible)=1
 `);
}

type SaleOpening={openingId:number;lotId:number};

// Existing multi-lot openings cannot be assigned by guessing the order of sales.
export function reviewFillingSale(db:Database.Database,lotId:number,saleId:number){
 if(!validId(lotId)||!validId(saleId))throw Error('请输入有效的销售流水号。');
 const sale=db.prepare(`SELECT t.*,m.id openingId FROM filling_lots l
  JOIN filling_movement_lots a ON a.lot_id=l.id
  JOIN filling_movements m ON m.id=a.movement_id AND m.kind='open'
  JOIN filling_products p ON p.filling_id=l.filling_id
  JOIN transactions t ON t.product_id=p.product_id AND t.id=?
  WHERE l.id=? AND l.source='receipt' AND l.sale_eligible=1 AND l.first_sale_id IS NULL
   AND t.tx_type='SALE' AND t.is_voided=0 AND t.created_at>=m.created_at
   AND NOT EXISTS(SELECT 1 FROM filling_movements r WHERE r.reverses_id=m.id)
   AND NOT EXISTS(SELECT 1 FROM filling_sale_lots s WHERE s.sale_id=t.id)
  ORDER BY m.created_at DESC,m.id DESC LIMIT 1`).get(saleId,lotId) as Transaction&{openingId:number}|undefined;
 if(!sale)throw Error('请核对批次和流水号。只能选择拆袋后、商品对应、有效且尚未关联的销售。');
 return sale;
}

export function confirmFillingSale(db:Database.Database,lotId:number,saleId:number,txUid:string,openingId:number){
 return db.transaction(()=>{
  const sale=reviewFillingSale(db,lotId,saleId);
  if(sale.tx_uid!==txUid||sale.openingId!==openingId)throw Error('销售或拆袋记录已变化，请重新核对。');
  db.prepare('INSERT INTO filling_sale_lots(sale_id,lot_id,opening_id) VALUES(?,?,?)').run(sale.id,lotId,openingId);
  db.prepare('UPDATE filling_lots SET first_sale_id=? WHERE id=?').run(sale.id,lotId);
  return fillingInventory(db);
 }).immediate();
}

function backfillVerifiedFirstSales(db:Database.Database){
 const links=db.prepare(`SELECT l.id lotId,l.filling_id fillingId,sale.id saleId,
  CASE WHEN sale.tx_type='SALE' AND sale.is_voided=0 THEN sale.created_at END createdAt
  FROM filling_lots l JOIN transactions sale ON sale.id=l.first_sale_id
  WHERE NOT EXISTS(SELECT 1 FROM filling_sale_lots current WHERE current.sale_id=sale.id)`
 ).all() as {lotId:number;fillingId:number;saleId:number;createdAt:string|null}[];
 const findOpening=openingForSale(db);
 const register=db.prepare('INSERT INTO filling_sale_lots(sale_id,lot_id,opening_id) VALUES(?,?,?)');
 const clear=db.prepare('UPDATE filling_lots SET first_sale_id=NULL WHERE id=?');
 for(const link of links){
  const opening=link.createdAt?findOpening.get(link.fillingId,link.createdAt) as SaleOpening|undefined:undefined;
  if(opening?.lotId===link.lotId)register.run(link.saleId,link.lotId,opening.openingId);
  else clear.run(link.lotId);
 }
}

export function linkFillingFirstSale(db:Database.Database,sale:Transaction){
 if(sale.tx_type!=='SALE'||sale.is_voided)return;
 const fillingId=db.prepare('SELECT filling_id FROM filling_products WHERE product_id=?').pluck().get(sale.product_id);
 if(fillingId===undefined)return;
 const opening=openingForSale(db).get(fillingId,sale.created_at) as SaleOpening|undefined;
 if(!opening)return;
 db.prepare('INSERT INTO filling_sale_lots(sale_id,lot_id,opening_id) VALUES(?,?,?)').run(sale.id,opening.lotId,opening.openingId);
 db.prepare(`UPDATE filling_lots SET first_sale_id=? WHERE id=? AND (first_sale_id IS NULL OR EXISTS(
  SELECT 1 FROM transactions first WHERE first.id=filling_lots.first_sale_id AND (first.created_at,first.id)>(?,?)
 ))`).run(sale.id,opening.lotId,sale.created_at,sale.id);
}

export function replaceVoidedFillingFirstSale(db:Database.Database,saleId:number){
 db.prepare(`UPDATE filling_lots AS lot SET first_sale_id=(
   SELECT sale.id FROM filling_sale_lots linked JOIN transactions sale ON sale.id=linked.sale_id
   WHERE linked.lot_id=lot.id AND sale.is_voided=0
   ORDER BY sale.created_at,sale.id LIMIT 1
  ) WHERE lot.first_sale_id=?`).run(saleId);
}
