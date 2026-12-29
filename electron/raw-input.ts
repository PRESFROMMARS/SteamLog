import type {GunId,RawDevice,RawInputStatus,ScannerId} from './types';
import {isWindowsScannerBarcode} from './scan-barcode';
export interface RawScan {type:'scan';hDevice:string;deviceName:string;barcode:string;burstMs:number;ts:number}
export interface MappingStore {get(key:string):string;save(values:Record<string,string>):void}
const guns:GunId[]=['SCANNER_1','SCANNER_2'];
export const scannerMappingKey=(gun:GunId)=>gun==='SCANNER_1'?'scanner_1_device':'scanner_2_device';
const identity=(name:string)=>name.toUpperCase();
export function parseRawPacket(line:string):RawScan|{type:'ready'}|{type:'heartbeat'}|{type:'removed'|'scan-rejected';deviceName:string;hDevice:string}{
 const p:unknown=JSON.parse(line);if(!p||typeof p!=='object')throw Error('Invalid Raw Input packet.');const v=p as Record<string,unknown>;
 if(v.type==='heartbeat')return {type:'heartbeat'};
 if(v.type==='ready'&&v.platform==='win32-raw-input')return {type:'ready'};
 if(typeof v.hDevice!=='string'||!/^0x[0-9a-f]{1,16}$/i.test(v.hDevice)||typeof v.deviceName!=='string'||!v.deviceName.startsWith('\\\\')||v.deviceName.length>4096)throw Error('Invalid hardware identity.');
 if(v.type==='removed'||v.type==='scan-rejected')return {type:v.type,hDevice:v.hDevice,deviceName:v.deviceName};
 if(v.type!=='scan'||!isWindowsScannerBarcode(v.barcode)||typeof v.burstMs!=='number'||!Number.isFinite(v.burstMs)||v.burstMs<0||v.burstMs>4515||typeof v.ts!=='number'||!Number.isSafeInteger(v.ts)||v.ts<0)throw Error('Invalid scan packet.');
 return v as unknown as RawScan;
}
/** Hardware path (including serial/interface), not a transient handle or VID/PID alone. */
export class HardwareChannels {
 private devices=new Map<string,RawDevice>();
 calibrating:GunId|null=null;calibrationExpiresAt:number|null=null;
 constructor(private store:MappingStore,private changed:()=>void,private now=Date.now,private log:(context:string,error:unknown)=>void=()=>{},private reset:(gun:GunId)=>void=()=>{}){
  try{const saved=JSON.parse(store.get('scanner_detected_devices')||'[]') as unknown;if(Array.isArray(saved))for(const value of saved.slice(0,64)){if(!value||typeof value!=='object')continue;const v=value as RawDevice;try{parseRawPacket(JSON.stringify({type:'scan',deviceName:v.deviceName,hDevice:v.hDevice,barcode:v.lastBarcode,burstMs:v.burstMs,ts:v.lastSeen}));this.devices.set(identity(v.deviceName),{...v,channel:null,connected:false});}catch{}}}catch{}
  this.refresh(false);
 }
 mappings():Record<GunId,string>{const a=this.store.get(scannerMappingKey('SCANNER_1')),b=this.store.get(scannerMappingKey('SCANNER_2'));return {SCANNER_1:a,SCANNER_2:identity(a)===identity(b)?'':b};}
 channelFor(deviceName:string){const mappings=this.mappings();return guns.find(gun=>identity(mappings[gun])===identity(deviceName));}
 private save(mapping:Record<GunId,string>){this.store.save({[scannerMappingKey('SCANNER_1')]:mapping.SCANNER_1,[scannerMappingKey('SCANNER_2')]:mapping.SCANNER_2});}
 private refresh(notify=true){const mappings=this.mappings();for(const device of this.devices.values())device.channel=guns.find(g=>identity(mappings[g])===identity(device.deviceName))??null;if(notify)this.changed();}
 reload(){this.refresh();}
 calibrate(gun:GunId|null){if(gun!==null&&!guns.includes(gun))throw Error('扫码枪通道无效，请重新选择。');this.calibrating=gun;this.calibrationExpiresAt=gun?this.now()+30000:null;this.changed();}
 expire(){if(this.calibrationExpiresAt!==null&&this.now()>=this.calibrationExpiresAt)this.calibrate(null);}
 swap(){const m=this.mappings();this.save({SCANNER_1:m.SCANNER_2,SCANNER_2:m.SCANNER_1});this.calibrate(null);this.refresh();}
 disconnected(){
  for(const d of this.devices.values())d.connected=false;
  for(const gun of guns)this.reset(gun);
  this.calibrate(null);
 }
 remove(name:string,handle:string){
  const d=this.devices.get(identity(name));
  if(d?.connected&&d.hDevice===handle){
   d.connected=false;
   if(d.channel)this.reset(d.channel);
   this.changed();
  }
 }
 list(){return [...this.devices.values()].map(d=>({...d}));}
 receive(p:RawScan):{channel:GunId|null;calibrated:boolean}{
  this.expire();const id=identity(p.deviceName);let d=this.devices.get(id);const newDevice=!d;
  if(!d){if(this.devices.size>=64){const evict=[...this.devices].find(([,v])=>!v.channel);if(evict)this.devices.delete(evict[0]);else throw Error('Hardware device limit reached.');}d={deviceName:p.deviceName,hDevice:p.hDevice,channel:null,lastBarcode:'',burstMs:0,lastSeen:0,connected:true};this.devices.set(id,d);}
  // A reused device path can have a new handle even if removal was missed.
  if(d.connected&&d.channel&&d.hDevice!==p.hDevice)this.reset(d.channel);
  Object.assign(d,{hDevice:p.hDevice,lastBarcode:p.barcode,burstMs:p.burstMs,lastSeen:this.now(),connected:true});
  const mappings=this.mappings(),binding=this.calibrating;
  if(binding){const other:GunId=binding==='SCANNER_1'?'SCANNER_2':'SCANNER_1';if(identity(mappings[other])===id)mappings[other]=mappings[binding];mappings[binding]=p.deviceName;this.save(mappings);this.calibrate(null);}
  this.refresh();
  if(newDevice||binding)try{this.store.save({scanner_detected_devices:JSON.stringify(this.list())});}
  catch(error){this.log('scanner diagnostics',error);}
  return {channel:d.channel,calibrated:!!binding};
 }
}
/** Suppress the focused keyboard-wedge copy in either IPC/WM_INPUT delivery order. */
export class ForegroundScanGuard {
 private recent:{code:string;at:number}[]=[];
 private lastUnpaired?:{code:string;at:number};
 private transition?:{code:string;at:number};
 private witnesses=new Set<{code:string;timer:ReturnType<typeof setTimeout>}>();
 private pending=new Set<{code:string;at:number;timer:ReturnType<typeof setTimeout>;resolve:()=>void}>();
 constructor(private now=Date.now){}
 raw(code:string){
  const at=this.now();code=code.trim().toUpperCase();
  this.recent=this.recent.filter(r=>at-r.at<=1000);this.recent.push({code,at});
  if(this.recent.length>256)this.recent.shift();
  this.lastUnpaired={code,at};
  for(const w of this.witnesses)if(w.code===code){
   clearTimeout(w.timer);this.witnesses.delete(w);this.lastUnpaired=undefined;break;
  }
  for(const p of this.pending)if(p.code===code&&Math.abs(at-p.at)<=80){clearTimeout(p.timer);this.pending.delete(p);p.resolve();}
 }
 disconnect(){
  const last=this.lastUnpaired;
  this.transition=last&&this.now()-last.at<=300?last:undefined;
  this.lastUnpaired=undefined;
 }
 // Only suppress possible late copies across a channel switch. Two separate
 // raw devices, and ordinary keyboard-only repeats, are not deduplicated here.
 lateCopy(code:string){
  const last=this.transition;
  this.transition=undefined;
  return !!last&&this.now()-last.at<=1000&&last.code===code.trim().toUpperCase();
 }
 // Missing hardware confirmation is ambiguous. Never book the keyboard
 // copy as another sale while Windows owns the scanner.
 witness(text:string,unconfirmed:()=>void){
  const code=text.trim().toUpperCase(),at=this.now();
  if(this.lastUnpaired?.code===code)this.lastUnpaired=undefined;
  if(this.transition?.code===code)this.transition=undefined;
  if(this.recent.some(r=>r.code===code&&Math.abs(at-r.at)<=300))return;
  const w={code,timer:setTimeout(()=>{this.witnesses.delete(w);unconfirmed();},350)};
  this.witnesses.add(w);
 }
 async foreground(id:ScannerId,code:string,active:boolean,deliver:()=>unknown,formEntry=false){
  if(!active||(id!=='KEYBOARD'&&!formEntry)){await deliver();return;}
  const at=this.now(),normalized=code.trim().toUpperCase();if(this.recent.some(r=>r.code===normalized&&Math.abs(at-r.at)<=80))return;
  await new Promise<void>((resolve,reject)=>{const pending={code:normalized,at,timer:setTimeout(()=>{this.pending.delete(pending);Promise.resolve().then(deliver).then(()=>resolve(),reject);},80),resolve};this.pending.add(pending);});
 }
 async idle(){while(this.pending.size)await new Promise(resolve=>setTimeout(resolve,10));}
}
export function standardStatus(platform:string):RawInputStatus{return {platform,active:false,state:'standard',message:'当前使用普通键盘扫码模式，多把扫码枪会共用键盘通道。',devices:[],mappings:{SCANNER_1:'',SCANNER_2:''},calibrating:null,calibrationExpiresAt:null};}
