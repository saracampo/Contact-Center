import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
        changeOrigin: true
      },
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/sample.mp3': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/mediasoup-client.js': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  }
});
