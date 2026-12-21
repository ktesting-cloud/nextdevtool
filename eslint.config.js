import js from '@eslint/js';
import typescript from '@typescript-eslint/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist/', 'src/client/']),
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, typescript.configs['flat/recommended']],
  },
]);
