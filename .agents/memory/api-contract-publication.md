---
name: API contract publication
description: Avoid mixed frontend/backend publications and silent loss of qualification metadata at JSON response boundaries.
---

Publish only after contract generation and the complete backend/frontend build are coherent. A successful database report and an updated public frontend bundle do not establish that the authenticated HTTP response carries the same qualification metadata.

**Why:** Native MT5 clock qualification was correctly persisted, but an intermediate published response schema stripped the newly added optional clock fields. The owner-facing read path then rejected the qualified candles, while the frontend misleadingly described the report as older than clock alignment. Zod object parsing can strip unknown fields without raising an error.

**How to apply:** Assert round-trip preservation of new proof fields at both POST and subsequent GET serialization boundaries, not just in storage or simulated UI tests. Compare the saved report with the actual owner-facing response when production disagrees with development. Do not treat a successful build status or frontend marker as proof of the whole deployment. When stored broker proof is already qualified, fix and publish the complete site before asking the user to reverify or update the Windows bridge.
