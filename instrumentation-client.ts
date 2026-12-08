import { z } from "zod";

// Disable Zod v4's JIT `Function("")` probe in the browser so strict CSP
// (without `'unsafe-eval'`) never emits `script-src:eval` violations.
z.config({ jitless: true });
