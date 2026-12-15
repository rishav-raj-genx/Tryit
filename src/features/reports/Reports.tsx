import {useEffect,useId,useRef,useState,useSyncExternalStore,type ReactNode,type SubmitEvent} from 'react';
import {categoryLabels} from './labels';
import {Link} from 'react-router';
import type {AuthController} from '../auth/controller';
import {ReportsContext,useReports} from './context';
import type {ReportGateway} from './gateway';
import {reportCategories,ReportError,parseReportInput,type ReportCategory,type ReportInput,type ReportReceipt,type TargetType} from './contracts';
interface ProviderProps{readonly auth:AuthController;readonly gateway:ReportGateway|null;readonly children:ReactNode}
export function ReportsProvider({auth,gateway,children}:ProviderProps){
 const state=useSyncExternalStore(auth.subscribe,auth.snapshot);
 const active=state.kind==='account'&&state.account.status==='active';
 const actor=state.kind==='account'?state.account.status+':'+(state.account.status==='active'?state.account.profile.githubId:state.account.githubId??'restricted'):state.kind;
 return <ReportsContext value={{gateway,active,actor}}>{children}</ReportsContext>;
}

interface FormProps{readonly gateway:ReportGateway|null;readonly mode:'member'|'safety'|'direct';readonly onDenied?:()=>void;readonly target?:{readonly type:TargetType;readonly id:string}}
export function ReportForm({gateway,mode,target,onDenied}:FormProps){
 const field=useId();const [type,setType]=useState<TargetType>('project');const [id,setId]=useState('');
 const [category,setCategory]=useState<ReportCategory>('harassment');const [context,setContext]=useState('');
 const [busy,setBusy]=useState(false);const [uncertain,setUncertain]=useState(false);const [issue,setIssue]=useState('');const [receipt,setReceipt]=useState<ReportReceipt|null>(null);
 const pending=useRef<ReportInput|null>(null);const sending=useRef(false);const life=useRef<AbortController|null>(null);
 useEffect(()=>{const request=new AbortController();life.current=request;return()=>{request.abort();};},[]);
 const send=async(input:ReportInput):Promise<void>=>{
  const request=life.current;if(!gateway||!request||sending.current)return;
  const alive=():boolean=>!request.signal.aborted;if(!alive())return;
  sending.current=true;setBusy(true);setIssue('');pending.current=input;
  try{
   const result=await(mode==='safety'?gateway.safety(input,request.signal):mode==='direct'?gateway.intervene(input,request.signal):gateway.submit(input,request.signal));
   if(result.receiptId!==input.requestId)throw new ReportError(503);
   if(alive()){setReceipt(result);setContext('');setUncertain(false);pending.current=null;}
  }catch(error:unknown){if(alive()){const status=error instanceof ReportError?error.status:503;setUncertain(status===503);if(status!==503)pending.current=null;setIssue(status===429?'Report limit reached. Please try again later.':status===403?'This action requires a current eligible account or available target. Use Safety for urgent concerns.':status===409?'This request identifier is already used. Review the fields and submit a new request.':status===400?'Check the target, category and context (up to 500 characters).':'Receipt could not be confirmed. Retry the same report to avoid a duplicate.');if(status===403&&mode==='direct')onDenied?.();}}
  finally{sending.current=false;if(alive())setBusy(false);}
 };
 const submit=(event:SubmitEvent<HTMLFormElement>):void=>{event.preventDefault();if(sending.current||uncertain||receipt)return;try{const input=parseReportInput({requestId:crypto.randomUUID(),targetType:target?.type??type,targetId:target?.id??id,category,context},mode==='direct');if(mode==='direct'&&!input.context)throw new ReportError(400);void send(input);}catch{setIssue('Choose a category, a valid target ID and context up to 500 characters. Direct review requires a reason.');}};
 if(receipt)return <div role="status" className="report-receipt"><p>{mode==='direct'?'Intervention review recorded.':'Report received.'} Keep this receipt: <code>{receipt.receiptId}</code></p><p><time dateTime={receipt.receivedAt}>{new Date(receipt.receivedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})}</time> IST. Receipt does not mean removal or a completed review.</p></div>;
 const locked=busy||uncertain;
 return <form className="report-form" aria-label={mode==='direct'?'Start intervention review':mode==='safety'?'Safety report':'Report content'} onSubmit={submit}>
  <p>Do not include personal information, secrets or copies of harmful material. Links remain text and are never opened automatically. Repeated unresolved reports share one case; the first context is retained.</p>
  {!target&&<><label htmlFor={field+'type'}>Target type</label><select id={field+'type'} value={type} disabled={locked} onChange={event=>{setType(event.target.value==='comment'?'comment':'project');}}><option value="project">Project</option><option value="comment">Comment</option></select><label htmlFor={field+'target'}>Target ID</label><input id={field+'target'} required value={id} disabled={locked} onChange={event=>{setId(event.target.value);}} autoComplete="off" maxLength={36}/></>}
  <label htmlFor={field+'category'}>Category</label><select id={field+'category'} disabled={locked} value={category} onChange={event=>{const chosen=reportCategories.find(value=>value===event.target.value);if(chosen)setCategory(chosen);}}>{reportCategories.map(value=><option key={value} value={value}>{categoryLabels[value]}</option>)}</select>
  <label htmlFor={field+'context'}>{mode==='direct'?'Reason':'Context (optional)'}</label><textarea id={field+'context'} required={mode==='direct'} value={context} disabled={locked} onChange={event=>{setContext(event.target.value);}} rows={3}/><p>{Array.from(context).length}/500 characters</p>
  <button className="button button-secondary" disabled={!gateway||locked||Array.from(context).length>500}>{busy?'Sending…':mode==='direct'?'Start intervention review':'Send report'}</button>
  {!gateway&&<p role="alert">Reporting is unavailable in this environment.</p>}{issue&&<p role="alert">{issue}</p>}
  {uncertain&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>{if(pending.current)void send(pending.current);}}>Retry same report</button>}
 </form>;
}
interface ActionProps{readonly type:'project'|'comment';readonly id:string}
export function ReportAction({type,id}:ActionProps){const value=useReports();const [open,setOpen]=useState(false);return <div className="report-action"><button type="button" className="text-link" aria-expanded={open} onClick={()=>{setOpen(current=>!current);}}>{open?'Close report':type==='project'?'Report project':'Report feedback'}</button>{open&&(value.active?<ReportForm key={value.actor+id} gateway={value.gateway} mode="member" target={{type,id}}/>:<p>Continue with an active GitHub account to report content. <Link to="/safety">Safety reports are also available without sign-in.</Link></p>)}</div>;}
export function SafetyPage(){const value=useReports();return <section className="prose"><h1>Safety report</h1><p>Report urgent project or comment concerns without signing in, including while your account is restricted. Do not visit a suspect destination to report it. Reports do not automatically remove content.</p><ReportForm key={value.actor} gateway={value.gateway} mode="safety"/></section>;}
