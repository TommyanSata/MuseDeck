import React from 'react';
import ReactDOM from 'react-dom/client';
import '../index.css';
import '../workspace.css';
import '../appearance';
import { MobileApp } from './MobileApp';

if ('serviceWorker' in navigator && window.location.pathname.startsWith('/m')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(() => {
      // Service worker registration is optional (e.g., plain HTTP LAN origin)
    });
  });
}

ReactDOM.createRoot(document.getElementById('mobile-root')!).render(
  <React.StrictMode>
    <MobileApp />
  </React.StrictMode>
);
