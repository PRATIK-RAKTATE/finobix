const { withAppBuildGradle } = require('expo/config-plugins');

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, config => {
    const gradle = config.modResults.contents;
    if (gradle.includes('FINOBIX_ANDROID_RELEASE_KEYSTORE')) return config;

    const signingConfigs = '    signingConfigs {';
    const releaseSigning = /(^        release \{[\s\S]*?)(signingConfig signingConfigs\.debug)/m;
    if (!gradle.includes(signingConfigs) || !releaseSigning.test(gradle)) {
      throw new Error('The Expo Android signing template has changed.');
    }
    config.modResults.contents = gradle
      .replace(signingConfigs, `${signingConfigs}
        if (System.getenv('FINOBIX_ANDROID_RELEASE_KEYSTORE')) {
            release {
                storeFile file(System.getenv('FINOBIX_ANDROID_RELEASE_KEYSTORE'))
                storePassword System.getenv('FINOBIX_ANDROID_RELEASE_STORE_PASSWORD')
                keyAlias System.getenv('FINOBIX_ANDROID_RELEASE_KEY_ALIAS')
                keyPassword System.getenv('FINOBIX_ANDROID_RELEASE_KEY_PASSWORD')
            }
        }`)
      .replace(releaseSigning, '$1signingConfig(System.getenv("FINOBIX_ANDROID_RELEASE_KEYSTORE") ? signingConfigs.release : signingConfigs.debug)');
    return config;
  });
};
