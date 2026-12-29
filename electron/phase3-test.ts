import {ledgerPath} from './ledger-path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import Database from 'better-sqlite3';
import {Ledger,LEDGER_SCHEMA_VERSION} from './database';
import {ScannerEngine} from './engine';
import {HistoryReader,queryHistory,queryRangeProducts,queryRangeSummary} from './analytics';
import {BackupService,recoverInterruptedRestore,validateBackup} from './backup';
import {CSVService,csvCell} from './csv';
import {clearTransactions,seedHistory} from './demo';
import {fillingInventory,saveFilling} from './filling-inventory';
import {openWithRecovery} from './recovery';
import {bucket,dayCount,validDate} from './ranges';
const root=path.resolve('.cache',`phase3-tests-${process.pid}`);fs.mkdirSync(root,{recursive:true});const main=ledgerPath(root);fs.mkdirSync(path.dirname(main),{recursive:true});let current=new Ledger(main);const now=new Date('2026-10-18T04:00:00Z');const engine=new ScannerEngine(current,()=>{},()=>now.getTime());const backups=new BackupService(root,process.cwd(),()=>current);const csv=new CSVService(root,process.cwd(),()=>current);
function count(ledger=current){return (ledger.db.prepare('SELECT count(*) n FROM transactions').get() as {n:number}).n;}
const replace=(next:Ledger)=>{current=next;engine.replaceLedger(next);backups.resetCounter();};

async function verifyDataPageRecovery(){
 const damagedRoot=path.join(root,'damaged-data-page');
 const file=ledgerPath(damagedRoot);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const ledger=new Ledger(file);
 let snapshotName:string;
 let damaged:Buffer;
 let wal:Buffer;
 try{
  ledger.record(ledger.product('B001')!,'SCANNER_1',1,'SALE',now);
  const service=new BackupService(damagedRoot,process.cwd(),()=>ledger);
  snapshotName=(await service.backup('manual')).filename;
  ledger.db.pragma('wal_checkpoint(TRUNCATE)');
  const page=Number(ledger.db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='transactions'").pluck().get());
  const pageSize=Number(ledger.db.pragma('page_size',{simple:true}));
  damaged=fs.readFileSync(file);
  const offset=(page-1)*pageSize;
  assert(page>1);
  assert.equal(damaged[offset],0x0d); // SQLite table-leaf header, separate from sqlite_schema.
  damaged[offset]=0xff;
  ledger.db.prepare("INSERT INTO settings(key,value) VALUES('recovery_wal_fixture','present')").run();
  wal=fs.readFileSync(file+'-wal');
 }finally{ledger.close();}
 fs.writeFileSync(file,damaged);
 fs.writeFileSync(file+'-wal',wal);

 const readonly=new Database(file,{readonly:true,fileMustExist:true});
 try{
  assert.equal(readonly.prepare("SELECT count(*) FROM sqlite_schema WHERE name IN ('products','transactions','settings')").pluck().get(),3);
  assert.equal(readonly.prepare("SELECT value FROM settings WHERE key='recovery_wal_fixture'").pluck().get(),'present');
 }finally{readonly.close();}

 await assert.rejects(()=>openWithRecovery(damagedRoot,process.cwd(),async details=>{
  assert(details.includes(snapshotName));
  return false;
 }),/已取消恢复/);
 assert.deepEqual(fs.readFileSync(file),damaged);
 assert.deepEqual(fs.readFileSync(file+'-wal'),wal);
 const quarantine=path.join(damagedRoot,'recovery-quarantine');
 assert(!fs.existsSync(quarantine));

 const recovered=await openWithRecovery(damagedRoot,process.cwd(),async()=>true);
 try{assert.equal(recovered.dashboard(now).summary.revenue,200);}finally{recovered.close();}
 const preserved=path.join(quarantine,fs.readdirSync(quarantine)[0]);
 assert.deepEqual(fs.readFileSync(path.join(preserved,'ledger.db')),damaged);
 assert.deepEqual(fs.readFileSync(path.join(preserved,'ledger.db-wal')),wal);
}

async function verifyFillingBarcodeRecovery(){
 const damagedRoot=path.join(root,'missing-barcode-registry');
 const file=ledgerPath(damagedRoot);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const ledger=new Ledger(file);
 let saved;
 try{
  const product=ledger.product('B001')!;
  saveFilling(ledger.db,{name:'鲜肉馅',barcode:'PACK-NEW',addBarcodes:['PACK-OLD'],productIds:[product.id]});
  const service=new BackupService(damagedRoot,process.cwd(),()=>ledger);
  saved=await service.backup('closeout',{date:'2026-10-18',validTransactions:0,voids:0});
  ledger.db.exec('DROP TABLE filling_barcodes');
 }finally{ledger.close();}
 const damaged=fs.readFileSync(file);
 await assert.rejects(()=>openWithRecovery(damagedRoot,process.cwd(),async details=>{
  assert(details.includes(saved.filename));
  assert.match(details,/缺少馅料条码/);
  return false;
 }),/已取消恢复/);
 assert.deepEqual(fs.readFileSync(file),damaged);
 const recovered=await openWithRecovery(damagedRoot,process.cwd(),async()=>true);
 try{assert.deepEqual(fillingInventory(recovered.db).fillings[0].barcodes,['PACK-NEW','PACK-OLD']);}
 finally{recovered.close();}
}

async function verifyHistoryRefresh(){
 const ledger=new Ledger(path.join(root,'reports.db'));
 const reader=new HistoryReader();
 const range={start:'2026-09-01',end:'2026-10-31',granularity:'weekly' as const};
 try{
  const db=ledger.db;
  const check=async()=>{
   const report=await reader.query(db,range);
   assert.deepEqual(report.summary,queryRangeSummary(db,range));
   assert.deepEqual(report.products.map(item=>({...item,peakHour:null})),queryRangeProducts(db,range));
   assert.equal(report.trend.reduce((n,r)=>n+r.units,0),report.summary.units);
   assert.equal(report.hours.reduce((n,r)=>n+r.revenue,0),report.summary.revenue);
   return report;
  };
  seedHistory(ledger,now);
  const initial=await check();
  const sale=ledger.record(ledger.product('B001')!,'KEYBOARD',3,'SALE',now);
  assert.equal((await check()).summary.units,initial.summary.units+3);
  ledger.void(sale.id,now);
  assert.equal((await check()).summary.units,initial.summary.units);
  clearTransactions(ledger);
  assert.equal((await check()).summary.validTransactions,0);
  ledger.record(ledger.product('D001')!,'KEYBOARD',2,'GIFT',now);
  assert.equal((await check()).summary.giftUnits,2);
  clearTransactions(ledger);
  ledger.record(ledger.product('D001')!,'KEYBOARD',3,'WASTE',now);
  assert.equal((await check()).summary.wasteUnits,3);
 }finally{await reader.idle();ledger.close();}
}

async function test(){
 await verifyHistoryRefresh();
 assert.equal(validDate('2026-02-30'),false);assert.equal(validDate('2026-99-01'),false);assert.equal(validDate('2024-02-29'),true);assert.equal(bucket('2021-01-01','weekly'),'2020-12-28');assert.equal(bucket('2026-01-01','monthly'),'2026-01');assert.equal(dayCount({start:'2024-02-28',end:'2024-03-01'}),3);
 await backups.startup();await backups.startup();assert.equal(backups.list().filter(b=>b.trigger==='startup').length,1);
 const demo=seedHistory(current,now);console.log(`Demo insertion: ${demo.inserted} rows in ${demo.elapsedMs.toFixed(2)} ms`);assert(demo.inserted>=1450&&demo.inserted<=1550);assert.throws(()=>seedHistory(current,now),/已生成/);
 const range={start:'2026-09-19',end:'2026-10-18',granularity:'daily' as const};const history=queryHistory(current.db,range);assert.equal(history.days,30);assert.equal(history.trend.length,30);assert(history.summary.units>1000);assert.equal(history.trend.reduce((n,b)=>n+b.revenue,0),history.summary.revenue);assert.equal(history.products.reduce((n,p)=>n+p.units,0),history.summary.units);assert.equal(history.hours.reduce((n,h)=>n+h.quantity,0),history.summary.units);assert(history.hours.slice(7,11).reduce((n,h)=>n+h.quantity,0)>history.summary.units*.6);
 const weekly=queryHistory(current.db,{...range,granularity:'weekly'}),monthly=queryHistory(current.db,{...range,granularity:'monthly'});assert.equal(weekly.trend.reduce((n,b)=>n+b.revenue,0),history.summary.revenue);assert.equal(monthly.trend.length,2);assert.equal(monthly.trend.reduce((n,b)=>n+b.units,0),history.summary.units);
 const unused=current.saveProduct({sku:'ZERO',name:'Unused',category:'Test',price:'3.00',sort_order:99,is_active:1});const empty=queryHistory(current.db,{start:'2040-01-01',end:'2040-01-03',granularity:'daily'});assert.equal(empty.summary.units,0);assert.equal(empty.trend.length,3);assert(empty.worstIds.includes(unused.id));assert.equal(queryHistory(current.db,range).products.find(p=>p.id===unused.id)?.units,0);
 // A separate online snapshot is exported; current catalog edits never rewrite detailed snapshots.
 const special=current.saveProduct({sku:'CSV-TEST',name:'=Name, "包"\nsecond line',category:'Test',price:'2.50',sort_order:100,is_active:1});const sold=engine.scan('KEYBOARD',special.sku)!;engine.refundSale(sold.id,sold.tx_uid,1,'KEYBOARD');
 const detail=await csv.export('transactions',range),summary=await csv.export('products',range);const bytes=fs.readFileSync(detail);assert.equal(bytes.subarray(0,3).toString('hex'),'efbbbf');const text=bytes.toString('utf8');assert(text.includes('招牌鲜肉包'));assert(text.includes('"\'=Name, ""包""\nsecond line"'));assert(text.includes('"-2.50"'));assert(text.includes('"VOIDED"'));assert(text.includes('\r\n'));assert(text.includes('Unit Price CNY'));assert(!text.includes('Unit Price $'));assert(fs.readFileSync(summary,'utf8').includes('Revenue Share %'));assert.equal(csvCell('=SUM(1,2)'), '"\'=SUM(1,2)"');assert.equal(csvCell('a"b'),'"a""b"');assert(!fs.readdirSync(path.join(root,'exports')).some(f=>f.includes('.export-')||f.endsWith('.partial')));
 assert.throws(()=>backups.setMirror('/private/tmp'),/系统或用户资料/);const mirror=path.join(root,'mirror');backups.setMirror(mirror);const baseline=await backups.backup('manual');assert.deepEqual(fs.readFileSync(path.join(root,'backups',baseline.filename)),fs.readFileSync(path.join(mirror,baseline.filename)));validateBackup(path.join(root,'backups',baseline.filename));
 // A successful copy call is not proof that a removable disk contains the right bytes.
 const copyFile=fs.promises.copyFile;
 try{
  fs.promises.copyFile=async(source,destination,flags)=>{
   await copyFile(source,destination,flags);
   if(path.dirname(String(destination))!==mirror)return;
   const file=fs.openSync(String(destination),'r+');
   try{fs.writeSync(file,Buffer.from('FAIL'),0,4,0);}finally{fs.closeSync(file);}
  };
  const rejected=await backups.backup('manual');
  assert.match(backups.mirrorError??'',/副本与本机备份不一致/);
  assert(!fs.existsSync(path.join(mirror,rejected.filename)));
  assert(!fs.existsSync(path.join(mirror,rejected.filename+'.partial')));
  validateBackup(path.join(backups.directory,rejected.filename));
  const reopened=new BackupService(root,process.cwd(),()=>current);
  await reopened.startup();
  assert.match(reopened.info().mirrorError??'',/上次 U 盘/);
 }finally{fs.promises.copyFile=copyFile;}
 await backups.backup('manual');
 const rechecked=new BackupService(root,process.cwd(),()=>current);
 await rechecked.startup();
 assert.equal(rechecked.info().mirrorError,null);
 const aliasCopy=path.join(root,'alias-validation.db');
 fs.copyFileSync(path.join(backups.directory,baseline.filename),aliasCopy);
 const aliasFixture=new Database(aliasCopy);
 try{
  aliasFixture.exec("INSERT INTO filling_types(id,name,barcode) VALUES(1,'鲜肉馅','PACK-A')");
  assert.throws(()=>validateBackup(aliasCopy),/缺少馅料的主条码/);
  aliasFixture.exec("INSERT INTO filling_barcodes(barcode,filling_id) VALUES('PACK-A',1),('ACT-UNDO',1)");
  assert.throws(()=>validateBackup(aliasCopy),/无效或冲突的馅料条码/);
  aliasFixture.exec("UPDATE filling_barcodes SET barcode='B001' WHERE barcode='ACT-UNDO'");
  assert.throws(()=>validateBackup(aliasCopy),/无效或冲突的馅料条码/);
  aliasFixture.exec("DELETE FROM filling_barcodes WHERE barcode='B001'");
  assert.equal(validateBackup(aliasCopy),LEDGER_SCHEMA_VERSION);
  aliasFixture.exec(`ALTER TABLE filling_barcodes RENAME TO unmodified_barcodes;
   CREATE TABLE filling_barcodes(barcode TEXT NOT NULL, filling_id INTEGER NOT NULL REFERENCES filling_types(id));
   INSERT INTO filling_barcodes SELECT * FROM unmodified_barcodes;`);
  assert.throws(()=>validateBackup(aliasCopy),/缺少馅料条码唯一性保护/);
 }finally{aliasFixture.close();}
 fs.rmSync(mirror,{recursive:true,force:true});await backups.backup('manual');assert(backups.mirrorError);assert(!fs.existsSync(mirror));backups.setMirror('');
 // Live records continue while online backup yields between page transfers.
 let scans=0;const hot=backups.backup('manual');const firing=new Promise<void>((resolve,reject)=>{const step=()=>{try{engine.scan('SCANNER_1','B001');scans++;if(scans<25)setImmediate(step);else resolve();}catch(e){reject(e);}};setImmediate(step);});await Promise.all([hot,firing]);assert.equal(scans,25);assert.equal(backups.info().busy,false);
 // The same count continues across the former 20:00 cutoff and across Taipei midnight.
 current.db.prepare("INSERT INTO settings(key,value) VALUES('recorded_total','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
 backups.resetCounter();
 current.onRecorded=()=>backups.recorded();
 for(let i=0;i<99;i++)engine.scan('SCANNER_2','S001',Date.parse('2026-10-18T20:30:00+08:00')+i);
 assert.equal(backups.list().filter(b=>b.trigger==='auto-100').length,0);
 engine.scan('SCANNER_2','S001',Date.parse('2026-10-19T00:01:00+08:00'));
 await backups.idle();
 const automaticNight=backups.list().filter(b=>b.trigger==='auto-100');
 assert.equal(automaticNight.length,1);
 const nightSnapshot=new Database(path.join(backups.directory,automaticNight[0].filename),{readonly:true});
 try{assert.equal(nightSnapshot.prepare("SELECT value FROM settings WHERE key='recorded_total'").pluck().get(),'100');}
 finally{nightSnapshot.close();}
 current.onRecorded=undefined;
 // A missing backup directory during the 100th scan cannot turn the committed sale into a failure.
 const detachedRoot=path.join(root,'missing-backup-directory'),scratch=new Ledger(':memory:');
 const detached=new BackupService(detachedRoot,process.cwd(),()=>scratch,()=>detached.info());
 const scratchEngine=new ScannerEngine(scratch,()=>{},()=>now.getTime());
 try{
  fs.mkdirSync(detached.directory,{recursive:true});
  fs.rmdirSync(detached.directory);
  scratch.db.prepare("INSERT INTO settings(key,value) VALUES('recorded_total','99')").run();
  scratch.onRecorded=()=>detached.recorded();
  scratchEngine.scan('SCANNER_1','MUL-05');
  assert.equal(scratchEngine.scan('SCANNER_1','B001')?.quantity,5);
  assert.equal(scratchEngine.states.SCANNER_1.multiplier,1);
  await detached.idle();
  const automatic=detached.list()[0];assert.equal(automatic.trigger,'auto-100');assert.equal(detached.info().busy,false);
  validateBackup(path.join(detached.directory,automatic.filename));
 }finally{await detached.idle();scratchEngine.close();scratch.close();}

 // SQLite can report a busy checkpoint without throwing when a reader holds the WAL open.
 const reader=new Database(main,{readonly:true});
 try{
  reader.exec('BEGIN');reader.prepare('SELECT count(*) FROM transactions').get();
  engine.scan('SCANNER_1','B001');
  const beforeLockedRestore=count();
  current.db.pragma('busy_timeout = 0');
  await assert.rejects(()=>backups.restore(baseline.filename,replace),/正在使用/);
  assert.equal(count(),beforeLockedRestore);
  assert(!fs.existsSync(path.join(root,'restore-staged.db')));
 }finally{reader.close();current.db.pragma('busy_timeout = 5000');}
 backups.setMirror(mirror);const before=count();await backups.restore(baseline.filename,replace);assert(count()<before);assert.equal(backups.info().mirrorPath,mirror);backups.setMirror('');const safety=backups.list().find(b=>b.trigger==='pre-restore-safety')!;await backups.restore(safety.filename,replace);assert.equal(count(),before);
 const removeFile=fs.rmSync;const rollback=path.join(root,'restore-rollback.db');
 try{
  fs.rmSync=(file,options)=>{if(file===rollback&&fs.existsSync(rollback))throw Error('Synthetic post-commit cleanup error');return removeFile(file,options);};
  await backups.restore(baseline.filename,replace);
  assert(count()<before);assert(fs.existsSync(rollback));
  assert(!fs.existsSync(path.join(root,'restore-intent.json')));
 }finally{fs.rmSync=removeFile;}
 await backups.restore(safety.filename,replace);assert.equal(count(),before);assert(!fs.existsSync(rollback));
 const invalidName=`${Date.now()}_manual_${randomUUID()}.db`;fs.writeFileSync(path.join(root,'backups',invalidName),'broken sqlite');await assert.rejects(()=>backups.restore(invalidName,replace));assert.equal(count(),before);fs.unlinkSync(path.join(root,'backups',invalidName));
 await backups.backup('pre-clear-safety');clearTransactions(current);assert.equal(count(),0);assert.equal(current.products().length,49);assert.equal(backups.info().demoSeeded,false);engine.scan('KEYBOARD','B001');assert.throws(()=>current.db.exec('DELETE FROM transactions'),/cannot be deleted/);
 for(let i=0;i<42;i++)await backups.backup('shutdown');assert.equal(backups.list().filter(b=>['shutdown','startup','auto-100'].includes(b.trigger)).length,40);assert(backups.list().some(b=>b.filename===baseline.filename));assert(backups.list().some(b=>b.trigger==='pre-clear-safety'));
 const oldestAutomatic=backups.list().filter(entry=>entry.trigger==='shutdown').at(-1)!;
 const expiredFile=path.join(backups.directory,oldestAutomatic.filename);
 try{
  fs.rmSync=(file,options)=>{
   if(file===expiredFile)throw Object.assign(Error('旧自动备份正在使用'),{code:'EBUSY'});
   return removeFile(file,options);
  };
  const saved=await backups.backup('shutdown');
  assert.equal(validateBackup(path.join(backups.directory,saved.filename)),LEDGER_SCHEMA_VERSION);
  assert(fs.existsSync(expiredFile));
  assert.equal(backups.info().backupError,null);
  assert(backups.info().backupCleanupError);
 }finally{fs.rmSync=removeFile;}
 await backups.backup('manual');
 assert(!fs.existsSync(expiredFile));
 assert.equal(backups.info().backupCleanupError,null);
 const recovery=await backups.backup('manual');engine.close();current.close();fs.copyFileSync(path.join(root,'backups',recovery.filename),path.join(root,'restore-rollback.db'));fs.writeFileSync(path.join(root,'restore-intent.json'),JSON.stringify({database:'db/ledger.db'}));fs.writeFileSync(main,'crashed during replacement');recoverInterruptedRestore(root);current=new Ledger(main);assert.equal(count(),1);assert(!fs.existsSync(path.join(root,'restore-intent.json')));validateBackup(main);current.close();fs.writeFileSync(main,'unreadable live database');await assert.rejects(()=>openWithRecovery(root,process.cwd(),async()=>false),/已取消恢复/);assert.equal(fs.readFileSync(main,'utf8'),'unreadable live database');current=await openWithRecovery(root,process.cwd(),async()=>true);assert.equal(count(),1);assert(fs.readdirSync(path.join(root,'recovery-quarantine')).length>0);
 current.close();
 const heldBackups=path.join(root,'held-backups');
 fs.renameSync(backups.directory,heldBackups);
 fs.writeFileSync(backups.directory,'directory obstruction');
 try{
  current=await openWithRecovery(root,process.cwd(),async()=>assert.fail('A valid ledger must open when backups are inaccessible'));
  await assert.rejects(()=>backups.startup());
  assert(backups.info().backupError);
  current.record(current.product('B001')!,'KEYBOARD',1,'SALE',now);
  assert.equal(count(),2);
 }finally{fs.unlinkSync(backups.directory);fs.renameSync(heldBackups,backups.directory);}
 current.db.pragma(`user_version = ${LEDGER_SCHEMA_VERSION+1}`);current.close();
 const newerLedger=fs.readFileSync(main);
 await assert.rejects(()=>openWithRecovery(root,process.cwd(),async()=>assert.fail('A newer ledger must never offer an older snapshot as recovery')),/先升级程序/);
 assert.deepEqual(fs.readFileSync(main),newerLedger);
 const emptyRoot=path.join(root,'empty-ledger'),emptyFile=ledgerPath(emptyRoot);
 fs.mkdirSync(path.dirname(emptyFile),{recursive:true});
 const fresh=await openWithRecovery(emptyRoot,process.cwd(),async()=>assert.fail('A new installation should open on its own'));
 assert.equal(fresh.products().length,47);
 fresh.close();
 fs.writeFileSync(emptyFile,'');
 await assert.rejects(()=>openWithRecovery(emptyRoot,process.cwd(),async()=>false),/账本文件为空/);
 assert.equal(fs.statSync(emptyFile).size,0);
 fs.unlinkSync(emptyFile);
 const foreign=new Database(emptyFile);foreign.exec('CREATE TABLE unrelated(id INTEGER PRIMARY KEY)');foreign.close();
 const foreignBytes=fs.readFileSync(emptyFile);
 await assert.rejects(()=>openWithRecovery(emptyRoot,process.cwd(),async()=>false),/核心数据表/);
 assert.deepEqual(fs.readFileSync(emptyFile),foreignBytes);
 fs.unlinkSync(emptyFile);
 fs.writeFileSync(emptyFile+'-wal','orphan WAL');
 await assert.rejects(()=>openWithRecovery(emptyRoot,process.cwd(),async()=>false),/当前账本缺失/);
 assert(!fs.existsSync(emptyFile));
 assert.equal(fs.readFileSync(emptyFile+'-wal','utf8'),'orphan WAL');
 fs.unlinkSync(emptyFile+'-wal');
 const legacyWal=path.join(emptyRoot,'steamlog.sqlite3-wal');
 fs.writeFileSync(legacyWal,'orphan legacy WAL');
 await assert.rejects(()=>openWithRecovery(emptyRoot,process.cwd(),async()=>false),/当前账本缺失/);
 assert(!fs.existsSync(emptyFile));
 assert.equal(fs.readFileSync(legacyWal,'utf8'),'orphan legacy WAL');
 fs.mkdirSync(path.join(emptyRoot,'backups'));
 fs.copyFileSync(path.join(root,'backups',recovery.filename),path.join(emptyRoot,'backups',recovery.filename));
 const recovered=await openWithRecovery(emptyRoot,process.cwd(),async()=>true);
 try{assert.equal(count(recovered),1);}finally{recovered.close();}
 await verifyDataPageRecovery();
 await verifyFillingBarcodeRecovery();
 console.log('PASS Phase 3: Taipei date/ISO-week/month aggregation, 30-day seeder, empty active products, BOM/quoted/formula-safe CSV, hot backup under scans, automatic triggers, mirror isolation/failure, retention, safety restore/rollback, clear and immutable-trigger recovery.');
}
test().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await csv.idle();await backups.idle();engine.close();if(current.db.open)current.close();fs.rmSync(root,{recursive:true,force:true});});
