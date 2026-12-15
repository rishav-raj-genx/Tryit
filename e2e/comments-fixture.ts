import type {BrowserContext} from './fixtures';
import {project,setupProjects,origin,makerId} from './projects-fixture';
import {record} from '../src/features/projects/queries';
import type {CommentInput,CommentPage,Feedback} from '../src/features/comments/contracts';
import type {PublicProfile} from '../src/features/auth/contracts';
const row=project(1);
const maker:PublicProfile={displayName:'Shared name',githubId:makerId,githubUsername:'fixture-maker'};
const peerProfile:PublicProfile={displayName:'Shared name',githubId:'900000000000002',githubUsername:'fixture-peer'};
interface Stored {readonly value:Feedback;readonly deleted:boolean;readonly hidden:boolean}
export interface CommentFixture{
 readonly rows:Map<string,Stored>;
 readonly inputs:CommentInput[];
 loseReply:boolean;
 failRead:boolean;
 failCode:string|null;
 wait:Promise<void>|null;
 readonly seed:(body:string,owner?:boolean,parent?:string|null)=>string;
 readonly hide:(id:string)=>void;
}
function mutation(value:unknown):CommentInput{
 if(!record(value)||typeof value['projectId']!=='string'||typeof value['commentId']!=='string'||typeof value['requestId']!=='string'||typeof value['expectedRevision']!=='number')throw new Error('Invalid comment fixture input.');
 const identity={projectId:value['projectId'],commentId:value['commentId'],requestId:value['requestId'],expectedRevision:value['expectedRevision']};
 if(value['action']==='delete')return{...identity,action:'delete'};
 if(typeof value['body']!=='string'||!(value['makerUsername']===null||typeof value['makerUsername']==='string'))throw new Error('Invalid comment fixture body.');
 if(value['action']==='edit')return{...identity,action:'edit',body:value['body'],makerUsername:value['makerUsername']};
 if(value['action']!=='create'||!(value['parentId']===null||typeof value['parentId']==='string'))throw new Error('Invalid comment fixture parent.');
 return{...identity,action:'create',body:value['body'],makerUsername:value['makerUsername'],parentId:value['parentId']};
}
export async function setupComments(context:BrowserContext,member=true,peer=true):Promise<CommentFixture>{
 const projects=await setupProjects(context,member,peer);projects.rows.set(row.projectId,row);
 const rows=new Map<string,Stored>();const receipts=new Map<string,string>();const inputs:CommentInput[]=[];let sequence=0;
 const actor=peer?peerProfile:maker;
 const seed=(body:string,owner=false,parent:string|null=null):string=>{
  const id=crypto.randomUUID();const time=new Date(Date.UTC(2026,11,15,1,0,++sequence)).toISOString();rows.set(id,{value:{commentId:id,projectId:row.projectId,parentId:parent,body,revision:0,createdAt:time,updatedAt:time,author:owner?maker:peerProfile,canEdit:false},deleted:false,hidden:false});return id;
 };
 const fixture:CommentFixture={rows,inputs,loseReply:false,failRead:false,failCode:null,wait:null,seed,hide:(id:string):void=>{const old=rows.get(id);if(!old)throw new Error('Missing fixture comment.');rows.set(id,{...old,hidden:true});}};
 const visible=(entry:Stored):boolean=>!entry.deleted&&!entry.hidden&&(entry.value.parentId===null||Boolean(rows.get(entry.value.parentId)&&!rows.get(entry.value.parentId)?.deleted&&!rows.get(entry.value.parentId)?.hidden));
 const credit=():number=>new Set([...rows.values()].filter(visible).filter(entry=>entry.value.author.githubId!==makerId).map(entry=>entry.value.author.githubId)).size;
 const value=(entry:Stored):Feedback=>({...entry.value,canEdit:member&&entry.value.author.githubId===actor.githubId});
 const page=():CommentPage=>({projectId:row.projectId,asOf:'2026-12-15T10:00:00Z',contributors:credit(),roots:[...rows.values()].filter(entry=>visible(entry)&&entry.value.parentId===null).sort((a,b)=>b.value.createdAt.localeCompare(a.value.createdAt)).slice(0,5).map(root=>({...value(root),replies:[...rows.values()].filter(entry=>visible(entry)&&entry.value.parentId===root.value.commentId).map(value)})),nextCursor:null});
 await context.route(`${origin}/rest/v1/rpc/**`,async route=>{
  const path=new URL(route.request().url()).pathname;
  if(!['/list_project_comments','/get_comment_thread','/mutate_comment','/get_project_engagement'].some(suffix=>path.endsWith(suffix))){await route.fallback();return;}
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'};
  if(route.request().method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
  const respond=async(json:unknown,status=200):Promise<void>=>{await route.fulfill({json,status,headers});};
  if(path.endsWith('/get_project_engagement')){await respond({projectId:row.projectId,asOf:'2026-12-15T10:00:00Z',publishedAt:row.firstPublishedAt,votes:projects.votes.get(row.projectId)?.on?1:0,feedbackContributors:credit(),ownVote:member?projects.votes.get(row.projectId)??{on:false,revision:0}:null,clicks:member&&!peer?{accounts:0,firstDate:null,lastDate:null,dates:[],moreDates:false}:null});return;}
  if(path.endsWith('/get_comment_thread')){const input:unknown=route.request().postDataJSON();if(!record(input))throw new Error('Missing thread input.');const target=typeof input['comment_id']==='string'?rows.get(input['comment_id']):undefined;const root=target?rows.get(target.value.parentId??target.value.commentId):undefined;await respond(root&&target&&visible(target)&&input['project_id']===row.projectId?{...page(),roots:[{...value(root),replies:[...rows.values()].filter(entry=>visible(entry)&&entry.value.parentId===root.value.commentId).map(value)}]}:null);return;}
  if(path.endsWith('/list_project_comments')){if(fixture.failRead)await route.abort('failed');else await respond(page());return;}
  const body:unknown=route.request().postDataJSON();if(!record(body))throw new Error('Missing fixture mutation.');const input=mutation(body['input']);inputs.push(input);
  if(fixture.wait)await fixture.wait;
  if(fixture.failCode){await respond({code:fixture.failCode},fixture.failCode==='40001'?409:400);return;}
  if(!member){await respond({code:'42501'},403);return;}
  const receipt=receipts.get(input.requestId);if(receipt&&receipt!==JSON.stringify(input)){await respond({code:'22023'},400);return;}
  let old=rows.get(input.commentId);
  if(!receipt){
   if(input.action==='create'){
    const parent=input.parentId?rows.get(input.parentId):null;if(input.parentId&&(!parent||!visible(parent)||parent.value.parentId!==null)){await respond({code:'42501'},403);return;}
    const time=new Date(Date.UTC(2026,11,15,1,0,++sequence)).toISOString();old={value:{commentId:input.commentId,projectId:input.projectId,parentId:input.parentId,body:input.body.trim(),revision:0,createdAt:time,updatedAt:time,author:actor,canEdit:true},hidden:false,deleted:false};
   }else{
    if(!old||old.value.author.githubId!==actor.githubId){await respond({code:'42501'},403);return;}
    if(old.value.revision!==input.expectedRevision){await respond({code:'40001'},409);return;}
    old={...old,deleted:input.action==='delete',value:{...old.value,body:input.action==='delete'?'':input.body,revision:old.value.revision+1,updatedAt:'2026-12-15T10:00:00Z'}};
   }
   rows.set(input.commentId,old);receipts.set(input.requestId,JSON.stringify(input));
  }
  if(!old)throw new Error('Missing acknowledged feedback.');
  if(fixture.loseReply){fixture.loseReply=false;await route.abort('failed');return;}
  await respond({commentId:input.commentId,revision:old.value.revision,state:old.deleted?'deleted':'visible',unresolvedNames:old.value.body.includes('@unknown')?['unknown']:[]});
 });
 return fixture;
}
