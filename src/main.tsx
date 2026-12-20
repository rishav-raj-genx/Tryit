import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { App } from './app/App';
import { ErrorBoundary, PageRecovery } from './app/ErrorBoundary';
import './styles.css';
import { createBrowserServices } from './features/auth/gateway';

const root = document.getElementById('root');

if (!root) {
  throw new Error('The application root is missing.');
}

const services = createBrowserServices(window);

const router=createBrowserRouter([{path:'*',errorElement:<PageRecovery/>,element:<App auth={services.auth} profiles={services.profiles} account={services.account} projects={services.projects} reports={services.reports} operations={services.operations}/>}]);

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <RouterProvider router={router}/>
    </ErrorBoundary>
  </StrictMode>,
);
