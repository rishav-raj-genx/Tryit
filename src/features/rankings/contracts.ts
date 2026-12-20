import { ProjectError } from '../projects/contracts';
import { projectId, record, timestamp } from '../projects/queries';
import { parseAward, type PeriodAward, type RecognitionGateway } from '../recognition/contracts';
import type { MakersGateway } from './makers';

export type RankingPeriod = 'week' | 'month' | 'year';
export interface RankingInput {
  readonly period: RankingPeriod;
  readonly offset: number;
  readonly page: number;
}
export interface RankedProject {
  readonly rank: number;
  readonly votes: number;
  readonly projectId: string;
  readonly title: string;
  readonly tagline: string;
  readonly firstPublishedAt: string;
  readonly makerGithubId: string;
  readonly makerGithubUsername: string;
  readonly makerDisplayName: string;
}
export interface RankingWindow {
  readonly kind: RankingPeriod;
  readonly offset: number;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly closed: boolean;
  readonly previous: number | null;
  readonly next: number | null;
}
export interface ProjectBoard {
  readonly scoringVersion: 1;
  readonly timeZone: 'Asia/Kolkata';
  readonly asOf: string;
  readonly period: RankingWindow;
  readonly page: number;
  readonly nextPage: number | null;
  readonly total: number;
  readonly winner: RankedProject | null;
  readonly award: PeriodAward | null;
  readonly projects: readonly RankedProject[];
}
export interface RankingsGateway extends MakersGateway, RecognitionGateway {
  readonly rankings: (input: RankingInput, signal: AbortSignal) => Promise<ProjectBoard>;
}
export function rankingPeriod(value: unknown): value is RankingPeriod {
  return value === 'week' || value === 'month' || value === 'year';
}
function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
function invalid(): never { throw new ProjectError('unavailable'); }
function text(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= maximum;
}
function parseRow(value: unknown): RankedProject {
  if (!record(value) || !integer(value['rank']) || value['rank'] < 1 || !integer(value['votes']) || value['votes'] < 1
    || !projectId(value['projectId']) || !text(value['title'], 60) || !text(value['tagline'], 120)
    || !timestamp(value['firstPublishedAt']) || typeof value['makerGithubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value['makerGithubId'])
    || typeof value['makerGithubUsername'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(value['makerGithubUsername']) || !text(value['makerDisplayName'], 80)) return invalid();
  return { rank: value['rank'], votes: value['votes'], projectId: value['projectId'], title: value['title'], tagline: value['tagline'],
    firstPublishedAt: value['firstPublishedAt'], makerGithubId: value['makerGithubId'], makerGithubUsername: value['makerGithubUsername'], makerDisplayName: value['makerDisplayName'] };
}
export function parseBoard(value: unknown, input: RankingInput): ProjectBoard {
  if (!record(value) || value['scoringVersion'] !== 1 || value['timeZone'] !== 'Asia/Kolkata' || !timestamp(value['asOf'])
    || !record(value['period']) || !integer(value['page'], 4999) || value['page'] !== input.page || !integer(value['total'])
    || !Array.isArray(value['projects']) || value['projects'].length > 20) return invalid();
  const window = value['period'];
  if (!rankingPeriod(window['kind']) || window['kind'] !== input.period || !integer(window['offset'], 1200) || window['offset'] !== input.offset
    || !timestamp(window['startsAt']) || !timestamp(window['endsAt']) || Date.parse(window['startsAt']) >= Date.parse(window['endsAt'])
    || typeof window['closed'] !== 'boolean' || window['closed'] !== (Date.parse(window['endsAt']) <= Date.parse(value['asOf']))
    || window['previous'] !== (input.offset < 1200 ? input.offset + 1 : null) || window['next'] !== (input.offset > 0 ? input.offset - 1 : null)
    || value['nextPage'] !== (value['total'] > (input.page + 1) * 20 && input.page < 4999 ? input.page + 1 : null)) return invalid();
  const projects = value['projects'].map(parseRow);
  const winner = value['winner'] === null ? null : parseRow(value['winner']);
  const award = parseAward(value['award']);
  if (award && (!window['closed'] || award.type !== input.period || award.projectId !== winner?.projectId || award.votes !== winner.votes || award.scoredProjects !== value['total'] || Date.parse(award.startsAt) !== Date.parse(window['startsAt']) || Date.parse(award.endsAt) !== Date.parse(window['endsAt']))) return invalid();
  if ((winner === null) !== (value['total'] === 0) || (winner !== null && winner.rank !== 1)
    || projects.length !== Math.min(20, Math.max(0, value['total'] - input.page * 20))
    || new Set(projects.map(row => row.projectId)).size !== projects.length
    || projects.some((row, index) => row.rank !== input.page * 20 + index + 1)
    || input.page === 0 && projects.length > 0 && JSON.stringify(projects[0]) !== JSON.stringify(winner)) return invalid();
  return { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: value['asOf'], period: { kind: window['kind'], offset: window['offset'],
    startsAt: window['startsAt'], endsAt: window['endsAt'], closed: window['closed'], previous: input.offset < 1200 ? input.offset + 1 : null,
    next: input.offset > 0 ? input.offset - 1 : null }, page: value['page'], nextPage: value['total'] > (input.page + 1) * 20 && input.page < 4999 ? input.page + 1 : null,
    total: value['total'], winner, award, projects };
}
