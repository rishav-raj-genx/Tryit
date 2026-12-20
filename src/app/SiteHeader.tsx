import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import type { AuthController } from '../features/auth/controller';
import { InboxLink } from '../features/inbox/Inbox';

interface SiteHeaderProps { readonly auth: AuthController }

export function SiteHeader({ auth }: SiteHeaderProps) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const location = useLocation();
  const signInPath = `/sign-in?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
  const [expanded, setExpanded] = useState<boolean>(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setExpanded(false);
        toggle.current?.focus();
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => { window.removeEventListener('keydown', closeOnEscape); };
  }, [expanded]);
  return <header className={`site-header${expanded ? ' header-menu-open' : ''}`}>
    <div className="header-inner page-container">
      <Link className="wordmark" to="/" aria-label="Tryit home">tryit<span aria-hidden="true">.</span></Link>
      <div className="header-actions">
        <NavLink className="button button-primary header-publish" to="/submit">Publish<span aria-hidden="true"> +</span></NavLink>
        <button ref={toggle} type="button" className="menu-toggle" aria-expanded={expanded} aria-controls="header-more" onClick={() => { setExpanded(value => !value); }}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={expanded ? 'M6 6l12 12M6 18L18 6' : 'M4 6h16M4 12h16M4 18h16'}/></svg>
          <span>{expanded ? 'Close menu' : 'Menu'}</span>
        </button>
      </div>
      <nav aria-label="Main navigation">
        <NavLink to="/" end>Projects</NavLink>
        <NavLink to="/leaderboard">Rankings</NavLink>
        <InboxLink/>
      </nav>
      <div id="header-more" className="header-more">
        <nav aria-label="More navigation">
          <NavLink to="/help">Help</NavLink>
          {state.kind === 'account' ? <NavLink to="/profile">Profile</NavLink> : <NavLink to={signInPath}>Sign in</NavLink>}
        </nav>
      </div>
    </div>
  </header>;
}
