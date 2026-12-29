# Contributing to burnbox

Bug reports, ideas and pull requests are welcome.

- For a bug or an idea,
  [open an issue](https://github.com/amansinghlingwal/burnbox/issues/new/choose).
- For a security hole, don't open an issue. [SECURITY.md](SECURITY.md) says how to
  report it privately.
- For anything bigger than a small fix, open an issue before you write the code,
  so we can agree on it first.

## Rules every change has to follow

The server must never be able to read what people share. I won't merge a change
that breaks one of these rules, even if the feature is good:

1. The server never receives the content, the password or the key. Encryption and
   decryption happen only in the browser.
2. The key stays in the part of the link after `#`. It never goes into a path, a
   query string or a request body.
3. All cryptography uses the browser's own `window.crypto.subtle`. No crypto
   libraries.
4. Every encryption is AES-256-GCM with a new random 96-bit IV from
   `crypto.getRandomValues`. An IV is never used twice.
5. Request bodies, ciphertext and full URLs are never logged. Secrets and user
   data never appear in an error message.
6. All crypto code has tests.
7. The page loads nothing from other websites: scripts, fonts and pictures come
   from burnbox itself. The Content Security Policy blocks the rest.

[CLAUDE.md](CLAUDE.md) holds rules 1 to 6 for AI coding assistants. If you change
one file, change the other too.

## Set up and test

[Development](README.md#development) in the README shows how to start burnbox on
your computer. The browser tests need one download first. Run it in `frontend/`:

```sh
npx playwright install chromium
```

Before you send a pull request, run all three test suites. On Windows, in Command
Prompt, starting in the main folder:

```bat
backend\.venv\Scripts\python -m pytest
cd frontend
npm test
npm run test:e2e
```

On Mac and Linux:

```sh
backend/.venv/bin/python -m pytest
cd frontend
npm test
npm run test:e2e
```

[Running the tests](README.md#running-the-tests) says what each suite covers.

## Send a pull request

- Put one change in each pull request.
- Add or update tests together with the code.
- If you change a setting, a limit or an API route, update the README as well.
- Keep the README headings "Threat model" and "Known limitations". The site's
  threat model page is built from those two sections.
- GitHub doesn't run the tests on pull requests from forks yet, so say in yours
  which suites you ran.

By sending a pull request you agree to release your change under the
[MIT license](LICENSE), like the rest of burnbox.
