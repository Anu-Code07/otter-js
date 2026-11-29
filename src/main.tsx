import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { Pet } from './Pet';
import './pet.css';

const report = (msg: string) => void invoke('log', { msg }).catch(() => undefined);
window.addEventListener('error', (e) => report(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => report(`unhandled: ${String(e.reason)}`));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Pet />
  </StrictMode>,
);
