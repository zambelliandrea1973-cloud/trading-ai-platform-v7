---
name: Windows security prompts
description: How to gather evidence for the security block during this project's bridge setup.
---

The user reports that the Windows security block encountered when launching the bridge cannot be captured in a screenshot. Do not ask for another screenshot of that block; ask for its text instead.

**Why:** The user explicitly reminded us that this had already occurred in earlier conversations. The exact alert text was not available in the preserved context, so the security mechanism must not be guessed.

**How to apply:** Request the main sentence of the alert in text. Identify the actual protection before giving instructions; do not disable Windows security protections as a generic workaround.

The user identified the alert as “controllo inteliggente delle app ha bloccato un file che potrebbe essere non sicuro”.

**Why:** This identifies Smart App Control, not a generic SmartScreen prompt.

**How to apply:** Do not give SmartScreen-specific “More info / Run anyway” instructions. Keep security protections enabled; a direct Python invocation can be tried without changing protection settings, but do not promise it will work.
