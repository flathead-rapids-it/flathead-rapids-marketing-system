import app from './app.js';

const PORT = process.env.PORT ?? 3012;
app.listen(PORT, () => {
  console.log(`Mail service running on port ${PORT}`);
});

export default app;
