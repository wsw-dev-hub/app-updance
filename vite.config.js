import fs from 'fs'
import path from 'path'
import { defineConfig } from 'vite'
import { resolve } from 'path'
import mkcert from 'vite-plugin-mkcert'
import { Buffer } from 'buffer'
import { fileURLToPath } from 'url'

globalThis.Buffer = Buffer
const __dirname = fileURLToPath(new URL('.', import.meta.url))

// Plugin: serve o manifest com campo "url" dinâmico baseado no Host da requisição
// Resolve o anti-phishing do Tonkeeper em qualquer ambiente (local, tunnel, prod)
// ─── Plugin: serve o manifest TON Connect dinamicamente ───────────────────────
// Preenche o campo "url" com o host real da requisição.
// Funciona em localhost, IP de rede, Cloudflare Tunnel e produção
// sem necessidade de alterar nenhum outro arquivo.
const _tonManifestPlugin = {
  name: 'ton-connect-manifest',
  configureServer(server) {
    server.middlewares.use('/tonconnect-manifest.json', (req, res) => {
      try {
        const filePath = path.resolve(
          process.cwd(), 'public', 'tonconnect-manifest.json'
        )
        const base = JSON.parse(fs.readFileSync(filePath, 'utf-8'))

        const proto = req.socket?.encrypted ? 'https' : 'http'
        const host  = req.headers['x-forwarded-host'] || req.headers.host
        base.url    = `${proto}://${host}`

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


//export default defineConfig({
export default defineConfig(({ command }) => ({
  base: '/',
  //root: '.',
  // Dev usa '/' para servir arquivos estáticos corretamente
  // Build usa './' para compatibilidade com Cloudflare Pages
  //base: command === 'build' ? './' : '/',
  publicDir: 'public',
  //plugins: [mkcert(), _tonManifestPlugin],
  plugins: [
    command === 'serve' && mkcert(),   // apenas no dev server
    command === 'serve' && _tonManifestPlugin, // manifest dinâmico só em dev
  ].filter(Boolean),

  server: {
    port: 3000,
    open: true,
    host: !!process.env.EXPOSE_HOST,  // só expõe se a variável existir
    //host: true,       // ← permite acessar de outros dispositivos na rede
    https: true
    /*https: {
      cert: fs.readFileSync(path.resolve(__dirname, 'localhost-cert.pem')),
      key:  fs.readFileSync(path.resolve(__dirname, 'localhost-key.pem')),
    }*/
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
    outDir: 'dist',
    sourcemap: false,         // NUNCA gerar sourcemaps em produção
    minify: 'esbuild',
    rollupOptions: {
      input:{
        main: resolve(__dirname, 'index.html'),
        /*'posts/9-licoes': resolve(__dirname, 'src/posts/9-licoes.html'),
        'posts/warm-up': resolve(__dirname, 'src/posts/warm-up-aquecer-antes-de-dancar-um-habito-simples-que-faz-toda-diferenca.html'),
        'posts/timidez-na-danca': resolve(__dirname, 'src/posts/timidez-nao-e-um-problema-como-usa-la-em-seu-favor-na-danca.html'),
        'posts/ser-artista':resolve(__dirname,'src/posts/o-que-e-ser-artista-hoje-um-olhar-entre-a-visibilidade-e-a-essencia.html'),
        'posts/repeticao-automatica':resolve(__dirname,'src/posts/quando-a-repeticao-deixa-de-ser-uma-aliada-para-o-desempenho.html'),
        'posts/6-fundamentos-para-os-treinos':resolve(__dirname,'src/posts/os-6-fundamentos-que-nao-podem-faltar-nos-seus-treinos.html'),

        'articles/artigos': resolve(__dirname, 'src/articles/artigos.html'),

        'tracks/trilhas': resolve(__dirname, 'src/tracks/trilhas.html'),
        'tracks/trilha-tecnica': resolve(__dirname, 'src/tracks/trilha-tecnica.html'),

        'clube/clube': resolve(__dirname, 'src/clube/clube.html'),*/

        'apps/apps': resolve(__dirname, 'src/performer-analyzer/index.html'),
        'apps/composicao': resolve(__dirname, 'src/composicao/index.html'),
        'apps/explosion': resolve(__dirname, 'src/explosion/index.html'),
        'apps/performer': resolve(__dirname, 'src/performer/index.html'),
        'apps/fundamentos': resolve(__dirname, 'src/fundamentos/index.html'),
        'apps/percepcao': resolve(__dirname, 'src/percepcao/index.html'),
        'apps/ritmo': resolve(__dirname, 'src/ritmo/index.html'),
        /*'posts/post-2': resolve(__dirname, 'src/posts/post-2.html'),
        'estagio/talentos': resolve(__dirname, 'public/membros/estagio/arvore-de-talentos/index.html'),
        
        //'membros/temporada-free': resolve(__dirname, 'public/membros/temporada-free/index.html'),

        'membros/capacitacao': resolve(__dirname, 'public/membros/capacitacao/estagiario.html'),
        'membros/free': resolve(__dirname, 'public/membros/nivel-free/index.html'),
        'membros/iniciante': resolve(__dirname, 'public/membros/nivel-iniciante/index.html'),
        'membros/intermediario': resolve(__dirname, 'public/membros/nivel-intermediario/index.html'),
        'membros/hab-intermediario': resolve(__dirname, 'public/membros/nivel-intermediario/arvore-de-habilidades/index.html'),*/
        
      },
      external: ['ton-connect', 'ton-core'],
      output: {
        
        /*manualChunks: {
          'ton-connect': ['@tonconnect/ui', '@tonconnect/sdk'],
          'ton-core': ['@ton/ton', '@ton/core', '@ton/crypto'],
        },*/
      }
      /*manualChunks: {
        'ton-connect': ['@tonconnect/ui', '@tonconnect/sdk'],
        'ton-core': ['@ton/ton', '@ton/core', '@ton/crypto'],
      },*/
    }
  },
  worker: {
    format: 'es',
  },
}))
