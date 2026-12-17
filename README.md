# Teams Tab Lab

A React, TypeScript and Vite custom Teams tab for measuring what a basic personal tab or meeting tab can actually observe. TeamsJS supplies host context and optional host dialogs. The audio experiment uses consent-gated standard Web APIs, and remains preliminary until tested in a real meeting.

## Local setup

Use Node 24 LTS and npm. On macOS, check `sw_vers`, `node -v`, `npm -v`, and look for Microsoft Teams in Applications. On Windows, use `winver`, `node -v`, `npm -v`, and check installed apps for Microsoft Teams. Check the Teams build in its About screen and enter it in the lab.

In a fresh clone, open the `teams-plugin-poc` directory and run:

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run package:teams
```

The build is in `dist/web/`. The baseline sideload file is `dist/teams-plugin-poc.zip`. The build and packaging commands are independent. The ZIP contains only the manifest and two icons, and points at the running web app.

### Trusted localhost HTTPS

If you already have a trusted localhost certificate, set `POC_TLS_CERT` and `POC_TLS_KEY` to the corresponding paths, or put the files at `.certs/localhost.pem` and `.certs/localhost-key.pem`. With owner approval to install a local CA, use your approved mkcert installation. Its `-install` command modifies the trust store of the machine where it runs. Keep the CA key and leaf key private. [mkcert documentation](https://github.com/FiloSottile/mkcert)

macOS shell:

```sh
mkdir -p .certs
mkcert -install
mkcert -cert-file .certs/localhost.pem -key-file .certs/localhost-key.pem localhost 127.0.0.1 ::1
npm run dev
```

Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force .certs
mkcert -install
mkcert -cert-file .certs/localhost.pem -key-file .certs/localhost-key.pem localhost 127.0.0.1 ::1
npm run dev
```

Open [the personal preview](https://localhost:5173/teams/personal) with a normal browser. Check that it loads without a trust warning and that the panel reports a secure context and **NOT RUN IN TEAMS**. Append `?mock=1` for the explicit synthetic context fixture. The other routes are `/teams/meeting` and `/teams/configure`. The preview UI is the same application. For the built frontend, run `npm run preview` instead of the dev server.

The default listener binds to localhost. If Windows Teams runs inside a VM, run the project and establish certificate trust inside the VM. If Teams fails to load the URL, first check the normal browser in that machine, the certificate SAN/issuer, port 5173, Vite output, URL in the archive, and the frame CSP. Check the real client's upload, policy and localhost behavior independently. If localhost is unsuitable after diagnosis, an owner-approved reachable HTTPS reverse proxy or static host with a valid certificate and the documented CSP can serve the same routes. Request approval before provisioning either. For an approved host, regenerate URLs and the bare hostname in `validDomains` with `npm run package:teams -- --origin=https://lab.example.test`. Configure SPA fallback to `index.html` and use HTTPS on every route. [Basic Teams tab](https://learn.microsoft.com/en-us/microsoftteams/platform/get-started/build-basic-tab-app), [tab requirements](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/tab-requirements)

Vite HMR defaults off for predictable embedding. For top-level local development only, `POC_HMR=1 npm run dev` enables React refresh, adds inline development script and style allowances, and permits a localhost WebSocket connection. On PowerShell set `$env:POC_HMR = '1'` first. A static deployment should use the strict headers in [the Vite configuration](vite.config.ts). TeamsJS 2.60.0 attempts to fetch its origin list on load. The strict CSP blocks that request and the SDK falls back to its bundled list, which includes the documented commercial Teams domains. See [network observations](docs/verification.md).

## Sideload into Teams

1. Sign in to Teams Desktop with a **Microsoft 365 work or school account in your independent test tenant**. A personal Microsoft account in Teams Free is a different account context. The test tenant must permit custom app uploads for your account and make the uploaded app available to the test users. In Teams admin center, check the tenant’s custom app setting, applicable setup policies and app availability for those accounts. [Manage custom apps](https://learn.microsoft.com/en-us/microsoftteams/teams-custom-app-policies-and-settings)
2. Keep the HTTPS server running. Open **Apps → Manage your apps → Upload an app → Upload a custom app**. Choose `dist/teams-plugin-poc.zip`, then add and open **Teams Tab Lab** in personal scope. Confirm the SDK result and start with A01. [Upload a custom app](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/apps-upload)
3. Schedule a regular Teams meeting with a consenting test user. Add **Teams Tab Lab** from the meeting chat or meeting details via **Apps** or **+ Add a tab**, as offered by that client. Select **Save** in the configuration surface. Join the meeting and open the lab from the Apps control in the meeting toolbar to check the side panel. Personal installation or pinning alone leaves the meeting configuration step to the organizer or another eligible role. The baseline targets scheduled group-chat meetings. [Meeting tab surfaces](https://learn.microsoft.com/en-us/microsoftteams/platform/apps-in-teams-meetings/build-tabs-for-meeting)
4. If **Upload a custom app** is absent, record the account type, role, policy and tenant cloud environment. When testing manifest changes, bump the app version in `package.json`, update the lockfile with `npm install --package-lock-only`, repackage with the same app ID, then update or remove and reupload in **Manage your apps**. Remove any old meeting tab and add it again if its configuration URL changed. App code served from the same URL can be refreshed separately. [Upload and update troubleshooting](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/apps-upload)

### Experimental microphone package

Review the [manifest differences](docs/manifest-variants.md) before choosing to sideload this variant. It uses a distinct app ID and `devicePermissions: ["media"]`, a Teams declaration covering microphone and camera. The microphone probe asks for audio only and camera is disabled by the app's policy. Use the separate variant only after owner approval. On Teams web, if offered, **App permissions** and the browser's permission prompt may both apply. Native meeting tabs and side panels have documented device-permission limitations. [Teams media guidance](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/media-capabilities), [browser device permissions](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/browser-device-permissions)

```sh
npm run package:teams:media
```

## Test and export

Use the [manual test plan](docs/manual-test-plan.md), the [results template](docs/results-template.md), and the panel's evidence downloads. Only a second-device control phrase audible in an explicitly downloaded sample, together with negative controls, can establish the source in a particular scenario.

The browser suite ordinarily uses isolated HTTP loopback with test-only mocked media. Use installed Chrome via `POC_CHROME_PATH`, or run `npx playwright install chromium` if you choose to install the test browser. Set `POC_TEST_HTTPS=1` after establishing localhost certificate trust to run the same suite over HTTPS. It uses port 5174 and honors the configured cert paths. No browser TLS validation override is used.

```sh
POC_CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser
POC_TEST_HTTPS=1 npm run test:browser
```

See [local verification](docs/verification.md) and the [preliminary verdict](docs/final-verdict.md).

## Toplantı Notları (meeting summaries)

The `/teams/notes` route is an internal meeting-notes app. Consenting participants' microphones are cut into utterances by Silero VAD in the tab. The utterances are transcribed by self-hosted Whisper behind a fair Redis queue, and the text stays in memory until Claude has written a summary of the outcomes. What was said is never stored, and the summary has no names. Sign-in uses Teams SSO. See [deployment](docs/deployment.md) for local development, the Entra app registration, the Docker stack for Linux GPU servers, and sizing. The design is in [docs/superpowers/specs](docs/superpowers/specs/2026-12-13-production-transcription-design.md).
