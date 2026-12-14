import { chromium } from "playwright-core";
const out = process.argv[2];
const b = await chromium.launch();
for (const state of ["a", "b"])
  for (const lang of ["pt-BR", "en"])
    for (const w of [1440, 390])
      for (const theme of ["light", "dark"]) {
        const ctx = await b.newContext({
          viewport: { width: w, height: w === 390 ? 844 : 900 },
          colorScheme: theme as "light" | "dark",
          deviceScaleFactor: 2,
        });
        const p = await ctx.newPage();
        const errs: string[] = [];
        p.on("pageerror", (e) => errs.push(String(e)));
        await p.goto(
          `http://127.0.0.1:5899/zz-preview/ssh.html?state=${state}&lang=${lang}&theme=${theme}`,
        );
        try {
          await p.waitForSelector("[data-slot=host-guard-card]", {
            timeout: 30000,
          });
        } catch {
          console.log(
            "FAIL",
            state,
            lang,
            w,
            theme,
            errs.join(" | ").slice(0, 500),
          );
        }
        await p.waitForTimeout(500);
        const el = await p.$("[data-slot=host-guard-card]");
        await (el ?? p).screenshot({
          path: `${out}/ssh-${state}-${w}-${theme === "light" ? "claro" : "escuro"}-${lang === "en" ? "en" : "pt"}.png`,
        });
        await ctx.close();
      }
await b.close();
