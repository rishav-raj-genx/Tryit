import { ProjectError } from '../projects/contracts';
import type { Engagement, EngagementGateway, VoteInput } from './contracts';
export type VoteIssue = 'paused' | 'none' | 'load' | 'conflict' | 'uncertain' | 'denied';
export interface VoteState { readonly data: Engagement | null; readonly on: boolean; readonly votes: number | null; readonly busy: boolean; readonly issue: VoteIssue }
interface ControllerOptions { readonly projectId: string; readonly member: boolean; readonly gateway: EngagementGateway; readonly requestId: () => string }
export class VoteController {
  private readonly listeners = new Set<() => void>();
  private state: VoteState = { data: null, on: false, votes: null, busy: false, issue: 'none' };
  private desired = false;
  private pending: VoteInput | null = null;
  private disposed = false;
  private readVersion = 0;
  private refreshQueued = false;
  private readonly request = new AbortController();
  constructor(private readonly options: ControllerOptions) {}
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  readonly snapshot = (): VoteState => this.state;
  private publish(next: VoteState): void { if (!this.disposed) { this.state = next; for (const listener of this.listeners) listener(); } }
  dispose(): void { this.disposed = true; this.request.abort(); }
  private async read(): Promise<Engagement> {
    const data = await this.options.gateway.engagement(this.options.projectId, this.request.signal, this.options.member);
    if (!data) throw new ProjectError('denied');
    return data;
  }
  private settled(data: Engagement, issue: VoteIssue = 'none'): void {
    this.desired = data.ownVote?.on ?? false;
    this.publish({ data, on: this.desired, votes: data.votes, busy: false, issue });
  }
  private isCurrentRead(version: number): boolean { return version === this.readVersion && !this.state.busy && !this.pending; }
  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.state.busy || this.pending) { this.refreshQueued = true; return; }
    this.refreshQueued = false;
    const version = ++this.readVersion;
    try { const data = await this.read(); if (this.isCurrentRead(version)) this.settled(data); }
    catch (error: unknown) { if (this.isCurrentRead(version)) this.publish({ data: null, on: false, votes: null, busy: false, issue: error instanceof ProjectError && error.kind === 'denied' ? 'denied' : 'load' }); }
  }
  toggle(): void {
    if (!this.state.data?.ownVote || this.pending && !this.state.busy || this.state.issue === 'denied') return;
    this.desired = !this.desired;
    const actual = this.state.data.ownVote.on;
    this.publish({ ...this.state, on: this.desired, votes: Math.max(0, this.state.data.votes + Number(this.desired) - Number(actual)), issue: 'none' });
    if (!this.state.busy) void this.flush();
  }
  async retry(): Promise<void> {
    if (this.state.busy) return;
    if (this.pending) await this.flush(true); else await this.refresh();
  }
  private async flush(retrying = false): Promise<void> {
    ++this.readVersion;
    this.publish({ ...this.state, busy: true, issue: 'none' });
    try {
      if (!this.state.data?.ownVote) {
        const data = await this.read();
        if (!data.ownVote) throw new ProjectError('denied');
        this.publish({ ...this.state, data });
      }
      while (!this.disposed && this.state.data?.ownVote && (this.pending || this.desired !== this.state.data.ownVote.on)) {
        this.pending ??= { projectId: this.options.projectId, requestId: this.options.requestId(), on: this.desired, expectedRevision: this.state.data.ownVote.revision };
        const result = await this.options.gateway.setVote(this.pending, this.request.signal);
        if (!result.ownVote) throw new ProjectError('unavailable');
        this.pending = null;
        if (retrying) this.desired = result.ownVote.on;
        this.publish({ data: result, on: this.desired, votes: Math.max(0, result.votes + Number(this.desired) - Number(result.ownVote.on)), busy: true, issue: 'none' });
      }
      this.publish({ ...this.state, busy: false });
      if (this.refreshQueued) await this.refresh();
    } catch (error: unknown) {
      const definitive = error instanceof ProjectError && (error.kind === 'conflict' || error.kind === 'denied' || error.kind === 'validation' || error.kind === 'paused');
      if (definitive) this.pending = null;
      const issue: VoteIssue = error instanceof ProjectError && error.kind === 'paused' ? 'paused' : error instanceof ProjectError && error.kind === 'denied' ? 'denied' : definitive ? 'conflict' : 'uncertain';
      try { const data = await this.read(); this.settled(data, issue); }
      catch { this.publish({ data: null, on: false, votes: null, busy: false, issue }); }
    }
  }
}
