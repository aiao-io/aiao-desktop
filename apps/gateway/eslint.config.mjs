import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  { ignores: ['native/src-tauri/target/**', 'native/src-tauri/gen/**', 'native/src-tauri/icons/**'] }
];
