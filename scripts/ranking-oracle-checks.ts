import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
function required<T>(value: T | undefined): T { if (value === undefined) throw new Error('Missing synthetic fixture value.'); return value; }
interface Options { readonly sql: (query: string) => string }
type Kind = 'week' | 'month' | 'year';
interface Project { readonly n: number; readonly maker: number; readonly published: string; visible: boolean }
interface Vote { readonly project: number; readonly voter: number; readonly cast: string; removed: string | null; invalid: boolean }
interface Feedback { readonly project: number; readonly author: number; visible: boolean }
interface Facts { readonly projects: Project[]; readonly votes: Vote[]; readonly feedback: Feedback[]; readonly activation: Map<number, string>; readonly inactive: Set<number> }
interface Observation { readonly kind: Kind; readonly ago: number; readonly at: string }
const uid = (n: number): string => '7f000000-0000-4000-8000-' + String(n).padStart(12, '0');
const pid = (n: number): string => '4f000000-0000-4000-8000-' + String(n).padStart(12, '0');
const github = (n: number): string => '900000000004' + String(n).padStart(4, '0');
const literal = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
const day = 86_400_000_000n;
function instant(value: string): bigint {
  const match = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(value);
  if (!match?.[1]) throw new Error('Invalid independent instant: ' + value);
  return BigInt(Date.parse(match[1] + 'Z')) * 1000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}
function timestamp(value: bigint): string {
  const seconds = value / 1_000_000n;
  return new Date(Number(seconds * 1000n)).toISOString().slice(0, 19) + '.' + String(value % 1_000_000n).padStart(6, '0') + 'Z';
}
function window(o: Observation): readonly [bigint, bigint] {
  const local = new Date(Number((instant(o.at) + 330n * 60_000_000n) / 1000n));
  const year = local.getUTCFullYear(); const month = local.getUTCMonth();
  let start: number; let end: number;
  if (o.kind === 'year') { start = Date.UTC(year - o.ago, 0, 1); end = Date.UTC(year - o.ago + 1, 0, 1); }
  else if (o.kind === 'month') { start = Date.UTC(year, month - o.ago, 1); end = Date.UTC(year, month - o.ago + 1, 1); }
  else { start = Date.UTC(year, month, local.getUTCDate() - (local.getUTCDay() + 6) % 7 - o.ago * 7); end = start + 7 * 86_400_000; }
  return [BigInt(start) * 1000n - 330n * 60_000_000n, BigInt(end) * 1000n - 330n * 60_000_000n];
}
const fresh = (): Facts => ({ projects: [], votes: [], feedback: [], activation: new Map(), inactive: new Set() });
function project(f: Facts, n: number, maker: number, published: string): void { f.projects.push({ n, maker, published, visible: true }); }
function votes(f: Facts, n: number, first: number, last: number, cast: string): void {
  for (let voter = first; voter <= last; voter += 1) f.votes.push({ project: n, voter, cast, removed: null, invalid: false });
}
function supporters(f: Facts, p: Project, at: bigint, cutoff?: bigint): Set<number> {
  return new Set(f.votes.filter(v => v.project === p.n && v.voter !== p.maker && !v.invalid && !f.inactive.has(v.voter)
    && (cutoff === undefined ? instant(v.cast) <= at && (v.removed === null || instant(v.removed) > at)
      : instant(v.cast) < cutoff && (v.removed === null || instant(v.removed) >= cutoff))).map(v => v.voter));
}
function tier(f: Facts, maker: number, at: bigint): unknown {
  if (f.inactive.has(maker)) return null;
  const days = Math.max(0, Number((at - instant(f.activation.get(maker) ?? '2026-01-01T00:00:00Z')) / day));
  const eligible = f.projects.filter(p => p.maker === maker && p.visible && instant(p.published) <= at);
  const threshold = (minimum: number, authors: number): { projects: number; supporters: number; months: number } => {
    const qualified = eligible.filter(p => supporters(f, p, at).size >= minimum && new Set(f.feedback.filter(c => c.project === p.n && c.visible && c.author !== maker && !f.inactive.has(c.author)).map(c => c.author)).size >= authors);
    const union = new Set(qualified.flatMap(p => [...supporters(f, p, at)]));
    const months = new Set(qualified.map(p => new Date(Number((instant(p.published) + 330n * 60_000_000n) / 1000n)).toISOString().slice(0, 7)));
    return { projects: qualified.length, supporters: union.size, months: months.size };
  };
  const green = threshold(15, 3); const gold = threshold(40, 8);
  return { tier: days >= 180 && gold.projects >= 5 && gold.supporters >= 150 && gold.months >= 4 ? 'gold'
    : days >= 60 && green.projects >= 3 && green.supporters >= 40 && green.months >= 2 ? 'green' : 'purple', days, green, gold };
}
function calculate(f: Facts, o: Observation): unknown {
  const at = instant(o.at); const [start, end] = window(o); const closed = end <= at;
  const scored = f.projects.filter(p => p.visible && !f.inactive.has(p.maker) && instant(p.published) >= start && instant(p.published) < end && instant(p.published) <= at)
    .map(p => ({ p, voters: supporters(f, p, at, closed ? end : undefined) })).filter(row => row.voters.size > 0)
    .sort((a, b) => b.voters.size - a.voters.size || (instant(a.p.published) < instant(b.p.published) ? -1 : instant(a.p.published) > instant(b.p.published) ? 1 : a.p.n - b.p.n));
  const makers = [...new Set(scored.map(row => row.p.maker))].map(maker => {
    const selected = scored.filter(row => row.p.maker === maker).slice(0, 5);
    return { maker, supporters: new Set(selected.flatMap(row => [...row.voters])).size, five: selected.filter(row => row.voters.size >= 5).length,
      earliest: selected.reduce((stamp, row) => instant(row.p.published) < stamp ? instant(row.p.published) : stamp, instant(required(selected[0]).p.published)), selected };
  }).sort((a, b) => b.supporters - a.supporters || b.five - a.five || (a.earliest < b.earliest ? -1 : a.earliest > b.earliest ? 1 : a.maker - b.maker));
  const winner = scored[0]; const minimum = o.kind === 'week' ? 10 : o.kind === 'month' ? 25 : 50;
  return { starts: String(start), ends: String(end), closed, version: 1,
    projects: scored.map(row => ({ id: pid(row.p.n), votes: row.voters.size })),
    makers: makers.map(m => ({ id: github(m.maker), supporters: m.supporters, selected: m.selected.map(row => pid(row.p.n)) })),
    award: closed && scored.length >= 5 && winner && winner.voters.size >= minimum ? { id: pid(winner.p.n), votes: winner.voters.size, scoredProjects: scored.length } : null,
    tiers: Object.fromEntries([...new Set(f.projects.map(p => p.maker))].map(m => [github(m), tier(f, m, at)])) };
}
function seed(f: Facts): string {
  const rows = f.projects.map(p => `(${literal(pid(p.n))},${literal(uid(p.maker))},${literal(github(p.maker))},sha256(convert_to('oracle-maker-${String(p.maker)}','UTF8')),'published',${literal('Oracle ' + String(p.n))},'Synthetic oracle','Independent synthetic inputs','https://demo.example.com/oracle-${String(p.n)}','https://github.com/fixture/oracle-${String(p.n)}',sha256(convert_to('oracle-repo-${String(p.n)}','UTF8')),sha256(convert_to('oracle-demo-${String(p.n)}','UTF8')),${literal(p.published)},'${p.visible ? 'visible' : 'hidden'}')`);
  return `begin;
insert into auth.users(id,raw_app_meta_data)select ('${uid(0).slice(0, 24)}'||lpad(n::text,12,'0'))::uuid,'{"provider":"github","providers":["github"]}'from generate_series(1,330)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),('${uid(0).slice(0, 24)}'||lpad(n::text,12,'0'))::uuid,'github','900000000004'||lpad(n::text,4,'0'),jsonb_build_object('sub','900000000004'||lpad(n::text,4,'0'),'user_name','oracle-person-'||n)from generate_series(1,330)n;
insert into public.profiles(github_id,github_username,display_name)select '900000000004'||lpad(n::text,4,'0'),'oracle-person-'||n,'Synthetic oracle person'from generate_series(1,330)n;
insert into private.accounts(auth_user_id,github_id,activated_at)select ('${uid(0).slice(0, 24)}'||lpad(n::text,12,'0'))::uuid,'900000000004'||lpad(n::text,4,'0'),'2026-01-01T00:00:00Z'from generate_series(1,330)n;
${[...f.activation].map(([n, stamp]) => `update private.accounts set activated_at=${literal(stamp)}where auth_user_id=${literal(uid(n))};`).join('\n')}
${[...f.inactive].map(n => `update private.accounts set status='suspended'where auth_user_id=${literal(uid(n))};`).join('\n')}
${rows.length ? 'insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at,visibility)values' + rows.join(',') + ';' : ''}
${f.votes.length ? 'insert into private.vote_pairs(project_id,voter_id)values' + [...new Set(f.votes.map(v => `(${literal(pid(v.project))},${literal(uid(v.voter))})`))].join(',') + ';insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at,invalidated)values' + f.votes.map(v => `(${literal(pid(v.project))},${literal(uid(v.voter))},${literal(v.cast)},${v.removed === null ? 'null' : literal(v.removed)},${String(v.invalid)})`).join(',') + ';' : ''}
${f.feedback.length ? 'insert into private.comments(id,project_id,author_id,body,visibility,created_at)values' + f.feedback.map(c => `(gen_random_uuid(),${literal(pid(c.project))},${literal(uid(c.author))},'Synthetic independent feedback','${c.visible ? 'visible' : 'hidden'}',${literal(timestamp(instant(required(f.projects.find(p => p.n === c.project)).published) + 3_600_000_000n))})`).join(',') + ';' : ''}`;
}
function actual(o: Observation): string {
  return `with board as materialized(select private.project_rankings('${o.kind}',${String(o.ago)},0,${literal(o.at)})b),makers as materialized(select private.maker_rankings('${o.kind}',${String(o.ago)},0,${literal(o.at)})b),tiers as materialized(select a.github_id,private.lifetime_recognition(a.auth_user_id,${literal(o.at)})t from private.accounts a where exists(select 1 from private.projects p where p.owner_id=a.auth_user_id))
select jsonb_build_object('starts',((extract(epoch from(b#>>'{period,startsAt}')::timestamptz)*1000000)::bigint)::text,'ends',((extract(epoch from(b#>>'{period,endsAt}')::timestamptz)*1000000)::bigint)::text,'closed',b#>'{period,closed}','version',b->'scoringVersion',
'projects',(select coalesce(jsonb_agg(jsonb_build_object('id',p->>'projectId','votes',p->'votes')order by(p->>'rank')::integer),'[]')from jsonb_array_elements(b->'projects')p),
'makers',(select coalesce(jsonb_agg(jsonb_build_object('id',m->>'makerGithubId','supporters',m->'supporters','selected',(select jsonb_agg(p->>'projectId')from jsonb_array_elements(m->'projects')p))order by(m->>'rank')::integer),'[]')from makers cross join lateral jsonb_array_elements(makers.b->'makers')m),
'award',case when b->'award'='null'::jsonb then null else jsonb_build_object('id',b#>>'{award,projectId}','votes',b#>'{award,votes}','scoredProjects',b#>'{award,scoredProjects}')end,
 'tiers',(select jsonb_object_agg(github_id,case when t is null then null else jsonb_build_object('tier',t->'tier','days',t#>'{progress,days}','green',jsonb_build_object('projects',t#>'{progress,green,projects}','supporters',t#>'{progress,green,supporters}','months',t#>'{progress,green,months}'),'gold',jsonb_build_object('projects',t#>'{progress,gold,projects}','supporters',t#>'{progress,gold,supporters}','months',t#>'{progress,gold,months}'))end)from tiers))from board;`;
}
export function runRankingOracleChecks({ sql }: Options): void {
  const receipts: { name: string; observations: number }[] = [];
  const comparisons: { name: string; observation: Observation; expected: unknown; actual: unknown }[] = [];
  const check = (name: string, f: Facts, observations: readonly Observation[]): void => {
    const expected = observations.map(o => calculate(f, o));
    const output = sql(seed(f) + observations.map(actual).join('\n') + '\nrollback;');
    const observed: unknown[] = output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as unknown);
    assert.equal(observed.length, observations.length, name + ' observation count');
    observations.forEach((o, n) => { comparisons.push({ name, observation: o, expected: expected[n], actual: observed[n] }); assert.deepEqual(observed[n], expected[n], name + ' ' + JSON.stringify(o)); });
    receipts.push({ name, observations: observations.length });
    process.stdout.write('Independent oracle matched: ' + name + '\n');
  };
  const a = fresh(); project(a, 1, 1, '2026-12-31T18:29:00Z'); project(a, 2, 1, '2026-12-31T18:30:00Z');
  a.activation.set(1, '2026-12-01T00:00:00Z');
  votes(a, 1, 101, 101, '2026-12-31T18:29:10Z'); votes(a, 1, 102, 102, '2026-12-31T18:29:20Z'); votes(a, 1, 103, 103, '2026-12-31T18:29:30Z'); required(a.votes[1]).removed = '2026-12-31T18:30:00Z'; required(a.votes[2]).removed = '2026-12-31T18:29:59.999999Z';
  for (const [n, voter] of [101, 104, 105, 106].entries()) votes(a, 2, voter, voter, timestamp(instant('2026-12-31T18:30:00Z') + BigInt(n) * 1_000_000n));
  assert.deepEqual(calculate(a, { kind: 'week', ago: 0, at: '2026-12-31T18:30:00Z' }), {
    starts: String(instant('2026-12-27T18:30:00Z')), ends: String(instant('2027-01-03T18:30:00Z')), closed: false, version: 1,
    projects: [{ id: pid(1), votes: 1 }, { id: pid(2), votes: 1 }], makers: [{ id: github(1), supporters: 1, selected: [pid(1), pid(2)] }], award: null,
    tiers: { [github(1)]: { tier: 'purple', days: 30, green: { projects: 0, supporters: 0, months: 0 }, gold: { projects: 0, supporters: 0, months: 0 } } },
  }, '7A literal hand anchor: same week, one shared supporter and Purple at exact year boundary');
  check('7A year pair and microsecond cutoffs', a, ['2026-12-31T18:29:59.999998Z', '2026-12-31T18:30:00Z', '2027-01-03T18:29:59.999999Z', '2027-01-03T18:30:00Z', '2027-01-31T18:30:00Z', '2027-12-31T18:30:00Z'].flatMap(at => (['week', 'month', 'year'] as const).flatMap(kind => [0, 1].map(ago => ({ kind, ago, at })))));
  required(a.votes[0]).removed = '2027-01-03T18:30:00.000001Z'; check('7A late undo', a, (['week', 'month', 'year'] as const).map(kind => ({ kind, ago: kind === 'week' ? 1 : 0, at: '2027-01-03T18:30:00.000002Z' })));
  for (const [kind, boundary] of [['week', '2027-01-03T18:30:00Z'], ['month', '2028-02-29T18:30:00Z'], ['year', '2026-12-31T18:30:00Z']] as const) {
    const f = fresh(); for (let n = 0; n < 3; n += 1) { const stamp = timestamp(instant(boundary) + BigInt(n - 1)); project(f, n + 1, 1, stamp); votes(f, n + 1, 101 + n, 101 + n, stamp); }
    check('7A rollover ' + kind, f, [-1n, 0n, 2n].flatMap(delta => [0, 1].map(ago => ({ kind, ago, at: timestamp(instant(boundary) + delta) }))));
  }
  const overlap = fresh(); for (let n = 1; n <= 6; n += 1) { project(overlap, n, 1, '2026-12-28T00:00:00Z'); votes(overlap, n, n === 6 ? 120 : 101, n === 6 ? 127 : 113 - n, '2026-12-28T01:00:00Z'); }
  check('7A top five and tied fifth', overlap, [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }]);
  const union = fresh(); project(union, 1, 1, '2026-12-28T00:00:00Z'); project(union, 2, 1, '2026-12-28T00:00:00Z');
  votes(union, 1, 101, 112, '2026-12-28T01:00:00Z'); votes(union, 2, 108, 115, '2026-12-28T01:00:00Z');
  check('7A overlap twelve plus eight minus five', union, [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }]);
  const tied = fresh(); project(tied, 1, 1, '2026-12-28T00:00:00Z'); project(tied, 2, 1, '2026-12-28T00:00:00Z'); project(tied, 3, 2, '2026-12-28T00:00:00Z');
  votes(tied, 1, 101, 105, '2026-12-28T01:00:00Z'); votes(tied, 2, 106, 110, '2026-12-28T01:00:00Z'); votes(tied, 3, 111, 120, '2026-12-28T01:00:00Z');
  check('7A maker tie by five-supporter project count', tied, [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }]);
  const publicationTie = fresh(); project(publicationTie, 1, 1, '2026-12-28T00:00:00Z'); project(publicationTie, 2, 2, '2026-12-27T23:59:59Z');
  votes(publicationTie, 1, 101, 110, '2026-12-28T01:00:00Z'); votes(publicationTie, 2, 111, 120, '2026-12-28T01:00:00Z');
  check('7A maker tie by earlier selected publication', publicationTie, [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }]);
  publicationTie.projects[1] = { ...required(publicationTie.projects[1]), published: '2026-12-28T00:00:00Z' };
  check('7A maker and project stable ID ties', publicationTie, [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }]);
  const cutoff = fresh(); project(cutoff, 1, 1, '2026-12-31T18:29:00Z'); votes(cutoff, 1, 101, 101, '2026-12-31T18:30:00Z');
  check('7A cast exactly at cutoff on an older publication', cutoff, (['week', 'month', 'year'] as const).map(kind => ({ kind, ago: kind === 'week' ? 0 : 1, at: '2026-12-31T18:30:00.000001Z' })));
  const recast = fresh(); project(recast, 1, 1, '2026-12-28T00:00:00Z'); votes(recast, 1, 101, 101, '2026-12-28T01:00:00Z'); required(recast.votes[0]).removed = '2026-12-29T01:00:00Z';
  votes(recast, 1, 101, 101, '2026-12-30T01:00:00Z'); required(recast.votes[1]).removed = '2027-01-03T18:30:00Z'; votes(recast, 1, 101, 101, '2027-01-03T18:30:00Z');
  check('7A non-overlapping recast histories', recast, [{ kind: 'week', ago: 0, at: '2026-12-29T02:00:00Z' }, { kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }, { kind: 'week', ago: 0, at: '2027-01-03T18:30:00Z' }]);
  const journey = fresh(); for (const [n, score] of [12, 11, 9, 8, 7, 6].entries()) { project(journey, n + 1, n + 1, '2026-12-28T00:00:00Z'); votes(journey, n + 1, 101, 100 + score, '2026-12-28T01:00:00Z'); }
  const journeyClock: Observation[] = [{ kind: 'week', ago: 1, at: '2027-01-03T18:30:00Z' }];
  check('J1 literal twelve eleven nine eight seven six', journey, journeyClock);
  required(journey.projects[0]).visible = false; check('J1 six to five, eleven-vote successor badge', journey, journeyClock);
  required(journey.projects[0]).visible = true; check('J1 original publication and winner restored', journey, journeyClock);
  const correction = fresh(); for (let n = 1; n <= 6; n += 1) { project(correction, n, n, '2026-12-28T00:00:00Z'); votes(correction, n, 101, 160 - (n - 1) * 5, '2026-12-28T01:00:00Z'); }
  const observations: Observation[] = (['week', 'month', 'year'] as const).map(kind => ({ kind, ago: 1, at: '2027-01-04T00:00:00Z' }));
  check('7A correction baseline all periods', correction, observations);
  correction.votes.filter(v => v.project === 1 && v.voter <= 110).forEach(v => { v.invalid = true; }); check('7A fraud corrected all periods', correction, observations);
  correction.votes.forEach(v => { v.invalid = false; }); check('7A fraud reversed all periods', correction, observations);
  required(correction.projects[0]).visible = false; check('7A current restriction all historical periods', correction, observations);
  required(correction.projects[0]).visible = true; correction.inactive.add(1); check('7A suspended maker all periods', correction, observations);
  correction.inactive.clear(); check('7A reinstated maker all periods', correction, observations);
  for (const kind of ['week', 'month', 'year'] as const) for (const score of [kind === 'week' ? 9 : kind === 'month' ? 24 : 49, kind === 'week' ? 10 : kind === 'month' ? 25 : 50]) {
    const f = fresh(); for (let n = 1; n <= 5; n += 1) { project(f, n, n, '2026-12-28T00:00:00Z'); votes(f, n, 101, 100 + (n === 1 ? score : 10 - n), '2026-12-28T01:00:00Z'); }
    const end = kind === 'week' ? '2027-01-03T18:30:00Z' : '2026-12-31T18:30:00Z';
    check('7A badge threshold ' + kind + ' ' + String(score), f, [{ kind, ago: 0, at: timestamp(instant(end) - 1n) }, { kind, ago: 1, at: end }]);
  }
  for (const gold of [false, true]) for (const variant of ['baseline', 'days', 'projects', 'votes', 'feedback', 'supporters', 'months', 'duplicate-feedback', 'suspended-author', 'hidden', 'invalidated', 'restored']) {
    const f = fresh(); const total = gold ? 5 : 3; const at = '2027-07-01T00:00:00Z';
    f.activation.set(1, gold ? '2027-01-02T00:00:00Z' : '2027-05-02T00:00:00Z');
    if (variant === 'days') f.activation.set(1, timestamp(instant(required(f.activation.get(1))) + 1n));
    const stamps = gold ? ['2027-01-03T00:00:00Z', '2027-02-01T00:00:00Z', '2027-03-01T00:00:00Z', '2027-04-01T00:00:00Z', '2027-04-02T00:00:00Z'] : ['2027-05-02T01:00:00Z', '2027-05-03T01:00:00Z', '2027-06-01T01:00:00Z'];
    if (variant === 'months') { if (gold) { stamps[3] = '2027-03-02T00:00:00Z'; stamps[4] = '2027-03-03T00:00:00Z'; } else stamps[2] = '2027-05-04T01:00:00Z'; }
    for (let n = 1; n <= total; n += 1) {
      project(f, n, 1, required(stamps[n - 1])); const starts = gold ? [101, 131, 161, 191, 211] : [101, 116, 126]; const start = required(starts[n - 1]);
      votes(f, n, start, start + (gold ? 39 : 14), timestamp(instant(required(stamps[n - 1])) + 3_600_000_000n));
      for (let author = 301; author <= (gold ? 308 : 303); author += 1) f.feedback.push({ project: n, author, visible: true });
    }
    if (['projects', 'hidden'].includes(variant)) required(f.projects[total - 1]).visible = false;
    const last = required(f.votes[f.votes.length - 1]);
    if (variant === 'votes') last.removed = timestamp(instant(at) - 1n);
    if (variant === 'invalidated') last.invalid = true;
    if (variant === 'supporters') { f.votes.pop(); votes(f, total, 101, 101, last.cast); }
    if (['feedback', 'duplicate-feedback'].includes(variant)) { f.feedback.pop(); if (variant === 'duplicate-feedback') f.feedback.push({ project: total, author: 302, visible: true }); }
    if (variant === 'suspended-author') f.inactive.add(gold ? 308 : 303);
    check('7A tier ' + (gold ? 'gold ' : 'green ') + variant, f, [{ kind: 'year', ago: 0, at }]);
  }
  mkdirSync('/tmp/tryit-7e-evidence', { recursive: true }); writeFileSync('/tmp/tryit-7e-evidence/independent-calculation.json', JSON.stringify({ scoringVersion: 1, noApplicationImports: true, scenarios: receipts, observations: receipts.reduce((sum, row) => sum + row.observations, 0) }, null, 2));
  writeFileSync('/tmp/tryit-7e-evidence/independent-comparisons.json', JSON.stringify({ scoringVersion: 1, comparisons }, null, 2));
  process.stdout.write('Independent microsecond calculation: ' + String(receipts.length) + ' scenarios / ' + String(receipts.reduce((sum, row) => sum + row.observations, 0)) + ' SQL observations matched.\n');
}
