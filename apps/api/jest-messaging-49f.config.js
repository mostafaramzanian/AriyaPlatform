/**
 * Phase 7.28 §A/§C — the 49F configuration, used by `scripts/run-messaging-49f.cjs`.
 *
 * WHY A JS CONFIG RATHER THAN `jest-e2e.json` PLUS OVERRIDES
 * ---------------------------------------------------------
 * It mirrors the project's e2e transform verbatim (ts-jest with the same inline compiler options,
 * which extend `apps/api/tsconfig.json` and therefore inherit `strict: true`) and adds NO
 * diagnostics override. There is no `warnOnly` anywhere in this file: a type error stops the run
 * before a single test executes. That is the point of §A — the five errors Phase 7.28 fixed were
 * invisible exactly because a throwaway config had switched diagnostics off.
 *
 * `forceExit` is deliberately FALSE, unlike `jest-e2e.json`: a run that leaves sockets, timers or
 * waiters behind must say so ("Jest did not exit…") instead of having the process torn down around
 * it. The runner kills its own child on a wall-clock limit, which is the honest fallback.
 *
 * There is no globalSetup/globalTeardown/setupFiles wiring: `test/global-setup.ts` migrates and
 * seeds EVERY owner database, and it carries its own isolation guard precisely because `.env.e2e`
 * reaches the staging cluster through the e2e proxy. The 49F runner validates its own single
 * database target instead (§C), and the suite boots its own trimmed application — which is what
 * makes it runnable against one isolated Core database rather than a whole platform.
 */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/test/support/messaging-socket-harness.spec.ts',
    '<rootDir>/test/messaging.e2e-spec.ts',
  ],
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
  testTimeout: 60000,
  detectOpenHandles: true,
  forceExit: false,
};
