import { refreshOperatingStatus } from '../../lib/operating-status-event';
import { parseAccount, type PublicProfile } from '../auth/contracts';

export interface EditableProfile {
  readonly profile: PublicProfile;
  readonly revision: number;
}
export interface DisplayNameUpdate {
  readonly displayName: string;
  readonly expectedRevision: number;
}
export interface ProfileGateway {
  readonly publicProfile: (githubId: string, signal: AbortSignal) => Promise<PublicProfile | null>;
  readonly ownProfile: (signal: AbortSignal) => Promise<EditableProfile>;
  readonly updateName: (input: DisplayNameUpdate, signal: AbortSignal) => Promise<EditableProfile>;
}
export type ProfileErrorKind = 'paused' | 'validation' | 'conflict' | 'denied' | 'unavailable';
export class ProfileError extends Error {
  constructor(readonly kind: ProfileErrorKind) { super(`Profile ${kind}.`); this.name = 'ProfileError'; }
}
export function validGithubId(value: string): boolean { return /^[1-9][0-9]{0,19}$/.test(value); }
export function normalizeDisplayName(value: string): string { return value.normalize('NFC').replace(/\s+/gu, ' ').trim(); }
export function validDisplayName(value: string): boolean {
  const name = normalizeDisplayName(value);
  return Array.from(name).length >= 1 && Array.from(name).length <= 80 && !/[\p{Cc}\p{Cs}]/u.test(name);
}
export function parsePublicProfile(value: unknown): PublicProfile {
  const account = parseAccount({ status: 'active', profile: value });
  if (account.status !== 'active') throw new ProfileError('unavailable');
  return account.profile;
}
export function parseEditableProfile(value: unknown): EditableProfile {
  if (typeof value !== 'object' || value === null || !('profile' in value) || !('revision' in value)
    || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0 || value.revision > 2147483647) {
    throw new ProfileError('unavailable');
  }
  return { profile: parsePublicProfile(value.profile), revision: value.revision };
}
export function profileErrorCode(value: unknown): ProfileError {
  const code = typeof value === 'object' && value !== null && 'code' in value ? value.code : null;
  if (code === 'PT503') { refreshOperatingStatus(); return new ProfileError('paused'); }
  return new ProfileError(code === '40001' ? 'conflict' : code === '22023' ? 'validation' : code === '42501' ? 'denied' : 'unavailable');
}
