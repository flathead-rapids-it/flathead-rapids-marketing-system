/**
 * NEXT_OUTPUT=export builds plain static files (hosted on S3 + CloudFront).
 * @returns {import('next').NextConfig}
 */
export default function config() {
  return {
    reactStrictMode: true,
    output: process.env.NEXT_OUTPUT === 'export' ? 'export' : undefined,
    // Static hosting serves /library/index.html for /library/.
    trailingSlash: true,
    // The shared sign-in package ships TypeScript source.
    transpilePackages: ['@frys/web-auth'],
  };
}
