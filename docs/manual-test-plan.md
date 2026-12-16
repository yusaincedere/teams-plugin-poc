# Manual Teams test plan

All runtime cases below begin **NOT RUN**. Add one result row per case, host, surface and source. Record **PASS**, **FAIL**, or **NOT RUN** here with the panel's detailed status, including `DENIED`, `CANCELLED` (user dismissed a host dialog, SDK error 8000) or `INCONCLUSIVE` when applicable. Use [the results template](results-template.md). Record an install failure separately from media outcomes. C01 has a documented conclusion without a runtime test.

## Set up two synthetic test endpoints

1. Use two work/school test accounts in the independent tenant. Organizer A invites B to a scheduled synthetic meeting. Agree on the test and local sample handling before capture. Use headphones on A. B joins from a separate device out of A's microphone range.
2. On A, start the HTTPS tab server on the same machine that runs Teams. Sideload the baseline, open its personal tab, then configure it in the scheduled meeting. Capture the exact load error if a surface cannot reach it. B needs the app on their own endpoint for context comparison. If each uses localhost, each runs the same package and serves the tab locally with trusted HTTPS.
3. Enter OS, Teams build, observed surface and scenario. Save separate evidence for native macOS, native Windows or Windows VM, and Teams web comparison. Keep the Windows and macOS results separate. Use the experimental media package only if approved and after running the baseline.
4. Before closing or refreshing a frame, export JSON and the event log. Record UTC times across frames so gaps and remounts remain visible. Repeat each source in a cleared run, exporting before clearing.

## A and C · Context, dialogs and captions

| ID | Procedure and evidence | Initial |
|---|---|---|
| A01 | Open the installed personal tab. Record SDK duration, host/client type, frame and any error. Verify any missing meeting/chat context. | NOT RUN |
| A02 | Add and save the meeting tab, open side panel, and revisit meeting chat/details if offered. Export context from each surface. Compare presence of meeting and chat IDs and note whether two views share the same generic SDK frame name. | NOT RUN |
| A03 | Refresh context. Confirm missing, null and returned fields are distinct. Open the redacted JSON and check only allowlisted non-sensitive values appear. Keep raw IDs out of notes. | NOT RUN |
| A04 | A and B enter the same random temporary passphrase in **Compare meeting and chat fingerprints** and download both reports. Compare each field in the same meeting, a different scheduled meeting, and recurring occurrences if practical. Record missing values or changes without assuming recurring IDs are unique. | NOT RUN |
| A05 | Export before/after switching tabs, closing/reopening the side panel, joining/leaving/rejoining, and testing another meeting type if available. Note panel mount and heartbeat gaps. Page visibility cannot establish a meeting start or end. | NOT RUN |
| A06 | Open People Picker. In one run cancel and in another select the consenting account. Record the search scope offered, presence of ID/display name/email, and outcome or SDK code. Distinguish the picker from invitations, chat membership and attendance. | NOT RUN |
| A07 | Open **Open sample share dialog**. Confirm it opens, then cancel without sending. Record manually whether the dialog opened and what cancellation looked like. An optional send requires an explicit host action to the consenting user. | NOT RUN |
| A08 | Review the allowlisted context and reference inventory. Record whether title, organizer, roster, active speaker, join/leave stamps, mute state and chat text are accessible by supported APIs. | NOT RUN |
| C01 | Review SDK and published references. The documentation inventory found no incoming subscription for Teams-generated captions in a basic tab. CART is outbound. No runtime step. | NOT RUN · documentation inventory complete |
| C02 | Compare a redacted public context export before and after the operator manually toggles live captions, if offered. Observe public context and events only. Keep any caption text out of evidence. | NOT RUN |
| C03 | Check user context and the People Picker field-presence result with the consenting account. Record missing display name, UPN, or speaker labels. Do not infer roster or speaker-to-name mapping. | NOT RUN |

## B · Media and controls

| ID | Procedure and evidence | Initial |
|---|---|---|
| B01 | Click **Run passive probe** on each surface. Export secure context, web API presence, MIME support, Web Audio, and policy/permission replies or query errors. No picker should open. | NOT RUN |
| B02 | In the approved media variant, confirm consent, then click **Test microphone**. Start in the personal tab. Use app and browser permission controls where documented and offered. Speak a short synthetic phrase, note meter change and track settings, then stop. Record host restrictions on meeting tabs and no microphone test where policy blocks it. Local mic pass only after observing the mic control. | NOT RUN |
| B03 | Stop B02 first. Confirm consent, then click **Test display audio** inside the tab. Select the Teams window or share-audio source if offered. Record picker outcome, error name/message or no audio, track count, display surface, release behavior and RMS/peak. If audio depends on the display track, repeat with the retention checkbox and document the specific behavior. A returned audio track alone remains inconclusive. | NOT RUN |
| B04 | Repeat B03 for each picker source, only in an isolated synthetic environment. Before a whole-screen/system audio test close unrelated apps and silence notifications. Log the picker wording, source type, share-audio checkbox and observed silence/non-silence. Stop immediately if unrelated audio can enter the stream. | NOT RUN |
| B05 | A wears headphones and mutes A's mic **in Teams**. Stop the separate mic probe. With B silent, note baseline RMS. Have A speak a synthetic control phrase, then stay silent. Record an eight-second audio-only sample during a second run in which B says a distinct phrase such as “Remote check seven, mavi kalem.” Record RMS during B's speech. Download the sample, listen locally for B's phrase, and note whether A's voice or ambient audio appeared. If necessary collect separate short samples for negatives. Pass only with the downloaded positive control and valid negative controls. Discard the sample and delete downloaded audio when done. | NOT RUN |
| B06 | Repeat B03–B05 separately in native Teams on Windows and macOS for personal and meeting side panel. If Teams web or a VM is used, label it. Record platform, build, device/headset type, source and outcome for every run. | NOT RUN |
| B07 | While capture is active, change focus, obscure/minimize Teams, close/reopen panel, end the meeting, and test host permission revocation in separate runs. Export events before closing and after reopening. Check whether visibility changes stop capture and whether the host capture indicator ends on all tested exit paths. Verify both track counts are zero after Stop. Note missing callbacks and heartbeat gaps. | NOT RUN |
| B08 | Run a 5–10 minute synthetic baseline call, then another comparable call with the lab. Use repeated user-approved short probes within the test call and record every interval since each probe is capped. Read CPU/RAM-delta via Activity Monitor or Task Manager and jitter/loss/RTT via Teams Call Health. Record symptoms and stop if quality drops. Mark measurements unavailable when appropriate. | NOT RUN |

If permitted, use the tab's own frame request view to note app-origin requests while operating the app. Record inspection unavailable when the native client offers no permitted frame-only inspection. Keep the results local.
