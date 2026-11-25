# Contributing to TEKI SUPPORT

Thank you for helping improve TEKI SUPPORT, a chat group server for technical support engineers.

## Getting set up

1. Install Node.js 18 or newer.
2. In `server/`, run `npm install`, copy `.env.example` to `.env`, then run `npm start`.
3. Run the test suite before and after your change:
   ```
   npm test
   ```
   All checks must pass before a pull request is merged.

## Ground rules

- Never commit `.env`, `data/`, `secret.key`, reports, uploads or backups. They contain keys and member data.
- Keep API keys out of code and screenshots. Use `.env.example` for new settings and add a blank value.
- Add a test for each new feature or fixed bug, in `server/test/`.
- Keep the code plain JavaScript with the existing style (no new framework without discussion).

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make a focused change and describe what it does and how you tested it.
3. Open a pull request. The maintainer reviews it before merging.

## Reporting security issues

Do not open a public issue for a security problem. Contact the maintainer privately first.
