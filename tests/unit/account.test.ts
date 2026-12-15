import {expect,it} from 'vitest';
import {parsePrivacy,parseRequests} from '../../src/features/account/contracts';
it('privacy projections keep only approved own-account fields',()=>{
  const value={status:'suspended',role:'member',githubId:'900000000000001',githubUsername:'fixture-maker-a',displayName:'Fixture',activatedAt:null};
  expect(parsePrivacy({...value,email:'synthetic-private',provider_token:'synthetic-private'})).toEqual(value);
  expect(()=>parsePrivacy({...value,githubId:'forged'})).toThrow();
});
it('account request projections are typed and exclude operator/private metadata',()=>{
  expect(parseRequests([{id:'30000000-0000-4000-8000-000000000001',category:'account_review',note:'Fixture note',state:'open',email:'synthetic-private'}])).toEqual([{id:'30000000-0000-4000-8000-000000000001',category:'account_review',note:'Fixture note',state:'open'}]);
  expect(()=>parseRequests([{category:'admin',state:'open'}])).toThrow();
});
