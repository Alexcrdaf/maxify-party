import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './room.css'
import './screening.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
