# Security policy

burnbox promises that only someone with the full link (and the password, if
there is one) can read what was shared. If you find a way around that, I want to
hear about it.

## Report a security hole

Please don't open a public issue. Use the
[private report form](https://github.com/amansinghlingwal/burnbox/security/advisories/new)
on GitHub instead. Only you and I can see what you write there.

Tell me:

- the steps, so I can see it happen too
- what an attacker could do with it
- whether it was the public demo or your own copy, and which browser you used

Don't paste a link to anything real, because the part after `#` is the key. Make
a new paste with made-up content and use that link.

I maintain burnbox alone. You'll get an answer within 7 days. There is no money
for rewards, but I'll credit you if you want that.

## What counts

- The key, the password or readable content reaches the server, a log or another
  website.
- A paste can be read after it was burned or expired, or more often than its view
  limit allows.
- Someone deletes a paste, or sees its details, without its link or its owner
  token.
- Shared text or a shared file runs as code on the page.
- Someone gets around the upload, download, storage or request limits.

## What I already know about

The README says what burnbox can't protect against, under
[Threat model](README.md#threat-model) and
[Known limitations](README.md#known-limitations). For example:

- Anyone who has the full link can read a paste that has no password.
- Whoever runs a burnbox server could change its page to steal keys.
- On the public demo, anyone who has a link can delete its content with the
  report page.

[SECURITY_REVIEW.md](SECURITY_REVIEW.md) lists what earlier reviews found, and
what is still open.

## Where to test

Please test on your own copy; the README starts with the commands for it. Other
people use the public demo, and it runs on a small free host. Don't try to
overload it.

## Versions

Only the newest code on `main` gets fixes. There are no numbered releases yet.
