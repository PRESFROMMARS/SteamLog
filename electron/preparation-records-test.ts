import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {Ledger,LEDGER_SCHEMA_VERSION} from './database';
import {preparationDay,savePreparationDay} from './preparation-records';
import {recommendPreparation} from './preparation';
import {BackupService,validateBackup} from './backup';
import {clearTransactions} from './demo';
import type {PreparationDayInput,PreparationItemInput} from './types';
const now=new Date('2026-10-18T08:00:00Z'),root=path.resolve('.cache',`preparation-records-${process.pid}`),file=path.join(root,'db','ledger.db');fs.mkdirSync(path.dirname(file),{recursive:true});
let ledger=new Ledger(file);
const save=(date:string,products:PreparationItemInput[]=[],status:PreparationDayInput['status']='auto',completed=false)=>savePreparationDay(ledger.db,{date,status,completed,products},now);
const forecast=(buffer=10)=>recommendPreparation(ledger.db,buffer,now);

function verifyStockoutReplenishmentUpgrade(){
 const runtimeRoot=path.join(root,'v10-stockout-records');
 const file=path.join(runtimeRoot,'db','ledger.db');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const date='2026-10-18';
 const previous=new Ledger(file);
 let productId:number;
 let oldDay:ReturnType<typeof preparationDay>;
 try{
  const sql=String(previous.db.prepare("SELECT sql FROM sqlite_schema WHERE name='preparation_items'").pluck().get());
  const oldTable=sql.replace(/\)\s*$/,',CHECK(stockout=0 OR remaining IS NULL OR remaining=0))');
  previous.db.exec(`DROP TABLE preparation_items; ${oldTable};
   CREATE INDEX idx_preparation_items_product_date ON preparation_items(product_id,business_date);
   PRAGMA user_version=10;`);
  const product=previous.product('B001')!;
  productId=product.id;
  previous.record(product,'KEYBOARD',10,'SALE',now);
  oldDay=savePreparationDay(previous.db,{date,status:'open',completed:true,
   products:[{productId,stockout:true,prepared:10,remaining:0}]},now);
  assert.throws(()=>previous.db.prepare('UPDATE preparation_items SET remaining=1').run(),/CHECK constraint failed/);
 }finally{previous.close();}

 const updated=new Ledger(file);
 try{
  assert.equal(updated.db.pragma('user_version',{simple:true}),LEDGER_SCHEMA_VERSION);
  assert.deepEqual(preparationDay(updated.db,date,now),oldDay);
  assert.equal(updated.db.prepare("SELECT tbl_name FROM sqlite_schema WHERE name='idx_preparation_items_product_date'").pluck().get(),'preparation_items');
  const afterRestock=savePreparationDay(updated.db,{date,status:'open',
   products:[{productId,stockout:true,prepared:14,remaining:4}]},now);
  const row=afterRestock.products.find(item=>item.productId===productId);
  assert(row?.stockout);assert.equal(row.remaining,4);assert.equal(row.sold,10);assert(afterRestock.completed);
  assert.throws(()=>updated.db.prepare('UPDATE preparation_items SET remaining=15').run(),/CHECK constraint failed/);
  assert.deepEqual(updated.db.pragma('foreign_key_check'),[]);
  const safety=new BackupService(runtimeRoot,process.cwd(),()=>updated).list().find(item=>item.trigger==='pre-upgrade-safety');
  assert(safety);
  assert.equal(validateBackup(path.join(runtimeRoot,'backups',safety.filename)),10);
 }finally{updated.close();}
}

async function test(){try{
 const p=ledger.product('B001')!,q=ledger.product('S001')!;
 const stock=(productId:number,prepared:number|null,remaining:number|null,stockout=false)=>({productId,prepared,remaining,stockout});
 const row=()=>forecast().products.find(r=>r.id===p.id)!;
 const record=(date:string,qty:number,product=p)=>ledger.record(product,'KEYBOARD',qty,'SALE',new Date(date+'T08:00:00+08:00'));
 assert.equal(ledger.db.pragma('user_version',{simple:true}),LEDGER_SCHEMA_VERSION);assert.equal(preparationDay(ledger.db,'2026-10-18',now).completed,false);
 record('2026-10-17',50);save('2026-10-17',[stock(p.id,50,0,true)]);
 assert.equal(row().recentAverage,null);assert.equal(row().recommended,55);assert.equal(row().stockoutDays,1);assert.equal(row().method,'stockout');assert.equal(recommendPreparation(ledger.db,0,now).products.find(r=>r.id===p.id)!.recommended,55);assert.equal(recommendPreparation(ledger.db,50,now).products.find(r=>r.id===p.id)!.recommended,75);
 record('2026-10-18',100);save('2026-10-18',[stock(p.id,100,0,true)]);assert.equal(forecast().includesToday,false);assert.equal(row().recommended,55);
 const replenished=stock(p.id,120,20,true);
 save('2026-10-18',[replenished],'open',true);assert.equal(forecast().includesToday,true);assert.equal(forecast().end,'2026-10-18');assert.equal(row().recommended,110);
 assert.equal(row().recordedDays,0);assert.equal(row().advice,'increase');
 const replenishedDay=savePreparationDay(ledger.db,{date:'2026-10-18',status:'open',products:[replenished]},now);
 assert.equal(replenishedDay.completed,true);
 assert.deepEqual(replenishedDay.products.find(item=>item.productId===p.id),{
  ...replenished,name:p.name,category:p.category,active:1,sold:100
 });
 save('2026-10-19',[],'closed');assert(forecast().targetClosed);assert.equal(forecast().total,0);assert(forecast().products.every(p=>p.recommended===0));save('2026-10-19',[],'auto');assert(!forecast().targetClosed);
 save('2026-10-17',[],'closed');assert.equal(forecast().closedDays,1);assert.equal(row().stockoutDays,1);assert.equal(ledger.get(1).quantity,50);save('2026-10-17',[],'auto');
 // Explicitly open zero-sale days are observations, without inventing pre-launch product history.
 save('2026-10-16',[stock(q.id,100,40)],'open');save('2026-10-15',[stock(q.id,100,30)],'open');
 const leftover=forecast().products.find(r=>r.id===q.id)!;assert.equal(leftover.advice,'reduce');assert.equal(leftover.recordedDays,2);assert.equal(leftover.remainingAverage,35);assert.equal(leftover.recommended,0);
 save('2026-10-16',[stock(q.id,100,null)],'open');assert.equal(forecast().products.find(r=>r.id===q.id)!.recordedDays,1);
 const before=preparationDay(ledger.db,'2026-10-18',now);
 for(const bad of [stock(p.id,-1,0),stock(p.id,2,3),stock(p.id,2,3,true),stock(p.id,1.5,0),stock(p.id,NaN,0),stock(p.id,1e6+1,0)])assert.throws(()=>save('2026-10-18',[bad]));
 assert.throws(()=>save('2026-10-18',[stock(p.id,1,0),stock(p.id,1,0)]));assert.throws(()=>save('2026-10-18',[stock(99999,1,0)],'closed'));assert.deepEqual(preparationDay(ledger.db,'2026-10-18',now),before);
 assert.throws(()=>save('2026-10-20',[],'closed'));assert.throws(()=>save('2026-10-19',[stock(p.id,1,0)]));assert.throws(()=>save('2026-10-19',[],'open',true));assert.throws(()=>save('2026-10-18',[],'closed',true));assert.throws(()=>save('2026-02-30'));
 const prepared=ledger.saveProduct({sku:'PREPONLY',name:'只记备货',category:'包子',price:'1',sort_order:1,is_active:1});save('2026-10-17',[stock(prepared.id,5,2)]);assert.equal(ledger.deleteProduct(prepared.id).archived,true);assert(preparationDay(ledger.db,'2026-10-17',now).products.some(r=>r.productId===prepared.id&&!r.active));
 ledger.close();ledger=new Ledger(file);assert.equal(preparationDay(ledger.db,'2026-10-18',now).completed,true);assert.equal(row().recommended,110);
 const backup=new BackupService(root,process.cwd(),()=>ledger);const copy=await backup.backup('manual');validateBackup(path.join(root,'backups',copy.filename));
 save('2026-10-18',[stock(p.id,100,0,false)],'auto',false);await backup.restore(copy.filename,next=>{ledger=next;});assert.equal(preparationDay(ledger.db,'2026-10-18',now).completed,true);assert.equal(row().recommended,110);
 assert.equal(preparationDay(ledger.db,'2026-10-18',now).products.find(item=>item.productId===p.id)?.remaining,20);
 clearTransactions(ledger);assert.equal((ledger.db.prepare('SELECT count(*) n FROM preparation_items').get() as {n:number}).n,0);assert.equal((ledger.db.prepare('SELECT count(*) n FROM preparation_days').get() as {n:number}).n,0);
 // A real old v4 file upgrades with empty daily records and its sales intact.
 const count=ledger.products().length;
 const oldSale=record('2026-10-17',1);
 const guard=String(ledger.db.prepare("SELECT sql FROM sqlite_master WHERE name='immutable_tx'").pluck().get())
  .replace('AND NEW.half_price=OLD.half_price','').replace('AND NEW.refund_of IS OLD.refund_of','');
 ledger.db.exec('DROP TRIGGER immutable_tx; DROP INDEX idx_tx_refund_of; ALTER TABLE transactions DROP COLUMN refund_of; ALTER TABLE transactions DROP COLUMN half_price; DROP TABLE preparation_items; DROP TABLE preparation_days; PRAGMA user_version=4;');ledger.db.exec(guard);ledger.close();ledger=new Ledger(file);assert.equal(ledger.db.pragma('user_version',{simple:true}),LEDGER_SCHEMA_VERSION);assert.equal(ledger.products().length,count);assert.deepEqual(ledger.get(oldSale.id),oldSale);assert.equal(preparationDay(ledger.db,'2026-10-18',now).status,'auto');
 const upgrade=backup.list().find(item=>item.trigger==='pre-upgrade-safety');
 assert(upgrade);
 validateBackup(path.join(root,'backups',upgrade.filename));
 const previous=new Database(path.join(root,'backups',upgrade.filename),{readonly:true,fileMustExist:true});
 try{
  assert.equal(previous.pragma('user_version',{simple:true}),4);
  assert.equal(previous.prepare('SELECT tx_uid FROM transactions WHERE id=?').pluck().get(oldSale.id),oldSale.tx_uid);
 }finally{previous.close();}
 for(const item of backup.list())if(item.filename!==upgrade.filename)fs.unlinkSync(path.join(root,'backups',item.filename));
 await backup.startup();
 const startup=backup.list().find(item=>item.trigger==='startup');
 assert(startup);
 assert.equal(validateBackup(path.join(root,'backups',startup.filename)),LEDGER_SCHEMA_VERSION);
 verifyStockoutReplenishmentUpgrade();
 console.log('PASS daily preparation: shortage floors, replenishment leftovers, manual completion, planned closures, atomic validation, v4/v10 migration, backup/restore, and clear.');
}finally{if(ledger.db.open)ledger.close();fs.rmSync(root,{recursive:true,force:true});}}
test().catch(error=>{console.error(error);process.exitCode=1;});
