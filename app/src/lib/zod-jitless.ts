import { z } from "zod";

/**
 * Zod compiles its object validators with `new Function`, which a Content-Security-Policy without
 * `'unsafe-eval'` refuses (#407). Its own `jitless` mode is for exactly this ("useful in
 * environments that disallow eval"): the same validation, interpreted rather than compiled.
 *
 * A module of its own, imported by `main.tsx` and `router.tsx` before anything else: setting the flag
 * inside `main` was too late, because the router builds its search schemas while the module graph
 * loads.
 */
z.config({ jitless: true });
