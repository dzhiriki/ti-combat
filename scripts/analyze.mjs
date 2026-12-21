import { visualizer } from 'rollup-plugin-visualizer'
import { build } from 'vite'

function report(name, include) {
  return visualizer({
    include,
    filename: `bundle-analysis/${name}.html`,
    title: `Bundle analysis: ${name}`,
    gzipSize: true,
    brotliSize: true,
  })
}

await build({
  plugins: [
    report('app'),
    report('worker', { bundle: '**/combat.worker-*.js' }),
  ],
})

console.info('Open bundle-analysis/app.html or bundle-analysis/worker.html')
