---
name: Axi MT5 integration boundary
description: Safety and architecture rules for the future Axi Select and MetaTrader 5 connection.
---

Transport recovery must never authorize another broker submission after an
uncertain effect, lost ACK or restart. Late outcomes are reconciliation
evidence, not fresh market evidence.

**Why:** The user approved correcting the outbound protocol separately from
strategies, Risk Brain, exposure limits, polling frequency and the LIVE block.
An acknowledgement failure must not become an execution retry.

**How to apply:** Preserve the persistent order journal, collect and deduplicate
the same outcome, and reconcile uncertain effects with MT5. Keep publication
and the Windows bridge upgrade coordinated and explicitly approved.

Run an external Windows-side bridge on a local Windows PC or a full Windows VPS, not on the built-in MetaTrader/MQL5 virtual-hosting service.

**Why:** MetaTrader virtual hosting migrates charts, indicators and Expert Advisors rather than providing a general Windows environment for the bridge. Its official migration documentation also says automated trading is always permitted on the virtual platform regardless of the local toggle; migration can therefore undermine a user's expectation of read-only testing.

**How to apply:** Do not recommend buying the in-terminal hosting offer to solve bridge connectivity or migrate an EA during read-only qualification. A local PC is sufficient for initial checks if it remains awake, online and running MT5. If uninterrupted hosting is later needed, select an environment that actually supports the separate bridge service. Reference: https://www.metatrader5.com/en/terminal/help/virtual_hosting/virtual_hosting_migration

The user wants BERTO's trial orders on the Axi DEMO account, with reports also in the platform, not just internal virtual buys.

The user reiterated: “voglio che berto se è collegato ad axi in demo inizi a
tradare simulazioni per verificare la bontà del suo programma”.
An idle connection, evaluations without orders and a static MOCK portfolio do
not fulfill this goal.

**Why:** The requested test is execution of the strategy, not a demonstration
of the interface or just access to broker data.

**How to apply:** Treat connected-and-ready DEMO operation plus broker-confirmed
platform reporting as the acceptance target. Do not describe the strategy as
running until runtime evidence establishes that its authorized loop is active.

The user specified the next LIVE-control work: “collegare la possibilita di passaggio a live solo dopo mia autorizzazione con un comando specifico nella pagina preferenze”.

**Why:** The user explicitly requires personal authorization and named Preferenze as the location of that command.

**How to apply:** Place the dedicated LIVE-authorization command in Preferenze, not merely on the strategy comparison or operating-mode page. A DEMO permission, publication, bridge update, or account switch must never count as this authorization.

The intended LIVE architecture is for each approved bot to execute inside its designated Axi-connected MT4 or MT5 terminal. The platform consolidates selected bots' broker-confirmed status and performance, and relays bot-scoped ON/OFF and manually confirmed position-close commands. OFF cancels that bot's pending orders and blocks new entries while existing positions continue to receive stop, take-profit and trailing management; manual closure is separate and leaves the bot paused. When the user asks to go LIVE, re-present this architecture and consider only bots they select as best-performing after DEMO testing and explicitly authorize for LIVE.

**Why:** The user explicitly requested this architecture and said LIVE should include only DEMO-tested bots chosen as the most performant and personally authorized.

**How to apply:** DEMO results alone never authorize LIVE. Verify recorded DEMO performance, obtain an explicit per-bot LIVE authorization, and show broker-confirmed command outcomes. Do not silently include unselected bots or make OFF close open positions.

**Why:** The user selected “Sul conto Axi DEMO” and added “ma con report anche sulla mia piattaforma”.

**How to apply:** Prepare DEMO order capability and broker-confirmed reporting together, keeping initial submission disabled until the existing safety checks pass. Do not present internal virtual results as this requested trial.

The connection must retain its configuration across PC shutdowns and reconnect after restart. Do not use a temporary Cloudflare tunnel that requires replacing the address each time.

**Why:** The user explicitly rejected repeating the connection setup after switching the PC off.

**How to apply:** Prefer a persistent configuration and automatic reconnect. Explain that stable configuration does not make an offline PC available. Distinguish software verification from actual Windows installation and native broker verification.

The user normally keeps the Windows bridge client running continuously. Coordinate updates as a temporary pause, not a routine shutdown.

**Why:** The user said they always leave the client open; downtime interrupts the authorized Axi DEMO path.

**How to apply:** For an approved update, confirm BERTO is PAUSED and broker actions are resolved, stop only the bridge client, update and verify its release, and leave the strategy paused until the user explicitly resumes it.

A live bridge heartbeat and verified DEMO account do not prove MT5 order permission. Verify the terminal-wide and account-level automated-trading flags separately before calling broker execution ready.

**Why:** Axi DEMO order attempts were rejected for disabled automated trading even while the paired bridge remained online and bound to the intended MT5 account.

**How to apply:** Keep connection/data readiness distinct from execution readiness; after the permission is changed, confirm fresh terminal evidence before assuming the bot can place orders.

For Axi MT5 DEMO credential recovery, prefer viewing existing account details in the current client portal before proposing a password reset.

**Why:** A reset can disrupt the already-connected PC. Axi's official DEMO login guide, checked on 2026-10-08, describes account-number/password/server lookup, but the user's actual MT5 DEMO dialog showed only account number, server and platform downloads. Documentation is not proof that this tenant exposes the password. Legacy-portal details and LIVE-account emails must not be assumed to describe that DEMO.

**How to apply:** Check the current Axi guide and use https://my.axi.com/ for read-only account-detail lookup, verifying the actual visible controls before promising password recovery without a reset. Let the user handle credentials locally, without sharing emails or passwords in chat. Reference: https://help.axi.com/en-US/axiv2--axicorp-prod/article/AJ8nDQz7-how-do-i-log-into-my-demo-account

The stable bridge must support changing networks, providers and public IP addresses without requiring reconfiguration.

**Why:** The user explicitly raised using different connections at home and work.

**How to apply:** Design the new outbound transport around authenticated device identity rather than a fixed residential IP. Do not weaken the existing inbound heartbeat IP allowlist to retrofit this requirement.

The legacy MT5 heartbeat may bypass the user session only when its dedicated bridge key and source-IP allowlist both pass. A stable outbound transport has separate, pairing-derived device authentication for enrollment and read-command polling/results; it does not bypass authentication on user-facing broker reads.

**Why:** A Windows/VPS bridge cannot carry a browser Clerk session. Changing networks rules out a residential-IP identity for outbound clients, but widening a bypass to unauthenticated broker reads would expose account and market data.

**How to apply:** Leave the legacy heartbeat's IP checks intact. Only the dedicated authenticated device transport runs before the browser-session guard. Mount pairing-code creation, owner status and ordinary broker reads after user authentication; test route order, not only isolated routers.

Owner-initiated native qualification is a separate, owner-scoped flow, not a reason to relax the legacy broker-read key and network restrictions.

**Why:** The paired Windows device must support changing networks, while its owner needs to see read evidence in the authenticated app without exposing server credentials in the browser.

**How to apply:** Derive the selected device on the server, verify ownership before native reads and report access, and retain the legacy broker-read guards. A successful DEMO account/candle check proves reads at that time only; it does not authorize orders or qualify strategy performance.

Use durable request/result storage for the outbound bridge rather than assuming a persistent socket or a single server process.

**Why:** The platform's hosting can replace or scale API workers while the Windows client is connected; process-local queues would lose the association between a requested read and its result.

**How to apply:** Enrollment and read results must survive process replacement. Reconnect must retain the device identity, enforce command expiry and reject result replay. This does not authorize broker orders.

For Berto performance measurement, a native candle's timestamp is its opening time, not proof of the touch's exact time. Keep setup confirmation and trailing updates on closed native M1 boundaries, while sourcing actual entry and exit prices from chronological executable bid/ask history.

**Why:** OHLC data does not reveal intraminute event order. Treating a candle opening as the touch instant, or updating a closed-M1 trailing rule on each quote, can manufacture early fills and change the strategy being measured.

**How to apply:** A same-minute fill needs ordered executable evidence establishing touch before breakout; OHLC alone cannot establish this. Reject lookahead and incomplete timelines, and never substitute a theoretical stop price for an evidenced executable exit. Monetary P&L also requires a verified contract point value; a US500 price point must not be assumed to equal one USD per lot.

Axi server time follows New York's daylight-saving calendar: UTC+2 in New York standard time, UTC+3 in New York summer time. Italian time follows Europe/Rome independently. Evaluate both rules at each event date, not with today's offset or a fixed Axi-versus-Italy difference.

**Why:** The user said “tieni presente orarilegali e solari italiani ed esteri”. Real DEMO M1 reads on 2026-10-06 encoded Axi wall time as a UTC-labelled epoch, creating future-dated candles. Market Watch showed one hour ahead of the Rome PC clock. Axi confirms its NY-based rule: https://help.axi.com/en-US/axiv2--axicorp-prod/article/4kneZoa_-what-are-the-trading-hours-for-forex-pairs-and-cfds .

**How to apply:** Keep canonical market instants in UTC and display Axi and Italian clocks separately. Correct only the known legacy Axi time basis; explicitly UTC-native data must never be converted twice. Reject ambiguous/nonexistent broker wall times and future/unclosed M1 bars rather than guessing. A change in display zone does not authorize shifting BERTO's Italian session rules, enabling orders, or treating OHLC as executable evidence.

During remote Windows setup, verify both the bridge folder and the running MT5 executable's actual location on the current PC. Neither an earlier screenshot nor a proposed default path proves the installation location.

**Why:** Reusing an older screenshot's absolute path led to a missing-path error in a later Windows session. The work PC's MT5 was also installed under user AppData/Roaming rather than the bridge's proposed Program Files path. A missing executable path is not evidence of a wrong account or password.

**How to apply:** Confirm the current extracted folder and adjacent Python files before launch. For MT5, locate the executable of the actual running terminal before configuring its path. Obtain full paths from the current Explorer window; do not assume a Windows profile, infer them from display-name breadcrumbs, or reinstall MT5 merely because a proposed default is absent.

An account-ID mismatch during hidden console entry does not by itself establish that Python is reading the wrong MT5 session.

**Why:** Repeated hidden-entry attempts failed even though a separate native read, in the same launch context, was confirmed by the user to match the visible DEMO account. The precise input discrepancy was not established.

**How to apply:** Check native identity locally using the same Python interpreter and Windows launch context before changing terminals or accounts. If the native identity matches, allow the user to verify the numeric account ID visibly on their own PC while retaining exact account matching and DEMO validation. Keep pairing codes and credentials hidden, and do not request account numbers in chat.