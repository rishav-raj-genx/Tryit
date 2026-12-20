-- Forward recovery: restore the previous listing JSON function in a new migration.
-- Additive cached public fields only; preserve all data, eligibility and repository restrictions.
begin;
create or replace function private.project_listing_json(project uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('projectId',p.project_id,'title',p.title,'tagline',p.tagline,'description',p.description,'tags',p.tags,
 'liveUrl',p.live_url,'repositoryUrl',p.repository_url,'repositorySummary',case when p.repository_url<>'' and c.snapshot is not null and not c.suppressed and c.last_error is distinct from 'identity_mismatch' and c.checked_at is not null then jsonb_build_object('stars',(c.snapshot->>'stars')::bigint,'canonicalUrl',c.snapshot->>'canonicalUrl','checkedAt',c.checked_at,'stale',c.last_error is not null or c.checked_at<=now()-interval '24 hours') else null end,'firstPublishedAt',p.first_published_at,'makerGithubId',p.maker_github_id,
 'makerGithubUsername',p.maker_github_username,'makerDisplayName',p.maker_display_name,'images',coalesce((select jsonb_agg(jsonb_build_object(
 'imageId',s.image_id,'projectId',s.project_id,'position',s.position,'alt',s.alt,'displayWidth',s.display_width,'displayHeight',s.display_height,
 'thumbnailWidth',s.thumbnail_width,'thumbnailHeight',s.thumbnail_height) order by s.position) from public.project_screenshots s where s.project_id=p.project_id),'[]'))
 from public.project_listings p join private.projects original on original.id=p.project_id
 left join private.repository_cache c on c.repository_id=original.repository_id where p.project_id=project;
$$;
commit;
