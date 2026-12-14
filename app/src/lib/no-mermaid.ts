/**
 * What the diagram chunk is replaced with (#407).
 *
 * Streamdown carries a mermaid renderer for ```mermaid fences, and that chunk brings its own copy of
 * Zod — which builds validators with `new Function`. Keeping it would force `'unsafe-eval'` on the
 * whole page, and the chat draws text a model wrote from content the web can shape: the one place
 * where an injected string becomes code that runs. The product draws no diagrams, so
 * `vite.config.ts` resolves the renderer here and `markdown.tsx` draws a mermaid fence as code.
 */
export function Mermaid() {
  return null;
}

export default Mermaid;
