import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { createLLMProxyPlugin } from './src/server/llm-proxy';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    base: process.env.GITHUB_PAGES === 'true' ? '/Input_Method_Editor/' : '/',
    plugins: [react(), createLLMProxyPlugin(env)],
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts'],
    },
  };
});
