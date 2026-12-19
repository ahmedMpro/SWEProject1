import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:4000', changeOrigin: false } } },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // Two long-lived files out of the app bundle (third audit O7): React + the router, which change only on upgrades, and
        // the Arabic dictionary (Arabic is the default language, so it still loads at start). Both are static imports, so
        // index.html lists them as modulepreload links and the service worker precaches them for the offline timetable.
        manualChunks(id) {
          if (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|@remix-run)[\\/]/.test(id))
            return 'vendor';
          if (/[\\/]src[\\/]ar\.js$/.test(id)) return 'i18n-ar';
          return undefined;
        },
      },
    },
  },
});
