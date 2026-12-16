// Daily Reminder site settings. Public file: it holds NO secrets.
// The sync key is never written here. It stays only in Google Script Properties and on the phone.
//
// APPS_SCRIPT_URL: the Apps Script web app link that ends in /exec.
// While it is still the placeholder, the phone asks for the link on the first screen.
// After it is filled in (run ../set-backend-url.sh "<exec url>"), the first screen
// fills in the link for you and you only type the sync key.
// For a local test only, a http://127.0.0.1 or http://localhost link is also accepted.
window.DAILY_REMINDER_CONFIG = {
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbxON47RqJWQ06c0ZMmUpXeWs741TlwD2-HFPYQG5E61MvPdrAqrrQGEOh-MI01Hd1x5_g/exec",
};
