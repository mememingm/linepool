import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { LinePoolUIProvider } from '@ownline/ui-react';
import '@ownline/ui-react/styles.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import App from './app/App';
import { normalizeAddress } from './app/router';
import './app/site.css';
import { captureInvite } from './ownline/invite';
import { IS_DUPLEX } from './ownline/brand';
import { captureHostingLink } from './ownline/hosting/link';
import { queryClient } from './linepool/api/query-client';

if (IS_DUPLEX) captureHostingLink();

// Remember ?invite=CODE on any landing page so registration can bind the inviter.
captureInvite();
normalizeAddress();
const root: ReturnType<typeof createRoot> = import.meta.hot?.data.root ?? createRoot(document.getElementById('root')!);
if (import.meta.hot) import.meta.hot.data.root = root;
root.render(
  <QueryClientProvider client={queryClient}>
    <LinePoolUIProvider><App /></LinePoolUIProvider>
  </QueryClientProvider>,
);
