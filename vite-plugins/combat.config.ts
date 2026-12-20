import { defineConfig } from 'vite'

import { independentHits } from './independent-hits.ts'

export const combatPlugins = () => [independentHits()]

// The benchmark builds each revision with its own engine transforms.
export default defineConfig({ plugins: combatPlugins() })
