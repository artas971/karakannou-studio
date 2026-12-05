import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const mountNode = document.getElementById('studio-root') || document.getElementById('root')!;
ReactDOM.createRoot(mountNode).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
