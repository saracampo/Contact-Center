import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      // Reenvía las llamadas Socket.IO al servidor Node
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
        changeOrigin: true
      },
      // Reenvía la petición del MP3 al servidor Node
      '/sample.mp3': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  }
});
