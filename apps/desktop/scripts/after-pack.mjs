import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * electron-builder afterPack hook:
 * On macOS unsigned builds (no CSC_LINK / Apple Developer ID), apply a clean
 * ad-hoc signature (`codesign --force --deep --sign -`) so Apple Silicon Macs
 * do not reject modified Electron bundles with an invalid Mach-O signature.
 */
export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }
  if (process.env.CSC_LINK && process.env.CSC_LINK.trim().length > 0) {
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  console.log(`[afterPack] Applying ad-hoc macOS codesign to ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit',
  });
}
