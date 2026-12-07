const { withGradleProperties, withAppBuildGradle } = require('@expo/config-plugins');

const LEGACY_PACKAGING_BLOCK = `
    packagingOptions {
        jniLibs {
            useLegacyPackaging = true
        }
    }
`;

/**
 * Safely reduces Android release APK size during CNG (`expo prebuild`) without
 * altering app code or crypto/security behavior:
 * 1. Enables R8 minification, resource shrinking, and PNG crunching.
 * 2. Sets `jniLibs.useLegacyPackaging = true` so native `.so` libraries are
 *    compressed inside the APK instead of stored uncompressed.
 */
module.exports = function withLeanApk(config) {
  config = withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    const setProp = (name, value) => {
      const existing = props.find((p) => p.type === 'property' && p.key === name);
      if (existing) {
        existing.value = value;
      } else {
        props.push({ type: 'property', key: name, value });
      }
    };
    setProp('android.enableMinifyInReleaseBuilds', 'true');
    setProp('android.enableShrinkResourcesInReleaseBuilds', 'true');
    setProp('android.enablePngCrunchInReleaseBuilds', 'true');
    return modConfig;
  });

  config = withAppBuildGradle(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (!contents.includes('useLegacyPackaging')) {
      modConfig.modResults.contents = contents.replace(
        /android\s*\{/,
        `android {\n${LEGACY_PACKAGING_BLOCK}`,
      );
    }
    return modConfig;
  });

  return config;
};
