import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import './design/tokens.css';
import './design/base.css';
import './design/components.css';
import './design/polish.css';
import './features/layout.css';
import './features/shell.css';
import './features/pages.css';
import './design/calm.css';
import './design/home.css';
import { lang } from './lib/i18n';
import { App } from './App';
import { captureInvite } from './lib/invite';
import { captureHostingLink } from '../../ownline-web/src/ownline/hosting/link';

captureHostingLink();
document.documentElement.lang = lang;
captureInvite();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
