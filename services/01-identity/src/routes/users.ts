import { Router } from 'express';
import { requireAuth, Role } from '@frys/auth-middleware';
import { InvalidListError, jsonList } from '@frys/db';
import { db } from '../db/client.js';

export const usersRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /users — list users (admin only)
usersRouter.get('/', requireAuth(authConfig, 'admin'), async (_req, res) => {
  const { rows } = await db.query(
    'SELECT id, email, display_name, roles, created_at, last_login FROM users ORDER BY created_at DESC'
  );
  res.json({ data: rows, total: rows.length });
});

// GET /users/:id
usersRouter.get('/:id', requireAuth(authConfig), async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, email, display_name, roles, created_at, last_login FROM users WHERE id = $1',
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'User not found' });
  res.json(rows[0]);
});

// PATCH /users/:id/roles — update roles (admin only)
usersRouter.patch('/:id/roles', requireAuth(authConfig, 'admin'), async (req, res) => {
  const validRoles: Role[] = ['admin', 'marketing_manager', 'volunteer'];
  // Roles are stored as JSONB, which accepts anything, so check the list before writing it.
  let roles: string;
  try {
    roles = jsonList(req.body?.roles, { label: 'roles', allowed: validRoles, max: validRoles.length });
  } catch (err) {
    if (err instanceof InvalidListError) return res.status(400).json({ code: 'BAD_REQUEST', message: err.message });
    throw err;
  }

  const { rows } = await db.query(
    'UPDATE users SET roles = $1 WHERE id = $2 RETURNING id, email, display_name, roles',
    [roles, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'User not found' });
  res.json(rows[0]);
});
