# Vocabulary Collector Edge Extension

This extension adds a context menu to save selected text into a vocabulary list. Clicking the extension icon opens a sidebar that displays the saved words with buttons to pronounce, edit, or remove each entry. A separate tab lets you look up dictionary definitions with text-to-speech pronunciation. The sidebar follows Edge's light or dark theme automatically, and you can launch a full-page *Study Mode* tab to practice your vocabulary.

## Loading

1. Open Edge and navigate to `edge://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `edge-extension` directory.
4. Select text on any page, right-click, and choose **Add to Vocabulary**. Click the extension icon to open the sidebar. Use the *Vocabulary* tab to manage saved words or the *Dictionary* tab to look up and pronounce new words.
5. In the sidebar's settings, choose a preferred voice and adjust the speech rate for pronunciation.
6. Click **Study Mode** to open a new browser tab that cycles through your saved words with a pronounce button for memory and speaking practice.

## Cloud Sync (Google Drive / OneDrive)

The sidebar now offers optional cloud sync so your vocabulary stays in sync across devices. To enable it, you must supply your own OAuth client IDs:

1. Create an OAuth 2.0 client for a Chrome/Edge extension in the Google Cloud Console with the `https://www.googleapis.com/auth/drive.appdata` scope allowed. Copy the client ID into `edge/sync.js` by replacing `REPLACE_WITH_GOOGLE_CLIENT_ID.apps.googleusercontent.com`.
2. Register an Azure app with Microsoft Graph permissions for `Files.ReadWrite.AppFolder`. Set the redirect URI to the extension's Chrome identity URL and copy the client ID into `edge/sync.js` replacing `REPLACE_WITH_ONEDRIVE_CLIENT_ID`.
3. Reload the extension. In the sidebar, use the **Cloud Sync** section to connect to either provider and press **Sync Now**. The extension stores vocabulary in a JSON file (`VocabularySync.json`) inside each provider's application data folder and merges changes based on the latest timestamp for each word.

If you skip client configuration, the sync buttons stay disabled and the feature remains optional.
