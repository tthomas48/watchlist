/** @type {import('vite').UserConfig} */
import react from '@vitejs/plugin-react';

const allowedHosts = [];
const ngrokDomain = String(process.env.NGROK_DOMAIN || '').trim();
if (ngrokDomain) {
  allowedHosts.push(ngrokDomain);
}
if (process.env.APP_URL) {
  try {
    const host = new URL(process.env.APP_URL).hostname;
    if (host && !allowedHosts.includes(host)) {
      allowedHosts.push(host);
    }
  } catch {
    // ignore invalid APP_URL
  }
}

export default {
  build: {
    outDir: '../build',
    emptyOutDir: true,
  },
  base: '/',
  plugins: [react()],
  root: __dirname,
  server: allowedHosts.length ? { allowedHosts } : undefined,
//   optimizeDeps: {
//     include: [
//       '@mui/material/Unstable_Grid2',
//     ],
//   },
};
