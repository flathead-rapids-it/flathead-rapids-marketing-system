'use client';

import SharedAuthProvider, { useAuth } from '@frys/web-auth/react';
import { readAuthConfig, type PortalAuthConfig } from '@frys/web-auth';

export { useAuth };

// Next.js only inlines NEXT_PUBLIC_ variables written out in full like this.
export const portalAuthConfig: PortalAuthConfig | null = readAuthConfig({
  NEXT_PUBLIC_ENTRA_TENANT_ID: process.env.NEXT_PUBLIC_ENTRA_TENANT_ID,
  NEXT_PUBLIC_ENTRA_CLIENT_ID: process.env.NEXT_PUBLIC_ENTRA_CLIENT_ID,
  NEXT_PUBLIC_ENTRA_API_SCOPE: process.env.NEXT_PUBLIC_ENTRA_API_SCOPE,
});

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  return <SharedAuthProvider config={portalAuthConfig}>{children}</SharedAuthProvider>;
}
