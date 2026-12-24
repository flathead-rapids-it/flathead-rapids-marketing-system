// Browser origins allowed to call the ads APIs (the web API and the credentials Lambda share this list).
const DEFAULT_ORIGINS = ['https://marketing.flatheadrapids.com', 'https://upload.flatheadrapids.com'];
export const allowedOrigins = (): string[] =>
  [...DEFAULT_ORIGINS, ...(process.env.CORS_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];
