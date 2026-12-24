import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { startPerformanceReporting } from './lib/api'
import { listenForInstallPrompt } from './lib/install'
import { registerServiceWorker } from './lib/pwa'

startPerformanceReporting()
registerServiceWorker()
listenForInstallPrompt()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
