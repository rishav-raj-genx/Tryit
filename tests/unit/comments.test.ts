import { expect, it, vi } from 'vitest';
import { CommentError, commentError, feedbackLength, parseCommentPage, parseCommentResult, type CommentInput, type CommentPage, type CommentResult, type CommentsGateway, type Feedback } from '../../src/features/comments/contracts';
import { CommentWriter } from '../../src/features/comments/writer';
import { createProjectGateway } from '../../src/features/projects/gateway';
const project='30000000-0000-4000-8000-000000000001';
const comment='60000000-0000-4000-8000-000000000001';
const reply='60000000-0000-4000-8000-000000000002';
const request='70000000-0000-4000-8000-000000000001';
const author={displayName:'Shared name',githubId:'900000000000001',githubUsername:'fixture-maker'};
function item(id=comment,parent:string|null=null):Feedback{return{commentId:id,projectId:project,parentId:parent,body:'<script>plain text</script>',revision:0,createdAt:'2026-12-15T01:00:00.123456Z',updatedAt:'2026-12-15T01:00:00.123456Z',author,canEdit:false};}
function page():CommentPage{return{projectId:project,asOf:'2026-12-15T10:00:00Z',contributors:1,roots:[{...item(),replies:[item(reply,comment)]}],nextCursor:null};}
function input():Extract<CommentInput,{readonly action:'create'}>{return{action:'create',projectId:project,commentId:comment,requestId:request,expectedRevision:0,body:'Plain feedback',parentId:null,makerUsername:null};}
function result():CommentResult{return{commentId:comment,revision:0,state:'visible',unresolvedNames:[]};}
it('counts Unicode code points rather than UTF-16 units',()=>{expect(feedbackLength('🙂'.repeat(2000))).toBe(2000);});
it('parses bounded plain-text roots, replies and stable public identity',()=>{const value=parseCommentPage(page(),project);expect(value.roots[0]?.body).toBe('<script>plain text</script>');expect(value.roots[0]?.replies[0]?.author).toEqual(author);});
it.each([
 {...page(),roots:[{...item(),replies:[item(reply,'60000000-0000-4000-8000-000000000003')]}]},
 {...page(),roots:[{...item(),replies:[{...item(reply,comment),projectId:'30000000-0000-4000-8000-000000000002'}]}]},
 {...page(),roots:[{...item(),replies:[{...item(reply,comment),replies:[item()]}]}]},
 {...page(),roots:[{...item(),replies:[item(comment,comment)]}]},
 {...page(),roots:[{...item(),author:{...author,accountId:'private'},replies:[]}]},
 {...page(),roots:[{...item(),body:'x'.repeat(2001),replies:[]}]},
 {...page(),roots:Array.from({length:6},()=>({...item(),replies:[]}))},
 {...page(),roots:[{...item(),replies:Array.from({length:21},()=>item(reply,comment))}]},
 {...page(),recipients:['private']},
])('rejects malformed, nested, private or misbound feedback projections', (value:unknown)=>{expect(()=>parseCommentPage(value,project)).toThrow();});
it('mutation acknowledgements expose no recipient directory or arbitrary IDs',()=>{
 expect(parseCommentResult({...result(),unresolvedNames:['unknown']},comment).unresolvedNames).toEqual(['unknown']);
 for(const value of [{...result(),commentId:reply},{...result(),recipientIds:['private']},{...result(),unresolvedNames:['X@unknown.test']},{...result(),unresolvedNames:['same','same']}])expect(()=>parseCommentResult(value,comment)).toThrow();
});
it.each([['22P05','validation'],['22023','validation'],['40001','conflict'],['42501','denied'],['54000','limited'],['P0501','thread_full'],['P0502','mention_limit'],['XX000','unavailable']])('maps %s to a bounded recoverable error %s',(code:string,kind:string)=>{const error=commentError({code,message:'untrusted secret-ish response'});expect(error.kind).toBe(kind);expect(error.message).not.toContain('untrusted');});
it('uncertain retry sends the identical immutable request and prevents new submissions',async()=>{
 const mutate=vi.fn<CommentsGateway['mutateComment']>().mockRejectedValueOnce(new CommentError('unavailable')).mockResolvedValue(result());
 const gateway:CommentsGateway={thread:vi.fn<CommentsGateway['thread']>(),comments:vi.fn<CommentsGateway['comments']>(),mutateComment:mutate};const writer=new CommentWriter(gateway);const original=input();
 await writer.submit(original);expect(writer.snapshot()).toMatchObject({uncertain:true,issue:'unavailable'});
 expect(await writer.submit({...original,requestId:reply,body:'new body'})).toBeNull();expect(mutate).toHaveBeenCalledTimes(1);
 expect(await writer.retry()).toEqual(result());expect(mutate.mock.calls[1]?.[0]).toEqual(original);expect(mutate.mock.calls[1]?.[0]).toBe(mutate.mock.calls[0]?.[0]);expect(writer.snapshot()).toEqual({busy:false,uncertain:false,issue:null});
});
it('definitive limits and conflicts leave the draft request untouched but permit a deliberate new request',async()=>{
 const mutate=vi.fn<CommentsGateway['mutateComment']>().mockRejectedValueOnce(new CommentError('mention_limit')).mockResolvedValue(result());
 const gateway:CommentsGateway={thread:vi.fn<CommentsGateway['thread']>(),comments:vi.fn<CommentsGateway['comments']>(),mutateComment:mutate};const writer=new CommentWriter(gateway);const original=input();
 await writer.submit(original);expect(writer.snapshot()).toMatchObject({uncertain:false,issue:'mention_limit'});expect(original.body).toBe('Plain feedback');
 expect(await writer.submit({...original,requestId:reply,makerUsername:'fixture-maker'})).toEqual(result());
});
it('double submission is serialized and disposal prevents further mutation',async()=>{
 let release:((value:CommentResult)=>void)|undefined;const mutate=vi.fn<CommentsGateway['mutateComment']>(()=>new Promise(resolve=>{release=resolve;}));
 const writer=new CommentWriter({thread:vi.fn<CommentsGateway['thread']>(),comments:vi.fn<CommentsGateway['comments']>(),mutateComment:mutate});const first=writer.submit(input());expect(await writer.submit(input())).toBeNull();expect(mutate).toHaveBeenCalledTimes(1);release?.(result());await first;writer.dispose();expect(await writer.submit(input())).toBeNull();expect(mutate).toHaveBeenCalledTimes(1);
});
it('comment gateway separates public reads, checks session, maps limits and binds result identity',async()=>{
 const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(page())).mockResolvedValueOnce(Response.json({code:'P0502',message:'ignored'},{status:400}));
 const gateway=createProjectGateway({origin:'https://db.example',key:'public-key',token:()=>Promise.resolve('synthetic-session'),browser:{fetch:fetcher}});const signal=new AbortController().signal;
 expect(await gateway.comments(project,null,signal,false)).toEqual(page());expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
 await expect(gateway.mutateComment(input(),signal)).rejects.toMatchObject({kind:'mention_limit'});expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer synthetic-session');expect(fetcher.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({input:input()}));
 const noSession=createProjectGateway({origin:'https://db.example',key:'public-key',token:()=>Promise.resolve(null),browser:{fetch:fetcher}});await expect(noSession.mutateComment(input(),signal)).rejects.toMatchObject({kind:'denied'});expect(fetcher).toHaveBeenCalledTimes(2);
});
