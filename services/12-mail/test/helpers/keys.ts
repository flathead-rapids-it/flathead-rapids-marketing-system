// A throwaway RSA key pair for signing test tokens. Never leaves the test process.
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
export const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
