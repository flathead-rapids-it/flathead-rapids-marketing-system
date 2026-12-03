/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // The plan engine and the render check are written as ESM with .js import names; the contract test imports their source.
  moduleNameMapper: { '^@frys/reel-plan$': '<rootDir>/../../packages/reel-plan/src/index', '^(\\.{1,2}/.*)\\.js$': '$1' },
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
  },
};
