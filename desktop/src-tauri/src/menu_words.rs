/**
 * The words in the tray menu and the window's menu bar, in the language the app opens in.
 *
 * WHY THIS EXISTS. `install_menus` used to spell each label twice, once per system:
 *
 * ```text
 * if cfg!(target_os = "macos") { "Encerrar tudo" } else { "Quit" }
 * ```
 *
 * That is how the Windows tray came to say "Quit" on a screen whose every other word is Portuguese,
 * while the Mac said "Encerrar tudo" — and how the background-quit notice could tell a Windows person
 * to "use Encerrar tudo" and then show them a menu item called "Quit".
 *
 * THE LANGUAGE IS THE APP'S, NOT THE SYSTEM'S. The desktop opens in pt-BR whatever the computer is
 * set to (`desktop/src/i18n.ts`: "pt-BR fixo, sem olhar o idioma do sistema"), and the page's own
 * `?lang=en` is the one way to ask for English — a test, or somebody debugging. The menu follows the
 * same rule, in one place, so a label cannot be right on one system and wrong on the other.
 *
 * Not every label here is translated yet; the ones still written in English are the strings the
 * page translates on its way to the screen, and they stay in English here as their key. The quit
 * items are the ones this module was made for.
 */

/** The language the window and the menus open in. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    Portuguese,
    English,
}

/**
 * Which language to use, from the page's own `?lang=` switch.
 *
 * `search` is a URL's query (`"?lang=en"`), the same thing `desktop/src/i18n.ts` reads. Anything
 * other than exactly `en` is Portuguese, which is what a release does.
 */
pub fn language_from(search: &str) -> Language {
    let query = search.trim_start_matches('?');
    for pair in query.split('&') {
        let (name, value) = match pair.split_once('=') {
            Some(pair) => pair,
            None => continue,
        };
        if name == "lang" && value == "en" {
            return Language::English;
        }
    }
    Language::Portuguese
}

/** What the menu says, per language. */
pub struct MenuWords {
    /** The tray item that ends every Bot, the server and the app. */
    pub quit_all: &'static str,
    /** The window menu's item that does the same, where the system keeps it. */
    pub quit: &'static str,
    /** The item that opens the "About" panel, in the tray and the window's own menu. */
    pub about: &'static str,
    /** The item that brings the window back, in the tray and the window's own menu. */
    pub show_window: &'static str,
    /** The item that opens this app's log folder. */
    pub open_logs: &'static str,
    /** Signing out of the Turno the app is connected to. */
    pub sign_out: &'static str,
}

pub const PORTUGUESE: MenuWords = MenuWords {
    quit_all: "Encerrar tudo",
    quit: "Encerrar",
    about: "Sobre o Turno",
    show_window: "Mostrar janela",
    open_logs: "Abrir pasta de registros",
    sign_out: "Sair da conta",
};

pub const ENGLISH: MenuWords = MenuWords {
    quit_all: "Quit all",
    quit: "Quit",
    about: "About Turno",
    show_window: "Show Window",
    open_logs: "Open Log Folder",
    sign_out: "Sign Out",
};

/** The words for a language. */
pub fn words(language: Language) -> &'static MenuWords {
    match language {
        Language::Portuguese => &PORTUGUESE,
        Language::English => &ENGLISH,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rule the page uses: `?lang=en` is English, and everything else — no query, a macOS or
    /// Windows system in any language, an unknown value — is Portuguese.
    #[test]
    fn only_an_explicit_english_query_asks_for_english() {
        assert_eq!(language_from("?lang=en"), Language::English);
        assert_eq!(language_from("lang=en"), Language::English);
        assert_eq!(language_from("?x=1&lang=en"), Language::English);
        for portuguese in [
            "",
            "?",
            "?lang=",
            "?lang=pt-BR",
            "?lang=pt",
            "?lang=EN",
            "?lang=en-US",
            "?language=en",
            "?x=1",
        ] {
            assert_eq!(language_from(portuguese), Language::Portuguese, "{portuguese:?}");
        }
    }

    /// DESK-PT / WIN-QUIT-LABEL (#103): the two systems say the same thing, and the sentence the
    /// background-quit notice prints is the label the menu actually shows.
    #[test]
    fn the_quit_items_say_the_same_thing_on_every_system() {
        assert_eq!(words(Language::Portuguese).quit_all, "Encerrar tudo");
        assert_eq!(words(Language::English).quit_all, "Quit all");
        // The connected app's items are in the app's language too, never English on a pt-BR menu.
        assert_eq!(words(Language::Portuguese).show_window, "Mostrar janela");
        assert_eq!(words(Language::Portuguese).open_logs, "Abrir pasta de registros");
        assert_eq!(words(Language::Portuguese).sign_out, "Sair da conta");
        assert_eq!(words(Language::English).show_window, "Show Window");
        assert_eq!(words(Language::English).open_logs, "Open Log Folder");
        assert_eq!(words(Language::English).sign_out, "Sign Out");
        // The window menu's own quit: the Portuguese is the Mac's own word, and the English is the
        // one macOS itself uses for the same command.
        assert_eq!(words(Language::Portuguese).quit, "Encerrar");
        assert_eq!(words(Language::English).quit, "Quit");
    }
}
