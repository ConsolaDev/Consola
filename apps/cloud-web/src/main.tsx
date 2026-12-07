import '@fontsource-variable/geist';
import '@fontsource-variable/jetbrains-mono';
import '@radix-ui/themes/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { AppTheme } from './ui/AppTheme';
import './ui/styles.css';

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <AppTheme>
        <App />
      </AppTheme>
    </StrictMode>,
  );
}
