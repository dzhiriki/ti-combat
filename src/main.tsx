// Precache only the Latin fonts used by the app.
import '@fontsource/rajdhani/latin-400.css'
import '@fontsource/rajdhani/latin-500.css'
import '@fontsource/rajdhani/latin-600.css'
import '@fontsource/rajdhani/latin-700.css'
import '@fontsource/source-sans-3/latin-400.css'
import '@fontsource/source-sans-3/latin-500.css'
import '@fontsource/source-sans-3/latin-600.css'
import './index.css'
import { createRoot } from 'react-dom/client'

import App from './app.tsx'

createRoot(document.getElementById('root')!).render(<App />)
