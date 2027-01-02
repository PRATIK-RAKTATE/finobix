import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { getToken } from './lib/api';
import { boot } from './lib/boot';
import { isPublicPath, preloadOnIntent, preloadPath } from './lib/pages';
import { prefetchHome } from './lib/queries';
import { queryClient } from './lib/queryClient';
import './index.css';

// Start the page file, and Home's requests, together with the session check instead of after it.
// Nothing is drawn before the session is confirmed, and an expired session clears the results.
const { pathname } = window.location;
if (isPublicPath(pathname) || getToken()) preloadPath(pathname);
else preloadPath('/login');
if (pathname === '/' && getToken()) prefetchHome(queryClient);
preloadOnIntent();
boot.step(0.7);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
