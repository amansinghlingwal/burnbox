// The settings the page shares with the server, read from the environment while
// the page is built. Not set means the default. A value the server would refuse
// stops the build, so the page can't promise something else than the server does.

function integer(env, name, min, max) {
  const raw = (env[name] ?? '').trim();
  if (!raw) return undefined;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= min && value <= max)) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function flag(env, name) {
  const raw = (env[name] ?? '').trim();
  if (!['', '0', '1'].includes(raw)) throw new Error(`${name} must be 1 or 0`);
  return raw === '1';
}

export function siteSettings(env) {
  return {
    maxContentBytes: integer(env, 'BURNBOX_MAX_CONTENT_BYTES', 1, 7 * 1024 * 1024),
    maxExpirySeconds: integer(env, 'BURNBOX_MAX_EXPIRY_SECONDS', 600, 86_400),
    maxViews: integer(env, 'BURNBOX_MAX_VIEWS', 1, 100),
    reports: flag(env, 'BURNBOX_REPORTS'),
    demo: flag(env, 'BURNBOX_DEMO'),
  };
}
