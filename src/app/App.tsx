import { PersonalProfile } from '../features/profiles/PersonalProfile';
import { SiteHeader } from './SiteHeader';
import { OperatingProvider, OperatingBanner } from '../features/operations/OperatingStatus';
import type { OperatingGateway } from '../features/operations/contracts';
import {RulesPage,PrivacyPage,ContactPage} from '../features/policies/PolicyPages';
const ActionReviews=lazy(()=>import('../features/moderation/ActionReviews'));
import {ReportsProvider,SafetyPage} from '../features/reports/Reports';
import type {ReportGateway} from '../features/reports/gateway';
import {lazy,Suspense} from 'react';
const ReportsPage=lazy(()=>import('../features/moderation/ReportsPage'));
const ProjectsBoard=lazy(()=>import('../features/rankings/ProjectsBoard'));
import { InboxPageView, InboxProvider } from '../features/inbox/Inbox';
import { LeaveGuardProvider } from '../features/projects/LeaveGuard';
import { ProjectEditor } from '../features/projects/ProjectEditor';
import { ProjectDetail } from '../features/projects/ProjectDetail';
import type { ProjectGateway } from '../features/projects/queries';
import { useEffect, useRef } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { ProfilePage } from '../features/profiles/ProfilePage';
import { AccountSettings } from '../features/account/AccountSettings';
import { HelpPage } from '../features/account/HelpPage';
import type { AccountGateway } from '../features/account/contracts';
import type { ProfileGateway } from '../features/profiles/contracts';
import { FeedPage } from './FeedPage';
import { AuthCallback, AuthFeedback, SignInPage } from '../features/auth/AuthBar';
import type { AuthController } from '../features/auth/controller';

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

interface AppProps { readonly auth: AuthController; readonly profiles: ProfileGateway | null; readonly account: AccountGateway | null; readonly projects:ProjectGateway|null;readonly reports:ReportGateway|null;readonly operations:OperatingGateway|null }

export function App({ auth, profiles, account, projects, reports, operations }: AppProps) {
  const { pathname, search } = useLocation();
  const previousPath = useRef(pathname);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    const title = pathname === '/' ? 'Projects' : pathname === '/leaderboard' ? (new URLSearchParams(search).get('board') === 'makers' ? 'Maker rankings' : 'Project rankings') : pathname === '/submit' ? 'Publish project' : pathname.startsWith('/p/') ? 'Project' : pathname === '/rules' ? 'Community rules' : pathname === '/privacy' ? 'Privacy' : pathname === '/contact' ? 'Contact' : pathname === '/account/actions' ? 'Action notices' : pathname === '/admin/reviews' ? 'Action reviews' : pathname === '/inbox' ? 'Inbox' : pathname === '/about' ? 'Help' : pathname === '/sign-in' ? 'Sign in' : pathname === '/auth/callback' ? 'GitHub sign-in' : pathname === '/settings' ? 'Account settings' : pathname.startsWith('/admin/reports') ? 'Reports' : pathname === '/safety' ? 'Safety report' : pathname === '/help' ? 'Help' : pathname === '/profile' ? 'Your profile' : pathname.startsWith('/u/') ? 'Maker profile' : 'Page not found';
    document.title = `${title} · Tryit`;
    if (previousPath.current !== pathname) {
      main.current?.focus();
      window.scrollTo(0, 0);
      previousPath.current = pathname;
    }
  }, [pathname, search]);

  return (
    <OperatingProvider gateway={operations}><ReportsProvider auth={auth} gateway={reports}><LeaveGuardProvider><InboxProvider auth={auth} gateway={projects}>
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader key={pathname} auth={auth}/>{!['/profile','/sign-in','/auth/callback'].includes(pathname) && <AuthFeedback controller={auth}/>}<OperatingBanner/>
      <main id="main" className="page-container main-content" ref={main} tabIndex={-1}>
        <Routes><Route path="/rules" element={<RulesPage/>}/><Route path="/privacy" element={<PrivacyPage/>}/><Route path="/contact" element={<ContactPage/>}/><Route path="/account/actions" element={<Suspense fallback={<p role="status">Loading private notices…</p>}><ActionReviews/></Suspense>}/><Route path="/admin/reviews" element={<Suspense fallback={<p role="status">Loading private reviews…</p>}><ActionReviews admin/></Suspense>}/><Route path="/safety" element={<SafetyPage/>}/><Route path="/admin/reports" element={<Suspense fallback={<p role="status">Loading reports…</p>}><ReportsPage/></Suspense>}/><Route path="/admin/reports/:caseId" element={<Suspense fallback={<p role="status">Loading reports…</p>}><ReportsPage/></Suspense>}/><Route path="/inbox" element={<InboxPageView/>}/>
          <Route path="/" element={<FeedPage auth={auth} gateway={projects} />} />
          <Route path="/leaderboard" element={<Suspense fallback={<p role="status">Loading rankings…</p>}><ProjectsBoard auth={auth} gateway={projects}/></Suspense>} />
          <Route path="/submit" element={<ProjectEditor auth={auth} gateway={projects}/>}/>
          <Route path="/p/:id/edit" element={<ProjectEditor auth={auth} gateway={projects}/>}/>
          <Route path="/p/:id" element={<ProjectDetail auth={auth} gateway={projects}/>}/>
          <Route path="/sign-in" element={<SignInPage controller={auth} />} />
          <Route path="/auth/callback" element={<AuthCallback controller={auth} />} />
          <Route path="/u/:githubId" element={<ProfilePage auth={auth} gateway={profiles} projects={projects} />} />
          <Route path="/profile" element={<PersonalProfile auth={auth}/>} />
          <Route path="/settings" element={<AccountSettings auth={auth} profiles={profiles} gateway={account} />} />
          <Route path="/help" element={<HelpPage auth={auth} gateway={account} />} />
          <Route path="/about" element={<Navigate to="/help" replace/>} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
      <footer className="site-footer page-container">
        <p>Built to be tried.</p><Link to="/safety">Safety report</Link><Link to="/rules">Rules</Link><Link to="/privacy">Privacy</Link><Link to="/contact">Contact</Link><Link to="/account/actions">Action notices</Link>
        <Link to="/help">Help</Link>
      </footer>
    </InboxProvider></LeaveGuardProvider></ReportsProvider></OperatingProvider>
  );
}
