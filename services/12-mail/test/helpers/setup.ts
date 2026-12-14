// Runs before every test file (jest setupFiles).
// Sign-in is the REAL @frys/auth-middleware. Only the Microsoft key lookup (jwks-rsa) is replaced, with a local
// key pair, so tests sign tokens (helpers/auth.ts) and the real role checks run.
process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_REGION = 'us-east-2';
delete process.env.DSQL_ENDPOINT;
delete process.env.DATABASE_URL;
delete process.env.CORS_ALLOWED_ORIGINS;
// No scheduler tokens in tests unless a test sets these.
delete process.env.SCHEDULER_SERVICE_KEY;
delete process.env.SCHEDULER_SERVICE_KEY_PREVIOUS;

jest.mock('jwks-rsa', () => {
  const { publicKeyPem } = require('./keys');
  return {
    __esModule: true,
    default: () => ({ getSigningKey: async () => ({ getPublicKey: () => publicKeyPem }) }),
  };
});
