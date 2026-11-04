---
name: Five Brains evaluation cadence
description: Keep successful-assessment refresh aligned with signal expiry without accelerating failed broker retries.
---

A successful Five Brains assessment must be rebuilt once it expires before another cycle uses it. Its trading validity must not be extended just to keep the card green. Failed assessments retain their slower retry interval.

**Why:** The previous sixty-second evaluation schedule and five-second signal validity produced an artificial waiting period even after a successful evaluation. Accelerating failed assessments too would worsen genuine MT5 timeouts.

**How to apply:** Keep successful refresh and failure backoff separate. An expired decision never authorizes a new entry, and actual missing inputs must remain visible as unavailable rather than being disguised as routine refresh.
