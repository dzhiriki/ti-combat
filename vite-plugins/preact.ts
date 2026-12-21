import preact from '@preact/preset-vite'
import MagicString from 'magic-string'

// Rolldown treats a bare string from a transform as a change without a map.
// Keep the preset's own maps for actual Fast Refresh transforms.
export function preactWithSourceMaps() {
  const plugins = preact()
  for (const plugin of plugins) {
    if (plugin.name !== 'prefresh' && plugin.name !== 'preact:devtools')
      continue
    const transform = plugin.transform
    if (typeof transform !== 'function') continue

    plugin.transform = async function (code, ...args) {
      const result = await transform.call(this, code, ...args)
      // Prefresh returns the original string for modules without components.
      if (result === code) return
      if (typeof result !== 'string' || !result.endsWith(code)) return result

      // DevTools prepends an import to the entry module.
      const source = new MagicString(code)
      source.prepend(result.slice(0, result.length - code.length))
      return { code: result, map: source.generateMap({ hires: true }) }
    }
  }
  return plugins
}
