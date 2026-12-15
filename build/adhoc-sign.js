'use strict';
/**
 * Seals the macOS app with an ad-hoc signature (no Apple account needed).
 * Without it, Apple Silicon Macs report a downloaded build as "damaged".
 */
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin' || process.platform !== 'darwin') return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
