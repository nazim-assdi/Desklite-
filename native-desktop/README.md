# DeskLite Desktop (Native App)

A lightweight native desktop agent for **Windows, macOS, and Linux** with **one single chat box**.
It opens a real persistent Chromium browser on your computer (so you log into **Facebook, YouTube, Gmail, etc. once** and stay signed in), runs local terminal commands, manages files, and **always asks you before executing actions** (like posting, uploading, deleting, or running commands).

## Setup (3 steps)

1. Install **Node.js 20+** if you don't have it.
2. Open a terminal inside this folder and run:
   ```bash
   npm install
   npm run install-browser
   ```
3. Copy `.env.example` to `.env` and add your `GEMINI_API_KEY`:
   ```bash
   cp .env.example .env
   ```
4. Launch the native desktop app:
   ```bash
   npm start
   ```

## Bangla / Banglish Guide

1. Ei folder e terminal/PowerShell open korun.
2. `npm install` ar tarpor `npm run install-browser` run korun.
3. `.env.example` file ta `.env` name copy kore apnar `GEMINI_API_KEY` boshan.
4. `npm start` dilei apnar computer e DeskLite Desktop open hobe!
5. First time Facebook / YouTube open korte bolle login kore nin — erpor login save thakbe. Post, upload, command run ba file delete er age se sobsomoy apnake **Approve / Skip** jighasa korbe.

## Notes on Safety

- Your browser profile and cookies stay locally in `./browser-profile/` on your own computer.
- Never share your `.env` file or API key.
- Every terminal command, file change, browser click/type/upload, or post action asks for your explicit approval before running.
