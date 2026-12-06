import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { startTracking } from './track.js';
import { holdKeyboardHeight } from './narrow.js';
import './styles.css';

startTracking();
holdKeyboardHeight();
createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
