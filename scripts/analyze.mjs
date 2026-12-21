import { visualizer } from 'rollup-plugin-visualizer'
import { build } from 'vite'

function report(name) {
  return visualizer({
    filename: `bundle-analysis/${name}.html`,
    title: `Bundle analysis: ${name}`,
    gzipSize: true,
    brotliSize: true,
  })
}

await build({
  plugins: [report('app')],
  // The app treemap shows the inline worker as a single module.
  worker: {
    rolldownOptions: { output: { plugins: [report('worker')] } },
  },
})

console.info('Open bundle-analysis/app.html or bundle-analysis/worker.html')
