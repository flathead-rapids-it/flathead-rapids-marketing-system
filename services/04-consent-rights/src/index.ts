import app from './app.js';

const PORT = process.env.PORT ?? 3004;
app.listen(PORT, () => {
  console.log(`Consent & Rights service running on port ${PORT}`);
});

export default app;
