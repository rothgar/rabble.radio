import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import jsxA11y from 'eslint-plugin-jsx-a11y';

const eslintConfig = [
  {
    ignores: [
      '.next/**',
      '.claude/**',
      'node_modules/**',
      '.open-next/**',
      '.wrangler/**',
      '**/.wrangler/**',
      'cloudflare-env.d.ts',
      'src/generated/**',
      'redesign/**',
      'coverage/**',
      'dist/**',
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    files: ['next.config.js', 'postcss.config.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    rules: {
      // React Compiler lint rule introduced with eslint-config-next 16. The
      // codebase has several fetch-then-setState effects that predate it;
      // surface them as warnings until they are migrated.
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
  {
    // eslint-config-next already registers the jsx-a11y plugin (at `warn`,
    // with `alt-text` narrowed to `img`); spreading the plugin's own flat
    // config here would redefine that plugin name and fail to build. Add
    // only the recommended rule set, at its own severities.
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      // `autoFocus` forwarded as a prop to a component (e.g. HandleInput's
      // `autoFocus` prop) isn't itself an accessibility issue; the rule
      // still catches the prop on the native element it lands on.
      'jsx-a11y/no-autofocus': ['error', { ignoreNonDOM: true }],
      // Several components (BottomControlBar, SpeakerCard) take a `role`
      // prop meaning the viewer's participant role ("host"/"speaker"/
      // "audience"), unrelated to an ARIA role; scope the rule to native
      // DOM elements so it doesn't flag those call sites.
      'jsx-a11y/aria-role': ['error', { ignoreNonDOM: true }],
    },
  },
];

export default eslintConfig;
