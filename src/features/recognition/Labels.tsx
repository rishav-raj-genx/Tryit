import { Link } from 'react-router';
import { awardName, tierName, type Tier, type PeriodAward } from './contracts';
import { formatTime } from '../rankings/time';
export function TierLabel({ value }: { readonly value: Tier }) {
  return <span className={`tier-label tier-${value}`}>{tierName(value)}</span>;
}
export function AwardCard({ award }: { readonly award: PeriodAward }) {
  return <article className="award-card"><h3>{awardName(award.type)}</h3><p><Link to={`/p/${award.projectId}`}>{award.title}</Link> · {award.votes} eligible upvotes among {award.scoredProjects} scored projects.</p>
    <p><time dateTime={award.startsAt}>{formatTime(award.startsAt)}</time> to <time dateTime={award.endsAt}>{formatTime(award.endsAt)}</time> · Asia/Kolkata (IST), end excluded.</p></article>;
}
