import { defineConfig } from 'vite';

export default defineConfig(() => {
  const repository = process.env.GITHUB_REPOSITORY?.split('/')[1];
  const base = process.env.GITHUB_ACTIONS && repository ? `/${repository}/` : '/';
  return { base };
});
