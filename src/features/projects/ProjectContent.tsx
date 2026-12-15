import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { ProjectFields } from './contracts';
import type { ProjectScreenshot } from './images';
import type { ProjectGateway } from './queries';
export interface ProjectPresentation extends ProjectFields {
  readonly makerGithubId: string;
  readonly makerGithubUsername: string;
  readonly makerDisplayName: string;
  readonly images: readonly Pick<ProjectScreenshot, 'imageId' | 'alt'>[];
}
interface ImageProps {
  readonly gateway: ProjectGateway;
  readonly image: Pick<ProjectScreenshot, 'imageId' | 'alt'>;
  readonly variant: 'display' | 'thumbnail';
}
export function SignedImage({ gateway, image, variant }: ImageProps) {
  const element = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (!target)
      return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting))
        setVisible(true);
    });
    observer.observe(target);
    return () => { observer.disconnect(); };
  }, []);
  useEffect(() => {
    if (!visible)
      return;
    const request = new AbortController();
    void gateway.sign(image.imageId, variant, request.signal).then(value => {
      if (!request.signal.aborted)
        setUrl(value);
    }, () => {
      if (!request.signal.aborted)
        setFailed(true);
    });
    const refresh = (): void => { setUrl(null); setFailed(false); setAttempt(v => v + 1); };
    const timer = window.setTimeout(refresh, 45000);
    window.addEventListener('focus', refresh);
    return () => { request.abort(); clearTimeout(timer); window.removeEventListener('focus', refresh); };
  }, [gateway, image.imageId, variant, visible, attempt]);
  return <div className={`signed-image ${variant}`} ref={element}>{url ? <img src={url} alt={image.alt} loading="lazy" referrerPolicy="no-referrer" onError={() => { setUrl(null); setFailed(true); }}/> : failed ? <button type="button" className="text-link" onClick={() => { setAttempt(v => v + 1); }}>Retry image</button> : <span role="status">Loading image…</span>}</div>;
}
export function ProjectContent({ project, gateway, preview = false, repository, tryLive }: {
  readonly project: ProjectPresentation;
  readonly gateway: ProjectGateway;
  readonly preview?: boolean;
  readonly repository?: ReactNode;
  readonly tryLive?: ReactNode;
}) {
  const Heading = preview ? 'h2' : 'h1';
  return <article className="project-detail"><Heading>{project.title}</Heading><p className="project-tagline">{project.tagline}</p><p className="project-maker">By <Link to={`/u/${project.makerGithubId}`}>{project.makerDisplayName}</Link> <span>@{project.makerGithubUsername} · GitHub ID {project.makerGithubId}</span></p>
  <ul className="tech-tags" aria-label="Tech tags">{project.tags.map(tag => <li key={tag}>{tag}</li>)}</ul><div className="project-actions">{tryLive ?? <a className="button button-primary" href={project.liveUrl} target="_blank" rel="noopener noreferrer">Try live <span className="destination">{new URL(project.liveUrl).hostname}</span></a>}{preview&&<a className="button button-secondary" href={project.repositoryUrl} target="_blank" rel="noopener noreferrer">View on GitHub</a>}</div><p className="external-demo-warning">External demos are run by makers. Tryit does not verify their safety. Check the host; do not share passwords, payment details or sensitive data. <Link to="/rules">Safety rules</Link></p>{repository}
  <p className="project-description">{project.description}</p>{project.images.length > 0 && <ol className="project-gallery" aria-label="Screenshots">{project.images.map(image => <li key={image.imageId}><SignedImage gateway={gateway} image={image} variant="display"/></li>)}</ol>}</article>;
}
