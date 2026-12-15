const entryScript = globalThis.document?.querySelector('script[data-app-script*="chat-next/entry.js"]');
const entrySource = entryScript?.getAttribute('data-app-script') || '';
let releaseId = 'unversioned';

try {
  releaseId = new URL(entrySource, globalThis.document?.baseURI || 'http://localhost/').searchParams.get('v') || releaseId;
} catch {
  // Keep the explicit fallback when the host page has no valid script URL.
}

// This identifies the deployed cache-busting release key; it is not a commit hash.
export const CHAT_RELEASE_KEY = releaseId;
export const CHAT_DISPLAY_VERSION = 'KGE.ver1.10';
