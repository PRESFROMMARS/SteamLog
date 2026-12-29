import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react';
import {addDays, validDate} from '../electron/ranges';
import type {DateRange} from '../electron/types';

type DateField = keyof DateRange;
type Props = {
 range:DateRange;
 today:string;
 onDateChange:(field:DateField,value:string)=>void;
};
type CalendarView = {field:DateField; focusedDate:string; manualDate:string};
type Placement = {side:'above'|'below'; maxHeight:number};

const firstDate = '1900-01-01';
const lastDate = '2199-12-31';
const years = Array.from({length:300},(_,index)=>1900+index);
const months = Array.from({length:12},(_,index)=>index+1);
const weekdays = ['一','二','三','四','五','六','日'];
const dateFields = {start:'开始日期',end:'结束日期'} as const;
const dateSteps:Record<string,number> = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};

function mondayOffset(value:string){
 return (new Date(value+'T12:00:00Z').getUTCDay()+6)%7;
}

function dayInMonth(year:number,month:number,day:number){
 const first = new Date(Date.UTC(year,month-1,1));
 const lastDay = new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
 return addDays(first.toISOString().slice(0,10),Math.min(day,lastDay)-1);
}

function readableDay(value:string){
 const [year,month,day] = value.split('-').map(Number);
 return `${year}年${month}月${day}日，星期${weekdays[mondayOffset(value)]}`;
}

export function AnalyticsCalendar({range,today,onDateChange}:Props){
 const [view,setView] = useState<CalendarView|null>(null);
 const [placement,setPlacement] = useState<Placement>();
 const popupId = useId();
 const root = useRef<HTMLDivElement>(null);
 const popup = useRef<HTMLDivElement>(null);
 const triggers = useRef<Partial<Record<DateField,HTMLButtonElement>>>({});
 const focusDay = useRef(false);
 const [year,month,day] = (view?.focusedDate ?? today).split('-').map(Number);
 const focusedDate = view?.focusedDate;
 const openField = view?.field;

 useLayoutEffect(()=>{
  const anchor=root.current;
  const panel=popup.current;
  if(!openField||!anchor||!panel)return;
  const viewport=window.visualViewport;
  const viewMargin=8;
  const anchorGap=8;
  let frame=0;
  const place=()=>{
   const rect=anchor.getBoundingClientRect();
   const top=viewport?.offsetTop??0;
   const bottom=top+(viewport?.height??window.innerHeight);
   if(rect.bottom<=top||rect.top>=bottom){
    setView(null);
    return;
   }
   const above=Math.max(0,Math.floor(rect.top-top-anchorGap-viewMargin));
   const below=Math.max(0,Math.floor(bottom-rect.bottom-anchorGap-viewMargin));
   const required=panel.scrollHeight+panel.offsetHeight-panel.clientHeight;
   const side=below<required&&above>below?'above':'below';
   const maxHeight=side==='above'?above:below;
   setPlacement(previous=>previous?.side===side&&previous.maxHeight===maxHeight?previous:{side,maxHeight});
  };
  const update=()=>{
   if(frame)return;
   frame=requestAnimationFrame(()=>{frame=0;place();});
  };
  const pageScroll=(event:Event)=>{
   if(!(event.target instanceof Node)||!panel.contains(event.target))update();
  };
  window.addEventListener('resize',update);
  window.addEventListener('scroll',pageScroll,true);
  viewport?.addEventListener('resize',update);
  viewport?.addEventListener('scroll',update);
  const observer=new ResizeObserver(update);
  observer.observe(anchor);
  observer.observe(document.body);
  place();
  return ()=>{
   cancelAnimationFrame(frame);
   observer.disconnect();
   window.removeEventListener('resize',update);
   window.removeEventListener('scroll',pageScroll,true);
   viewport?.removeEventListener('resize',update);
   viewport?.removeEventListener('scroll',update);
  };
 },[openField]);

 useEffect(()=>{
  if(!openField)return;
  const outside=(event:PointerEvent)=>{
   if(event.target instanceof Node&&!root.current?.contains(event.target))setView(null);
  };
  document.addEventListener('pointerdown',outside,true);
  return ()=>document.removeEventListener('pointerdown',outside,true);
 },[openField]);

 useEffect(()=>{
  if(!focusedDate||!openField||!focusDay.current)return;
  focusDay.current=false;
  const panel=popup.current;
  const day=panel?.querySelector<HTMLButtonElement>(`[data-date="${focusedDate}"]`);
  if(!panel||!day)return;
  day.focus({preventScroll:true});
  const inset=4;
  const bounds=panel.getBoundingClientRect();
  const active=day.getBoundingClientRect();
  if(active.top<bounds.top+inset)panel.scrollTop+=active.top-bounds.top-inset;
  else if(active.bottom>bounds.bottom-inset)panel.scrollTop+=active.bottom-bounds.bottom+inset;
 },[focusedDate,openField]);

 function toggle(field:DateField){
  if(view?.field===field){
   setView(null);
   return;
  }
  const date=range[field];
  focusDay.current=true;
  setView({
   field,
   focusedDate:validDate(date)?date:today,
   manualDate:validDate(date)?date:'',
  });
 }

 function close(){
  if(!view)return;
  triggers.current[view.field]?.focus({preventScroll:true});
  setView(null);
 }

 function select(value:string){
  if(!view||!validDate(value))return;
  onDateChange(view.field,value);
  close();
 }

 function move(date:string,focus=false){
  if(!view)return;
  const next=date>lastDate?lastDate:date<firstDate?firstDate:date;
  if(next===view.focusedDate)return;
  focusDay.current=focus;
  setView({...view,focusedDate:next});
 }

 function handleDayNavigation(event:KeyboardEvent<HTMLButtonElement>,date:string){
  let next:string;
  const step=dateSteps[event.key];
  if(typeof step==='number'){
   next=addDays(date,step);
  }else if(event.key==='Home'||event.key==='End'){
   next=addDays(date,-mondayOffset(date)+(event.key==='End'?6:0));
  }else if(event.key==='PageUp'||event.key==='PageDown'){
   const direction=event.key==='PageUp'?-1:1;
   next=dayInMonth(year,month+direction*(event.shiftKey?12:1),day);
  }else{
   return;
  }
  event.preventDefault();
  move(next,true);
 }

 const firstOfMonth = dayInMonth(year,month,1);
 const gridDates = view ? Array.from({length:42},(_,index)=>addDays(firstOfMonth,index-mondayOffset(firstOfMonth))) : [];
 const inRange = validDate(range.start)&&validDate(range.end)&&range.start<=range.end;

 function dateTrigger(field:DateField){
  const value=range[field];
  const displayValue=validDate(value)?value.replaceAll('-','/'):'请选择';
  return <button type="button" className="analytics-calendar-trigger" data-field={field}
   ref={element=>{if(element)triggers.current[field]=element;else delete triggers.current[field];}}
   aria-label={`选择${dateFields[field]} ${displayValue}`}
   aria-haspopup="dialog" aria-expanded={view?.field===field}
   aria-controls={view?.field===field?popupId:undefined} onClick={()=>toggle(field)}>
   <span className="date-field-label">{dateFields[field]}</span>
   <span className="analytics-calendar-date">{displayValue}</span>
   <span className="analytics-calendar-icon" aria-hidden="true" />
  </button>;
 }

 return <div ref={root} className="analytics-calendar" role="group" aria-label="统计日期"
  onBlur={event=>{if(event.relatedTarget instanceof Node&&!event.currentTarget.contains(event.relatedTarget))setView(null);}}
  onKeyDown={event=>{
   if(event.key==='Escape'&&view){event.preventDefault();event.stopPropagation();close();}
   if((event.key===' '||event.key==='Enter')&&event.target instanceof HTMLButtonElement)event.stopPropagation();
  }}>
  {dateTrigger('start')}
  <span className="analytics-date-separator muted" aria-hidden="true">至</span>
  {dateTrigger('end')}
  {view&&<div ref={popup} key={view.field} id={popupId} className="analytics-calendar-popover" data-field={view.field}
   data-placement={placement?.side??'below'} style={placement?{maxBlockSize:placement.maxHeight}:undefined}
   role="dialog" aria-labelledby={popupId+'-label'}>
   <h3 id={popupId+'-label'} className="analytics-calendar-title">选择{dateFields[view.field]}</h3>
   <div className="analytics-calendar-nav">
    <button type="button" className="analytics-calendar-arrow" aria-label="上个月" disabled={year===1900&&month===1}
     onClick={()=>move(dayInMonth(year,month-1,day))}><span aria-hidden="true">‹</span></button>
    <div className="analytics-calendar-fields">
     <select className="analytics-calendar-year" aria-label="选择年份" value={year}
      onChange={event=>move(dayInMonth(Number(event.currentTarget.value),month,day))}>
      {years.map(value=><option key={value} value={value}>{value} 年</option>)}
     </select>
     <select className="analytics-calendar-month" aria-label="选择月份" value={month}
      onChange={event=>move(dayInMonth(year,Number(event.currentTarget.value),day))}>
      {months.map(value=><option key={value} value={value}>{value} 月</option>)}
     </select>
    </div>
    <button type="button" className="analytics-calendar-arrow" aria-label="下个月" disabled={year===2199&&month===12}
     onClick={()=>move(dayInMonth(year,month+1,day))}><span aria-hidden="true">›</span></button>
   </div>
   <span className="sr-only" aria-live="polite">{year}年{month}月</span>
   <div className="analytics-calendar-grid" role="grid" aria-label={`${year}年${month}月`}>
    <div className="analytics-calendar-week" role="row">
     {weekdays.map(name=><span className="analytics-calendar-weekday" role="columnheader" aria-label={`星期${name}`} key={name}>{name}</span>)}
    </div>
    {Array.from({length:6},(_,index)=><div className="analytics-calendar-week" role="row" key={index}>
     {gridDates.slice(index*7,index*7+7).map(date=>{
      const selected=date===range[view.field];
      return <span className="analytics-calendar-cell" role="gridcell" aria-selected={selected} key={date}>
       <button type="button" className="analytics-calendar-day" data-date={date}
        data-outside={!date.startsWith(firstOfMonth.slice(0,7))||undefined}
        data-selected={selected||undefined} data-in-range={(inRange&&date>=range.start&&date<=range.end)||undefined}
        aria-label={readableDay(date)} aria-current={date===today?'date':undefined}
        tabIndex={date===view.focusedDate?0:-1} disabled={!validDate(date)}
        onKeyDown={event=>handleDayNavigation(event,date)} onClick={()=>select(date)}>{Number(date.slice(-2))}</button>
      </span>;
     })}
    </div>)}
   </div>
   <div className="analytics-calendar-footer">
    <label className="analytics-calendar-entry">
     <span>手动输入 · 按 Enter 确认</span>
     <input type="date" aria-label={dateFields[view.field]} min={firstDate} max={lastDate} required value={view.manualDate}
      onChange={event=>setView({...view,manualDate:event.currentTarget.value})}
      onKeyDown={event=>{
       if(event.key==='Enter'){
        event.preventDefault();
        event.stopPropagation();
        if(event.currentTarget.reportValidity())select(event.currentTarget.value);
       }
      }}/>
    </label>
    <button type="button" className="analytics-calendar-today" onClick={()=>select(today)}>今天</button>
   </div>
  </div>}
 </div>;
}
