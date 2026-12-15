import type { Page } from '@playwright/test';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
export interface CommunityFacts { readonly votes: number; readonly clicks: number; readonly feedback: number; readonly visibleComments: number; readonly noticeRows: number; readonly firstClickDate: string | null }
export function readCommunityFacts(sql: (query: string) => string, project: string): CommunityFacts {
 if(!/^[0-9a-f-]{36}$/.test(project))throw new Error('Invalid synthetic project ID.');
 const value:unknown=JSON.parse(sql(`with eligible_accounts as(select a.auth_user_id from private.accounts a join public.profiles p on p.github_id=a.github_id where a.status='active'),
 visible_comments as(select c.* from private.comments c join private.projects p on p.id=c.project_id join eligible_accounts a on a.auth_user_id=c.author_id
  where c.project_id='${project}' and c.state='visible' and c.visibility='visible' and p.state='published' and p.visibility='visible'
  and (c.parent_id is null or exists(select 1 from private.comments root join eligible_accounts ra on ra.auth_user_id=root.author_id where root.id=c.parent_id and root.state='visible' and root.visibility='visible' and root.parent_id is null))),
 clicks as(select c.* from private.try_clicks c join private.projects p on p.id=c.project_id join eligible_accounts a on a.auth_user_id=c.actor_id where c.project_id='${project}' and c.actor_id<>p.owner_id)
 select json_build_object('votes',(select count(distinct v.voter_id) from private.vote_intervals v join private.projects p on p.id=v.project_id join eligible_accounts a on a.auth_user_id=v.voter_id where v.project_id='${project}' and v.removed_at is null and not v.invalidated and v.voter_id<>p.owner_id),
 'clicks',(select count(distinct actor_id) from clicks),'firstClickDate',(select to_char(min(first_clicked_at) at time zone 'Asia/Kolkata','YYYY-MM-DD') from clicks),
 'feedback',(select count(distinct c.author_id) from visible_comments c join private.projects p on p.id=c.project_id where c.author_id<>p.owner_id),
 'visibleComments',(select count(*) from visible_comments),'noticeRows',(select count(*) from private.notifications n join private.comment_events e on e.id=n.event_id where e.project_id='${project}'));`));
 if(!isRecord(value))throw new Error('Invalid raw evidence.');
 const integer=(key:string):number=>{const entry=value[key];if(typeof entry!=='number'||!Number.isSafeInteger(entry)||entry<0)throw new Error('Invalid raw count.');return entry;};
 const date=value['firstClickDate'];if(date!==null&&(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)))throw new Error('Invalid first-click date.');
 return{votes:integer('votes'),clicks:integer('clicks'),feedback:integer('feedback'),visibleComments:integer('visibleComments'),noticeRows:integer('noticeRows'),firstClickDate:date};
}
export interface CommunityResponse { readonly status: number; readonly value: unknown }
export async function communityRpc(page: Page,token: string,name: string,input: Readonly<Record<string,unknown>>):Promise<CommunityResponse>{
 return page.evaluate(async({token,name,input})=>{
  const response=await fetch('https://abcdefghijklmnopqrst.supabase.co/rest/v1/rpc/'+name,{method:'POST',cache:'no-store',headers:{apikey:'synthetic-public-test-key',Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input)});
  const value:unknown=await response.json();return{status:response.status,value};
 },{token,name,input});
}
