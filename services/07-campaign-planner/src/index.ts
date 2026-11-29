import app from './app.js';

const PORT = process.env.PORT ?? 3007;
app.listen(PORT, () => {
  console.log(`Campaign Planner service running on port ${PORT}`);
});

export default app;
