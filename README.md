# DeskLite

**DeskLite is a local-first Windows AI desktop assistant.** It combines a simple chat interface with a Gemini-powered agent that can browse websites in a persistent local browser, manage files and folders, inspect the computer, and run Windows commands after approval.

## Run locally

1. Install Node.js 22 or later.
2. Clone this repository and run \`npm install\`.
3. Start the native application with \`npm run desktop:dev\`.
4. In DeskLite, open **Settings**, paste a Gemini API key, and save it.
5. Use **Test connection** to verify the selected model before starting a task.

Get a Gemini API key from [Google AI Studio](https://aistudio.google.com/app/apikey).

## Build the Windows installer

Run:

\`\`\`powershell
npm install
npm run build:win
\`\`\`

The Windows NSIS installer is generated in \`release/\` as \`DeskLite-Setup-1.0.4.exe\`.

A GitHub Actions workflow also builds the Windows installer on pushes to \`main\` and manual workflow runs. Download the generated \`DeskLite-Windows-Installer\` artifact from the workflow run.

## Desktop capabilities

- **AI chat and research:** Gemini Interactions API, Google Search grounding and URL context.
- **Automatic model fallback:** on a model-specific quota/rate limit or service error, DeskLite discovers all Gemini models exposed to the saved API key and tries compatible general text/agent models in priority order. Image-only, audio-only, TTS, transcription, and Live-only models are excluded. Project-wide daily quota and billing restrictions still apply.
- **Browser automation:** Open pages in a visible Chromium window and inspect text and controls. Browser cookies and sign-in sessions are saved in a persistent local browser profile.
- **Local file manager tools:** List folders, read text files, create folders, write files, rename/move and delete files, and open local items in their default Windows app.
- **Windows terminal:** Launch a program with an executable and an argument array. Commands are never run through an implicit shell.
- **System information:** Read basic Windows version, CPU and memory information.
- **Approvals:** Commands, file access/mutations, browser typing/clicks and uploads require an approval card. Publishing, sending, purchases and deletions must be explicitly approved at the final action.

## API key and privacy

DeskLite stores the Gemini API key in the current Windows user's app-data directory using Electron's encrypted \`safeStorage\` (Windows DPAPI). The renderer only receives whether a key is configured; it never receives the saved key again.

Local browser sessions and local files remain on the PC. When a task needs file content or a web request, only the relevant task context is sent to Google Gemini using your API key. Do not paste passwords, one-time codes or payment details into the assistant.

## Project scripts

- \`npm run desktop:dev\` — start Vite and launch the Electron desktop app.
- \`npm run desktop\` — launch the packaged app from an existing build.
- \`npm run build\` — build the React renderer.
- \`npm run build:win\` — build the Windows NSIS installer.
- \`npm run web:dev\` — start the optional hosted web/sandbox server.
