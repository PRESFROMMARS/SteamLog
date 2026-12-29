import {useEffect,useId,useRef,type ReactNode} from 'react';
import {ScanStatus} from './ScanStatus';
/** Native dialog provides focus trapping, Escape, and focus restoration without another dependency. */
export function Dialog({title,onClose,children,wide=false,inventory=false}:{title:string;onClose:()=>void;children:ReactNode;wide?:boolean;inventory?:boolean}){
 const ref=useRef<HTMLDialogElement>(null);
 const titleId=useId();
 useEffect(()=>{const dialog=ref.current!;dialog.showModal();dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();return()=>dialog.close();},[]);
 return <dialog ref={ref} className={'app-dialog no-print'+(wide?' wide':'')} aria-labelledby={titleId} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose();}}}><div className="dialog-heading"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" onClick={onClose} aria-label="关闭弹窗" autoFocus>×</button></div>
 <ScanStatus inventory={inventory} inDialog/>
 {children}<p className="dialog-scan-hint" role="status">正在编辑输入框。扫码枪请使用 F9 前缀，或先移出输入框再扫码。</p></dialog>;
}
