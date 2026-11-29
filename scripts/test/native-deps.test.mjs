import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeInstallArgs, LAMBDA_ARCH } from '../lib/native-deps.mjs';

test('Lambda arch is arm64, as in terraform', () => assert.equal(LAMBDA_ARCH, 'arm64'));

test('a service without native packages installs nothing', () => {
  assert.equal(nativeInstallArgs({ dependencies: { express: '^4' } }), null);
  assert.equal(nativeInstallArgs({}), null);
});

test('sharp is installed for linux on the Lambda CPU, at the service version', () => {
  const args = nativeInstallArgs({ dependencies: { sharp: '^0.35.5', express: '^4' } });
  assert.ok(args.includes('--os=linux'));
  assert.ok(args.includes('--cpu=arm64'));
  assert.ok(args.includes('--libc=glibc'));
  assert.ok(args.includes('sharp@^0.35.5'));
  assert.ok(!args.some((a) => a.startsWith('express')));
});
