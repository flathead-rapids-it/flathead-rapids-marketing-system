import app from './app.js';

const PORT = Number(process.env.PORT ?? 3002);
// Containers need 0.0.0.0. For local testing set HOST=127.0.0.1 so only this machine can connect.
const HOST = process.env.HOST ?? '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`Media Ingest service running on ${HOST}:${PORT}`);
});

export default app;
