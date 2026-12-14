import { chromium } from "playwright-core";
const out = process.argv[2];
const b = await chromium.launch();
for (const state of ["off", "dialog", "refused", "on", "att"])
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
        const s = state === "dialog" || state === "refused" ? "off" : state;
        await p.goto(
          `http://127.0.0.1:5899/zz-preview/wa.html?state=${s}&lang=${lang}&theme=${theme}`,
        );
        try {
          await p.waitForSelector("text=/WhatsApp/", { timeout: 30000 });
          await p.waitForTimeout(800);
          if (state === "dialog" || state === "refused") {
            await p
              .getByRole("button", {
                name: lang === "en" ? "Connect" : "Conectar",
              })
              .first()
              .click();
            await p.waitForSelector("[role=dialog]");
            await p.waitForTimeout(600);
            if (state === "refused") {
              await p
                .locator("input[type=password]")
                .fill("meta-agent-key-0123456789");
              await p.keyboard.press("Enter");
              await p.waitForTimeout(800);
            }
          }
        } catch (e) {
          console.log(
            "FAIL",
            state,
            lang,
            w,
            theme,
            String(e).slice(0, 200),
            errs.join("|").slice(0, 300),
          );
        }
        await p.screenshot({
          path: `${out}/${state}-${w}-${theme === "light" ? "claro" : "escuro"}-${lang === "en" ? "en" : "pt"}.png`,
        });
        await ctx.close();
      }
await b.close();
