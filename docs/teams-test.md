# Testing Toplantı Notları in Teams (before the Entra app registration)

Until the app registration exists, the panel signs people in with the identity Teams gives the tab. A yellow **TEST OTURUMU** label shows this. It works only while the API runs with `NOTES_DEV_AUTH=1`, and the API refuses that setting in production.

## Running on this Mac

All five must be running (see [deployment](deployment.md#5-local-development-this-mac)):

- `docker compose -f deploy/docker-compose.dev.yml up -d`, for Postgres and Redis
- `npm run engine:dev`, for whisper.cpp
- `NOTES_DEV_AUTH=1 … npm run notes:api`
- `… npm run notes:worker`
- `npm run dev`, which serves the tab over HTTPS on `https://localhost:5173`

`https://localhost:5173/api/health` should show `"workers":1` and `"testSignIn":true`.

## Steps

1. **Install the app.** In Teams, go to **Apps → Manage your apps → Upload an app → Upload a custom app** and choose `dist/teams-plugin-poc-media.zip`. It appears as **Teams Lab Media**, the variant allowed to use the microphone. If it's already installed, use **Update**.
2. **Add it to a meeting.** Schedule a meeting, or use Meet now, with a second test account. In the meeting chat or details, click **+**, choose **Teams Lab Media** and confirm. There is no setup dialog. To avoid doing this for every meeting, see [Adding it to meetings by default](#adding-it-to-meetings-by-default).
3. **Join and open the panel.** In the meeting toolbar, open **Apps → Teams Lab Media**. The side panel shows *Toplantı Notları*, the yellow **TEST OTURUMU** label, and *Konuşma tanıma hazır*.
4. **Start as host.** The panel shows the Teams meeting's own title. Tell the others, then click **Kaydı başlat**; that is also your own consent. Allow the microphone if Teams or macOS asks.
5. **Second participant.** They open the same panel, see *Bu toplantı belgeleniyor*, tick consent and click **Onayla ve katıl**.
6. **Talk in Turkish.** Each sentence appears in **Transkript** a few seconds after the speaker pauses.
7. **Stop.** Click **Kaydı bitir**. About 15 seconds later the recording appears under **Bu toplantının kayıtları** and in the sidebar. If everyone who accepted has closed the panel or left the meeting, the recording ends by itself after about two minutes. Its end time is when the last of them left. Reopening the panel before that continues it.

## Where the second participant can be

| Second participant | Works with localhost? |
|---|---|
| A second account in **Teams on the web** (another browser profile) on this Mac | Yes |
| Another computer | No. It can't reach this Mac's `localhost`, so it needs an HTTPS tunnel or a hosted test environment, and the package rebuilt with that address (`npm run package:teams:media -- --origin=https://…`) |

## What to report if it fails

| You see | Likely cause |
|---|---|
| Blank or error panel | Teams doesn't trust the `localhost` certificate. Open `https://localhost:5173/teams/notes` in Safari: if it warns, trust the certificate (mkcert, see README) |
| "Teams oturum açma başarısız…" | The API isn't running with `NOTES_DEV_AUTH=1` |
| "Mikrofon izni verilmedi…" | This Teams client doesn't give the meeting side panel the microphone. This is the key finding. Note the Teams version (About) and whether it was the desktop or web client |
| Text never appears, "Tanıma sunucusu çalışmıyor" | The worker or engine is not running |

## Adding it to meetings by default

A Teams admin can pin the app for meetings with an app setup policy. It then shows up in meetings **organized by** people who have that policy, for every participant. Setup policies reject custom apps with configurable tabs, so this needs package version 1.1.0 or later, where the notes panel is a static meeting tab.

In the [Teams admin center](https://admin.teams.microsoft.com):

1. **Update the app.** **Teams apps → Manage apps**, open **Teams Lab Media**, and upload `dist/teams-plugin-poc-media.zip` as the new version. Check that the app is allowed.
2. **Create a policy.** **Teams apps → Setup policies → Add**. Name it, for example, `Toplanti Notlari`.
3. **Add the app.** Under **Pinned apps**, click **Add apps**, add **Teams Lab Media**, and check that it is listed under **Meeting extensions**. Save. Pinned apps are installed automatically for people with the policy.
4. **Assign it.** On **Setup policies**, select the policy and assign it to your own account.
5. **Wait and test.** Changes can take a few hours. Then restart Teams and create a *new* meeting.

Don't edit the **Global (Org-wide default)** policy while the package points to `localhost`: everyone else would get a broken panel. For the whole organization, host the app, rebuild with `npm run package:teams:media -- --origin=https://…`, raise the version, update the app, and then add it to the Global policy.

## Using it from the Teams sidebar

From version 1.2.0, the app's icon in the left sidebar opens Toplantı Notları without a meeting, for example to demo it during another organization's meeting. It transcribes only your microphone, and the notes are kept separate from any meeting's. Stay on the page while recording: leaving it stops the microphone.

## Following the Teams mute button

Inside a live meeting the panel sends only speech that Teams itself reports (`registerSpeakingStateChangeHandler`); see `src/notes/speaking.ts`. Audio waits one second in the tab for that report, then is sent or dropped.

- Measured once in Teams desktop, alone in the meeting: 89% of speech reported with the mic on, 0% while muted. Repeat it with "Mikrofon açık / kapalı testi" in the panel (test sign-in only).
- The report covers every participant (confirmed 2026-12-17). So panels share when their own person talks, times only, and each works out whether its own mic is on: the *mic map*, `src/notes/micMap.ts`. A sentence is checked against it before it leaves the tab.
- In simulated meetings where everyone has the panel open, the map let through 13–15% of muted speech over another speaker (without it: all) and lost 1–4% of real speech. With a speaker who has no panel: 31–35% let through, 5–12% lost; the panel then shows a notice.
- It can't catch someone who mutes and at once talks over another person. **Ayarlar → Geliştirici araçları → Mikrofon haritası** shows the map live.
- If Teams gives no report, nothing is transcribed. In a meeting's chat tab the microphone stays off. The Teams sidebar cannot follow the mute button, and the panel says so.
- Needs the media package 1.3.0 or later (`OnlineMeetingIncomingAudio.Detect.Chat`).

## Checking against Teams' own sound

With **Mikrofon + Teams sesi** (package 1.6.0 or later) the panel asks Teams to stream the meeting to our server, the same way Teams streams to YouTube. A sentence from somebody's microphone is written only if the meeting's sound has it too.

- The microphone still says **who** spoke. The stream is everyone mixed together, without names, and is used only for the check.
- The server turns the stream into loudness per pitch band (`server/soundMatch.ts`), keeps that for 90 seconds in memory (`server/meetingSound.ts`), and never saves or transcribes it. People without a panel are in the stream but are never written down.
- Measured on 2026-12-17 in Teams desktop: the stream is silent while muted, and about 2.4 s late.
- In 24 simulated meetings with computer voices: 0 of 126 muted sentences were written and 137 of 138 heard ones; of one-or-two-word remarks, 1 of 47 muted and 44 of 49 heard. Real voices, several people and echo still have to be tried.
- Needs: the **organizer** starts it and answers **Allow** each time; a meeting policy with live streaming on (`LiveStreamingMode`; here "Yayın testi", for the organizer only); Teams on desktop or web, not mobile; port 1935 reachable from the internet. Everyone in the meeting sees that it's being streamed.
- Until the sound arrives, or if it stops, the mic map above is used, and the panel says so.

Each check is in the API's log without any text, e.g. `{"check":"not heard","seconds":3,"score":0.02,"delayMs":2410}`.

On the server, `deploy/server/.env` needs `NOTES_STREAM_URL=rtmps://<host>:1935/live` and, for the encryption, `NOTES_TLS_FROM` (see `remote-deploy.sh`). The certificate is copied at each deployment, so deploy at least every 60 days. Without `NOTES_STREAM_URL` the choice isn't shown.

## The meeting title

The title comes from Teams (`meeting.getMeetingDetails`) and needs the media package 1.4.0 or later (`OnlineMeeting.ReadBasic.Chat`). TeamsJS marks this call as internal, so Microsoft may change it without notice. Without a title the recording still starts, as "Adsız toplantı", and the starter can rename it once it has ended.

### If the app has no permission in the meeting

Teams answers `1000 … is missing required RSC permission`, and the title stays "Adsız toplantı". Permissions belong to each meeting and are asked for when the app is added to it. Seen on 2026-12-17 in a new meeting after the package changed. Remove the app from the meeting and add it again; reopening the panel doesn't help.

### If mute isn't followed

Teams opens its own listener on the microphone for the panel and keeps it until about 10 seconds after the panel closes. On 2026-12-16 one that was opened in the second the call was joined ignored mute for its whole life (22:52:56 to 22:58:11); every listener opened later followed it. The panel therefore asks for it only once a recording needs it, and never in its first 6 seconds. If it still happens, close the panel, **wait 15 seconds**, and open it again.

macOS records when Teams really mutes. Compare it with `.debug/signal.log` (UTC):

`/usr/bin/log show --last 10m --info --style compact --predicate 'process == "audiomxd" AND eventMessage CONTAINS "input mute state has changed"'`


While `npm run dev` serves the panel, each recording writes sound levels and Teams' speaking signal (no audio or text) to `.debug/signal.log`. `mic=` is how loud the microphone is, `TEAMS … speaking=` is what Teams reports, and `VAD FAILED` means the simple sentence splitter is in use. Close and reopen the panel after any server change.
