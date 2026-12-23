import { parseInbox, parseUnread } from '../inbox/contracts';
import { parseBoard } from '../rankings/contracts';
import { parseMakers } from '../rankings/makers';
import { parseRecognition } from '../recognition/contracts';
import { CommentError, commentError, parseCommentPage, parseCommentResult } from '../comments/contracts';
import { parseEngagement } from '../engagement/contracts';
import { parseRepositoryView } from '../repositories/contracts';
import { fetchWithDeadline } from '../../lib/request';
import { ProjectError, parseProjectMutation, projectErrorCode, type ProjectMutationResult } from './contracts';
import { parseImages, parseListed, parseOwned, parsePage, projectId, record, type ProjectGateway, type UploadInput } from './queries';
interface GatewayOptions {
  readonly origin: string;
  readonly key: string;
  readonly token: () => Promise<string | null>;
  readonly browser: Pick<Window, 'fetch'>;
}
export function createProjectGateway({ origin, key, token, browser }: GatewayOptions): ProjectGateway {
  const request: typeof fetch = (input, init) => fetchWithDeadline(browser.fetch.bind(browser), input, init);
  async function rpc(name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal, privateRead = false): Promise<unknown> {
    const bearer = privateRead ? await token() : null;
    if (privateRead && !bearer)
      throw new ProjectError('denied');
    let response: Response;
    try {
      response = await request(`${origin}/rest/v1/rpc/${name}`, { method: 'POST', cache: 'no-store', headers: { apikey: key, 'content-type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(input), signal });
    }
    catch {
      throw new ProjectError('unavailable');
    }
    const value: unknown = await response.json();
    if (!response.ok)
      throw ['list_project_comments','mutate_comment','get_comment_thread'].includes(name) ? commentError(value) : projectErrorCode(value);
    return value;
  }
  async function commentRpc(name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal, member: boolean): Promise<unknown> {
    try { return await rpc(name,input,signal,member); }
    catch(error:unknown) { if(error instanceof CommentError)throw error;throw new CommentError(error instanceof ProjectError&&error.kind==='denied'?'denied':'unavailable'); }
  }
  async function media(path: string, signal: AbortSignal, input?: Readonly<Record<string, unknown>>): Promise<unknown> {
    const bearer = await token();
    const response = await request(`${origin}/functions/v1/media-access${path}`, { method: input ? 'DELETE' : 'GET', cache: 'no-store', headers: { apikey: key, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(input ? { 'content-type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}), signal });
    if (!response.ok)
      throw new ProjectError(response.status === 403 ? 'denied' : response.status === 409 ? 'conflict' : 'unavailable');
    const value: unknown = await response.json();
    return value;
  }
  return {
    rankings: async (input, signal) => parseBoard(await rpc('get_project_rankings', { input }, signal), input),
    makers: async (input, signal) => parseMakers(await rpc('get_maker_rankings', { input }, signal), input),
    recognition: async (githubId, page, signal, owner) => parseRecognition(await rpc('get_maker_recognition', { input: { githubId, page } }, signal, owner), githubId, page, owner),
    unread: async signal => parseUnread(await rpc('get_inbox_unread',{},signal,true)),
    inbox: async (cursor,signal) => parseInbox(await rpc('list_inbox',{input:{cursor}},signal,true)),
    markRead: async (id,signal) => { if (!projectId(id) || await rpc('mark_notice_read',{notice_id:id},signal,true) !== true) throw new ProjectError('unavailable'); },
    thread: async (id,comment,signal,member) => {
      const value=await commentRpc('get_comment_thread',{project_id:id,comment_id:comment},signal,member);
      if(value===null)return null;
      const result=parseCommentPage(value,id);
      if(result.roots.length!==1 || !result.roots.some(root=>root.commentId===comment||root.replies.some(reply=>reply.commentId===comment)) || !member&&result.roots.some(root=>root.canEdit||root.replies.some(reply=>reply.canEdit)))throw new CommentError('unavailable');
      return result;
    },
    comments: async (id,cursor,signal,member) => {
      const value=await commentRpc('list_project_comments',{input:{projectId:id,cursor}},signal,member);
      if(value===null)return null;
      const result=parseCommentPage(value,id);
      if(!member&&result.roots.some(root=>root.canEdit||root.replies.some(reply=>reply.canEdit)))throw new CommentError('unavailable');
      return result;
    },
    mutateComment: async (input,signal) => parseCommentResult(await commentRpc('mutate_comment',{input},signal,true),input.commentId),
    engagement: async (id, signal, member) => {
      const value = await rpc('get_project_engagement', { project_id: id }, signal, member);
      if (value === null) return null;
      const result = parseEngagement(value);
      if (result.projectId !== id || !member && (result.ownVote !== null || result.clicks !== null)) throw new ProjectError('unavailable');
      return result;
    },
    setVote: async (input, signal) => {
      const result = parseEngagement(await rpc('set_project_vote', { input }, signal, true));
      if (result.projectId !== input.projectId || result.ownVote === null) throw new ProjectError('unavailable');
      return result;
    },
    recordClick: async (id, signal) => {
      const result = await rpc('record_project_click', { project_id: id }, signal, true);
      if (typeof result !== 'boolean') throw new ProjectError('unavailable');
      return result;
    },
    repository: async (id, signal) => {
      const value=await rpc('get_project_repository',{project_id:id},signal);
      return value===null?null:parseRepositoryView(value);
    },
    verifyRepository: async(input,signal):Promise<void>=>{
      const bearer=await token();if(!bearer)throw new ProjectError('denied');
      let response:Response;
      try{response=await request(`${origin}/functions/v1/repository-metadata`,{method:'POST',cache:'no-store',headers:{apikey:key,Authorization:`Bearer ${bearer}`,'content-type':'application/json'},body:JSON.stringify(input),signal});}catch{throw new ProjectError('verification');}
      let value:unknown;try{value=await response.json();}catch{throw new ProjectError('verification');}
      if (response.status === 429) throw new ProjectError('limited');
      if (response.status === 401) throw new ProjectError('denied');
      if(!response.ok)throw new ProjectError(record(value)&&value['error']==='repository_identity'?'repository_identity':response.status===409?'conflict':response.status===403?'denied':'verification');
      if(!record(value))throw new ProjectError('verification');
      if (value['status'] === 'inaccessible') throw new ProjectError('repository_private');
      if (value['status'] === 'rate_limited') throw new ProjectError('limited');
      if(value['status']==='identity_mismatch')throw new ProjectError('repository_identity');
      if(value['status']!=='verified'&&!(input.purpose==='refresh'&&value['status']==='not_due'))throw new ProjectError('verification');
    },
    search: async (input, signal) => parsePage(await rpc('list_public_projects', { input }, signal)),
    detail: async (id, signal) => {
      if (!projectId(id))
        return null;
      const value = await rpc('get_public_project', { project_id: id }, signal);
      return value === null ? null : parseListed(value);
    },
    own: async (id, signal) => { const value = await rpc('get_own_project', { project_id: id }, signal, true); return value === null ? null : parseOwned(value); },
    owned: async (signal) => {
      const value = await rpc('list_own_projects', {}, signal, true);
      if (!Array.isArray(value) || value.length > 100)
        throw new ProjectError('unavailable');
      return value.map(parseOwned);
    },
    images: async (id, signal) => parseImages(await rpc('get_own_project_images', { project_id: id }, signal, true)),
    mutate: async (input, signal): Promise<ProjectMutationResult> => {
      const safe = parseProjectMutation(input);
      const value = await rpc('mutate_project', { input: safe }, signal, true);
      if (!record(value) || value['projectId'] !== safe.projectId || typeof value['revision'] !== 'number' || !Number.isInteger(value['revision']) || value['revision'] < 0 || (value['state'] !== 'draft' && value['state'] !== 'published' && value['state'] !== 'withdrawn' && value['state'] !== 'deleted'))
        throw new ProjectError('unavailable');
      return { projectId: safe.projectId, revision: value['revision'], state: value['state'] };
    },
    sign: async (id, variant, signal) => {
      const value = await media(`?imageId=${encodeURIComponent(id)}&variant=${variant}`, signal);
      if (!record(value) || typeof value['url'] !== 'string' || value['expiresIn'] !== 60)
        throw new ProjectError('unavailable');
      const url = new URL(value['url']);
      if (url.origin !== origin || !url.pathname.startsWith('/storage/v1/object/sign/project-screenshots/') || url.username || url.password || url.hash)
        throw new ProjectError('unavailable');
      return url.href;
    },
    removeImage: async (id, revision, signal) => {
      const value = await media('', signal, { imageId: id, expectedRevision: revision });
      if (!record(value) || value['removed'] !== true)
        throw new ProjectError('unavailable');
    },
    upload: async (input: UploadInput, signal, progress): Promise<void> => {
      const bearer = await token();
      if (!bearer)
        throw new ProjectError('denied');
      const form = new FormData();
      form.append('metadata', JSON.stringify({ projectId: input.projectId, requestId: input.requestId, expectedRevision: input.expectedRevision, alt: input.alt }));
      form.append('image', input.file);
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = (): void => { xhr.abort(); };
        const finish = (error: ProjectError | null): void => {
          signal.removeEventListener('abort', abort);
          if (error)
            reject(error);
          else
            resolve();
        };
        xhr.open('POST', `${origin}/functions/v1/process-image`);
        xhr.timeout = 120000;
        xhr.setRequestHeader('apikey', key);
        xhr.setRequestHeader('Authorization', `Bearer ${bearer}`);
        xhr.upload.onprogress = (event: ProgressEvent): void => { progress(event.lengthComputable ? Math.min(99, Math.round(event.loaded / event.total * 100)) : null); };
        xhr.onload = (): void => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const result: unknown = JSON.parse(xhr.responseText);
              if (!record(result) || !projectId(result['imageId']) || result['status'] !== 'ready')
                throw new Error('Not confirmed');
              progress(100);
              finish(null);
            }
            catch {
              finish(new ProjectError('unavailable'));
            }
          }
          else {
            let value: unknown;
            try { value = JSON.parse(xhr.responseText); }
            catch { value = null; }
            finish(record(value) && value['error'] === 'participation_paused' ? projectErrorCode({code:'PT503'})
              : new ProjectError(xhr.status === 429 ? 'limited' : [400, 413, 415, 422].includes(xhr.status) ? 'validation' : [401, 403].includes(xhr.status) ? 'denied' : xhr.status === 409 ? 'conflict' : 'unavailable'));
          }
        };
        xhr.onerror = (): void => { finish(new ProjectError('unavailable')); };
        xhr.ontimeout = (): void => { finish(new ProjectError('unavailable')); };
        xhr.onabort = (): void => { finish(new ProjectError('unavailable')); };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) {
          finish(new ProjectError('unavailable'));
          return;
        }
        xhr.send(form);
      });
    },
  };
}
