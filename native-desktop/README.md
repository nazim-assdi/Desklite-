# DeskLite — Native Windows Assistant

DeskLite is a local-first Electron desktop assistant. The React interface runs inside the native app; Gemini provides reasoning and Google Search grounding, while browser, files and command tools execute on the user's Windows PC.

## Development

1. Install Node.js 22 or later.
2. From the repository root, run \`npm install\`.
3. Run \`npm run desktop:dev\` to start Vite and open DeskLite in Electron.
4. Open **Settings** inside DeskLite and add a Gemini API key from [Google AI Studio](https://aistudio.google.com/app/apikey).

## Build the Windows installer

Run \`npm run build:win\` from the repository root. The NSIS installer is written to \`release/DeskLite-Setup-1.0.0.exe\`.

## What the desktop agent can do

- Open and inspect websites in a visible Chromium browser window. Browser cookies and sessions are kept in the persistent \`persist:desklite-browser\` profile.
- Search the web and read public URL context through Gemini tools.
- List, read, create, edit, rename, open and delete local files and folders.
- Run Windows commands as separate executable + argument values (never through a hidden shell by default).
- Inspect basic system information.
- Show each action as a step and request approval before commands, uploads, clicks, file writes, renames, deletes and other sensitive operations.

## API key security

The Gemini API key is saved only in the current Windows user's app-data folder and encrypted with Electron \`safeStorage\` (Windows DPAPI). The renderer receives only a configured/not-configured status; it never receives the saved key. Do not paste the key into chat.

DeskLite does not upload your local files to a DeskLite server. When a task requires file contents or web context, the selected text/context is sent to Google's Gemini API using your key.
