import { defineConfig } from 'vite'
import { resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig(async ({ command }) => {
  const plugins = []

  if (command === 'serve') {
    const fs = await import('fs')
    const path = await import('path')
    const { default: mkcert } = await import('vite-plugin-mkcert')
    const { Buffer } = await import('buffer')
    globalThis.Buffer = Buffer

    const tonManifestPlugin = {
      name: 'ton-connect-manifest',
      configureServer(server) {
        server.middlewares.use('/tonconnect-manifest.json', (req, res) => {
          try {
            const filePath = path.resolve(process.cwd(), 'public', 'tonconnect-manifest.json')
            const base = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
            const proto = req.socket?.encrypted ? 'https' : 'http'
            const host = req.headers['x-forwarded-host'] || req.headers.host
            base.url = `${proto}://${host}`
            res.setHeader('Content-Type', 'application/json')
            res.setHeader('Access-Control-Allow-Origin', '*')
            res.setHeader('Cache-Control', 'no-store')
            res.statusCode = 200
            res.end(JSON.stringify(base))
          } catch (e) {
            console.error('[TON manifest]', e.message)
            res.statusCode = 500
            res.end(JSON.stringify({ error: e.message }))
          }
        })
      }
    }

    plugins.push(mkcert(), tonManifestPlugin)
  }

  return {
    publicDir: 'public',
    plugins,
    server: {
      port: 3000,
      open: true,
      host: !!process.env.EXPOSE_HOST,
      https: true,
    },
    define: {
      global: 'globalThis',
    },
    resolve: {
      alias: {
        buffer: 'buffer',
        '@': '/src',
        '@lib': '/src/lib',
      },
    },
    optimizeDeps: {
      include: ['buffer'],
      exclude: ['@mediapipe/holistic'],
    },
    build: {
      outDir: 'public',
      sourcemap: false,
      minify: 'esbuild',
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
        },
        external: ['ton-connect', 'ton-core'],
      },
    },
    worker: {
      format: 'es',
    },
  } 
})