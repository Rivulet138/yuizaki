import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rendererPort = Number.parseInt(process.env.RENDERER_PORT || '', 10);
const configDir = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(configDir, 'src/renderer');
const rendererInputs = {
  // UI window entry (Vue app)
  main: path.resolve(rendererRoot, 'index.html'),
  // Pet window entry (standalone Live2D layer)
  pet: path.resolve(rendererRoot, 'pet-window.html'),
};

export default defineConfig({
  base: './',
  plugins: [vue()],
  root: rendererRoot,
  optimizeDeps: {
    entries: ['index.html', 'pet-window.html'],
    include: [
      '@element-plus/icons-vue',
      '@pixiv/three-vrm',
      'easy-live2d',
      'element-plus',
      'pinia',
      'pixi.js',
      'pixi.js/unsafe-eval',
      'socket.io-client',
      'three',
      'three/examples/jsm/loaders/GLTFLoader.js',
      'vue',
      'vue-router',
    ],
  },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1300,
    modulePreload: {
      // Route components are loaded on navigation. Do not let their shared
      // chunks become part of the initial HTML preload set. Native dynamic
      // import will fetch the same chunk when the route is actually opened.
      resolveDependencies: (filename, deps, context) => {
        if (context.hostType !== 'html' || !filename.endsWith('.js')) return deps
        const deferredRouteChunk = /(?:ToolPanel|InfrastructurePanel|AgentTracePanel|AgentGovernancePanel|SettingsPanel|PromptPanel|PetControlPanel|PluginManagementPanel|PersonaMemory|MemoryPanel|I18nPanel)/
        return deps.filter((dependency) => !deferredRouteChunk.test(dependency))
      },
    },
    rolldownOptions: {
      onLog(level, log, handler) {
        if (
          log.code === 'INVALID_ANNOTATION' &&
          typeof log.id === 'string' &&
          log.id.includes('@vueuse/core')
        ) {
          return;
        }
        handler(level, log);
      },
      input: rendererInputs,
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            { name: 'element-icons', test: /node_modules[\\/]@element-plus[\\/]icons-vue/, priority: 100, entriesAware: true },
            { name: 'element-plus', test: /node_modules[\\/]element-plus/, priority: 90, entriesAware: true },
            {
              name: 'three-vendor',
              test: (id) => id.includes('@pixiv/three-vrm') || /node_modules[\\/]three[\\/]/.test(id),
              priority: 80,
              entriesAware: true,
            },
            { name: 'live2d-vendor', test: /node_modules[\\/]easy-live2d/, priority: 80, entriesAware: true },
            {
              name: 'pixi-vendor',
              test: (id) => /node_modules[\\/]pixi\.js/.test(id) || id.includes('@pixi/sound'),
              priority: 70,
              entriesAware: true,
            },
            {
              name: 'transport-vendor',
              test: (id) => id.includes('axios') || id.includes('socket.io-client'),
              priority: 60,
              entriesAware: true,
            },
            {
              name: 'vue-vendor',
              test: (id) => /node_modules[\\/](?:@vue|vue|pinia)[\\/]/.test(id),
              priority: 50,
              entriesAware: true,
            },
            { name: 'vendor', test: /node_modules/, priority: 1, entriesAware: true },
          ],
        },
      },
    },
  },
  server: {
    port: Number.isInteger(rendererPort) && rendererPort > 0 ? rendererPort : 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(configDir, './src/renderer'),
    },
  },
});
