import {readableError} from '../electron/errors';
import {useContext,useEffect,useState} from 'react';
import {ScanContext} from './ScanStatus';
import type {RawInputStatus} from '../electron/types';
import type {RunAction} from './Dashboard';
import {scannerName,time} from './format';
export function ScannerHardware({run}:{run:RunAction}){
 const protection=useContext(ScanContext)?.protection;
 const [info,setInfo]=useState<RawInputStatus>(),[error,setError]=useState(''),[now,setNow]=useState(Date.now());
 useEffect(()=>{let alive=true,version=0;const off=window.steam.onRawInput(s=>{version++;if(alive)setInfo(s);});const captured=version;void window.steam.rawInputInfo().then(s=>{if(alive&&version===captured)setInfo(s);}).catch(e=>{if(alive)setError(readableError(e));});const timer=setInterval(()=>setNow(Date.now()),1000);return()=>{alive=false;off();clearInterval(timer);};},[]);
 return <section className="hardware-panel"><div className="section-title"><h2>双扫码枪连接</h2><span className="hardware-mode">{info?.active?'● 硬件监听已就绪':'键盘扫码模式'}</span></div>{error&&<p className="error">{error}</p>}<p className="note">{info?.active?'两个扫码枪使用各自通道，窗口未激活时也能记账。':'Mac 可使用键盘扫码。Windows 连接硬件监听后，可绑定两把独立扫码枪。'}</p>
 <div className="warehouse-scanner-setting">
  {protection&&<div className="numeric-guard">
   <label><input type="checkbox" checked={protection.strict} onChange={e=>protection.changeStrict(e.target.checked)}/>严格保护数字输入框</label>
   <p className="note">适合没有 F9 前缀的短码或慢速扫码枪。输入数字后按回车或 Tab 会恢复原值。手输时点「采用手输」，也可以输完直接用鼠标点下一栏。仅保存在本机。</p>
  </div>}
  <label>库存扫码枪<select aria-label="库存扫码枪" value={info?.warehouseScanner??'SCANNER_2'} disabled={!info?.active||!!info.calibrating} onChange={event=>{
   const scanner=event.currentTarget.value==='SCANNER_1'?'SCANNER_1':'SCANNER_2';
   void run(()=>window.steam.setWarehouseScanner(scanner));
  }}><option value="SCANNER_1">1 号枪</option><option value="SCANNER_2">2 号枪</option></select></label>
  <p className="note">库存扫码弹窗开启时，指定枪处理库存，另一把枪继续收银。单枪模式请分开操作。支持设置 F9 前缀的扫码枪可在编辑输入框时扫码。</p>
 </div>
 <div className="calibration-controls"><button disabled={!info?.active} onClick={()=>void run(()=>window.steam.calibrateScanner('SCANNER_1'))}>绑定 1 号枪</button><button disabled={!info?.active} onClick={()=>void run(()=>window.steam.calibrateScanner('SCANNER_2'))}>绑定 2 号枪</button><button disabled={!info?.active} onClick={()=>void run(()=>window.steam.swapScanners())}>⇄ 互换 1 / 2 号枪</button></div>{info?.calibrating&&<div className="calibration-prompt" role="status">请暂停另一把枪，并用{scannerName(info.calibrating)}扫任意条码 · 还剩 {Math.max(0,Math.ceil(((info.calibrationExpiresAt??0)-now)/1000))} 秒。本次只绑定，不记账。<button onClick={()=>void run(()=>window.steam.calibrateScanner(null))}>取消绑定</button></div>}
 <div className="hardware-bindings">{(['SCANNER_1','SCANNER_2'] as const).map(g=><div key={g}><strong>{scannerName(g)}</strong><span>{info?.mappings[g]?'已绑定':'尚未绑定'}</span><details><summary>设备标识</summary><code>{info?.mappings[g]||'点击上方对应的绑定按钮，再用该枪扫一次。'}</code></details></div>)}</div>
 <details className="subtle-details"><summary>连接诊断与设备列表</summary><p className="note">{info?.message??'正在读取连接状态…'}</p><p className="note">扫码枪请使用美式键盘模式，以回车或制表键（Tab）结束，字符间隔不超过 35 毫秒。请用扫码枪完成绑定，开店前逐枪核对识别结果。更换 USB 口后可能需要重新绑定。</p><div className="table-wrap"><table><thead><tr><th>通道</th><th>设备 / 硬件句柄</th><th>最近条码</th><th>用时</th><th>最近连接</th></tr></thead><tbody>{info?.devices.map(d=><tr key={d.deviceName}><td>{d.channel?scannerName(d.channel):'未分配'}<small>{d.connected?'已连接':'已断开'}</small></td><td><strong className="number">{d.hDevice} · {d.deviceName.match(/VID_[0-9A-F]+&PID_[0-9A-F]+/i)?.[0]??'HID'}</strong><code className="device-path">{d.deviceName}</code></td><td>{d.lastBarcode}</td><td>{d.burstMs} 毫秒</td><td>{time.format(new Date(d.lastSeen))}</td></tr>)}</tbody></table>{!info?.devices.length&&<div className="empty">还没有硬件扫码记录，真机诊断需要在 Windows 上操作。</div>}</div></details>
 </section>;
}
