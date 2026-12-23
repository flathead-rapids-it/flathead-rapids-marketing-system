// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';
import { createRolesRouter } from './routes/roles.js';
import { createFeedbackRouter } from './routes/feedback.js';

const app = express();
// A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx
// before any route (every route here answers 401 to a call without a token).
app.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'identity' }));

// Routes
app.use('/auth', authRouter);
app.use('/users', usersRouter);
app.use('/roles', createRolesRouter());
app.use('/feedback', createFeedbackRouter());

export default app;
