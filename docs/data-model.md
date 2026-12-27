# Data model

The bridge uses `voice.sqlite` for preferences, contacts, expected calls, speaking profiles and call history. `phone-system.sqlite` holds the installed phone configuration and its draft. `access.sqlite` holds access verifiers and client scopes. Each database has an application ID and a schema version. An upgrade runs in a transaction and refuses an unrecognised schema before changing its records. Host tools can still read the old phone configuration while it awaits migration.

This crosswalk uses the record names from the dashboard design. A provider, extension, gateway or line keeps its ID when its display name changes. Versioned phone records reference other records in the same version. The configuration owner is the dashboard administrator unless a different owner is listed.

## Phones and routing

| Record | Storage, fields and defaults | Relationships and deletion |
| --- | --- | --- |
| `phone_server` | Phone store. Records the reserved assistant service number as digits. Host settings supply the device address, listener ports and remote PBX setup. Control and media credentials remain private. | One row per phone version. Gateways and extensions belong to that version. The service number cannot duplicate an extension. |
| `sip_providers` | Phone store. Stable ID, name, adapter, host, IPv4 routing address and port. | An extension can use one provider. Reassign linked extensions before deleting a provider. |
| `extensions` | Phone store. Stable ID, name, number, optional provider and username, password reference and call permissions. | A number is unique within a version. Gateway screening links to the extension ID. Renumbering preserves the extension ID and rewrites legacy numeric route settings. |
| `gateways` | Phone store. Stable ID, name, adapter, endpoint, username, password reference, direction switches and dial format. | Each gateway belongs to the phone server. Multiple gateways can use the same adapter. Removing a gateway removes its line, limits, prices, restrictions and setup confirmation after route references have been resolved. |
| `lines` | Phone store. One line per gateway with a stable ID, optional callback number, optional speaking profile and notification choice. | A line’s ID matches its gateway ID for the supported single-line adapters. Incoming and outgoing routing use this ID. |
| `gateway_limits` | Phone store. Initial and maximum call duration and ring time in seconds, plus simultaneous capacity. | One row per gateway. Initial duration cannot exceed the maximum. The bridge also enforces the system ceiling. |
| `gateway_restrictions` | Phone store. One row per allowed or blocked country code or denied prefix. | Each row belongs to one gateway. An allowed code cannot also appear among blocked countries. System-wide blocks take precedence. |
| `gateway_rates` | Phone store. One price per gateway and canonical prefix. The row preserves the decimal price and projects exact millionths when representable. | Gateway deletion removes its rates. The longest matching prefix supplies the price. A missing match remains distinct from a zero price. |
| `device_setup` | Phone store. Optional confirmation fingerprint for each gateway version. The dashboard calculates manual setup values from the selected phone configuration and host settings. | The fingerprint becomes stale if values used by the device change. Registration is observed separately. |
| `incoming_rules` | Bridge SQL view over stored installed and draft route preferences. Rule ID, line ID, optional schedule and profile IDs, action, numeric phone target, ring time, fallback and expected-call priority. | IDs are derived from the line and schedule. Configuration validation checks the line, schedule and target. A legacy numeric target is resolved to an extension when the rule is used. |
| `screening_overrides` | Phone store. Optional shared, busy or ring action per line. No row uses shared policy. | A ring override requires a same-version extension ID. Removing the extension requires changing its overrides first. |
| `outgoing_policy` | Phone store. Fixed or automatic selection, optional preferred and unpriced line IDs, and an optional default notification connection. | Chosen lines must belong to the same version and support outgoing calls. No selection grants external calling. |
| `schedules` | Bridge SQL view over stored active and draft plans. Stable ID and unique display name. Older inline rules receive deterministic schedule IDs when imported. | Each schedule can be shared by rules on several lines. A schedule in use cannot be removed until its rules have been changed. |
| `schedule_periods` | Bridge SQL views for each schedule’s dated or weekly periods, start and end minutes, and individual weekdays. A full-day period spans 0 through 1440 minutes. | Periods belong to a schedule within the selected active or draft plan. The common resolver checks ranges and rejects equal-priority overlaps. |
| `answering` | Effective bridge settings for screening, a shared screening phone, answer delay, voicemail mode, greeting and recording window. Screening defaults on and voicemail defaults off. | A chosen phone must resolve to a configured extension. Routing previews use the same settings as the call bridge. |
| `transfer_policy` | Effective bridge settings for the target, allowed modes, inbound and outbound preferences, listening and timing. | Transfer requires a configured target, an allowed mode and a suitable call. Renumbering rewrites legacy numeric target settings. |
| `call_policy` | Effective bridge and host settings. External calling defaults off. Duration and concurrency ceilings apply across all lines. | A gateway or extension permission cannot override the global dialling switch, destination checks or confirmation. |
| `blocked_prefixes` | Parsed host policy supplied to the bridge and PBX renderer. Each entry is a dialling prefix. | System-wide prefix blocking precedes gateway selection. Changing a prefix does not affect completed call records. |

## Installation, access and assistants

| Record | Storage, fields and defaults | Relationships and deletion |
| --- | --- | --- |
| `installation` | Bridge preferences and host settings for owner and assistant names, timezone, date display, country code and dialling prefixes. The date display defaults to the browser locale. | One installation. Values apply through the existing preference resolver. |
| `dashboard_access` | Private access store for the dashboard password verifier. Listener binding, port and proxy origin come from the host configuration. Network access is opt-in. | One dashboard administrator. Password changes invalidate the corresponding session credentials. |
| `credentials` | Private phone store rows for SIP passwords and notification credentials. Voice account keys use a private file referenced by ID. PBX and host bootstrap credentials stay in private host configuration. | SIP and notification references are scoped by owner and purpose. Replaced values are cleared when no active or staged record uses them. |
| `mcp_clients` | Private access store. Stable ID, name, token verifier, scopes, optional agent link and revocation time. | Revocation takes effect independently of phone configuration versions. A notification connection has no MCP authority by itself. |
| `bridge_policy` | Effective bridge and host settings for question timeout, event wait, context limit and listener address. | One shared policy. The bridge applies its limits to every connected client. |
| `assistants` | Bridge speaking-profile table with stable ID, name, voice preset, optional agent and event recipient, language policy, enabled switch and shared selection. | A profile can be selected by several routes or lines. Remove assignments before disabling or deleting an in-use profile. |
| `greetings` | Bridge rows per profile with direction, language, optional situation and opening text. | Deleting a profile removes its greetings. |
| `disclosures` | Bridge row per profile with an independent enable switch and text for each direction. | The policy belongs to one profile and is deleted with it. |
| `agent_connections` | Versioned phone store. Stable ID, name, adapter, private URL and authentication references, subscribed events, transcript permission and timeout. | Lines and outgoing policy can select an event recipient. A speaking profile refers to the connection by ID. Delivery resolves one recipient and honours its current subscriptions and availability. |
| `voice_providers` | Bridge voice account table. Stable ID, name, adapter, mock or live mode, private API-key reference and cost rates in millionths of USD. | An account can supply several presets. Remove or reassign its presets before deleting it. |
| `voice_presets` | Bridge table for the named model, voice, language hint, interruption behaviour and greeting delay on an account. | A preset can supply several assistants. Reassign dependent assistants before deleting it. |
| `instructions` | Private bridge content rows for each profile and instruction category. Legacy instructions still resolve through the bridge’s file and document preferences. | Profile instructions are removed with the profile. A call receives only its permitted instructions and context. |
| `update_policy` | Host release channel and release checks. New installations use stable. Automatic installation is off. | One channel selection per installation. Checking a release does not install it. |
| `update_checks` | Bridge update result plus the host’s latest result file. Each result contains channel, current build, available build, revision and check time. | The dashboard picks the applicable latest observation. A result is informational and can be replaced by the next check. |
| `config_versions` | Phone store. Stable version ID, optional base version, timestamps and active, draft or superseded state. Pending environment preferences have their own managed deployment record. | At most one active and one draft phone version. Replaced drafts with installation attempts are retained as superseded. Other discarded drafts are removed. Publishing retains the prior active version as superseded. |
| `apply_results` | Phone store. Host application results linked to the version with attempt number, result and time. | A successful host application promotes the draft. A failed application leaves the previous active version and draft available. PBX registration is observed separately. |

## Contacts and expected calls

| Record | Storage, fields and defaults | Relationships and deletion |
| --- | --- | --- |
| `contacts` | Bridge directory. Stable ID, person or business, name, optional notes and greeting preference. | Each managed contact owns its phone numbers. An unknown caller stays a call history record until explicitly added. |
| `contact_numbers` | Bridge directory. One normalized number and optional label or note per entry. Number-specific trusted and owner access is stored separately. | Removing or changing a number removes its privileged access. A replacement cannot inherit trusted or owner access. |
| `contact_suggestions` | Bridge directory. Call-linked suggestion with proposed names or notes and review status. | An administrator can accept or dismiss a suggestion. A suggestion never grants authority. |
| `expected_calls` | Bridge callback requests with a source, optional contact, objective, matching phrase, bounded context, deadline, status, revision and optional active claimant. The initial window is 72 hours. | Automated requests retain their original call ID and approved number. Handled or cancelled requests stop matching. A claim is exclusive. |
| `expected_numbers` | Bridge table of approved normalized numbers for each request. | A contact request requires both its approved snapshot and current number ownership. Removed numbers stop matching. New numbers require renewed approval. |

## History and live state

| Record | Storage, fields and defaults | Relationships and deletion |
| --- | --- | --- |
| `calls` | Bridge history metadata with direction, status, original number, line ID, timestamps and a typed decision snapshot. A compatibility view assembles the retained record. | The decision stores IDs and names at call time. Renaming or removing a configuration record cannot change it. Deleting a call cascades to its linked history. |
| `call_legs` | Bridge rows for outbound dials, phone-first rings and transfer attempts. Stores the recorded target, mode, status and timing. | A leg belongs to one call. A PBX result that cannot be observed is recorded as unobserved. |
| `call_events` | Bridge rows with a call-local sequence, UTC time, event type, status and reason code. | Events belong to one call. A linked leg, when available, must belong to the same call. |
| `call_content` | Private bridge row for each call’s objective, instructions, approved context, notes, summary, follow-ups, transfer message and derived transcript export. | Private content can be removed independently from the call’s durable metadata. |
| `transcript_entries` | Private bridge rows ordered by sequence within a call, with time, speaker and text. Keypad values are redacted on disk. | Rows belong to one call. Private-content expiry removes them with the derived export. Audio stays in memory. |
| `questions` | Private bridge rows with call ID, operator question, urgency, status, reply and timestamps. Older orphaned questions are kept separately for migration compatibility. | An operator reply requires the originating call. Questions expire with private content or are removed with the call. |
| `deliveries` | Bridge outcome rows with event, recipient ID, attempt timestamp, result, HTTP status and transcript-inclusion flag. | The event must belong to the same call. Payloads, URLs and secrets stay out of delivery history. |
| `call_costs` | Bridge rows for carrier time, voice time and voice text items. Stores the applied prefix, rate, currency and amount. An unknown rate remains null. | Estimates belong to the call and survive configuration changes. |
| `retention_policy` | Bridge singleton with optional history and private-content periods in days. Neither automatically expires until the owner selects a period. | Private content may expire earlier than metadata. Original import sources are outside this policy. |
| `live_status` | Calculated dashboard view over active calls, current PBX registration and endpoint channel observations. | The latest available sample supplies observation time and live capacity. Session sockets, audio buffers and channel IDs remain in process memory. |
