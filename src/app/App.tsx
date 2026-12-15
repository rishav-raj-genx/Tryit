import {RulesPage,PrivacyPage,ContactPage} from '../features/policies/PolicyPages';
const ActionReviews=lazy(()=>import('../features/moderation/ActionReviews'));
import {ReportsProvider,SafetyPage} from '../features/reports/Reports';
import type {ReportGateway} from '../features/reports/gateway';
import {lazy,Suspense} from 'react';
const ReportsPage=lazy(()=>import('../features/moderation/ReportsPage'));
import { InboxLink, InboxPageView, InboxProvider } from '../features/inbox/Inbox';
import { LeaveGuardProvider } from '../features/projects/LeaveGuard';
import { ProjectEditor } from '../features/projects/ProjectEditor';
import { ProjectDetail } from '../features/projects/ProjectDetail';
import type { ProjectGateway } from '../features/projects/queries';
import { useEffect, useRef } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router';
import { ProfilePage } from '../features/profiles/ProfilePage';
import { AccountSettings } from '../features/account/AccountSettings';
import { HelpPage } from '../features/account/HelpPage';
import type { AccountGateway } from '../features/account/contracts';
import type { ProfileGateway } from '../features/profiles/contracts';
import { FeedPage } from './FeedPage';
import { AuthBar, AuthCallback } from '../features/auth/AuthBar';
import type { AuthController } from '../features/auth/controller';

function AboutPage() {
  return (
    <article className="prose">
      <p className="eyebrow">About Tryit</p>
      <h1>Make something. Let people try it.</h1>
      <p>Tryit is a place to discover projects and give their makers useful feedback.</p>
      <h2>Projects come first</h2>
      <p>A clear name, a short description, and a demo you can open. Makers host their own projects; Tryit brings the discussion together.</p>
      <h2>Leave something useful</h2>
      <p>Explain what you tried and where you got stuck. A specific observation is more useful than a score.</p>
      <Link className="text-link" to="/">Explore projects <span aria-hidden="true">→</span></Link>
    </article>
  );
}

function NotFoundPage() {
  return (
    <div className="prose">
      <p className="eyebrow">Page not found</p>
      <h1>Nothing at this address.</h1>
      <p>The link may have changed. Head back to projects to find your way.</p>
      <Link className="button button-primary" to="/">Back to projects</Link>
    </div>
  );
}

interface AppProps { readonly auth: AuthController; readonly profiles: ProfileGateway | null; readonly account: AccountGateway | null; readonly projects:ProjectGateway|null;readonly reports:ReportGateway|null }

export function App({ auth, profiles, account, projects, reports }: AppProps) {
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    const title = pathname === '/' ? 'Projects' : pathname === '/submit' ? 'Publish project' : pathname.startsWith('/p/') ? 'Project' : pathname === '/rules' ? 'Community rules' : pathname === '/privacy' ? 'Privacy' : pathname === '/contact' ? 'Contact' : pathname === '/account/actions' ? 'Action notices' : pathname === '/admin/reviews' ? 'Action reviews' : pathname === '/inbox' ? 'Inbox' : pathname === '/about' ? 'About' : pathname === '/auth/callback' ? 'GitHub sign-in' : pathname === '/settings' ? 'Account settings' : pathname.startsWith('/admin/reports') ? 'Reports' : pathname === '/safety' ? 'Safety report' : pathname === '/help' ? 'Account help' : pathname.startsWith('/u/') ? 'Maker profile' : 'Page not found';
    document.title = `${title} · Tryit`;
    if (previousPath.current !== pathname) {
      main.current?.focus();
      window.scrollTo(0, 0);
      previousPath.current = pathname;
    }
  }, [pathname]);

  return (
    <ReportsProvider auth={auth} gateway={reports}><LeaveGuardProvider><InboxProvider auth={auth} gateway={projects}>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site-header">
        <div className="header-inner page-container">
          <Link className="wordmark" to="/" aria-label="Tryit home">tryit<span aria-hidden="true">.</span></Link>
          <nav aria-label="Main navigation">
            <NavLink to="/" end>Projects</NavLink>
            <NavLink to="/about">About</NavLink>
            <NavLink to="/submit">Publish</NavLink>
            <NavLink to="/help">Help</NavLink><InboxLink/>
          </nav>
        </div>
      </header>
      <AuthBar controller={auth} />
      <main id="main" className="page-container main-content" ref={main} tabIndex={-1}>
        <Routes><Route path="/rules" element={<RulesPage/>}/><Route path="/privacy" element={<PrivacyPage/>}/><Route path="/contact" element={<ContactPage/>}/><Route path="/account/actions" element={<Suspense fallback={<p role="status">Loading private notices…</p>}><ActionReviews/></Suspense>}/><Route path="/admin/reviews" element={<Suspense fallback={<p role="status">Loading private reviews…</p>}><ActionReviews admin/></Suspense>}/><Route path="/safety" element={<SafetyPage/>}/><Route path="/admin/reports" element={<Suspense fallback={<p role="status">Loading reports…</p>}><ReportsPage/></Suspense>}/><Route path="/admin/reports/:caseId" element={<Suspense fallback={<p role="status">Loading reports…</p>}><ReportsPage/></Suspense>}/><Route path="/inbox" element={<InboxPageView/>}/>
          <Route path="/" element={<FeedPage auth={auth} gateway={projects} />} />
          <Route path="/submit" element={<ProjectEditor auth={auth} gateway={projects}/>}/>
          <Route path="/p/:id/edit" element={<ProjectEditor auth={auth} gateway={projects}/>}/>
          <Route path="/p/:id" element={<ProjectDetail auth={auth} gateway={projects}/>}/>
          <Route path="/auth/callback" element={<AuthCallback controller={auth} />} />
          <Route path="/u/:githubId" element={<ProfilePage auth={auth} gateway={profiles} projects={projects} />} />
          <Route path="/settings" element={<AccountSettings auth={auth} profiles={profiles} gateway={account} />} />
          <Route path="/help" element={<HelpPage auth={auth} gateway={account} />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
      <footer className="site-footer page-container">
        <p>Built to be tried.</p><Link to="/safety">Safety report</Link><Link to="/rules">Rules</Link><Link to="/privacy">Privacy</Link><Link to="/contact">Contact</Link><Link to="/account/actions">Action notices</Link>
        <Link to="/about">A little about Tryit <span aria-hidden="true">→</span></Link>
      </footer>
    </InboxProvider></LeaveGuardProvider></ReportsProvider>
  );
}
