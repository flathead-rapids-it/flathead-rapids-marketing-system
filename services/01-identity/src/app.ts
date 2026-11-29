// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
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

export default app;
