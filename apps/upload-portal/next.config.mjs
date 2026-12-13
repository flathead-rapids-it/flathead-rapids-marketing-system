import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';

/**
 * - NEXT_OUTPUT=export builds plain static files (what we host on S3 + CloudFront).
 * - app/debug/page.dev.tsx is the sign-in setup check. It only counts as a page while
 *   running `next dev`, so it does not exist in any production build.
 *
 * @param {string} phase
 * @returns {import('next').NextConfig}
 */
export default function config(phase) {
  return {
    reactStrictMode: true,
    // /unsubscribe/ must be built as unsubscribe/index.html: the CloudFront function adds index.html to folder-style URLs (infra/terraform/portal.tf).
    trailingSlash: true,
    // The shared sign-in package ships TypeScript source.
    transpilePackages: ['@frys/web-auth'],
    output: process.env.NEXT_OUTPUT === 'export' ? 'export' : undefined,
    pageExtensions: phase === PHASE_DEVELOPMENT_SERVER ? ['tsx', 'ts', 'dev.tsx'] : ['tsx', 'ts'],
  };
}
