import app from './app.js';

const PORT = process.env.PORT ?? 3006;
app.listen(PORT, () => {
  console.log(`Asset Studio service running on port ${PORT}`);
});

export default app;
