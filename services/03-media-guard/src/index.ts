import app from './app.js';

const PORT = process.env.PORT ?? 3003;
app.listen(PORT, () => {
  console.log(`Media Guard service running on port ${PORT}`);
});

export default app;
