# Local verification

Executed December 10, 2026 on macOS 27.0.1 (arm64, build 26A434), Node 24.18.0 and npm 11.16.0. Microsoft Teams Desktop 26304.1206.5384.1209 was detected from its application bundle. Chrome 158.0.8127.108 was available. No Windows endpoint or authorized test-tenant session was used.

| Check | Result |
|---|---|
| `npm ci` | PASS. 132 packages added, 0 vulnerabilities reported. npm warned about an optional `fsevents` install script and completed. |
| `npm run lint` | PASS with ESLint 10.16.0. |
| `npm run typecheck` | PASS with TypeScript 6.0.3. |
| `npm test` | PASS, 12 tests. SDK ordering/timeouts, context and keyed comparison, mock/real status separation, error/evidence handling, track cleanup and both package variants. |
| `npm run build` | PASS. Vite 8.4.2 built the static frontend into `dist/web`. |
| `npm run package:teams` | PASS. Schema 1.31 validated, default HTTPS origin, no manifest permissions. |
| `npm run package:teams:media` | PASS. Schema 1.31 validated, distinct app ID and only the `media` device declaration. |
| ZIP archive inspection | PASS for both. Exactly `manifest.json`, `color.png` and `outline.png` at the archive root. Dimensions 192×192 color, 32×32 outline. |
| `npm run test:browser` | PASS, 4 tests using installed Chrome over loopback HTTP. Narrow layout, strict headers, downloads, mock separation, configuration route, denied media and stopping tracks. Media inputs were synthetic mocks. |
| Built browser preview | PASS. Synthetic meeting at 380 px, normal navigation and assets, plus 200 responses for configuration, privacy and terms routes. The screenshot is `dist/synthetic-preview.png`. |
| HTTPS startup and certificate validation | Missing configured PEM files blocked default startup, as expected. With an ephemeral self-signed fixture the server listened on 5173 and Chrome returned `ERR_CERT_AUTHORITY_INVALID`. No trust store changes or TLS overrides were used. A trusted localhost browser load remains NOT RUN until an approved certificate is available. |
| Tenant install, native-host HTTPS and A/B/C runtime tests | NOT RUN. Requires the owner's independent tenant, trusted localhost setup and consenting test participants. C01 documentation inventory is complete. |

The first browser run exposed an SDK origin-list request in the standalone preview and a repeated `stop()` on an already released track. The final implementation loads TeamsJS only inside an embedded session and skips ended tracks during cleanup. The final smoke suite and built browser preview passed. The SDK's bundled fallback includes `teams.microsoft.com` and `*.cloud.microsoft`. CSP blocks its CDN origin-list request if attempted by an embedded session.

## Network observations

The built synthetic browser preview requested only the local meeting route, one local script and one local stylesheet. Separate same-origin navigation requests checked the configuration and policy routes. Native Teams app-frame request inspection remains NOT RUN. These observations cover only app-origin traffic in the local preview.

## Package checksums

| Artifact | SHA-256 |
|---|---|
| Baseline ZIP | `789f455e116f6ca4786ea43edc1896ae1f2dd3c36a93df54c56de080a3864027` |
| Media ZIP | `27307f7b594f402f78dad3fbc1c22932d7c10e817dc553e50990e6e47a71fa07` |
| Vendored Microsoft schema | `240d4cf3c285b4106bc767cb08daf2a71d833b3e5d20dd078ec4ae7611572ebc` |
