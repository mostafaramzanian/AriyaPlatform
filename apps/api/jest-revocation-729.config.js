/**
 * Phase 7.29 — the configuration used by `scripts/run-revocation-729.cjs`.
 *
 * It mirrors the project's e2e transform (ts-jest, strict via `apps/api/tsconfig.json`'s inherited
 * settings) and adds NO diagnostics override: a type error stops the run before a single test
 * executes. `forceExit` is deliberately FALSE — a process that leaves sockets, timers or waiters
 * behind must say so rather than being torn down around the leak — and `detectOpenHandles` is on so
 * the multi-process scenario cannot pass by leaking the very sockets it is asserting about.
 *
 * `testMatch` names ONE file: the role-driven scenario. Each role is a separate jest PROCESS, started
 * by the runner, which is what makes "two API processes" a fact about the run rather than a claim.
 */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/revocation-multiprocess.e2e-spec.ts'],
  transform: {
    '^.+\\.(t|j)s$': [
      'ts-jest',
      {
        tsconfig: {
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          moduleResolution: 'node',
          module: 'commonjs',
          target: 'ES2021',
        },
      },
    ],
  },
  moduleNameMapper: {
    '^src/(.*)$': '<rootDir>/src/$1',
  },
  modulePathIgnorePatterns: ['<rootDir>/dist/'],
  haste: { throwOnModuleCollision: false },
  testTimeout: 180000,
  detectOpenHandles: true,
  forceExit: false,
};