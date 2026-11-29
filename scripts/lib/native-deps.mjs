// Some packages ship a native binary that is loaded by a computed name, so esbuild cannot
// bundle them. Those stay external and are installed next to the bundle instead.
// shortcut: sharp is the only one. Add a package here when another service needs one.
export const NATIVE_PACKAGES = ['sharp'];

/** The Lambda CPU in infra/terraform (aws_lambda_function.api and .lambdas): arm64. */
export const LAMBDA_ARCH = 'arm64';

/**
 * The `npm install` arguments that put a service's native packages in the zip, built for
 * Linux on the Lambda CPU whatever machine runs the build. Null when the service has none.
 */
export function nativeInstallArgs(servicePackageJson, arch = LAMBDA_ARCH) {
  const deps = servicePackageJson?.dependencies ?? {};
  const wanted = NATIVE_PACKAGES.filter((name) => deps[name]);
  if (wanted.length === 0) return null;
  return [
    'install', '--no-save', '--no-package-lock', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
    '--os=linux', `--cpu=${arch}`, '--libc=glibc',
    ...wanted.map((name) => `${name}@${deps[name]}`),
  ];
}
