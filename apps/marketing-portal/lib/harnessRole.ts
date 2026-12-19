// Test-only switch so a browser test can see the portal as a person who may look but not change.
// Real sign-in never reaches those screens today (Shell lets in marketing managers and admins only).
// It is OFF unless the build sets NEXT_PUBLIC_HARNESS_ROLE=1. Next inlines that value, so in a normal
// build the check below is the constant `false` and the branch is dropped. Never set it in the deploy.
const ON = process.env.NEXT_PUBLIC_HARNESS_ROLE === '1';

/** True only in a harness build, for a signed-in volunteer, after opening any page with ?role=reader. */
export function harnessReader(roles: string[]): boolean {
  if (!ON || typeof window === 'undefined' || !roles.includes('volunteer')) return false;
  if (new URLSearchParams(window.location.search).get('role') === 'reader') window.sessionStorage.setItem('harness_role', 'reader');
  return window.sessionStorage.getItem('harness_role') === 'reader';
}
