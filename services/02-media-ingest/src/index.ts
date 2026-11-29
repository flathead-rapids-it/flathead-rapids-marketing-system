import app from './app.js';

const PORT = Number(process.env.PORT ?? 3002);
// Local runs only (AWS uses api.ts). Only this machine can connect unless HOST is set.
const HOST = process.env.HOST ?? '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`Media Ingest service running on ${HOST}:${PORT}`);
});

export default app;
