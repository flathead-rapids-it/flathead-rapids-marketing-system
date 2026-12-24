// Bundle entry of the kill Lambda: scripts/package-lambda.mjs builds src/<entry>.ts into dist/<entry>.js,
// so the handler is dist/kill.handler (infra/terraform/ads.tf). The code is in ./kill/index.ts.
export { handler } from './kill/index.js';
