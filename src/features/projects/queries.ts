import type { InboxGateway } from '../inbox/contracts';
import type { RankingsGateway } from '../rankings/contracts';
import type { CommentsGateway } from '../comments/contracts';
import type { EngagementGateway } from '../engagement/contracts';
import { canonicalProjectUrl, parseProjectFields, ProjectError, type OwnedProject, type ProjectMutation, type ProjectMutationResult, type PublicProject } from './contracts';
import type { RepositoryRequest, RepositoryView } from '../repositories/contracts';
import type { ProjectScreenshot } from './images';
export interface Cursor {
  readonly publishedAt: string;
  readonly id: string;
}
export interface ProjectPage {
  readonly projects: readonly ListedProject[];
  readonly snapshot: Cursor | null;
  readonly nextCursor: Cursor | null;
}
export interface RepositorySummary {
  readonly stars: number;
  readonly canonicalUrl: string;
  readonly checkedAt: string;
  readonly stale: boolean;
}
export interface ListedProject extends PublicProject {
  readonly repositorySummary?: RepositorySummary | null;
  readonly images: readonly ProjectScreenshot[];
}
export interface SearchInput {
  readonly q: string;
  readonly tag: string;
  readonly makerGithubId: string | null;
  readonly cursor: Cursor | null;
  readonly snapshot: Cursor | null;
  readonly limit: number;
}
export interface OwnedImage {
  readonly imageId: string;
  readonly requestId: string;
  readonly position: number;
  readonly alt: string;
  readonly status: 'pending' | 'ready';
}
export interface UploadInput {
  readonly projectId: string;
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly alt: string;
  readonly file: File;
}
export interface ProjectGateway extends EngagementGateway, CommentsGateway, InboxGateway, RankingsGateway {
  readonly repository: (id: string, signal: AbortSignal) => Promise<RepositoryView | null>;
  readonly verifyRepository: (input: RepositoryRequest, signal: AbortSignal) => Promise<void>;
  readonly search: (input: SearchInput, signal: AbortSignal) => Promise<ProjectPage>;
  readonly detail: (id: string, signal: AbortSignal) => Promise<ListedProject | null>;
  readonly own: (id: string, signal: AbortSignal) => Promise<OwnedProject | null>;
  readonly owned: (signal: AbortSignal) => Promise<readonly OwnedProject[]>;
  readonly mutate: (input: ProjectMutation, signal: AbortSignal) => Promise<ProjectMutationResult>;
  readonly images: (id: string, signal: AbortSignal) => Promise<readonly OwnedImage[]>;
  readonly upload: (input: UploadInput, signal: AbortSignal, progress: (percentage: number | null) => void) => Promise<void>;
  readonly removeImage: (id: string, revision: number, signal: AbortSignal) => Promise<void>;
  readonly sign: (id: string, variant: 'display' | 'thumbnail', signal: AbortSignal) => Promise<string>;
}
export function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function projectId(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); }
function invalid(): never { throw new ProjectError('unavailable'); }
function integer(value: unknown, maximum: number): value is number { return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum; }
export function timestamp(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)); }
export function parseCursor(value: unknown): Cursor | null {
  if (value === null)
    return null;
  if (!record(value) || !projectId(value['id']) || !timestamp(value['publishedAt']))
    return invalid();
  return { id: value['id'], publishedAt: value['publishedAt'] };
}
export function parseOwned(value: unknown): OwnedProject {
  if (!record(value) || !projectId(value['projectId']) || !integer(value['revision'], 2147483647) || !['draft', 'published', 'withdrawn', 'deleted'].includes(String(value['state'])) || !['visible', 'hidden', 'removed'].includes(String(value['visibility'])) || (value['firstPublishedAt'] !== null && !timestamp(value['firstPublishedAt'])))
    return invalid();
  const state = value['state'];
  const visibility = value['visibility'];
  if ((state !== 'draft' && state !== 'published' && state !== 'withdrawn' && state !== 'deleted') || (visibility !== 'visible' && visibility !== 'hidden' && visibility !== 'removed'))
    return invalid();
  return { ...parseProjectFields({ title: value['title'], tagline: value['tagline'], description: value['description'], tags: value['tags'], liveUrl: value['liveUrl'], repositoryUrl: value['repositoryUrl'] }), projectId: value['projectId'], revision: value['revision'], state, visibility, firstPublishedAt: value['firstPublishedAt'] };
}
export function parseListed(value: unknown): ListedProject {
  if (!record(value) || !projectId(value['projectId']) || !timestamp(value['firstPublishedAt']) || typeof value['makerGithubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value['makerGithubId']) || typeof value['makerGithubUsername'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(value['makerGithubUsername']) || typeof value['makerDisplayName'] !== 'string' || !value['makerDisplayName'].trim() || Array.from(value['makerDisplayName']).length > 80 || !Array.isArray(value['images']) || value['images'].length > 3)
    return invalid();
  const id = value['projectId'];
  const positions = new Set<number>();
  const ids = new Set<string>();
  const images = value['images'].map((image: unknown): ProjectScreenshot => {
    if (!record(image) || !projectId(image['imageId']) || image['projectId'] !== id || !integer(image['position'], 3) || image['position'] < 1 || typeof image['alt'] !== 'string' || !image['alt'].trim() || Array.from(image['alt']).length > 200 || !integer(image['displayWidth'], 1280) || !integer(image['displayHeight'], 1280) || !integer(image['thumbnailWidth'], 256) || !integer(image['thumbnailHeight'], 256) || !image['displayWidth'] || !image['displayHeight'] || !image['thumbnailWidth'] || !image['thumbnailHeight'])
      return invalid();
    if (positions.has(image['position']) || ids.has(image['imageId']))
      return invalid();
    positions.add(image['position']);
    ids.add(image['imageId']);
    const position = image['position'];
    if (position !== 1 && position !== 2 && position !== 3)
      return invalid();
    return { imageId: image['imageId'], projectId: id, position, alt: image['alt'], displayWidth: image['displayWidth'], displayHeight: image['displayHeight'], thumbnailWidth: image['thumbnailWidth'], thumbnailHeight: image['thumbnailHeight'] };
  }).sort((a, b) => a.position - b.position);
  const fields=parseProjectFields({ title: value['title'], tagline: value['tagline'], description: value['description'], tags: value['tags'], liveUrl: value['liveUrl'], repositoryUrl: value['repositoryUrl'] });
  if(!fields.title||!fields.tagline||!fields.description||!fields.liveUrl)return invalid();
  const rawSummary = value['repositorySummary'];
  let repositorySummary: RepositorySummary | null = null;
  if (rawSummary !== undefined && rawSummary !== null) {
    if (!fields.repositoryUrl || !record(rawSummary) || typeof rawSummary['stars'] !== 'number' || !Number.isSafeInteger(rawSummary['stars']) || rawSummary['stars'] < 0 || !timestamp(rawSummary['checkedAt']) || typeof rawSummary['stale'] !== 'boolean' || typeof rawSummary['canonicalUrl'] !== 'string') return invalid();
    const canonicalUrl = rawSummary['canonicalUrl'];
    if (canonicalProjectUrl(canonicalUrl, true) !== canonicalUrl.toLowerCase()) return invalid();
    repositorySummary = { stars: rawSummary['stars'], canonicalUrl, checkedAt: rawSummary['checkedAt'], stale: rawSummary['stale'] };
  }
  return { ...fields, repositorySummary, projectId: id, firstPublishedAt: value['firstPublishedAt'], makerGithubId: value['makerGithubId'], makerGithubUsername: value['makerGithubUsername'], makerDisplayName: value['makerDisplayName'], images };
}
export function parsePage(value: unknown): ProjectPage {
  if (!record(value) || !Array.isArray(value['projects']) || value['projects'].length > 20)
    return invalid();
  const projects = value['projects'].map(parseListed);
  if (new Set(projects.map(p => p.projectId)).size !== projects.length)
    return invalid();
  return { projects, snapshot: parseCursor(value['snapshot']), nextCursor: parseCursor(value['nextCursor']) };
}
export function parseImages(value: unknown): readonly OwnedImage[] {
  if (!Array.isArray(value) || value.length > 3)
    return invalid();
  return value.map((item: unknown): OwnedImage => {
    if (!record(item) || !projectId(item['imageId']) || !projectId(item['requestId']) || !integer(item['position'], 3) || !item['position'] || typeof item['alt'] !== 'string' || (item['status'] !== 'pending' && item['status'] !== 'ready'))
      return invalid();
    return { imageId: item['imageId'], requestId: item['requestId'], position: item['position'], alt: item['alt'], status: item['status'] };
  });
}
