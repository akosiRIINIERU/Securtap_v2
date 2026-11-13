// Extends app.json. Adds the Firebase file Android needs for push notifications:
// - on EAS: from the file variable GOOGLE_SERVICES_JSON (see BUILD.md, step 3)
// - locally: ./google-services.json if it exists (it is git-ignored)
const fs = require('fs');

module.exports = ({ config }) => {
  const googleServicesFile =
    process.env.GOOGLE_SERVICES_JSON ||
    (fs.existsSync('./google-services.json') ? './google-services.json' : undefined);

  return {
    ...config,
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
  };
};
