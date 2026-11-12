import { createRoot } from 'react-dom/client';
import { LinePoolUIProvider } from '@ownline/ui-react';
import '@ownline/ui-react/styles.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import App from './app/App';
import { normalizeAddress } from './app/router';
import './app/site.css';

normalizeAddress();
const root: ReturnType<typeof createRoot> = import.meta.hot?.data.root ?? createRoot(document.getElementById('root')!);
if (import.meta.hot) import.meta.hot.data.root = root;
const start = () => root.render(<LinePoolUIProvider><App /></LinePoolUIProvider>);
// Front-end Mock API (O3). The condition is a build-time constant, so production builds drop the import entirely.
if (import.meta.env.VITE_OWNLINE_MOCK === '1') void import('./ownline/mock/install').then(mock => mock.installMock()).then(start);
else start();
