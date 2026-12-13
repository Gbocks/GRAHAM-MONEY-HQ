// Money HQ settings. Fill these in by following SETUP.md, step 4.
// While apiKey is empty the app runs in DEMO MODE: everything is saved
// only in the browser you are using, with no login and no syncing.
// These values are not secret (every Firebase web app ships them);
// your data is protected by the Firestore rules in firestore.rules.
window.MHQ_CONFIG = {
  firebase: {
    apiKey: "",
    authDomain: "",
    projectId: "",
    storageBucket: "",
    messagingSenderId: "",
    appId: ""
  },
  // From Firebase > Authentication > Users, the "User UID" column (SETUP.md, step 5)
  dadUid: "",
  grahamUid: ""
};
