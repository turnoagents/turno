/** Junta imagens lado a lado. uso: bun e2e/zz-junta.ts saida.png x,y,w,h|- img... (NÃO VAI PARA O GIT) */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
const [out, crop, ...files] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 2400, height: 1200 } });
const c = crop === "-" ? null : crop!.split(",").map(Number);
await p.setContent(
  `<body style="margin:0;background:#f0f;display:inline-flex;gap:10px;align-items:flex-start">${files
    .map((f) => {
      const s = `data:image/png;base64,${readFileSync(f).toString("base64")}`;
      return c
        ? `<div style="width:${c[2]}px;height:${c[3]}px;overflow:hidden"><img src="${s}" style="margin:-${c[1]}px 0 0 -${c[0]}px"></div>`
        : `<img src="${s}">`;
    })
    .join("")}</body>`,
);
await p.waitForTimeout(300);
await p.locator("body").screenshot({ path: out });
await b.close();
