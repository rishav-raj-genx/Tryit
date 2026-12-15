import {parseActions,parseAdminReviews,parseReviewInput,parseResponseInput,type ReviewGateway} from '../moderation/reviews';
import {parseModerationInput,parseModerationResult,parseModerationState,type ModerationInput,type ModerationResult,type ModerationState} from '../moderation/contracts';
import {fetchWithDeadline} from '../../lib/request';
import {parseCaseDetail,parseCasePage,parseReceipt,parseReportInput,parseReportTarget,reportRecord,ReportError,type CaseDetail,type CasePage,type QueueFilter,type ReportInput,type ReportReceipt,type ReportTarget,type TargetType} from './contracts';
export interface ReportGateway extends ReviewGateway {
 readonly moderationState:(type:TargetType,id:string,signal:AbortSignal)=>Promise<ModerationState>;
 readonly moderate:(input:ModerationInput,signal:AbortSignal)=>Promise<ModerationResult>;
 readonly submit:(input:ReportInput,signal:AbortSignal)=>Promise<ReportReceipt>;
 readonly safety:(input:ReportInput,signal:AbortSignal)=>Promise<ReportReceipt>;
 readonly queue:(input:QueueFilter,signal:AbortSignal)=>Promise<CasePage>;
 readonly detail:(id:string,signal:AbortSignal)=>Promise<CaseDetail|null>;
 readonly lookup:(type:TargetType,id:string,signal:AbortSignal)=>Promise<ReportTarget|null>;
 readonly intervene:(input:ReportInput,signal:AbortSignal)=>Promise<ReportReceipt>;
}
interface ReportGatewayOptions { readonly origin:string; readonly key:string; readonly token:()=>Promise<string|null>; readonly browser:Pick<Window,'fetch'> }
export function createReportGateway({origin,key,token,browser}:ReportGatewayOptions):ReportGateway {
 const request:typeof fetch=(input,init)=>fetchWithDeadline(browser.fetch.bind(browser),input,init);
 async function call(name:string,input:unknown,signal:AbortSignal,safety=false):Promise<unknown>{
  const bearer=safety?null:await token();if(!safety&&!bearer)throw new ReportError(403);
  try{
   const response=await request(origin+(safety?'/functions/v1/safety-report':'/rest/v1/rpc/'+name),{method:'POST',cache:'no-store',signal,headers:{apikey:key,'content-type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify(input)});
   const value:unknown=await response.json();
   if(!response.ok){const code=reportRecord(value)?value['code']:null;throw new ReportError(response.status===429||code==='54000'?429:response.status===403||response.status===401||code==='42501'?403:response.status===409||code==='40001'?409:response.status===400?400:503);}
   return value;
  }catch(error:unknown){if(error instanceof ReportError)throw error;throw new ReportError(503);}
 }
 return {
  actions:async(cursor,signal)=>parseActions(await call('list_action_notices',{input:{cursor}},signal)),
  requestReview:async(input,signal)=>parseReceipt(await call('request_action_review',{input:parseReviewInput(input)},signal)),
  reviews:async(signal)=>parseAdminReviews(await call('admin_action_reviews',{},signal)),
  respondReview:async(input,signal)=>parseReceipt(await call('respond_action_review',{input:parseResponseInput(input)},signal)),
  moderationState:async(type,id,signal)=>parseModerationState(await call('admin_moderation_state',{target_type:type,target_id:id},signal)),
  moderate:async(input,signal)=>parseModerationResult(await call('admin_moderate',{input:parseModerationInput(input)},signal)),
  submit:async(input,signal)=>parseReceipt(await call('submit_report',{input:parseReportInput(input)},signal)),
  safety:async(input,signal)=>parseReceipt(await call('',parseReportInput(input),signal,true)),
  queue:async(input,signal)=>parseCasePage(await call('admin_report_queue',{input},signal)),
  detail:async(id,signal)=>parseCaseDetail(await call('admin_report_case',{case_id:id},signal)),
  lookup:async(type,id,signal)=>parseReportTarget(await call('admin_report_target',{target_type:type,target_id:id},signal)),
  intervene:async(input,signal)=>parseReceipt(await call('admin_start_report_review',{input:parseReportInput(input,true)},signal)),
 };
}
