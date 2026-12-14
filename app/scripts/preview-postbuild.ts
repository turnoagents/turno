import { copyFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The site embeds the preview at its folder root. Vite names the output after its HTML input, so
 * make the entry the folder's `index.html` and keep the readable name as a duplicate.
 */
const out = join(import.meta.dir, "..", "dist-preview");
copyFileSync(join(out, "preview.html"), join(out, "index.html"));
