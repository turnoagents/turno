# Vendored brand marks

Vendored rather than fetched, because the setup window draws before it has any network guarantee.
Most come from [`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons), MIT licensed.
Where that set has none, the mark is the vendor's own published artwork, taken from the project's
own repository:

| File | Source |
| --- | --- |
| `ag2.svg` | [`ag2ai/ag2`](https://github.com/ag2ai/ag2) `website/static/img/favicon-dark.svg`, verbatim apart from a `<title>` |
| `agno.svg` | [`agno-agi/docs`](https://github.com/agno-agi/docs) `favicon.png`, embedded unchanged in an SVG |
| `commandcode.svg` | Command Code's own logomark, `symbol.svg` from [commandcode.ai/brand](https://commandcode.ai/brand) (downloaded 2026-11-28), verbatim apart from a `<title>` and `1em` sizing. Kept in its published two colours — black tile, white knot — because the tile is part of the mark (#544) |
| `langgraph.svg` | LangChain's own symbol, `LangChain_Symbol_Black.svg` from the brand pack on [langchain.com/brand-assets](https://www.langchain.com/brand-assets) (downloaded 2026-11-09), verbatim apart from a `<title>`. Named for the harness id it belongs to |
| `langroid.svg` | [`langroid/langroid`](https://github.com/langroid/langroid) `public/logo_light.png`, scaled to 128 px and embedded in an SVG |
| `unbiased.svg` | Unbiased AI's own icon, as served at `platform.unbiased.ai/logos/unbiased-icon.svg` and supplied by Unbiased AI for this row, verbatim apart from a `<title>` and `1em` sizing |

`microsoft.svg` is Microsoft's four-square logo at its published colours (`#f25022 #7fba00 #00a4ef #ffb900`),
the one Microsoft's sign-in guidelines name for a "Sign in with Microsoft" button; the Microsoft 365, Teams and
Outlook marks are products and do not stand in for it.

Google has two from that set. `google.svg` is the single-colour G the model rows use.
`google-color.svg` is the standard colour G, and it is the one that goes beside a sign-in: Google's
sign-in guidelines allow no other G on a "Sign in with" button, so the desktop's Google row uses it.

The two PNGs sit inside an SVG wrapper only so every mark is one file type: both apps resolve a
mark by globbing `*.svg`, and a second extension would mean a second rule in each.

Each of these carries a `<title>` naming the product, as every lobehub mark already does, because
the linter rejects an SVG without one.

Renamed to the harness or provider id they belong to, so a row finds its mark by its own id and
there is no second mapping to keep in step.

Each mark is its owner's trademark, used to identify that product in a picker and for nothing else.
**Nothing here is invented.** A brand that publishes no mark shows its name alone. A monogram we
drew would read as the vendor's own, which is the thing a trademark holder actually objects to.

**Exception in the model picker (CEO, 21/11, #372).** The picker's list, its account column and its chip
draw a neutral circle with the maker's first letter where no mark is vendored, never an empty box. That
letter is not a logo and stands in for none. Every other surface keeps the rule above. The names that
shows (`vendorName` in `app/src/components/channels/conversation-model-menu.tsx`) are the ones to keep
in step with the catalogue. Whether this exception stays is open for the Atlas and the CEO to decide.

Every row shows its name whether or not it has a mark. The mark sits beside the name and never
replaces it.

## Connector marks

The apps a person connects in Connections, and the steps a Bot takes in them, draw the same marks
from this directory:

| File | Product |
| --- | --- |
| `airtable.svg` | Airtable |
| `asana.svg` | Asana |
| `confluence.svg` | Confluence |
| `discord.svg` | Discord |
| `dropbox.svg` | Dropbox |
| `figma.svg` | Figma |
| `gmail.svg` | Gmail |
| `github.svg` | GitHub |
| `google-calendar.svg` | Google Calendar |
| `google-docs.svg` | Google Docs |
| `google-drive.svg` | Google Drive |
| `google-sheets.svg` | Google Sheets |
| `google-slides.svg` | Google Slides |
| `hubspot.svg` | HubSpot |
| `jira.svg` | Jira |
| `linear.svg` | Linear |
| `microsoft-outlook.svg` | Microsoft Outlook |
| `notion.svg` | Notion |
| `salesforce.svg` | Salesforce |
| `slack.svg` | Slack |
| `stripe.svg` | Stripe |
| `telegram.svg` | Telegram |
| `trello.svg` | Trello |
| `whatsapp.svg` | WhatsApp |

Twenty-one of the twenty-five are the drawings published by [Simple Icons](https://simpleicons.org) 12.4.0,
whose icon files are CC0 1.0. Only the drawing is licensed there; each mark remains its owner's
trademark and is used to identify that product in a picker and beside a step, for nothing else. The
fill colour is the brand hex Simple Icons publishes in the same version's metadata. Slack, Microsoft
Teams, Microsoft Outlook and Salesforce were in 12.4.0 and are not in later releases, so this set is
pinned to that version rather than tracking `latest`.

### Marks for the sites a source is from (22/11/2026, #457)

Six marks were added so a citation can show the site it came from: the logos the CEO's reference
carries are `web.dev`, `developer.mozilla.org`, `1password.com`, `developer.apple.com`, `auth0.com`,
`docs.github.com`, `help.okta.com` and `en.wikipedia.org`, and `shared/marks` had none of them.

| File | Source | Licence of the file | Brand page |
| --- | --- | --- | --- |
| `apple.svg` | [Simple Icons](https://simpleicons.org) 12.4.0, `apple.svg` | CC0 1.0 (the drawing; the mark is Apple's) | Apple publishes no general logo download; used only to identify the site beside its domain |
| `wikipedia.svg` | Simple Icons 12.4.0, `wikipedia.svg` | CC0 1.0 | [Wikimedia Foundation trademark policy](https://foundation.wikimedia.org/wiki/Policy:Trademark_policy): a mark used to identify the project is allowed |
| `1password.svg` | Simple Icons 12.4.0, `1password.svg` | CC0 1.0 | [1password.com/brand](https://1password.com/brand) — nominative use beside the domain only |
| `auth0.svg` | Simple Icons 12.4.0, `auth0.svg` | CC0 1.0 | Okta's brand page governs it; nominative use beside the domain only |
| `okta.svg` | Simple Icons 12.4.0, `okta.svg` | CC0 1.0 | [okta.com/brand](https://www.okta.com/brand/) — nominative use beside the domain only |
| `mdnwebdocs.svg` | Simple Icons 12.4.0, `mdnwebdocs.svg` | CC0 1.0 | [MDN's own logo guidance](https://developer.mozilla.org/en-US/docs/MDN/Community/MDN_branding): the logo identifies MDN Web Docs |

Each file is the Simple Icons drawing unchanged apart from `<title>`, `1em` sizing, and the `fill` set
to the brand hex that version's metadata publishes — the same treatment as the connector marks above.
The six join the 279 already here.

`apple.svg`, `wikipedia.svg` and `mdnwebdocs.svg` are fixed near-black one-colour drawings, so
`app/scripts/marks-dark.ts` writes their white versions (`-dark.svg`) as it does for the others. The
three with a colour of their own keep it in both themes, on the tile `BrandMark` gives them.

### Official artwork instead of Simple Icons (12/11/2026)

Three connector marks are not the Simple Icons drawing. Each is the owner's own artwork; the file
only adds `<title>`, `1em` sizing and a `viewBox` where the source had none, and the WhatsApp
class-based fill was written as an attribute so two inlined marks cannot clash. Shape and colour are
unchanged.

| File | Source | Licence of the file | What the brand's own page requires (read 12/11/2026) |
| --- | --- | --- | --- |
| `whatsapp.svg` | WhatsApp Brand Resource Center pack, `01_Glyph/01_Digital RGB/03_SVG/Digital_Glyph_Green_RGB_2026.svg`, downloaded 12/11/2026 from [about.meta.com/brand/resources/whatsapp](https://about.meta.com/brand/resources/whatsapp/) | Meta's pack, used under its Guidelines (downloading it means accepting them) | Use only the logos from the Brand Resource Center, never ones from elsewhere. Do not modify the design or colours; scaling is allowed as long as the logo is not the most prominent thing on the page. Never use the logo in place of the word "WhatsApp" in a sentence; write the word in the surrounding font. Do not combine it with other words or images into a new mark. |
| `google-drive.svg` | Google Drive icon (2020), four colours, as served by Wikimedia Commons: [File:Google Drive icon (2020).svg](https://commons.wikimedia.org/wiki/File:Google_Drive_icon_(2020).svg) | Commons: public domain (text logo), trademarked | [developers.google.com/drive/api/guides/branding](https://developers.google.com/drive/api/guides/branding) (page dated 2026-11-07): no pre-approval, governed by the Drive API Terms. In an app the logo may be a button that starts an action with Drive, or show that a file is stored in Drive. It may be resized, never otherwise changed. Name it in full ("Google Drive"); an icon used as a button needs a tooltip with the action ("Save to Google Drive"). Credit: "Google Drive is a trademark of Google Inc. Use of this trademark is subject to Google Permissions." |
| `slack.svg` | Slack icon 2019 (four colours, no wordmark), Wikimedia Commons: [File:Slack icon 2019.svg](https://commons.wikimedia.org/wiki/File:Slack_icon_2019.svg) | Commons: public domain (text logo), trademarked | **Not verified.** Slack's own kit could not be reached: [slack.com/media-kit](https://slack.com/media-kit) points to a Brand Center that is gone (`brand.slackhq.com` returns 404, `brand.slack.com` is a suspended workspace). The page says the marks may be used without a legal agreement if the guidelines are followed, and that Slack can change or cancel the permission at any time. The guideline text itself was not readable. |

Not switched to official artwork, or used with a caveat:

| File | State |
| --- | --- |
| `telegram.svg` | Simple Icons drawing, kept. Telegram publishes no brand-guidelines page that could be found. Its [API Terms](https://core.telegram.org/api/terms) (section 2.4) say a developer "must not use the official Telegram logo for your app", and the [Bot Platform Developer ToS](https://telegram.org/tos/bot-developers) forbids branding that impersonates Telegram. Our use is only to identify the integration beside the word "Telegram", never as the Turno app icon, but nobody at Telegram has confirmed that reading. |
| `microsoft-365.svg` | Microsoft 365 logo (2022–present), Microsoft's own artwork with its gradients, unaltered apart from `<title>` and `1em` sizing. Taken from Wikimedia Commons, [File:Microsoft 365 (2022).svg](https://commons.wikimedia.org/wiki/File:Microsoft_365_%282022%29.svg) (Commons: public domain, trademarked; the file credits microsoft365.com), because Microsoft publishes no download for its icons. The [Microsoft Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) say its logos and icons "can never be used without an express license"; there is no licence. **Used under the CEO's decision of 12/11/2026**: strictly nominative, to identify the integration, suggesting no partnership. If Microsoft objects, delete this file and the `microsoft-365` entry in `app/src/lib/connectors/marks.ts`. |
| `microsoft-teams.svg` | Microsoft Teams icon (2025–present), Microsoft's own colour artwork with its gradients, unaltered apart from `<title>` and `1em` sizing. Taken from Wikimedia Commons, [File:Microsoft Office Teams (2025–present).svg](https://commons.wikimedia.org/wiki/File:Microsoft_Office_Teams_(2025%E2%80%93present).svg) (Commons: public domain, trademarked), because Microsoft publishes no download for its icons. The [Microsoft Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) (read 12/11/2026) say Microsoft's logos and icons "can never be used without an express license"; there is no licence. **Used under the CEO's decision of 12/11/2026**: the official logo of every app, including those that ask for written authorisation, strictly nominative (identify the integration, suggest no partnership). The CEO accepted the risk; legal review comes before the first real customer. If Microsoft objects, delete this file and the `microsoft-teams` entries in `app/src/lib/connectors/marks.ts`. |
| `microsoft-sharepoint.svg` | Microsoft SharePoint icon (2025–present), Microsoft's own colour artwork with its gradients, unaltered apart from `<title>` and `1em` sizing (the XML declaration and the fixed pixel size were dropped). Taken from Wikimedia Commons, [File:Microsoft Office SharePoint (2025–present).svg](https://commons.wikimedia.org/wiki/File:Microsoft_Office_SharePoint_(2025%E2%80%93present).svg) (Commons: public domain, trademarked; the file credits microsoft.com/microsoft-365, artist Microsoft, dated 2025-10-01), because Microsoft publishes no download for its icons. The [Microsoft Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) (read 12/11/2026) say Microsoft's logos and icons "can never be used without an express license"; there is no licence. **Used under the CEO's decision of 12/11/2026**: the official logo of every app, including those that ask for written authorisation, strictly nominative (identify the integration, suggest no partnership). The CEO accepted the risk; legal review comes before the first real customer. If Microsoft objects, delete this file and the `microsoft-sharepoint` entries in `app/src/lib/connectors/marks.ts`. |
| `microsoft-onedrive.svg` | Microsoft OneDrive icon (2025–present), Microsoft's own colour artwork with its gradients, unaltered apart from `<title>` and `1em` sizing (the sizing is on the root `<svg>`; the `viewBox` is the file's). Taken from Wikimedia Commons, [File:Microsoft OneDrive Icon (2025 - present).svg](https://commons.wikimedia.org/wiki/File:Microsoft_OneDrive_Icon_(2025_-_present).svg) (Commons: public domain, trademarked; the file credits microsoft.com/microsoft-365, artist Microsoft, dated 2025-10-01), because Microsoft publishes no download for its icons. The [Microsoft Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) (read 12/11/2026) say Microsoft's logos and icons "can never be used without an express license"; there is no licence. **Used under the CEO's decision of 12/11/2026**: the official logo of every app, including those that ask for written authorisation, strictly nominative (identify the integration, suggest no partnership). The CEO accepted the risk; legal review comes before the first real customer. If Microsoft objects, delete this file and the `microsoft-onedrive` entries in `app/src/lib/connectors/marks.ts`. |


All from [`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons) 1.102.0 (MIT, Copyright (c) 2023 LobeHub; the drawing is licensed, the mark belongs to its owner), copied unchanged, colour and shape included, and named by the provider id the server uses. Each is used only to identify that provider beside its name (nominative use).

| File | lobehub source file | Provider |
| --- | --- | --- |
| `openrouter.svg` | `openrouter.svg` | OpenRouter |
| `deepseek.svg` | `deepseek-color.svg` | DeepSeek |
| `opencode.svg` | `opencode.svg` | OpenCode |
| `gemini.svg` | `gemini-color.svg` | Google Gemini |
| `zai.svg` | `zai.svg` | Z.AI |
| `kimi.svg` | `kimi-color.svg` | Kimi (Moonshot) |
| `minimax.svg` | `minimax-color.svg` | MiniMax |
| `qwen.svg` | `qwen-color.svg` | Qwen |
| `alibabacloud.svg` | `alibabacloud.svg` | Alibaba Cloud |
| `arcee.svg` | `arcee.svg` | Arcee |
| `meta.svg` | `meta-color.svg` | Meta |
| `upstage.svg` | `upstage.svg` | Upstage |
| `xiaomimimo.svg` | `xiaomimimo.svg` | Xiaomi MiMo |
| `stepfun.svg` | `stepfun.svg` | StepFun |
| `vercel.svg` | `vercel.svg` | Vercel |
| `mistral.svg` | `mistral-color.svg` | Mistral (#372) |
| `cohere.svg` | `cohere-color.svg` | Cohere (#372) |
| `perplexity.svg` | `perplexity-color.svg` | Perplexity (#372) |
| `groq.svg` | `groq.svg` | Groq (#372) |
| `cerebras.svg` | `cerebras-color.svg` | Cerebras (#372) |
| `together.svg` | `together-color.svg` | Together AI (#372) |
| `ai21.svg` | `ai21.svg` | AI21 Labs (#372) |
| `inception.svg` | `inception.svg` | Inception (#372) |
| `baidu.svg` | `baidu-color.svg` | Baidu (ERNIE) (#372) |
| `bytedance.svg` | `bytedance-color.svg` | ByteDance (Doubao) (#372) |

Added in #372 from the same `@lobehub/icons-static-svg` 1.102.0, copied unchanged, each with its `<title>`.
Moonshot and Zhipu have no file of their own: `moonshot` and `moonshotai` use the Kimi mark (`kimi.svg`),
and `zhipu` / `zhipuai` the Z.AI mark (`zai.svg`), through the aliases in `app/src/lib/accounts/catalogue.ts`.
| `huggingface.svg` | `huggingface-color.svg` | Hugging Face |
| `deepinfra.svg` | `deepinfra-color.svg` | DeepInfra |
| `fireworks.svg` | `fireworks-color.svg` | Fireworks AI |
| `novita.svg` | `novita-color.svg` | Novita AI |
| `nebius.svg` | `nebius.svg` | Nebius |
| `nvidia.svg` | `nvidia-color.svg` | NVIDIA |
| `gmicloud.svg` | `gmicloud.svg` | GMI Cloud |
| `ollama.svg` | `ollama.svg` | Ollama |
| `kilocode.svg` | `kilocode.svg` | Kilo Code |
| `commandcode.svg` | `commandcode.svg` | Command Code |
| `tencent.svg` | `tencent-color.svg` | Tencent |

Not read: each vendor's own brand policy. None was found that forbids nominative use; OpenRouter (openrouter.ai/brand) and DeepSeek have no policy page we could confirm. Providers with no mark here (Ramp Router, Actual) stay on the neutral tile.

The four-colour `google-drive.svg` is Google’s artwork from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Google_Drive_icon_(2020).svg), described there as a public-domain text logo; the trademark remains Google’s. See [Google Drive brand guidelines](https://developers.google.com/workspace/drive/api/guides/branding).

## Connectors added 12/11 (Conexões)

Four marks the Simple Icons set does not carry, added for the ten connectors of the 12/11 delivery.
Each is the vendor's own artwork, used only to identify the integration beside the app's name and
never to suggest a partnership; the sources and licences are in `THIRD_PARTY_NOTICES.md`.

| File | Product | Source |
| --- | --- | --- |
| `bling.svg` | Bling | Bling's own `apple-touch-icon`, embedded unchanged |
| `monday.svg` | monday.com | monday.com's own `apple-touch-icon`, embedded unchanged |
| `pipedrive.svg` | Pipedrive | Pipedrive's own `apple-touch-icon`, embedded unchanged |
| `canva.svg` | Canva | Simple Icons 12.4.0 (CC0), brand hex `#00C4CC` from the same release |

The other six connectors (Gmail, Google Calendar, Google Sheets, GitHub, HubSpot and Linear) are the
Simple Icons drawings listed above. Google's product marks are the ones its guide requires beside the
product name, and this directory's rule already puts the name next to every mark.

## Lote 1 do catálogo de Conexões (12/11/2026)

Setenta marcas de apps que o catálogo passou a oferecer. Cada uma identifica o produto ao lado do nome, e nada mais.

**Simple Icons 16.37.0 (CC0 no desenho, marca do dono) — 33 arquivos.** A cor é a publicada no próprio pacote (`fill` no `<svg>`). Versão nova em relação aos 12.4.0 acima; o conjunto anterior continua fixado naquela versão.

| Arquivo | Produto | Fonte |
| --- | --- | --- |
| `calendly.svg` | Calendly | Simple Icons 16.37.0 (CC0), cor `#006BFF` |
| `fathom.svg` | Fathom | Simple Icons 16.37.0 (CC0), cor `#9187FF` |
| `gitbook.svg` | GitBook | Simple Icons 16.37.0 (CC0), cor `#BBDDE5` |
| `evernote.svg` | Evernote | Simple Icons 16.37.0 (CC0), cor `#00A82D` |
| `clickup.svg` | ClickUp | Simple Icons 16.37.0 (CC0), cor `#7B68EE` |
| `todoist.svg` | Todoist | Simple Icons 16.37.0 (CC0), cor `#E44332` |
| `ticktick.svg` | TickTick | Simple Icons 16.37.0 (CC0), cor `#4772FA` |
| `basecamp.svg` | Basecamp | Simple Icons 16.37.0 (CC0), cor `#1D2D35` |
| `dart.svg` | Dart | Simple Icons 16.37.0 (CC0), cor `#0175C2` |
| `akiflow.svg` | Akiflow | Simple Icons 16.37.0 (CC0), cor `#AF38F9` |
| `atlassian.svg` | Atlassian (Jira e Confluence) | Simple Icons 16.37.0 (CC0), cor `#0052CC` |
| `square.svg` | Square | Simple Icons 16.37.0 (CC0), cor `#3E4348` |
| `brex.svg` | Brex | Simple Icons 16.37.0 (CC0), cor `#212121` |
| `kit.svg` | Kit | Simple Icons 16.37.0 (CC0), cor `#000000` |
| `buffer.svg` | Buffer | Simple Icons 16.37.0 (CC0), cor `#231F20` |
| `semrush.svg` | Semrush | Simple Icons 16.37.0 (CC0), cor `#FF642D` |
| `meta-ads.svg` | Meta Ads | Simple Icons 16.37.0 (CC0), cor `#0467DF` |
| `intercom.svg` | Intercom | Simple Icons 16.37.0 (CC0), cor `#6AFDEF` |
| `helpscout.svg` | Help Scout | Simple Icons 16.37.0 (CC0), cor `#1292EE` |
| `greenhouse.svg` | Greenhouse | Simple Icons 16.37.0 (CC0), cor `#24A47F` |
| `zapier.svg` | Zapier | Simple Icons 16.37.0 (CC0), cor `#FF4F00` |
| `ifttt.svg` | IFTTT | Simple Icons 16.37.0 (CC0), cor `#000000` |
| `mural.svg` | Mural | Simple Icons 16.37.0 (CC0), cor `#FF4B4B` |
| `webflow.svg` | Webflow | Simple Icons 16.37.0 (CC0), cor `#146EF5` |
| `wix.svg` | Wix | Simple Icons 16.37.0 (CC0), cor `#0C6EFC` |
| `excalidraw.svg` | Excalidraw | Simple Icons 16.37.0 (CC0), cor `#6965DB` |
| `cloudinary.svg` | Cloudinary | Simple Icons 16.37.0 (CC0), cor `#3448C5` |
| `hostinger.svg` | Hostinger | Simple Icons 16.37.0 (CC0), cor `#673DE6` |
| `wordpress.svg` | WordPress.com | Simple Icons 16.37.0 (CC0), cor `#21759B` |
| `cloudflare.svg` | Cloudflare | Simple Icons 16.37.0 (CC0), cor `#F38020` |
| `netlify.svg` | Netlify | Simple Icons 16.37.0 (CC0), cor `#00C7B7` |
| `sentry.svg` | Sentry | Simple Icons 16.37.0 (CC0), cor `#362D59` |
| `neon.svg` | Neon | Simple Icons 16.37.0 (CC0), cor `#34D59A` |

**Ícone que o próprio fabricante serve — 37 arquivos.** O Simple Icons não tem estas marcas. Cada arquivo é o `iconUrl` do catálogo de referência, que é o ícone do app ou do site do fabricante. O PNG ou JPEG vai dentro de um SVG com `<title>`, como `agno.svg` e `langroid.svg`. Não há desenho nosso. Uso nominativo: identifica a integração ao lado do nome, sem sugerir parceria. Não conferido visualmente cara a cara com o manual de marca de cada fabricante; antes do primeiro cliente real, conferir o uso de cada uma.

| Arquivo | Produto | Endereço de origem |
| --- | --- | --- |
| `close.svg` | Close | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/7f/a9/a1/7fa9a154-25db-df87-4e7e-532e9be4661a/AppIcon-0-0-1x_U007ephone-0-6-0-85-220.png/512x512bb.jpg |
| `attio.svg` | Attio | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/4f/b8/5d/4fb85d1f-cdcb-578f-ad1e-376174daaa60/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg |
| `folk.svg` | Folk | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/69/d2/d1/69d2d138-46bf-eb1f-ff76-1cae782f8d10/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg |
| `affinity.svg` | Affinity | https://cdn.prod.website-files.com/69e63af550c7ba21cdac9029/6a4bc0ce05a6646b5e61fbd1_Light.png |
| `highlevel.svg` | HighLevel | https://storage.googleapis.com/msgsndr/knES3eSWYIsc5YSZ3YLl/media/62b48689c85eccb36ca941fc.png |
| `instantly.svg` | Instantly | https://avatars.githubusercontent.com/u/218805310?s=256&v=4 |
| `lemlist.svg` | lemlist | https://www.lemlist.com/favicon.ico |
| `apollo.svg` | Apollo.io | https://www.apollo.io/apple-icon.png |
| `amplemarket.svg` | Amplemarket | https://cdn.prod.website-files.com/6350808bc45bd0c902af10e6/6703a3a5c41d8b7f3d96c0ce_am-webclip-256.png |
| `superhuman.svg` | Superhuman Mail | https://superhumanstatic.com/super-funnel/main/public/images/v4/favicons/superhuman-apple-touch-icon.png |
| `fastmail.svg` | Fastmail | https://www.fastmail.com/apple-touch-icon.png |
| `fireflies.svg` | Fireflies.ai | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/9c/f8/a6/9cf8a6d8-e782-75a0-40b5-6a7e24e49f88/AppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg |
| `otter.svg` | Otter | https://cdn.prod.website-files.com/618e9316785b3582a5178502/618e943a80919a98b5e9bf69_apple-icon.png |
| `granola.svg` | Granola | https://www.granola.ai/favicon/apple-touch-icon.png |
| `fellow.svg` | Fellow | https://framerusercontent.com/images/W3zP48ABQ5JvFZqDFzSM0WCWKg.png |
| `readai.svg` | Read AI | https://cdn.prod.website-files.com/614e5e239ea0f25fe5b6a797/615f71de842b191ea061fda6_ReadLogomark_256x256.png |
| `circleback.svg` | Circleback | https://circleback.ai/apple-touch-icon.png |
| `craft.svg` | Craft | https://www.craft.do/images/favicon-large.png |
| `guru.svg` | Guru | https://cdn.prod.website-files.com/5d8d029013ffd80bbb91320d/6216a21ee8829c7531435bc8_Guru_G_Black%202256.png |
| `readwise.svg` | Readwise | https://readwise.io/favicon.ico |
| `mem.svg` | Mem | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/83/28/66/83286612-9476-6bf1-72a5-db2c6f460175/AppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg |
| `sunsama.svg` | Sunsama | https://pub-f7ae218077e542729e28e6f8f45a9a40.r2.dev/images/62f64efc18d02fdccc4c7723_favicon.ico |
| `qonto.svg` | Qonto | https://qonto.com/blog/assets/apple-touch-icon-4d8a168a3ba8d53fa08beaf4d665da32d9a43f49b88fa9f08d3017e23663ef53.png |
| `ramp.svg` | Ramp | https://ramp.com/apple-touch-icon.png |
| `mercury.svg` | Mercury | https://mercury.com/apple-icon.png |
| `airwallex.svg` | Airwallex | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/90/b5/18/90b5186a-c2cc-d29d-9511-832e2292175a/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg |
| `ynab.svg` | YNAB | https://cdn.prod.website-files.com/640f69143ec11b21d42015c6/6732b255e4999d561f33e7bb_Frame%202%20(1).png |
| `klaviyo.svg` | Klaviyo | https://avatars.githubusercontent.com/u/1947230?s=256&v=4 |
| `mailerlite.svg` | MailerLite | https://avatars.githubusercontent.com/u/1104512?s=256&v=4 |
| `customerio.svg` | Customer.io | https://customer.io/favicon-96x96.png |
| `omnisend.svg` | Omnisend | https://www.omnisend.com/wp-content/uploads/2022/07/cropped-favi-192x192.png |
| `beehiiv.svg` | beehiiv | https://avatars.githubusercontent.com/u/73256842?s=256&v=4 |
| `metricool.svg` | Metricool | https://metricool.com/wp-content/uploads/cropped-web-app-manifest-512x512-1-192x192.png |
| `typefully.svg` | Typefully | https://typefully.com/icon/apple-icon.png |
| `pylon.svg` | Pylon | https://avatars.githubusercontent.com/u/117772394?s=256&v=4 |
| `quo.svg` | Quo | https://cdn.prod.website-files.com/6899ec2c2b29c1edf8c20f15/690d1eb54b67bdcacae054b6_quo-ios-256.png |
| `invideo.svg` | InVideo | https://invideo.io/apple-touch-icon.png |

## Lote 2 do catálogo de Conexões (12/11/2026)

57 marcas de apps do lote 2. Cada uma identifica o produto ao lado do nome, e nada mais.

**Simple Icons 16.37.0 (CC0 no desenho, marca do dono) — 13 arquivos.** Cor publicada no próprio pacote (`fill` no `<svg>`).

| Arquivo | Produto | Fonte |
| --- | --- | --- |
| `mixpanel.svg` | Mixpanel | Simple Icons 16.37.0 (CC0), cor `#7856FF` |
| `typeform.svg` | Typeform | Simple Icons 16.37.0 (CC0), cor `#262627` |
| `picsart.svg` | Picsart | Simple Icons 16.37.0 (CC0), cor `#C209C1` |
| `godaddy.svg` | GoDaddy | Simple Icons 16.37.0 (CC0), cor `#1BDBDB` |
| `prisma.svg` | Prisma | Simple Icons 16.37.0 (CC0), cor `#2D3748` |
| `railway.svg` | Railway | Simple Icons 16.37.0 (CC0), cor `#0B0D0E` |
| `digitalocean.svg` | DigitalOcean | Simple Icons 16.37.0 (CC0), cor `#0080FF` |
| `sanity.svg` | Sanity | Simple Icons 16.37.0 (CC0), cor `#0D0E12` |
| `datadog.svg` | Datadog | Simple Icons 16.37.0 (CC0), cor `#632CA6` |
| `postman.svg` | Postman | Simple Icons 16.37.0 (CC0), cor `#FF6C37` |
| `betterstack.svg` | Better Stack | Simple Icons 16.37.0 (CC0), cor `#000000` |
| `clerk.svg` | Clerk | Simple Icons 16.37.0 (CC0), cor `#6C47FF` |
| `convex.svg` | Convex | Simple Icons 16.37.0 (CC0), cor `#EE342F` |

**Ícone que o próprio fabricante serve — 44 arquivos.** O Simple Icons não tem estas marcas. Cada arquivo é o `iconUrl` do catálogo de referência (ícone do app ou do site do fabricante), embrulhado em SVG com `<title>`, como `agno.svg`. Uso nominativo, sem sugerir parceria. Não conferido visualmente com o manual de marca de cada fabricante; antes do primeiro cliente real, conferir.

| Arquivo | Produto | Endereço de origem |
| --- | --- | --- |
| `smartlead.svg` | Smartlead | https://cdn.prod.website-files.com/6204a703ff61516512c04f55/6a6af43a690fcb45072c8410_512.png |
| `gojiberry.svg` | Gojiberry | https://app.gojiberry.ai/favicon.ico |
| `dealroom.svg` | Dealroom | https://dealroom.co/favicon.ico |
| `harmonic.svg` | Harmonic | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/84/11/02/8411025a-7712-ec5b-cbe7-9b5039030f94/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg |
| `bird.svg` | Bird | https://bird.com/favicon-light.png |
| `dataforseo.svg` | DataForSEO | https://dataforseo.com/wp-content/uploads/2022/04/cropped-favicon_512-1-192x192.png |
| `searchatlas.svg` | Search Atlas | https://searchatlas.com/favicon.ico |
| `seranking.svg` | SE Ranking | https://avatars.githubusercontent.com/u/236332241?s=256&v=4 |
| `windsor.svg` | Windsor.ai | https://windsor.ai/wp-content/uploads/2020/02/favicon-310-300x300.png |
| `adspirer.svg` | Adspirer | https://www.adspirer.com/apple-icon.png |
| `helium10.svg` | Helium 10 | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/75/34/66/75346691-9022-825b-29ab-300fbbf28116/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/512x512bb.jpg |
| `vidiq.svg` | vidIQ | https://vidiq.com/favicons/apple-icon-180x180.png |
| `amplitude.svg` | Amplitude | https://avatars.githubusercontent.com/u/2291562?s=256&v=4 |
| `northbeam.svg` | Northbeam | https://cdn.prod.website-files.com/63ce823acf939e1e64f927c4/63ce8880c8b33a63342faa54_Group%202072747819%20(1).png |
| `profound.svg` | Profound | https://static.tryprofound.com/favicons/v1/production/apple-touch-icon.png |
| `scrapecreators.svg` | Scrape Creators | https://scrapecreators.com/apple-touch-icon.png |
| `lark.svg` | Lark | https://www.larksuite.com/favicon.ico |
| `roam.svg` | Roam Research | https://roamresearch.com/assets/astro-192.png |
| `raindrop.svg` | Raindrop.io | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/49/b9/ba/49b9baac-3b05-16fa-3fc4-5cf90840efb0/AppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg |
| `restream.svg` | Restream | https://restream.io/apple-touch-icon.png |
| `kajabi.svg` | Kajabi | https://cdn.prod.website-files.com/693317e747432cd054b3bdc6/693318d5adf6755726c17fae_Dark.png |
| `whop.svg` | Whop | https://whop.com/apple-icon.png |
| `spacefast.svg` | Spacefast | https://spacefast.com/apple-touch-icon.png;sf-icon |
| `wpvibe.svg` | WPVibe | https://wpvibe.ai/wp-content/uploads/2026/06/cropped-favicon-transparent-192x192.png |
| `knowify.svg` | Knowify | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/a1/ec/6a/a1ec6a35-0919-3461-bb60-12a380637d44/AppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg |
| `servicem8.svg` | ServiceM8 | https://cdn.prod.website-files.com/57d7ef8b3d16a9a554f037bf/57d7ef8c3d16a9a554f03886_webclip.png |
| `extend.svg` | Extend | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/d8/85/10/d885108f-802a-1620-923f-08d99dec774b/AppIcon-0-0-1x_U007emarketing-0-3-0-sRGB-85-220.png/512x512bb.jpg |
| `deepledger.svg` | DeepLedger | https://deepledger.ai/favicon.ico |
| `browserless.svg` | Browserless | https://avatars.githubusercontent.com/u/51244358?s=256&v=4 |
| `apify.svg` | Apify | https://apify.com/apple-icon.png?apple-icon.1qabm0kj8blk6.png?dpl=a834cddc87 |
| `tavily.svg` | Tavily | https://www.tavily.com/apple-icon.png |
| `you.svg` | You.com | https://you.com/apple-icon.png?apple-icon.04pft1wem7rx8.png |
| `higgsfield.svg` | Higgsfield | https://higgsfield.ai/apple-touch-icon.png |
| `fal.svg` | fal | https://cdn.prod.website-files.com/6a72ef21c470312422dea9b3/6adae13a70a66b6d479f659e_fal-icon-favicon.png |
| `magnific.svg` | Magnific | https://media.magnific.com/magnific-favicons/apple-touch-icon.png?w=180&v=2 |
| `magicpatterns.svg` | Magic Patterns | https://www.magicpatterns.com/apple-icon.png |
| `mobbin.svg` | Mobbin | https://mobbin.com/mobbin-marketing-pages/images/apple-touch-icon.png |
| `openart.svg` | OpenArt | https://openart.ai/pageforge-assets/favicon/apple-touch-icon.png |
| `opusclip.svg` | OpusClip | https://cdn.prod.website-files.com/6388604483b03a9ecb34d695/6435197bfb1d6e486e04c37b_webclip.png |
| `riverside.svg` | Riverside | https://cdn.prod.website-files.com/685be7dcd32275d3830651d3/685be7dcd32275d383065e48_RS_favicon.png |
| `videogen.svg` | VideoGen | https://videogen.io/favicon.ico |
| `runpod.svg` | Runpod | https://cdn.prod.website-files.com/69ce570adca53340abab8376/69e08b4ced16e020149fc61d_favicon_www_runpod_io_256x256.png |
| `workos.svg` | WorkOS | https://workos.com/favicon.ico |
| `lovable.svg` | Lovable | https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/a7/07/33/a707336e-9828-a75d-44a6-927076691dfd/app-icon-0-0-1x_U007epad-0-0-0-1-0-85-220.png/512x512bb.jpg |

## Search provider marks

| File | Source | Drawing licence |
| --- | --- | --- |
| `parallel.svg` | [Parallel official site](https://parallel.ai/views/icons/logo-parallel.svg), with a title added | Vendor artwork; no open licence identified |
| `exa.svg` | [Lobe Icons, pinned revision](https://github.com/lobehub/lobe-icons/blob/a177c1e817204f8ddc0c8993610ca674fc6d9767/packages/static-svg/icons/exa.svg) | MIT (LobeHub); trademark belongs to Exa |
| `firecrawl.svg` | [Lobe Icons, pinned revision](https://github.com/lobehub/lobe-icons/blob/a177c1e817204f8ddc0c8993610ca674fc6d9767/packages/static-svg/icons/firecrawl-color.svg) | MIT (LobeHub); trademark belongs to Firecrawl |

Marks identify their respective integrations only and do not imply endorsement. Firecrawl's [brand guidance](https://firecrawl.vercel.app/press-brand) asks that logos not be stretched, recoloured or modified; no equivalent official brand guidance for Parallel or Exa was verified in this change.

## Lote 3 do catálogo de Conexões (12/11/2026)

22 marcas de apps do lote 3. Cada uma identifica o produto ao lado do nome, e nada mais.

**Simple Icons 16.37.0 (CC0 no desenho, marca do dono) — 4 arquivos.** Cor publicada no próprio pacote (`fill` no `<svg>`).

| Arquivo | Produto | Fonte |
| --- | --- | --- |
| `huggingface.svg` | Hugging Face | Simple Icons 16.37.0 (CC0), cor `#FF9D0B` |
| `buildkite.svg` | Buildkite | Simple Icons 16.37.0 (CC0), cor `#14CC80` |
| `grafana.svg` | Grafana | Simple Icons 16.37.0 (CC0), cor `#F46800` |
| `svelte.svg` | Svelte | Simple Icons 16.37.0 (CC0), cor `#FF3E00` |

**Ícone que o próprio fabricante serve — 18 arquivos.** O Simple Icons não tem estas marcas. Cada arquivo é o `iconUrl` do catálogo de referência, embrulhado em SVG com `<title>`, como `agno.svg`. Uso nominativo, sem sugerir parceria. Não conferido visualmente com o manual de marca de cada fabricante; antes do primeiro cliente real, conferir.

| Arquivo | Produto | Endereço de origem |
| --- | --- | --- |
| `context7.svg` | Context7 | https://context7.com/favicon.ico |
| `21st.svg` | 21st.dev | https://21st.dev/apple-touch-icon.png |
| `agentmail.svg` | AgentMail | https://www.agentmail.to/favicon.ico |
| `aleph.svg` | Aleph | https://cdn.prod.website-files.com/6778d1207e03199a243dafef/6ababa65cb4c65e204c52e53_aleph-icon-512.png |
| `artie.svg` | Artie | https://www.artie.com/apple-icon.png |
| `base44.svg` | Base44 | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/3b/b0/3f/3bb03faa-e63d-0fb0-9918-c92a4c4e3c41/AppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg |
| `brightdata.svg` | Bright Data | https://brightdata.com/wp-content/themes/brightdata/assets/images/favicon.png |
| `clarify.svg` | Clarify | https://cdn.prod.website-files.com/6aa46e94abf07cb2df2e9aef/6ac0ffbae88ea428fe23ff0f_512.png |
| `deepwiki.svg` | DeepWiki | https://avatars.githubusercontent.com/u/163493330?s=128&v=4 |
| `floot.svg` | Floot | https://floot.com/favicon.ico |
| `hex.svg` | Hex | https://hex.tech/favicon-96x96.png |
| `incidentio.svg` | incident.io | https://incident.io/apple-touch-icon.png |
| `launchdarkly.svg` | LaunchDarkly | https://avatars.githubusercontent.com/u/8039656?s=256&v=4 |
| `speko.svg` | Speko | https://speko.ai/apple-icon.png |
| `statsig.svg` | Statsig | https://statsig.com/images/favicons/favicon256.png |
| `superme.svg` | SuperMe | https://www.superme.ai/apple-touch-icon.png |
| `tinyfish.svg` | TinyFish | https://www.tinyfish.ai/favicon-for-app/apple-icon.png |
| `twilio-docs.svg` | Twilio Docs | https://www.twilio.com/content/dam/twilio-com/core-assets/social/apple-touch-icon.png |

## Lote 4 do catálogo de Conexões (12/11/2026)

9 marcas de apps do lote 4. Cada uma identifica o produto ao lado do nome, e nada mais.

**Simple Icons 16.37.0 (CC0 no desenho, marca do dono) — 4 arquivos.** Cor publicada no próprio pacote (`fill` no `<svg>`).

| Arquivo | Produto | Fonte |
| --- | --- | --- |
| `miro.svg` | Miro | Simple Icons 16.37.0 (CC0), cor `#050038` |
| `supabase.svg` | Supabase | Simple Icons 16.37.0 (CC0), cor `#3FCF8E` |
| `gitlab.svg` | GitLab | Simple Icons 16.37.0 (CC0), cor `#FC6D26` |
| `coda.svg` | Coda | Simple Icons 16.37.0 (CC0), cor `#F46A54` |

**Ícone que o próprio fabricante serve — 4 arquivos.** O Simple Icons não tem estas marcas. Cada arquivo é o `iconUrl` do catálogo de referência, embrulhado em SVG com `<title>`, como `agno.svg`. Uso nominativo, sem sugerir parceria. Não conferido visualmente com o manual de marca de cada fabricante; antes do primeiro cliente real, conferir.

| Arquivo | Produto | Endereço de origem |
| --- | --- | --- |
| `salesloft.svg` | Salesloft | https://www.salesloft.com/apple-touch-icon.png |
| `lusha.svg` | Lusha | https://www.lusha.com/wp-content/uploads/2020/09/cropped-Favicon-192x192.png |
| `pandadoc.svg` | PandaDoc | https://developers.pandadoc.com/apple-touch-icon.png?v=b9ba294dfee0 |
| `pennylane.svg` | Pennylane | https://www.pennylane.com/favicon.ico |

## ZoomInfo (14/11/2026)

`zoominfo.svg` é o símbolo da ZoomInfo — a exclamação laranja sobre a circunferência azul — e não o
logotipo inteiro: em 16 px o nome escrito ao lado do símbolo fica ilegível, e o desenho era o
logotipo de 239 × 59 espremido num quadrado, o que encolhia a marca a um quarto da área.

A fonte é o logotipo oficial que a Wikimedia Commons guarda como
[File:ZoomInfo logo.svg](https://commons.wikimedia.org/wiki/File:ZoomInfo_logo.svg) (fonte
`www.zoominfo.com`, autor Zoom Information, Inc.; descrito lá como logotipo de texto em domínio
público, marca registrada do dono). O arquivo aqui traz só os dois traços do símbolo, no mesmo
desenho e nas mesmas cores (`#F3703A`, `#ADBECB`); o `viewBox` quadrado, o `<title>` e o `1em` são
os únicos acréscimos. O site da ZoomInfo recusa leitura automatizada (403), então o Commons foi a
fonte verificável. Uso nominativo, só para identificar o app ao lado do nome.

Com isso o `zoominfo-mcp` sai da lista de exceções em `app/tests/connector-marks-variants.test.ts`.

## Marcas de provedores de IA (#272, 17/11/2026)

Além das marcas do lote lobehub já listadas no topo, quatro provedores que aparecem em
"Todos" não tinham arquivo e caíam no quadrado genérico. Cada arquivo abaixo identifica o
provedor ao lado do nome, nunca substitui o nome e não sugere parceria.

| Arquivo | Provedor | Origem | Licença/estado |
| --- | --- | --- | --- |
| `lmstudio.svg` | LM Studio | Simple Icons, <https://cdn.simpleicons.org/lmstudio>, baixado em 17/11/2026 | Simple Icons: CC0 1.0 no desenho; a marca é do dono |
| `microsoftazure.svg` | Azure Foundry | Simple Icons 12.4.0, `icons/microsoftazure.svg` | CC0 1.0 no desenho; marca da Microsoft, uso nominativo |
| `actual.svg` | Actual Computer | <https://actual.inc/favicon.svg>, baixado em 17/11/2026 | arte oficial do fabricante; marca do dono, sem licença de marca concedida |
| `router.svg` | Ramp Router | <https://router.com/icon.svg>, baixado em 17/11/2026 | arte oficial do fabricante; marca do dono, sem licença de marca concedida |
| `nous.svg` | Nous Portal | <https://nousresearch.com/assets/nous-web/favicon.png>, baixado em 17/11/2026 | arte oficial do fabricante; marca do dono, sem licença de marca concedida |

O `tencent-tokenplan` reutiliza `tencent.svg`; os demais provedores usam as marcas já listadas
acima. Nenhum provedor da lista do servidor fica com o tile vazio.

## Dark-theme versions (#318, 18/11/2026)

Every one-colour mark has to read on the dark theme as well as on the light one, with no box behind it. How, by what the file is (`app/src/components/marks/brand-mark.tsx`):

- **`currentColor` only** (OpenAI, Claude, OpenCode, Grok…): drawn as a CSS mask in the text colour, white on dark and black on light. Nothing to add.
- **A fixed near-black drawing** (GitHub `#181717`, Notion `#000`, Sentry, Confluence, LM Studio, Ramp Router… 21 files, or a file with no fill, which paints black): a derived `<id>-dark.svg` sits beside it. It is the SAME file with every near-black `fill`/`stroke` written as `#ffffff` (a file with no fill gets `fill="#ffffff"` on the root), and nothing else touched, so the shape is exactly the owner's and only the ink changes (a white version on dark is what these brands' own guidelines allow). Never edit one by hand: `bun app/scripts/marks-dark.ts` writes them from `app/src/lib/marks-dark.ts`, and `app/tests/marks-dark.test.ts` fails when a file differs from its derivation, when a fixed-dark vector mark has none, or when a `-dark` file changes more than the ink.
- **A PNG wrapped in an SVG with pure black ink** (`omnisend`, `superhuman`): no path to recolour, so the dark theme inverts the image (`INVERT_ON_DARK` in `marks-dark.ts`).
- **Colours of their own, a gradient, a white part, or any other picture**: not recoloured. The owner's colours stay, and on the dark theme the mark keeps the white tile it had (#130).
- **Pale on white** (`gitbook`, `intercom`, under 1.5:1 on the light theme): a hairline edge on the light theme only (`PALE_ON_LIGHT`); colours and shape untouched.

The `-dark` files carry the license of the file they come from (see that mark's entry above): the drawing is unchanged, only its fill.

## Payment marks (#321, 18/11/2026)

The trust line of the plans screen (`app/src/components/first-run/guided/paywall.tsx`) names the card networks and the processor with their own marks, strictly nominative ("pay with these", "payment by Stripe"), on small white tiles so their colours read on both themes. Each is the file Wikimedia Commons publishes for that mark, unaltered apart from a `<title>` and the removal of the generator's XML prolog and comments (the drawing, viewBox and colours are the file's). Commons marks all three public domain (the drawing; the marks stay their owners' trade marks).

| File | Source | Mark |
| --- | --- | --- |
| `visa.svg` | [File:Visa Inc. logo (2021–present).svg](https://commons.wikimedia.org/wiki/File:Visa_Inc._logo_(2021–present).svg) (Commons: public domain; credits Visa Inc.) | Visa |
| `mastercard.svg` | [File:Mastercard 2019 logo.svg](https://commons.wikimedia.org/wiki/File:Mastercard_2019_logo.svg) (Commons: public domain, trademarked) | Mastercard |
| `stripe-wordmark.svg` | [File:Stripe Logo, revised 2016.svg](https://commons.wikimedia.org/wiki/File:Stripe_Logo,_revised_2016.svg) (Commons: public domain, trademarked) | Stripe wordmark |

Read 18/11/2026. These brands publish their guidelines on their own sites (Visa Brand Standards, Mastercard Brand Center, Stripe's brand assets); under the CEO's decision of 12/11/2026 the official mark is used nominatively and legal review comes before the first real customer. If an owner objects, delete the file and the line in `paywall.tsx`.
