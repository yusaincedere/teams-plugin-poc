# Capability research

Reviewed December 10, 2026. npm listed TeamsJS 2.60.0 as current stable, and that exact release is installed and pinned. Microsoft publishes manifest 1.31 under its stable versioned endpoint, dated November 2026. The vendor schema is saved unmodified and validation runs offline. The package uses `groupChat` exactly as the schema spells it and the documented meeting-only context list, plus a personal static tab. A Teams tab loads isolated web content with a TeamsJS messaging interface. Client APIs and the server endpoints in the meeting API guide have different prerequisites. [SDK reference][sdk], [npm package][npm], [manifest reference][manifest], [JSON schema][schema], [meeting tabs][tabs], [sample index][samples]

| Capability | Public API | Surface | Permission | Source | Expected outcome | Actual outcome |
|---|---|---|---|---|---|---|
| A01 Personal initialization | `app.initialize(): Promise<void>` | Personal Teams tab | Custom app approval and HTTPS | [SDK][sdk], [basic tab][basic] | SDK handshake with known host and client type | NOT RUN |
| A02–A05 Context and comparison | `app.getContext(): Promise<app.Context>` | Personal, meeting chat/details and side panel | Basic context needs no legacy permission. SDK marks `user.id` as identity-dependent. | [Context][context], [meeting tabs][tabs] | Meeting/chat hints may be absent or null. No authentication, attendance or occurrence uniqueness guarantee. | NOT RUN |
| Meeting setup | `pages.config.registerOnSaveHandler`, `setConfig(InstanceConfig): Promise<void>`, `setValidityState(boolean)` | Configuration frame | Owner role and app availability | [Configurable tab][config], [SDK][sdk] | Host Save sets one configured meeting tab | NOT RUN |
| A06 People Picker | `people.isSupported()`, `selectPeople(inputs?): Promise<PeoplePickerResult[]>` | Teams desktop, web, mobile where supported | Guide specifies no separate manifest entry for interactive picker | [People Picker][people] | Explicit selection may return ID, name and email. Personal search is organization-wide, chat/channel can be scoped. Installed type supports an organization override, which this app leaves off. | NOT RUN |
| A07 Sample URL sharing | `sharing.isSupported()`, `shareWebContent(request): Promise<void>` | Host-advertised tab support | SDK docs specify no extra permission for this dialog. Runtime support is decisive. | [Sharing][sharing] | Host can open a dialog. Operator cancels by default. Promise resolution alone cannot confirm delivery. | NOT RUN |
| A08/C03 Roster and details | `Context.meeting.id`, chat and user context, interactive picker | Configured tab surfaces | Baseline | [Context][context], [meeting APIs][meeting], [RSC][rsc] | No title, organizer, attendance, active speaker, join/leave, mute state, or chat text documented through the selected context. `getChatMembers` is in the installed SDK's **private** `conversations.d.ts`, with no supported public tab equivalent verified. Chat membership and attendance differ. | NOT RUN |
| B01 Passive probe | `navigator.mediaDevices`, `MediaRecorder.isTypeSupported`, `AudioContext`, `Document.permissionsPolicy/featurePolicy`, `Permissions.query` | Current frame | No permission request for the probe | [Media capabilities][media], [Screen Capture specification][screen] | Availability and policy values vary. An unknown policy feature stays unknown. | NOT RUN |
| B02 Microphone | `getUserMedia({audio:true,video:false})` | Approved experimental package, start with personal app where permission UI is available | `devicePermissions: ["media"]` covers mic/camera, plus user permission and host/browser policy. Native guidance says device permissions are unsupported in tabs, pop-out chat and meeting side panel. Web guidance documents per-surface user settings. | [Native media][media], [browser permissions][device], [Media Capture specification][gum] | Might return the local microphone only or be blocked. No runtime camera request. | NOT RUN |
| B03–B06 Display audio | `getDisplayMedia({video:true,audio:true})` and audio-only analyser | Secure, host-permitted frame with real click, source picker | Transient activation, per-use user choice and applicable OS/Permissions Policy. Teams `media` declaration supplies no documented display-capture grant. | [Screen Capture specification][screen], [MDN guide][mdn], [Teams media][media] | Denial, no audio, silence, or source-dependent audio. Remote audio requires controls. | NOT RUN |
| B07 Lifecycle | `visibilitychange`, `pagehide`, `pageshow`, focus/blur, track mute/unmute/ended, heartbeat | Own tab document and source tracks | Existing consent for the active test | [SDK][sdk], [Screen Capture specification][screen] | Events show page/track behavior. TeamsJS `app.lifecycle` is beta and registration can change suspension or termination. The lab observes standard page events and does not opt into it. | NOT RUN |
| B08 Performance | Teams Call Health and OS process monitor, manually | Own test endpoints | Local UI access | [Meeting app guide][tabs] | Observed CPU/RAM and call health comparison. | NOT RUN |
| C01–C02 Teams-generated captions | No documented incoming TeamsJS API | Basic tab | N/A | [SDK][sdk], [meeting APIs][meeting], [captions][captions] | UNAVAILABLE — NO DOCUMENTED API. CART sends captions to Teams, and is outside this lab. Installed declarations reference toggling captions in private meeting-room controls, which are not a feed. | NOT RUN in client. Documentation inventory complete. |
| Raw remote meeting streams | No documented basic TeamsJS media stream interface | Basic tab | Server/bot and RSC paths excluded | [Meeting APIs][meeting], [RSC][rsc], [SDK][sdk] | No supported remote meeting audio or video API through the baseline SDK. Web display capture remains a separate feasibility test. | NOT RUN |

Installed declaration checks used `public/app/app.d.ts`, `public/app/lifecycle.d.ts`, `public/pages/config.d.ts`, `public/people.d.ts`, `public/sharing/sharing.d.ts`, `private/meetingRoom.d.ts`, and `private/conversations.d.ts` in `node_modules/@microsoft/teams-js/dist/esm/packages/teams-js/dts`. Runtime namespace support may vary by client build and host surface.

[sdk]: https://learn.microsoft.com/en-us/javascript/api/@microsoft/teams-js/
[npm]: https://www.npmjs.com/package/@microsoft/teams-js/v/2.60.0
[manifest]: https://learn.microsoft.com/en-us/microsoft-365/extensibility/schema/?view=m365-app-1.31
[schema]: https://developer.microsoft.com/json-schemas/teams/v1.31/MicrosoftTeams.schema.json
[basic]: https://learn.microsoft.com/en-us/microsoftteams/platform/get-started/build-basic-tab-app
[context]: https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/access-teams-context
[tabs]: https://learn.microsoft.com/en-us/microsoftteams/platform/apps-in-teams-meetings/build-tabs-for-meeting
[config]: https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/create-channel-group-tab
[people]: https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/people-picker-capability
[sharing]: https://learn.microsoft.com/en-us/javascript/api/@microsoft/teams-js/sharing
[meeting]: https://learn.microsoft.com/en-us/microsoftteams/platform/apps-in-teams-meetings/meeting-apps-apis
[media]: https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/media-capabilities
[device]: https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/browser-device-permissions
[screen]: https://www.w3.org/TR/screen-capture/
[gum]: https://www.w3.org/TR/mediacapture-streams/
[mdn]: https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia
[captions]: https://learn.microsoft.com/en-us/microsoftteams/meeting-transcription-captions
[rsc]: https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/rsc/resource-specific-consent
[samples]: https://github.com/OfficeDev/Microsoft-Teams-Samples
