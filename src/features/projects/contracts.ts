import { refreshOperatingStatus } from '../../lib/operating-status-event';
export type ProjectState = 'draft' | 'published' | 'withdrawn' | 'deleted';
export type ModeratorVisibility = 'visible' | 'hidden' | 'removed';
export interface ProjectFields {
  readonly title: string;
  readonly tagline: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly liveUrl: string;
  readonly repositoryUrl: string;
}
interface MutationIdentity { readonly projectId: string; readonly requestId: string; readonly expectedRevision: number }
export type ProjectMutation = MutationIdentity & (
  | { readonly action: 'create' | 'save'; readonly fields: ProjectFields }
  | { readonly action: 'publish'; readonly rightsConfirmed: true }
  | { readonly action: 'withdraw' }
  | { readonly action: 'delete'; readonly confirmation: 'DELETE' }
);
export interface ProjectMutationResult { readonly projectId: string; readonly revision: number; readonly state: ProjectState }
export interface PublicProject extends ProjectFields {
  readonly projectId: string;
  readonly firstPublishedAt: string;
  readonly makerGithubId: string;
  readonly makerGithubUsername: string;
  readonly makerDisplayName: string;
}
export interface OwnedProject extends ProjectFields {
  readonly projectId: string;
  readonly revision: number;
  readonly state: ProjectState;
  readonly visibility: ModeratorVisibility;
  readonly firstPublishedAt: string | null;
}
export type ProjectErrorKind = 'paused' | 'validation' | 'conflict' | 'denied' | 'duplicate' | 'verification' | 'repository_private' | 'limited' | 'repository_identity' | 'unavailable';
export class ProjectError extends Error {
  constructor(readonly kind: ProjectErrorKind) { super(`Project ${kind}.`); this.name = 'ProjectError'; }
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function fail(): never { throw new ProjectError('validation'); }
function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail();
}
export function normalizeProjectText(value: unknown, maximum: number, multiline = false): string {
  if (typeof value !== 'string') fail();
  const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  const checked = multiline ? text.replace(/[\n\t]/g, '') : text;
  if (Array.from(text).length > maximum || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(checked)) fail();
  return text;
}
export function canonicalProjectUrl(value: unknown, repository: boolean): string {
  if (typeof value !== 'string') fail();
  if (!value) return '';
  if (value.length > 2048 || Array.from(value).some((character) => character.charCodeAt(0) > 127)) fail();
  if (value !== value.trim() || /[\s\\%?#\p{Cc}\p{Cf}]/u.test(value) || !value.startsWith('https://')) fail();
  const authority = value.slice(8).split('/')[0];
  if (!authority || authority.includes('@') || (authority.includes(':') && !authority.endsWith(':443'))) fail();
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(value.slice(8 + authority.length))) fail();
  let url: URL;
  try { url = new URL(value); } catch { return fail(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) fail();
  if (repository) {
    if (authority.includes(':') || url.hostname !== 'github.com') fail();
    const parts = url.pathname.replace(/\/$/, '').split('/');
    const owner = parts[1]; const repo = parts[2]?.replace(/\.git$/i, '');
    if (parts.length !== 3 || !owner || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner)
      || !repo || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || repo === '.' || repo === '..' || /\.git$/i.test(repo)) fail();
    return `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`;
  }
  const host = url.hostname;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
    || /(?:^|\.)(?:localhost|local|localdomain|lan|home|internal|invalid|test)$/.test(host) || host.length > 253
    || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value.slice(8 + authority.length))
    || !/^\/[A-Za-z0-9/_~.!$&'()*+,;=:@-]*$/.test(url.pathname)) fail();
  return `https://${host}${url.pathname.replace(/\/+$/, '')}`;
}
export function parseProjectFields(value: unknown, publication = false): ProjectFields {
  if (!record(value)) fail();
  keys(value, ['title', 'tagline', 'description', 'tags', 'liveUrl', 'repositoryUrl']);
  if (Object.values(value).some((field) => field === null)) fail();
  const title = normalizeProjectText(value['title'] ?? '', 60);
  const tagline = normalizeProjectText(value['tagline'] ?? '', 120);
  const description = normalizeProjectText(value['description'] ?? '', 4000, true);
  const rawTags = value['tags'] ?? [];
  if (!Array.isArray(rawTags) || rawTags.length > 5) fail();
  const tags = rawTags.map((tag: unknown): string => {
    const normalized = normalizeProjectText(tag, 24).toLowerCase();
    if (!normalized || !/^[\p{L}\p{N} .+#-]+$/u.test(normalized)) fail();
    return normalized;
  });
  if (new Set(tags).size !== tags.length) fail();
  const liveUrl = canonicalProjectUrl(value['liveUrl'] ?? '', false);
  const repositoryUrl = canonicalProjectUrl(value['repositoryUrl'] ?? '', true);
  if (publication && (!title || !tagline || !description || !liveUrl || !repositoryUrl)) fail();
  return { title, tagline, description, tags, liveUrl, repositoryUrl };
}
export function parseProjectMutation(value: unknown): ProjectMutation {
  if (!record(value)) fail();
  const action = value['action'];
  if (action !== 'create' && action !== 'save' && action !== 'publish' && action !== 'withdraw' && action !== 'delete') fail();
  keys(value, ['action', 'projectId', 'requestId', 'expectedRevision', ...(action === 'create' || action === 'save' ? ['fields'] : action === 'publish' ? ['rightsConfirmed'] : action === 'delete' ? ['confirmation'] : [])]);
  const projectId = value['projectId']; const requestId = value['requestId']; const expectedRevision = value['expectedRevision'];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof projectId !== 'string' || !uuid.test(projectId) || typeof requestId !== 'string' || !uuid.test(requestId)
    || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > 2147483647
    || (action === 'create' && expectedRevision !== 0)) fail();
  const identity: MutationIdentity = { projectId, requestId, expectedRevision };
  if (action === 'create' || action === 'save') return { ...identity, action, fields: parseProjectFields(value['fields']) };
  if (action === 'publish') {
    if (value['rightsConfirmed'] !== true) fail();
    return { ...identity, action, rightsConfirmed: true };
  }
  if (action === 'delete') {
    if (value['confirmation'] !== 'DELETE') fail();
    return { ...identity, action, confirmation: 'DELETE' };
  }
  return { ...identity, action };
}
export function projectErrorCode(value: unknown): ProjectError {
  if(record(value)&&value['code']==='P0409')return new ProjectError('repository_identity');
  const code = record(value) ? value['code'] : null;
  if (code === 'PT503') { refreshOperatingStatus(); return new ProjectError('paused'); }
  return new ProjectError(code === '40001' ? 'conflict' : code === '23505' ? 'duplicate' : code === '42501' ? 'denied'
    : code === '22023' ? 'validation' : code === '55000' ? 'verification' : 'unavailable');
}
