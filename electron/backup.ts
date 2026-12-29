import {readableError} from './errors';
import {ledgerPath} from './ledger-path';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import Database from 'better-sqlite3';
import {businessTime,Ledger,LEDGER_SCHEMA_VERSION} from './database';
import {contained,durableJSON,syncFile,syncDirectory} from './paths';
import {accessibleMirror,configuredMirror,saveMirror,writeMirror,type MirrorConfig} from './mirror';
import {CLOSEOUT_BACKUP_DAYS,type BackupEntry,type BackupTrigger,type SystemInfo} from './types';
import {validDate} from './ranges';
import {saveCloseoutCheckpoint,type CloseoutCheckpoint} from './closeout-checkpoint';
import {assertFillingBarcodeRegistry} from './filling-inventory';
const automatic=new Set<BackupTrigger>(['startup','auto-100','shutdown']);
const pattern=/^(\d{13})_(startup|auto-100|manual|shutdown|pre-restore-safety|pre-clear-safety|pre-demo-safety|pre-timezone-safety|pre-upgrade-safety|closeout)_(?:(\d{4}-\d{2}-\d{2})--)?[a-f0-9-]+\.db$/;
/** Completed snapshots use rollback-journal mode so each backup is a standalone file. */
export function sealSnapshot(file:string,closeout?:CloseoutCheckpoint){
 const snapshot=new Database(file,{fileMustExist:true});
 try{
  snapshot.pragma('journal_mode = DELETE');
  if(closeout)saveCloseoutCheckpoint(snapshot,closeout);
 }finally{snapshot.close();}
}
export function validateBackup(file:string){
 const db=new Database(file,{readonly:true,fileMustExist:true});
 try{
  if(db.pragma('integrity_check',{simple:true})!=='ok')throw Error('备份完整性检查未通过，请选择其他备份。');
  if((db.pragma('foreign_key_check') as unknown[]).length)throw Error('备份中的商品关联已损坏，请选择其他备份。');
  for(const [table,columns] of Object.entries({products:['id','sku','name','category','price_cents','is_active','sort_order','created_at','updated_at'],transactions:['id','tx_uid','scanner_id','product_id','sku_snapshot','name_snapshot','category_snapshot','unit_price_cents_snapshot','quantity','tx_type','subtotal_cents','item_value_cents','is_voided','voided_at','created_at','business_date','hour_bucket'],settings:['key','value']})){
   if(!(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)))throw Error('这个文件不是有效的本程序账本备份。');
   const found=(db.pragma(`table_info(${table})`) as {name:string}[]).map(c=>c.name);if(columns.some(c=>!found.includes(c)))throw Error('备份格式不兼容，请选择其他备份或升级程序。');
  }
  const references=db.pragma('foreign_key_list(transactions)') as {table:string;from:string;to:string}[];if(!references.some(r=>r.table==='products'&&r.from==='product_id'&&r.to==='id'))throw Error('备份缺少商品关联保护，不能恢复，请选择其他备份。');
  for(const trigger of ['immutable_tx','no_tx_delete'])if(!db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger))throw Error('备份缺少流水保护，不能恢复，请选择其他备份。');
  const version=Number(db.pragma('user_version',{simple:true}));
  if(version>LEDGER_SCHEMA_VERSION)throw Error('备份由更新版本的程序创建，请先升级程序。');
  if(version>=6&&!(db.pragma('table_info(transactions)') as {name:string}[]).some(column=>column.name==='half_price'))throw Error('备份缺少流水的半价信息，不能恢复，请选择其他备份。');
  if(version>=7&&!(db.pragma('foreign_key_list(transactions)') as {table:string;from:string;to:string}[]).some(key=>key.table==='transactions'&&key.from==='refund_of'&&key.to==='id'))throw Error('备份缺少退款和原销售流水的关联，不能恢复。');
  if(version>=5)for(const [table,columns] of Object.entries({preparation_days:['business_date','status','completed','updated_at'],preparation_items:['business_date','product_id','stockout','prepared','remaining','updated_at']})){
   const found=(db.pragma(`table_info(${table})`) as {name:string}[]).map(c=>c.name);if(columns.some(c=>!found.includes(c)))throw Error('备份缺少完整的备货记录，不能恢复，请选择其他备份。');
  }
  if(version>=8)for(const [table,columns] of Object.entries({
   filling_types:['id','name','barcode'],filling_products:['product_id','filling_id'],
   filling_lots:['id','filling_id','received_at','received_bags','sealed_bags','first_sale_id',...(version===8?['staged_at']:[]),...(version>=10?['source','sale_eligible']:[])],
   filling_openings:['id','lot_id','bags','opened_at'],
   filling_alerts:['id','filling_id','level','created_at','resolved_at'],
   ...(version>=10?{
    filling_movements:['id','filling_id','kind','delta','before_bags','after_bags','created_at','reason','operator','reverses_id'],
    filling_movement_lots:['movement_id','lot_id','delta']
   }:{}),
   ...(version>=11?{filling_barcodes:['barcode','filling_id']}:{}),
   ...(version>=12?{filling_sale_lots:['sale_id','lot_id','opening_id']}:{})
  })){
   const found=(db.pragma(`table_info(${table})`) as {name:string}[]).map(c=>c.name);
   if(columns.some(c=>!found.includes(c)))throw Error('备份缺少完整的馅料库存记录，不能恢复，请选择其他备份。');
  }
  if(version>=8){
   const required:[string,string,string,string?][]=[
    ['filling_lots','first_sale_id','transactions','SET NULL'],['filling_lots','filling_id','filling_types'],
    ['filling_products','product_id','products'],['filling_products','filling_id','filling_types'],
    ['filling_openings','lot_id','filling_lots'],['filling_alerts','filling_id','filling_types']
   ];
   if(version>=10)required.push(
    ['filling_movements','filling_id','filling_types'],['filling_movements','reverses_id','filling_movements'],
    ['filling_movement_lots','movement_id','filling_movements'],['filling_movement_lots','lot_id','filling_lots']
   );
   if(version>=11)required.push(['filling_barcodes','filling_id','filling_types']);
   if(version>=12)required.push(
    ['filling_sale_lots','sale_id','transactions','CASCADE'],['filling_sale_lots','lot_id','filling_lots'],
    ['filling_sale_lots','opening_id','filling_movements']
   );
   for(const [owner,from,table,onDelete] of required){
    const keys=db.pragma(`foreign_key_list(${owner})`) as {table:string;from:string;to:string;on_delete:string}[];
    if(!keys.some(key=>key.from===from&&key.table===table&&key.to==='id'&&(!onDelete||onDelete===key.on_delete)))
     throw Error('备份缺少馅料库存关联保护，不能恢复，请选择其他备份。');
   }
  }
  if(version>=11)assertFillingBarcodeRegistry(db);
  return version;
 }finally{db.close();}
}
// Full integrity and foreign-key checks on a large file can otherwise block the
// scanner loop. If the worker cannot load, repeat the full verification locally.
export async function checkSnapshot(file:string){
 if(fs.statSync(file).size<2*1024*1024)return validateBackup(file);
 const result=await new Promise<{version:number}|{error:string}>((resolve,reject)=>{
  const worker=new Worker(path.join(__dirname,'backup-check.js'),{workerData:file});
  worker.once('message',resolve);
  worker.once('error',reject);
  worker.once('exit',()=>reject(Error('备份检查进程意外退出。')));
 }).catch(()=>({version:validateBackup(file)}));
 if('error' in result)throw Error(result.error);
 return result.version;
}
/** Incomplete restore always rolls back before the application opens SQLite. */
export function recoverInterruptedRestore(runtimeRoot:string){
 const journal=path.join(runtimeRoot,'restore-intent.json');if(!fs.existsSync(journal))return;
 const intent=JSON.parse(fs.readFileSync(journal,'utf8')) as {database?:string};
 const main=intent.database==='db/ledger.db'?ledgerPath(runtimeRoot):path.join(runtimeRoot,'steamlog.sqlite3'),rollback=path.join(runtimeRoot,'restore-rollback.db'),stage=path.join(runtimeRoot,'restore-staged.db');
 if(fs.existsSync(rollback)){validateBackup(rollback);for(const suffix of ['','-wal','-shm'])fs.rmSync(main+suffix,{force:true});fs.renameSync(rollback,main);}
 else if(!fs.existsSync(main))throw Error('恢复操作未完成且找不到账本，请联系家人使用恢复前的安全备份。');
 syncDirectory(path.dirname(main));syncDirectory(runtimeRoot);fs.rmSync(stage,{force:true});fs.rmSync(journal,{force:true});syncDirectory(runtimeRoot);
}
export class BackupService {
 private tail:Promise<unknown>=Promise.resolve();private pending=0;private lastAutoCounter=0;
 backupError:string|null=null;mirrorError:string|null=null;backupCleanupError:string|null=null;closeoutCleanupError:string|null=null;lastBackup:string|null=null;maintenance=false;integrity='尚未校验';
 readonly directory:string;
 constructor(readonly runtimeRoot:string,readonly projectRoot:string,private getLedger:()=>Ledger,private changed:()=>void=()=>{}){this.directory=contained(projectRoot,path.join(runtimeRoot,'backups'));this.resetCounter();}
 private setting(key:string){return (this.getLedger().db.prepare('SELECT value FROM settings WHERE key=?').get(key) as {value:string}|undefined)?.value??'';}
 list():BackupEntry[]{
  const directory=contained(this.projectRoot,this.directory);
  let filenames:string[];
  try{filenames=fs.readdirSync(directory);}
  catch(error){if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return [];throw error;}
  return filenames.flatMap(filename=>{
   const match=pattern.exec(filename);
   if(!match)return [];
   const trigger=match[2] as BackupTrigger;
   const closeoutDate=trigger==='closeout'&&validDate(match[3])?match[3]:undefined;
   const stat=fs.lstatSync(path.join(directory,filename),{throwIfNoEntry:false});
   return stat?.isFile()?[{filename,createdAt:new Date(Number(match[1])).toISOString(),size:stat.size,trigger,closeoutDate}]:[];
  }).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.filename.localeCompare(a.filename));
 }
 info():SystemInfo {
  const ledger=this.getLedger(),backups=this.list();
  return {runtimeRoot:this.runtimeRoot,databasePath:ledger.db.name,backups,mirrorPath:this.mirrorPath(),mirrorError:this.mirrorError,
   backupError:this.backupError,backupCleanupError:this.backupCleanupError,closeoutCleanupError:this.closeoutCleanupError,lastBackup:this.lastBackup??backups[0]?.createdAt??null,
   busy:this.pending>0,maintenance:this.maintenance,transactionCount:Number(ledger.db.prepare('SELECT count(*) FROM transactions').pluck().get()),
   demoSeeded:this.setting('demo_seeded')==='1',integrity:this.integrity,debounceMs:Number(this.setting('scan_debounce_ms'))||0,
   schemaVersion:Number(ledger.db.pragma('user_version',{simple:true}))};
 }
 private mirrorPath(){try{return configuredMirror(this.runtimeRoot)?.folder??'';}catch(error){this.mirrorError=readableError(error);return '';}}
 private get mirrorJournal(){return path.join(this.runtimeRoot,'mirror-pending.json');}
 private unfinished(config:MirrorConfig):string[]{
  if(!fs.existsSync(this.mirrorJournal))return [];
  const previous=JSON.parse(fs.readFileSync(this.mirrorJournal,'utf8'));
  if(previous?.device!==config.device||previous.inode!==config.inode||previous.folder!==config.folder)return [];
  return previous.files.filter((name:unknown)=>typeof name==='string'&&pattern.test(name));
 }
 private checkMirror(){
  try{
   const config=configuredMirror(this.runtimeRoot);
   this.mirrorError=null;
   if(!config)return;
   accessibleMirror(config);
   if(this.unfinished(config).length)this.mirrorError='上次 U 盘副本未确认完成，请点“立即备份”重新校验。';
  }catch(error){this.mirrorError=readableError(error);}
 }
 setMirror(folder:string){saveMirror(this.runtimeRoot,this.projectRoot,folder);this.checkMirror();this.changed();}
 private async copyMirror(config:MirrorConfig,file:string){
  // Persist the attempt before touching removable media. A crash or unplug
  // must remain visible even when startup can reuse today's local snapshot.
  const prior=this.unfinished(config);
  durableJSON(this.mirrorJournal,{...config,files:[...prior,path.basename(file)]});
  await writeMirror(config,file);
  // Only our tracked temporary files, on the very same directory identity,
  // after a replacement has passed readback. Never sweep a shared drive.
  for(const name of prior){
   const partial=path.join(accessibleMirror(config),name+'.partial');
   if(fs.lstatSync(partial,{throwIfNoEntry:false})?.isFile())fs.unlinkSync(partial);
  }
  fs.unlinkSync(this.mirrorJournal);
 }
 backup(trigger:BackupTrigger,closeout?:CloseoutCheckpoint):Promise<BackupEntry>{
  this.pending++;
  const operation=this.tail.then(()=>this.perform(trigger,closeout)).finally(()=>{this.pending--;this.changed();});
  this.tail=operation.catch(()=>{});
  this.changed();
  return operation;
 }
 private async perform(trigger:BackupTrigger,closeout?:CloseoutCheckpoint){
  const date=closeout?.date;
  if(trigger==='closeout'&&!validDate(date))throw Error('请选择有效的日结日期。');
  const tag=trigger==='closeout'?`${date}--`:'';
  const filename=`${Date.now()}_${trigger}_${tag}${randomUUID()}.db`,file=contained(this.projectRoot,path.join(this.directory,filename)),partial=file+'.partial';
  try{
   fs.mkdirSync(path.dirname(file),{recursive:true});
   await this.getLedger().db.backup(partial);sealSnapshot(partial,closeout);await checkSnapshot(partial);syncFile(partial);fs.renameSync(partial,file);syncDirectory(this.directory);
   this.integrity='ok';this.lastBackup=new Date().toISOString();this.backupError=null;
   this.mirrorError=null;
   try{const config=configuredMirror(this.runtimeRoot);if(config)await this.copyMirror(config,file);}
   catch(error){this.mirrorError=readableError(error);}

   const saved=this.list();
   const entry=saved.find(e=>e.filename===filename);
   if(!entry)throw Error('刚创建的备份已不在备份目录，请检查文件夹后重试。');
   const old=saved.filter(e=>automatic.has(e.trigger)&&e.filename!==filename).slice(automatic.has(trigger)?39:40);
   this.backupCleanupError=null;
   for(const expired of old){
    try{fs.rmSync(path.join(this.directory,expired.filename),{force:true});}
    catch(error){this.backupCleanupError=readableError(error);}
   }
   if(entry.closeoutDate)this.pruneCloseouts(saved,entry);
   return entry;
  }catch(error){
   this.backupError=readableError(error);
   try{fs.rmSync(partial,{force:true});}catch{/* Preserve the original backup error. */}
   throw error;
  }
 }
 private pruneCloseouts(saved:BackupEntry[],fresh:BackupEntry){
  this.closeoutCleanupError=null;
  const retained=new Set([fresh.closeoutDate]);
  const dated=saved.filter(backup=>backup.closeoutDate&&backup.filename!==fresh.filename)
   .sort((a,b)=>b.closeoutDate!.localeCompare(a.closeoutDate!));
  for(const backup of dated){
   if(retained.size<CLOSEOUT_BACKUP_DAYS&&!retained.has(backup.closeoutDate)){
    retained.add(backup.closeoutDate);
    continue;
   }
   try{fs.rmSync(path.join(this.directory,backup.filename),{force:true});}
   catch(error){this.closeoutCleanupError=readableError(error);}
  }
 }
 async startup(now=new Date()){
  this.checkMirror();
  this.changed();
  const today=businessTime(now).date;
  for(const entry of this.list()){
   if(entry.trigger==='pre-upgrade-safety'||businessTime(new Date(entry.createdAt)).date!==today)continue;
   try{
    if(validateBackup(path.join(this.directory,entry.filename))===LEDGER_SCHEMA_VERSION){
     this.integrity='ok';
     return;
    }
   }catch{/* Try another snapshot. */}
  }
  await this.backup('startup');
 }
 resetCounter(){this.lastAutoCounter=Math.floor(Number(this.setting('recorded_total'))/100)*100;}
 recorded(){const total=Number(this.setting('recorded_total'));if(total>this.lastAutoCounter&&total%100===0){this.lastAutoCounter=total;void this.backup('auto-100').catch(()=>{});}}
 async idle(){await this.tail;}
 async restore(filename:string,replace:(ledger:Ledger)=>void){
  if(typeof filename!=='string'||path.basename(filename)!==filename||!this.list().some(e=>e.filename===filename))throw Error('请从本机历史备份列表中选择一个备份。');
  const source=contained(this.projectRoot,path.join(this.directory,filename));validateBackup(source);
  const main=ledgerPath(this.runtimeRoot),stage=path.join(this.runtimeRoot,'restore-staged.db'),rollback=path.join(this.runtimeRoot,'restore-rollback.db'),journal=path.join(this.runtimeRoot,'restore-intent.json');
  // Pin the selected immutable snapshot before queued automatic pruning can run.
  const old=this.getLedger();
  try{
   // A prior committed restore may have left its rollback file after cleanup failed.
   // Never let that file stand in for the ledger being replaced now.
   if(!fs.existsSync(journal))fs.rmSync(rollback,{force:true});
   fs.copyFileSync(source,stage);sealSnapshot(stage);syncFile(stage);validateBackup(stage);
   await this.backup('pre-restore-safety');await this.idle();
   const checkpoint=old.db.pragma('wal_checkpoint(TRUNCATE)') as {busy:number}[];
   if(checkpoint.some(row=>row.busy))throw Error('账本正在使用中，请关闭其他读取账本的程序后重试恢复。');
   old.close();
  }catch(error){fs.rmSync(stage,{force:true});throw error;}
  let next:Ledger|undefined;
  try{
   durableJSON(journal,{operation:'restore',source:filename,database:'db/ledger.db'});fs.renameSync(main,rollback);fs.renameSync(stage,main);syncDirectory(path.dirname(main));syncDirectory(this.runtimeRoot);
   next=new Ledger(main);validateBackup(main);
   replace(next);
   fs.rmSync(journal,{force:true});
  }catch(error){
   if(next?.db.open)next.close();
   if(fs.existsSync(rollback)){for(const suffix of ['','-wal','-shm'])fs.rmSync(main+suffix,{force:true});fs.renameSync(rollback,main);}
   replace(new Ledger(main));fs.rmSync(stage,{force:true});fs.rmSync(journal,{force:true});syncDirectory(path.dirname(main));syncDirectory(this.runtimeRoot);throw error;
  }
  try{syncDirectory(this.runtimeRoot);fs.rmSync(rollback,{force:true});}
  catch{/* The new ledger is committed; retry cleanup before a later restore. */}
  this.integrity='ok';
  this.changed();
 }
}
