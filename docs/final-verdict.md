# Preliminary verdict

**Keep the endpoint app for now.** This lab has no verified native Teams result showing reliable remote audio from a basic tab. Local build, packaging and browser checks are separate from tenant installation and media feasibility.

| Classification | Finding |
|---|---|
| Supported by public documentation | Personal and meeting tabs, host context, and configurable tabs on documented surfaces. Pickers and sharing are conditional on the live host capability check. |
| Unsupported under these constraints | A public receive/subscription API for Teams-generated captions, raw call media through TeamsJS, and automatic attendance or active speaker inference from context and manually selected people. |
| Conditional | Local mic in permitted surfaces with the optional media declaration. Browser display audio depends on a user-selected surface, OS, runtime, permissions policy, and source behavior. |
| Untested | Tenant sideload, native Teams local HTTPS and context, Windows and macOS media paths, remote-source controls, lifecycle in live Teams and call-health overhead. |

## Decision gates

| Evidence from the test tenant | Decision |
|---|---|
| Baseline installs and returns meeting context | Viable UI and context layer in the tested tenant. |
| No supported incoming caption subscription | Caption-only tab approach is unavailable under the current constraints. |
| Only local mic works | The tab cannot collect the full conversation in that scenario. |
| Display capture denied, audio absent or silent | The display-audio path fails on the tested client and surface. |
| Confirmed remote audio requires whole-system sharing or stops on panel close | Limited experiment with source isolation or lifecycle limitations. |
| Confirmed remote audio on authorized Windows desktop meeting tests with acceptable overhead and repeatability | Candidate for further security, isolation and lifecycle validation. |
| App cannot install or load | Installation or localhost blocker. Media feasibility remains open. |

To reconsider the endpoint app, obtain an authorized Windows desktop meeting-side-panel result with a confirmed control phrase, clean negative controls, acceptable measured call health, and repeatable source/lifecycle results. A positive result applies to the recorded client build and test surface.
