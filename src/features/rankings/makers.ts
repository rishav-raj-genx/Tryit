import { ProjectError } from '../projects/contracts';
import { record, projectId, timestamp } from '../projects/queries';
import { nonnegative, tier, type Tier } from '../recognition/contracts';
import { parseBoard, type ProjectBoard, type RankingInput } from './contracts';
export interface SelectedProject { readonly projectId: string; readonly title: string; readonly votes: number }
export interface RankedMaker {
  readonly rank: number;
  readonly supporters: number;
  readonly fiveSupportProjects: number;
  readonly firstPublishedAt: string;
  readonly makerGithubId: string;
  readonly makerGithubUsername: string;
  readonly makerDisplayName: string;
  readonly projects: readonly SelectedProject[];
  readonly tier: Tier;
}
export interface MakerBoard extends Omit<ProjectBoard, 'projects' | 'winner' | 'award'> { readonly makers: readonly RankedMaker[] }
export interface MakersGateway { readonly makers: (input: RankingInput, signal: AbortSignal) => Promise<MakerBoard> }
function invalid(): never { throw new ProjectError('unavailable'); }
export function parseMakers(value: unknown, input: RankingInput): MakerBoard {
  if (!record(value) || !Array.isArray(value['makers']) || value['makers'].length > 20) return invalid();
  // Reuse the same period, clock, request and pagination boundary checks as Projects.
  const metadata = parseBoard({ ...value, total: 0, nextPage: null, winner: null, award: null, projects: [] }, input);
  if (!nonnegative(value['total']) || value['nextPage'] !== (value['total'] > (input.page + 1) * 20 && input.page < 4999 ? input.page + 1 : null)) return invalid();
  const makers = value['makers'].map((entry: unknown): RankedMaker => {
    if (!record(entry) || !nonnegative(entry['rank']) || entry['rank'] < 1 || !nonnegative(entry['supporters']) || entry['supporters'] < 1
      || !nonnegative(entry['fiveSupportProjects'], 5) || !timestamp(entry['firstPublishedAt']) || !tier(entry['tier'])
      || typeof entry['makerGithubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(entry['makerGithubId'])
      || typeof entry['makerGithubUsername'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(entry['makerGithubUsername'])
      || typeof entry['makerDisplayName'] !== 'string' || !entry['makerDisplayName'].trim() || Array.from(entry['makerDisplayName']).length > 80
      || !Array.isArray(entry['projects']) || !entry['projects'].length || entry['projects'].length > 5) return invalid();
    const projects = entry['projects'].map((project: unknown): SelectedProject => {
      if (!record(project) || !projectId(project['projectId']) || typeof project['title'] !== 'string' || !project['title'].trim() || Array.from(project['title']).length > 60 || !nonnegative(project['votes']) || project['votes'] < 1) return invalid();
      return { projectId: project['projectId'], title: project['title'], votes: project['votes'] };
    });
    if (new Set(projects.map(project => project.projectId)).size !== projects.length || projects.filter(project => project.votes >= 5).length !== entry['fiveSupportProjects']) return invalid();
    return { rank: entry['rank'], supporters: entry['supporters'], fiveSupportProjects: entry['fiveSupportProjects'], firstPublishedAt: entry['firstPublishedAt'], makerGithubId: entry['makerGithubId'], makerGithubUsername: entry['makerGithubUsername'], makerDisplayName: entry['makerDisplayName'], projects, tier: entry['tier'] };
  });
  if (makers.length !== Math.min(20, Math.max(0, value['total'] - input.page * 20)) || makers.some((maker, index) => maker.rank !== input.page * 20 + index + 1) || new Set(makers.map(maker => maker.makerGithubId)).size !== makers.length) return invalid();
  return { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: metadata.asOf, period: metadata.period, page: metadata.page, total: value['total'], nextPage: value['total'] > (input.page + 1) * 20 && input.page < 4999 ? input.page + 1 : null, makers };
}
