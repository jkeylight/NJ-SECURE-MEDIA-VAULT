module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/*.test.ts'],
  moduleNameMapper: {
    '^electron$': '<rootDir>/src/__mocks__/electron.ts',
    '^p-queue$': '<rootDir>/__mocks__/p-queue.ts',
    '^@xenova/transformers$': '<rootDir>/__mocks__/transformers.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@main/(.*)$': '<rootDir>/src/main/$1',
    '^@renderer/(.*)$': '<rootDir>/src/renderer/$1',
    '^@shared/(.*)$': '<rootDir>/src/shared/$1'
  },
  transformIgnorePatterns: [
    '/node_modules/(?!p-queue)'
  ],
  testTimeout: 30000
};
