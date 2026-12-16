# Teams transcript demo (Microsoft Graph)

A small web page that signs in with Microsoft, lists your Teams meetings and shows the transcript text that Teams made. It is not a Teams plugin, records no audio and converts no speech. It has no packages to install.

Demo only: it depends on Teams' own transcription, which the company does not allow for the real product.

## Microsoft setup (once)

In [Microsoft Entra](https://entra.microsoft.com), as an administrator of the test company:

1. **App registrations → New registration**. Name: `Teams Transcript Demo`. Accounts: this organization only.
2. **Redirect URI**: platform **Public client/native (mobile & desktop)**, address `http://localhost:5190/auth/callback`.
3. **API permissions → Microsoft Graph → Delegated permissions**: `Calendars.ReadBasic`, `OnlineMeetings.Read`, `OnlineMeetingTranscript.Read.All`. Then **Grant admin consent**.
4. Copy the tenant ID and client ID from **Overview** into `.env` (see `.env.example`). There is no client secret.

In the Teams admin center, **Meeting policies → Recording & transcription → Transcription** must be on.

Also in **Meetings → Meeting settings → Transcript API access** (*Döküm API erişimi*), turn on **Microsoft Graph access**, and under **Configure** turn on speaker attribution so names appear. While it is off, the demo shows `GraphAccessToTranscriptsDisabled`. The change can take a while to apply.

## Run

```bash
npm start
```

Open http://localhost:5190 and sign in as the meeting's organizer.

## Get a transcript

1. Schedule a meeting in the Teams calendar and join it. Instant calls are not listed.
2. **More → Record and transcribe → Start transcription**, and choose Turkish as the spoken language.
3. Talk, stop transcription, end the meeting.
4. Pick the meeting in the demo. The text usually needs a few minutes; the page keeps checking.

## How it works

| Step | Graph call |
|---|---|
| Meetings | `GET /me/calendarView` |
| Meeting ID | `GET /me/onlineMeetings?$filter=JoinWebUrl eq '…'` |
| Transcripts | `GET /me/onlineMeetings/{id}/transcripts` |
| Text | `GET /me/onlineMeetings/{id}/transcripts/{id}/content` |

The sign-in token and the text are held in memory only. `npm test` runs the app against a stand-in for Microsoft (`tests/fake-microsoft.ts`).
