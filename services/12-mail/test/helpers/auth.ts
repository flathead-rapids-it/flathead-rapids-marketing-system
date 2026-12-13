// Test sign-in. token('marketing_manager') is a real signed JWT that the real middleware accepts.
import jwt from 'jsonwebtoken';
import { privateKeyPem } from './keys';

export type TestRole = 'admin' | 'marketing_manager' | 'volunteer';

export const STAFF_OID = '11111111-1111-4111-8111-111111111111';

export function token(roles: TestRole[] | TestRole, oid = STAFF_OID): string {
  return jwt.sign(
    { oid, tid: 'tenant', name: 'Test Staff', preferred_username: 'staff@example.com', roles: Array.isArray(roles) ? roles : [roles] },
    privateKeyPem,
    { algorithm: 'RS256', keyid: 'test', audience: 'client', issuer: 'https://login.microsoftonline.com/tenant/v2.0', expiresIn: '5m' }
  );
}

export const as = (roles: TestRole[] | TestRole, oid?: string) => ({ Authorization: `Bearer ${token(roles, oid)}` });
export const manager = () => as('marketing_manager');
