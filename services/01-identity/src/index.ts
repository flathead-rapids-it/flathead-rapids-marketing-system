import express from 'express';
import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'identity' }));

// Routes
app.use('/auth', authRouter);
app.use('/users', usersRouter);

const PORT = process.env.PORT ?? 3001;
app.listen(PORT, () => {
  console.log(`Identity service running on port ${PORT}`);
});

export default app;
