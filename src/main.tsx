// Precache only the Latin fonts used by the app.
import '@fontsource/rajdhani/latin-400.css'
import '@fontsource/rajdhani/latin-500.css'
import '@fontsource/rajdhani/latin-600.css'
import '@fontsource/rajdhani/latin-700.css'
import './index.css'
import { render } from 'preact'

import App from './app.tsx'

render(<App />, document.getElementById('root')!)
