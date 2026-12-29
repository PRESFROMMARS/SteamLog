import {useEffect,useState} from 'react';
import type {RawInputStatus} from '../electron/types';

const strictPreference='steamlog.strictNumericInput';
type Draft={value:string;inDialog:boolean;apply:()=>void;discard:()=>void};

function rememberEditor(target:EventTarget|null){
 if(!(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement||target instanceof HTMLSelectElement))return;
 const value=target.value;
 const start='selectionStart' in target?target.selectionStart:null;
 const end='selectionEnd' in target?target.selectionEnd:null;
 return ()=>{
  if(!target.isConnected)return;
  if(target.value!==value){
   // Go through the native setter so React's controlled draft also receives the rollback.
   const prototype=Object.getPrototypeOf(target);
   Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(target,value);
   target.dispatchEvent(new Event(target instanceof HTMLSelectElement?'change':'input',{bubbles:true}));
  }
  if('setSelectionRange' in target&&start!==null&&end!==null)target.setSelectionRange(start,end);
 };
}

export function useKeyboardScanner(onScan:(barcode:string,witness:boolean)=>void,onError:(message:string)=>void,isKnownBarcode:(barcode:string,includePrefixes?:boolean)=>boolean){
 const [rawStatus,setRawStatus]=useState<RawInputStatus>();
 const [editing,setEditing]=useState(false);
 const [strict,setStrict]=useState(()=>{
  try{return localStorage.getItem(strictPreference)==='1';}catch{return true;}
 });
 const [draft,setDraft]=useState<Draft>();
 const changeStrict=(value:boolean)=>{
  try{localStorage.setItem(strictPreference,value?'1':'0');}
  catch{onError('未能保存数字输入保护设置，请检查本机存储。');return;}
  setStrict(value);
 };
 useEffect(()=>{
  let alive=true;
  let rawActive=false;
  let buffer='',last=0,overflow=false;
  let prefixed=false;
  // A pair of USB wedges can deliver the second terminator (or the end of
  // the other code) after the first code has already cleared the buffer.
  // Keep this independent of focus: a scan can itself open a dialog.
  let tailUntil=0,blockedTail=false;
  const holdTail=(now:number)=>{tailUntil=now+100;};
  const block=(e:KeyboardEvent)=>{e.preventDefault();e.stopImmediatePropagation();};
  type KeyStroke={key:string;time:number;before:ReturnType<typeof rememberEditor>};
  let strokes:KeyStroke[]=[],editor:EventTarget|null=null;
  let firstEdit:ReturnType<typeof rememberEditor>;
  let pending:Draft|undefined;
  const clear=()=>{buffer='';last=0;overflow=false;prefixed=false;};
  const clearEditor=()=>{strokes=[];editor=null;firstEdit=undefined;};
  const discard=()=>{if(pending){pending=undefined;setDraft(undefined);}};
  const pointer=(e:Event)=>{
   if(e.type==='pointerdown'){tailUntil=0;blockedTail=false;}
   if(e.target instanceof Element&&e.target.closest('.keyboard-draft'))return;
   discard();clearEditor();
  };
  const editable=(target:EventTarget|null)=>target instanceof HTMLElement&&(!!target.closest('input,textarea,select')||target.isContentEditable);
  const terminates=(e:KeyboardEvent)=>e.key==='Enter'||e.key==='Tab';
  const capture=(e:KeyboardEvent)=>{
   const now=Date.now();
   if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey){clear();clearEditor();tailUntil=0;return;}
   if(now>=tailUntil||e.key==='F9')blockedTail=false;
   if(now<tailUntil&&!prefixed){
    // Keep normal serial scans on the unfocused keyboard channel. In an
    // editor, consume the entire trailing burst, including its Enter/Tab.
    if((terminates(e)&&!buffer&&!overflow)||(editable(e.target)&&e.key.length===1)){
     if(terminates(e)){
      if(blockedTail&&!rawActive)window.steam.reportKeyboardScanBlocked();
      blockedTail=false;
     }else blockedTail=true;
     block(e);holdTail(now);return;
    }
   }
   if(e.target instanceof Element&&e.target.closest('.keyboard-draft')&&terminates(e))return;
   discard();
   if(prefixed&&now-last>1000)clear();
   if(e.key==='F9'){
    block(e);
    // An unprefixed gun may already be typing when the other sends F9.
    if(rawActive&&strokes.length&&now-strokes.at(-1)!.time<=60){
     let i=strokes.length-1;
     while(i>0&&strokes[i].time-strokes[i-1].time<=60)i--;
     strokes[i].before?.();
    }
    clear();clearEditor();prefixed=true;last=now;
    return;
   }
   if(prefixed){
    if(e.key==='Escape'){clear();return;}
    if(!terminates(e)&&e.key.length!==1)return;
    e.preventDefault();e.stopImmediatePropagation();
    last=now;
    if(terminates(e)){
     const text=buffer,discard=overflow;
     clear();holdTail(now);
     if(!discard&&text&&(!rawActive||isKnownBarcode(text)))onScan(text,rawActive);
    }else if(!overflow&&!e.repeat){
     if(buffer.length>=128){overflow=true;onError('条码过长，请重新扫描。');}
     else buffer+=e.key;
    }
    return;
   }
   if(!editable(e.target)){clearEditor();return;}
   if(editor!==e.target)clearEditor();
   // A keyboard wedge has no device ID. Match registered suffixes even across pauses.
   // Keep the pre-key values so rollback preserves manual edits before a scan.
   if(terminates(e)){
    if(!strokes.length)return;
    const input=e.target instanceof HTMLInputElement?e.target:null;
    const numeric=input&&(input.type==='number'||input.inputMode==='decimal')?input:null;
    const text=strokes.map(s=>s.key).join('');
    let known=0;
    while(known<text.length&&!isKnownBarcode(text.slice(known)))known++;
    let burst=strokes.length-1;
    while(burst>0&&strokes[burst].time-strokes[burst-1].time<=45)burst--;
    const token=text.slice(burst);
    const fast=now-strokes.at(-1)!.time<=80&&(
     /^\d{8,}$/.test(token)||((numeric||rawActive)&&token.length>=2)
    );
    const whole=numeric&&(strict||known===text.length&&(/[a-z]/i.test(text)||/^\d{8,}$/.test(text)));
    const registered=numeric||known>=burst&&now-strokes.at(-1)!.time<=80?known:strokes.length;
    const start=whole?0:Math.min(registered,fast?burst:strokes.length);
    const restore=start===0?firstEdit:strokes[start]?.before;
    const value=numeric?.value;
    const recover=numeric&&value&&/^[0-9.-]+$/.test(text)?rememberEditor(numeric):undefined;
    clearEditor();
    if(restore){
     block(e);holdTail(now);
     restore();
     if(numeric&&value&&recover&&numeric.value!==value){
      const original=numeric.value;
      const choice:Draft={value,inDialog:!!numeric.closest('dialog'),discard,apply:()=>{
       if(pending!==choice||!numeric.isConnected||numeric.value!==original||numeric.disabled||numeric.readOnly)return discard();
       discard();recover();numeric.focus();
      }};
      pending=choice;setDraft(choice);
     }
     if(!rawActive)window.steam.reportKeyboardScanBlocked();
     else if(isKnownBarcode(token))onScan(token,true);
    }
   }else if(e.key.length===1&&!e.repeat){
    const before=rememberEditor(e.target);
    if(!strokes.length){editor=e.target;firstEdit=before;}
    if(strokes.length===128)strokes.shift();
    strokes.push({key:e.key,time:now,before});
   }else if(e.key!=='Shift')clearEditor();
  };
  const key=(e:KeyboardEvent)=>{
   if(e.defaultPrevented||editable(e.target)){clear();return;}
   if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey){clear();return;}
   const now=Date.now();
   if(now-last>1000)clear();
   last=now;
   if(terminates(e)&&(buffer||overflow)){
    e.preventDefault();
    const text=buffer,discard=overflow;
    clear();holdTail(now);
    if(!discard&&(!rawActive||isKnownBarcode(text)))onScan(text,rawActive);
   }
   else if(e.key.length===1){
    e.preventDefault();
    if(overflow||e.repeat)return;
    if(buffer.length>=128){overflow=true;onError('条码过长，请重新扫描。');}
    else buffer+=e.key;
   }
   else if(e.key==='Escape')clear();
  };
  const focus=(e:FocusEvent)=>{
   if(buffer||prefixed||strokes.length&&Date.now()-strokes.at(-1)!.time<=60)holdTail(Date.now());
   pointer(e);clear();setEditing(editable(e.target));
  };
  const resetEditor=()=>{discard();clear();clearEditor();setEditing(false);};
  const blur=(event:FocusEvent)=>{
   // Focus can move between the last digit and Tab/Enter, including
   // between controls in the same dialog. Roll back before losing the
   // pre-key values. A deliberate pointerdown has already cleared them.
   if(strokes.length&&editor instanceof HTMLInputElement&&(editor.type==='number'||editor.inputMode==='decimal')){
    const now=Date.now();
    const text=strokes.map(s=>s.key).join('');
    const recent=now-strokes.at(-1)!.time<=1000;
    let start=0;
    if(!strict&&!/[a-z]|\d{8,}/i.test(text)){
     while(start<text.length&&!isKnownBarcode(text.slice(start),recent))start++;
     if(recent){
      let burst=strokes.length-1;
      while(burst>0&&strokes[burst].time-strokes[burst-1].time<=45)burst--;
      if(burst<strokes.length-1)start=Math.min(start,burst);
     }
    }
    const restore=start===0?firstEdit:strokes[start]?.before;
    if(restore){
     restore();
     tailUntil=now+1000;
     const reason=event.type==='focusout'&&document.hasFocus()?'输入焦点已切换':'窗口已切换';
     onError(reason+'，疑似扫码的数字已还原。请核对后重扫或重新手输。');
    }
   }
   resetEditor();
  };
  const focusOut=(e:FocusEvent)=>{
   if(e.target===editor&&strokes.length&&editor instanceof HTMLInputElement&&
      (editor.type==='number'||editor.inputMode==='decimal')){
    blur(e);
    return;
   }
   if(e.relatedTarget)return;
   if(document.hasFocus())resetEditor();
   else blur(e);
  };
  let rawVersion=0;const rawUpdate=(value:RawInputStatus)=>{rawVersion++;if(alive){if(rawActive!==value.active)clear();rawActive=value.active;setRawStatus(value);}};const offRaw=window.steam.onRawInput(rawUpdate);const rawInitial=rawVersion;void window.steam.rawInputInfo().then(value=>{if(rawVersion===rawInitial)rawUpdate(value);}).catch(()=>{});
  window.addEventListener('pointerdown',pointer,true);
  window.addEventListener('keydown',capture,true);window.addEventListener('keydown',key);window.addEventListener('blur',blur);window.addEventListener('focusin',focus);window.addEventListener('focusout',focusOut);
  return()=>{
   alive=false;
   offRaw();
   window.removeEventListener('pointerdown',pointer,true);
   window.removeEventListener('keydown',capture,true);
   window.removeEventListener('keydown',key);
   window.removeEventListener('blur',blur);
   window.removeEventListener('focusin',focus);
   window.removeEventListener('focusout',focusOut);
  };
 },[onScan,onError,isKnownBarcode,strict]);
 return {rawStatus,editing,protection:{strict,changeStrict,draft}};
}
