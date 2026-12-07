const { AndroidConfig, withAndroidManifest, withMainActivity } = require('expo/config-plugins');

module.exports = function withFinobixSecurity(config) {
  withAndroidManifest(config, config => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    app.$['android:usesCleartextTraffic'] = 'false';
    return config;
  });

  return withMainActivity(config, config => {
    const flag = 'window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)';
    const source = config.modResults.contents;
    if (!source.includes(flag)) {
      const onCreate = 'override fun onCreate(savedInstanceState: Bundle?) {';
      if (!source.includes(onCreate)) throw new Error('Could not find MainActivity.onCreate to secure the window.');
      config.modResults.contents = source.replace(onCreate, onCreate + '\n    ' + flag);
    }
    return config;
  });
};
