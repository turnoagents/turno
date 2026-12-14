import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
const [file, mode, ...a] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage();
const src = "data:image/png;base64," + readFileSync(file!).toString("base64");
const out = await p.evaluate(
  async ([src, mode, a]: any) => {
    const i = new Image();
    i.src = src;
    await i.decode();
    const c = document.createElement("canvas");
    if (mode === "pix") {
      c.width = i.width;
      c.height = i.height;
      const g = c.getContext("2d")!;
      g.drawImage(i, 0, 0);
      return a
        .map((s: string) => {
          const [x, y] = s.split(",").map(Number);
          const d = g.getImageData(x!, y!, 1, 1).data;
          return (
            s +
            " #" +
            [d[0], d[1], d[2]]
              .map((v) => v!.toString(16).padStart(2, "0"))
              .join("")
          );
        })
        .join("\n");
    }
    const [x, y, w, h, k] = a.map(Number);
    c.width = w * k;
    c.height = h * k;
    c.getContext("2d")!.drawImage(i, x, y, w, h, 0, 0, w * k, h * k);
    return c.toDataURL();
  },
  [src, mode, a] as any,
);
if (mode === "pix") console.log(out);
else
  writeFileSync(
    "/tmp/crop.png",
    Buffer.from((out as string).split(",")[1]!, "base64"),
  );
await b.close();
