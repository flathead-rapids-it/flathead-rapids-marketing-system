import app from './app.js';

const PORT = process.env.PORT ?? 3005;
app.listen(PORT, () => {
  console.log(`Media Catalog service running on port ${PORT}`);
});

export default app;
