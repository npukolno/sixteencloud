'use strict';

// electron-builder afterSign hook: runs after @electron/fuses and Windows
// resource editing / Authenticode signing, before NSIS/installer creation.
module.exports = async function afterSign(context) {
  const { signVmpPackage } = await import('./vmp-sign.mjs');
  signVmpPackage(context.appOutDir, context.electronPlatformName);
};
