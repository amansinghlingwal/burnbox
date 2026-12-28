// What this site allows, and the words for it. The numbers come from the build
// (../site-settings.js); the server enforces the same ones.

const KB = 1024;
const MB = 1024 * KB;

const EXPIRY_CHOICES = [
  { seconds: 600, label: '10 minutes', atMost: '10 minutes' },
  { seconds: 3600, label: '1 hour', atMost: 'an hour' },
  { seconds: 86400, label: '1 day', atMost: 'a day' },
];

/**
 * @param {object} site the build's settings; anything missing keeps its default.
 *   The default size is 7 MB because the server accepts bodies up to 10 MiB, and
 *   base64 makes the ciphertext a third larger.
 */
export function limitsFrom({
  maxContentBytes = 7 * MB,
  maxExpirySeconds = 86_400,
  maxViews = 100,
  reports = false,
  demo = false,
} = {}) {
  const expiryOptions = EXPIRY_CHOICES.filter((o) => o.seconds <= maxExpirySeconds);
  const defaultExpiry = Math.min(3600, expiryOptions.at(-1).seconds);
  return { maxContentBytes, maxViews, expiryOptions, defaultExpiry, reports, demo };
}

/** Rounded down, so the page never promises more than fits. */
function sizeText(bytes) {
  if (bytes < KB) return `${bytes} bytes`;
  const [unit, name] = bytes < MB ? [KB, 'KB'] : [MB, 'MB'];
  return `${Math.floor((bytes / unit) * 10) / 10} ${name}`;
}

export function limitTexts({ maxContentBytes, maxViews, expiryOptions }) {
  const labels = expiryOptions.map((o) => o.label);
  return {
    size: sizeText(maxContentBytes),
    views: maxViews === 1 ? '1' : `1 to ${maxViews}`,
    expiry: labels.length > 2 ? `${labels[0]} to ${labels.at(-1)}` : labels.join(' or '),
    longest: expiryOptions.at(-1).atMost,
  };
}

// The browser tests import this file in plain Node, where the build's value is missing.
export const LIMITS = limitsFrom(typeof __BURNBOX_SITE__ === 'undefined' ? {} : __BURNBOX_SITE__);
export const LIMIT_TEXTS = limitTexts(LIMITS);
