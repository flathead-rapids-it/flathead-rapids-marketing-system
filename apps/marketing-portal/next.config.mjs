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
    // Which build a Feedback entry came from: the commit the deploy built (GitHub sets GITHUB_SHA), else 'dev'.
    env: { NEXT_PUBLIC_BUILD: (process.env.GITHUB_SHA ?? 'dev').slice(0, 7) },
    // The shared sign-in package ships TypeScript source.
    transpilePackages: ['@frys/web-auth'],
  };
}
