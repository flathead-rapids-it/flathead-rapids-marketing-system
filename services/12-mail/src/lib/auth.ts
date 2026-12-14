// Who may call this service: marketing_manager and admin (design section 10). Volunteers get 403.
// requireAuth lets admin through whatever role it is asked for.
import { requireAuth } from '@frys/auth-middleware';

export const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

/** Every browser route of this service uses this. */
export const staff = () => requireAuth(authConfig, 'marketing_manager');

/** Actions only an admin may do (senders, settings, hard delete). None in M2a. */
export const adminOnly = () => requireAuth(authConfig, 'admin');

/** The signed-in person's Entra object id, for set_by / created_by / audit actor. */
export const actorOf = (req: any): string => String(req.user?.oid ?? 'unknown');
