import type Database from 'better-sqlite3';
import {createHash} from 'node:crypto';
import type {RangeSummary} from './types';

export type CloseoutCheckpoint = Pick<RangeSummary,'validTransactions'|'voids'> & {date:string};

// Ledger rows are append-only and each row can be voided once. These two counts detect either change.
const key = ({date}:CloseoutCheckpoint) => `closeout:${date}`;
const counts = ({validTransactions,voids}:CloseoutCheckpoint) => `${validTransactions}:${voids}`;

// Compare saved business values, including blank vs. zero, independently of timestamps and sales.
const preparationKey=(date:string)=>`closeout:${date}:preparation`;
function preparationSignature(db:Database.Database,date:string){
 const day=db.prepare('SELECT status,completed FROM preparation_days WHERE business_date=?').get(date);
 const items=db.prepare('SELECT product_id,stockout,prepared,remaining FROM preparation_items WHERE business_date=? ORDER BY product_id').all(date);
 return createHash('sha256').update(JSON.stringify([day,items])).digest('hex');
}

export function rememberLegacyPreparation(db:Database.Database,date:string){
 const has=db.prepare('SELECT 1 FROM settings WHERE key=?');
 if(has.get(`closeout:${date}`)&&!has.get(preparationKey(date))){
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(preparationKey(date),preparationSignature(db,date));
 }
}

export function saveCloseoutCheckpoint(db:Database.Database,checkpoint:CloseoutCheckpoint){
 db.transaction(()=>{
  const save=db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  save.run(key(checkpoint),counts(checkpoint));
  save.run(preparationKey(checkpoint.date),preparationSignature(db,checkpoint.date));
 })();
}

export function beginCloseout(db:Database.Database,checkpoint:CloseoutCheckpoint){
 db.prepare(`INSERT INTO settings(key,value) VALUES(?,'pending')
  ON CONFLICT(key) DO UPDATE SET value='pending:' || settings.value
  WHERE settings.value NOT LIKE 'pending%'`).run(key(checkpoint));
}

export function closeoutCheckpointStatus(db:Database.Database,checkpoint:CloseoutCheckpoint){
 const saved=db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(key(checkpoint)) as string|undefined;
 const backupPending=saved==='pending'||!!saved?.startsWith('pending:');
 const previous=saved?.replace(/^pending:?/,'');
 const preparation=previous&&db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(preparationKey(checkpoint.date));
 return {
  started:saved!==undefined,
  backupPending,
  completed:!!previous&&!backupPending,
  changed:!!previous&&previous!==counts(checkpoint),
  preparationChanged:!!preparation&&preparation!==preparationSignature(db,checkpoint.date),
 };
}
