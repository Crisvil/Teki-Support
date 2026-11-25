# TEKI SUPPORT desktop app

The desktop app (Electron) runs the TEKI SUPPORT server on a computer and opens it in its own window. It can host the team or join a server that someone else runs.

## Build the Windows installer

Requirements: Windows 10/11 x64, Node.js 18 or newer.

```
cd desktop
npm install
node node_modules/electron/install.js
npx electron-builder --win nsis
```

The installer appears in `desktop/dist/` as `TEKI-SUPPORT-Setup-<version>.exe`.

## Build the Linux packages

Requirements: Linux x64, Node.js 18 or newer.

```
cd desktop
npm install
node node_modules/electron/install.js
npx electron-builder --linux AppImage deb
```

Output: `desktop/dist/TEKI-SUPPORT-<version>-x86_64.AppImage` and `TEKI-SUPPORT-<version>-amd64.deb`.

## Keeping the server copy in sync

`desktop/server/` is a copy of `server/` that the app bundles. After you change anything in `server/`, copy it over before building:

```
cp -r server/lib server/public server/config.json server/server.js server/.env.example desktop/server/
```

Then check that the copies match (`diff -r server/lib desktop/server/lib`).
