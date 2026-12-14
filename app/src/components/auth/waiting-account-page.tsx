import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import {
  EntradaLogo,
  EntradaMarca,
  EntradaShell,
} from "@/components/auth/entrada";
import { isLocale, setLocale } from "@/i18n";
import { appConfig } from "@/lib/generated/application-config";

/**
 * The page a signed-in account sees while it has no role yet.
 *
 * WHAT IT SAYS, AND ONLY THAT. An invitation creates the account on this site; the work itself
 * happens in Turno on the person's own computer, where they sign in with this same account. There is
 * nothing in this web app for them yet, so it says what to do, offers the download and offers a way
 * out — and promises nothing about what will be waiting there, because a new account has no agents.
 *
 * ON A PHONE THERE IS NO APP TO DOWNLOAD (#488). The beta runs on a Mac or Windows computer, so the
 * page helps carry the link there instead of offering a download that cannot work: the device's own
 * share sheet when it has one, and copying the link when it does not. A narrow desktop window is not
 * a phone and keeps the download. The link is the public download page, never the person's address.
 *
 * IT ASKS THE SERVER NOTHING. The shell, its providers and its screens are not mounted around it;
 * the address comes from the answer that got us here (`/api/me`), which is the account's own. The one
 * request this page makes is the sign-out, when the person chooses it.
 */
export function WaitingAccountPage({ email }: { email: string }) {
  const { t, i18n: translator } = useTranslation();
  const signOut = useSignOut();
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const product = appConfig.brand.productName;
  const current = translator.resolvedLanguage === "pt-BR" ? "pt-BR" : "en";
  const link = `https://turnoagents.com/${current === "en" ? "en/" : ""}baixar`;
  const phone = isPhoneBrowser();
  const canShare = phone && typeof navigator.share === "function";

  const share = () => {
    if (!canShare) return;
    void navigator.share({ url: link }).catch((error: unknown) => {
      // Closing the share sheet is a decision, not a failure: nothing changes on the page.
      if (isShareCancelled(error)) return;
      setShowLink(true);
    });
  };

  const copy = () => {
    if (!navigator.clipboard?.writeText) {
      setCopied(false);
      setShowLink(true);
      return;
    }
    void navigator.clipboard
      .writeText(link)
      .then(() => {
        setCopied(true);
        setShowLink(false);
      })
      .catch(() => {
        setCopied(false);
        setShowLink(true);
      });
  };

  return (
    <EntradaShell
      action={
        <>
          <EntradaLogo label={product} />
          <h1>{t("Your account is ready")}</h1>
          <p className="ent-sub">
            {phone
              ? t("The beta runs on your computer (Mac or Windows).")
              : t("Open Turno on your computer and sign in with this account.")}
          </p>
          {/*
           * THE ADDRESS IS THE ACCOUNT'S OWN FACT, and the one thing that tells somebody they signed
           * in with the right one rather than a typo of it. It is drawn, never sent anywhere.
           */}
          <dl className="ent-conta">
            <dt>{t("Signed in as")}</dt>
            <dd>{email}</dd>
          </dl>
          {phone ? (
            <div className="ent-conta">
              <ol
                style={{
                  listStyle: "decimal",
                  margin: 0,
                  paddingLeft: 20,
                }}
              >
                <li>{t("Take the link to your computer.")}</li>
                <li style={{ marginTop: 8 }}>
                  {t("Download and install Turno.")}
                </li>
                <li style={{ marginTop: 8 }}>
                  {t(
                    "Sign in with this account. The email is shown on this screen.",
                  )}
                </li>
              </ol>
            </div>
          ) : null}
          <div className="ent-bloco">
            {phone ? (
              <>
                {canShare ? (
                  <button
                    className="ent-btn primario"
                    onClick={share}
                    type="button"
                  >
                    {t("Send the link to my computer")}
                  </button>
                ) : null}
                <button
                  className={`ent-btn ${canShare ? "contorno" : "primario"}`}
                  onClick={copy}
                  type="button"
                >
                  {copied ? t("Link copied") : t("Copy the link")}
                </button>
                {showLink ? (
                  <div className="ent-campo">
                    <div className="ent-caixa leitura">
                      <input
                        aria-label={t("Beta link")}
                        onFocus={(event) => event.currentTarget.select()}
                        readOnly
                        value={link}
                      />
                    </div>
                  </div>
                ) : null}
                <button
                  className="ent-btn contorno"
                  disabled={signOut.pending}
                  onClick={() => signOut.run()}
                  type="button"
                >
                  {signOut.pending ? t("Signing out…") : t("Sign out")}
                </button>
              </>
            ) : (
              <>
                <a className="ent-btn primario" href={link} rel="noreferrer">
                  {t("Download Turno")}
                </a>
                <button
                  className="ent-btn contorno"
                  disabled={signOut.pending}
                  onClick={() => signOut.run()}
                  type="button"
                >
                  {signOut.pending ? t("Signing out…") : t("Sign out")}
                </button>
              </>
            )}
          </div>
          {/*
           * BOTH NAMES ARE NATIVE, and the current one is marked: a person who cannot read the
           * language the page opened in still recognises "English" or "Português (Brasil)", where a
           * translated "Inglês" would leave them looking at a word in the language they are trying
           * to leave. `aria-pressed` says which is active, because a disabled-looking control and a
           * chosen one must not look the same to somebody who cannot see the underline.
           */}
          <div className="ent-rodape-form">
            {(["pt-BR", "en"] as const).map((locale, index) => (
              <span key={locale}>
                {index > 0 ? <span aria-hidden="true"> · </span> : null}
                <button
                  aria-pressed={current === locale}
                  className="ent-link"
                  disabled={current === locale}
                  onClick={() => {
                    if (isLocale(locale)) setLocale(locale);
                  }}
                  type="button"
                >
                  {locale === "pt-BR" ? "Português (Brasil)" : "English"}
                </button>
              </span>
            ))}
          </div>
        </>
      }
      marca={
        <EntradaMarca
          label={product}
          text={t("Delegate, approve and follow everything in one place.")}
          title={t("A team of agents that works with you.")}
        />
      }
    />
  );
}

const PHONE_USER_AGENT = /iPhone|iPod|iPad|Android/i;

/**
 * A phone has both facts: a phone's user agent and a touch screen. Width alone would turn a narrow
 * desktop window into something it is not, and a phone held sideways is still a phone.
 */
export function isPhoneBrowser(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined")
    return false;
  const touch = navigator.maxTouchPoints > 0 || "ontouchstart" in window;
  if (!touch) return false;
  if (PHONE_USER_AGENT.test(navigator.userAgent)) return true;
  /*
   * AN IPAD SAYS IT IS A MAC. Safari on iPadOS sends a Macintosh user agent by default, and a Mac has
   * no touch screen: several touch points behind that agent is an iPad, where a download cannot run.
   */
  return /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
}

function isShareCancelled(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}
