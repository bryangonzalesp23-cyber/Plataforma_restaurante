import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    host: true, // Permite entrar desde tu celular en la misma red Wi-Fi
    port: 5173
  }
});