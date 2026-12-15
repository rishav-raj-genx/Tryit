import { expect, it, vi } from 'vitest';
import { parseRepositoryView, type RepositoryView } from '../../src/features/repositories/contracts';
import { createProjectGateway } from '../../src/features/projects/gateway';
import { projectErrorCode } from '../../src/features/projects/contracts';
const id='30000000-0000-4000-8000-000000000001';
const view:RepositoryView={status:'verified',snapshot:{repositoryId:'123',canonicalUrl:'https://github.com/Fixture/Repo',fullName:'Fixture/Repo',description:'<script>plain text</script>',language:null,stars:0,pushedAt:null,fork:true,archived:true},checkedAt:'2026-12-15T00:00:00Z',nextRefreshAt:'2026-12-16T00:00:00Z',refreshAllowed:false,refreshPending:false};
it('retains zero/null provider facts and strips unexpected public fields',()=>{
  const result=parseRepositoryView({...view,ownerId:'private',providerToken:'invented'});expect(result.snapshot?.stars).toBe(0);expect(result.snapshot?.language).toBeNull();expect(result).not.toHaveProperty('ownerId');expect(result).not.toHaveProperty('providerToken');
});
it.each([
 {...view,status:'identity_mismatch'}, {...view,status:'inaccessible'}, {...view,snapshot:null}, {...view,checkedAt:null}, {...view,refreshAllowed:'yes'}, {...view,refreshPending:'yes'}, {...view,nextRefreshAt:'bad'},
 {...view,snapshot:{...view.snapshot,canonicalUrl:'https://evil.example/a/b'}},{...view,snapshot:{...view.snapshot,stars:-1}},{...view,snapshot:{...view.snapshot,repositoryId:'9007199254740992'}},
])('rejects unsafe or inconsistent repository projection %j',(value:unknown)=>{expect(()=>parseRepositoryView(value)).toThrow();});
it('accepts only withheld fields for inaccessible and changed identity states',()=>{
  expect(parseRepositoryView({...view,status:'identity_mismatch',snapshot:null,checkedAt:null,refreshAllowed:false,refreshPending:false}).snapshot).toBeNull();expect(parseRepositoryView({...view,status:'stale'}).snapshot?.stars).toBe(0);
});
it('keeps metadata reads independent from the signed mutation/verification path',async()=>{
  const fetcher=vi.fn<typeof fetch>((input)=>Promise.resolve(Response.json((typeof input==='string'?input:input instanceof URL?input.href:input.url).endsWith('/get_project_repository')?view:{status:'verified'})));
  const browser={fetch:fetcher,setTimeout,clearTimeout} as unknown as Window;
  const gateway=createProjectGateway({origin:'https://db.example',key:'public-key',token:()=>Promise.resolve('synthetic-session'),browser});
  expect(await gateway.repository(id,new AbortController().signal)).toEqual(view);
  await gateway.verifyRepository({projectId:id,expectedRevision:3,purpose:'publish'},new AbortController().signal);
  const first=fetcher.mock.calls[0];const second=fetcher.mock.calls[1];expect(new Headers(first?.[1]?.headers).has('authorization')).toBe(false);expect(new Headers(second?.[1]?.headers).get('authorization')).toBe('Bearer synthetic-session');expect(second?.[1]?.body).toBe(JSON.stringify({projectId:id,expectedRevision:3,purpose:'publish'}));
});
it('treats identity review as a stable error rather than provider details',()=>{expect(projectErrorCode({code:'P0409',message:'private'}).kind).toBe('repository_identity');});
