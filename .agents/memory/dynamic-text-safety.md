---
name: Dynamic text safety
description: Avoid lost-child React failures when external tools rewrite frequently updated text.
---

Keep changing or conditional status text inside stable elements instead of mixing removable text nodes with element siblings. Prefer the app's native Italian/English switch and opt the interface out of automatic DOM translation.

**Why:** A production console trace identified a `removeChild` NotFoundError in the simulations panel. A DOM-level regression reproduced that failure by replacing text nodes with translator-style wrappers; stable text containers survived the same replacements and polling updates. The specific external tool responsible on the user's browser was not established.

**How to apply:** Apply this pattern to frequently refreshed status lines. Do not suppress DOM errors globally or patch Node prototypes: reproduce the affected update and fix its ownership boundaries instead.
