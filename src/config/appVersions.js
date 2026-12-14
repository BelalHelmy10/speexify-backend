// The oldest learner app builds that may still run (Android versionCode,
// iOS build number). Raise one when an app release needs new native code
// that older installs lack: those phones then show "Please update the app".
// An environment variable can raise it without a deploy.
export const APP_MIN_BUILDS = {
  android: Number(process.env.APP_MIN_ANDROID_BUILD || 0),
  ios: Number(process.env.APP_MIN_IOS_BUILD || 0),
};

export const APP_STORE_URLS = {
  android: "https://play.google.com/store/apps/details?id=com.speexify.app",
  ios: null,
};
