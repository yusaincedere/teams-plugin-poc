# Manifest variants

| Field | Baseline | Media experiment |
|---|---|---|
| Package | `dist/teams-plugin-poc.zip` | `dist/teams-plugin-poc-media.zip` |
| ID | Persistent baseline UUID | Persistent distinct media UUID |
| Short name | Teams Tab Lab | Teams Lab Media |
| Full name and description | Tab lab | Explicitly describes the media experiment |
| Personal and configuration URLs | Standard | Adds `?variant=media` |
| `devicePermissions` | Absent | `["media"]` |
| Legacy `permissions` | Absent | Absent |

Both variants use personal scope and meeting-only contexts under group chat. The checked-in `ids.json` contains the Teams package UUIDs. The package validator rejects extra properties, device permissions, unexpected scopes, routes and inconsistent origins. The packager also verifies that the archive root contains exactly the manifest and correctly sized icons. No identity permission is needed for the chosen baseline features. The installed SDK identifies `user.id` as dependent on the legacy `identity` setting.

The separate experiment requires the owner to approve installing a media-declaring package. The manifest's media declaration covers both mic and camera permission; the tab requests audio only for the microphone probe and disables camera via Permissions Policy. Both packages can test display capture if the host independently permits it. The display picker requires a video track request, which is distinct from camera use. [Teams media capabilities](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/device-capabilities/media-capabilities), [Teams app packaging](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/apps-package)
