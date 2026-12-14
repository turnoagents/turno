//! Owner approval is collected by native dialogs, never by an app/tool-provided answer.
use openbot_desktop_lib::host_access::{
    command_approval, ApprovedFolder, ChooseFolderPrompt, CommandApproval, CommandPrompt,
    HostAccessError, HostAccessResult, HostApprovalUi, LocalCommandAllowList, WritePrompt,
};
use openbot_desktop_lib::paths;
use std::path::Path;
use tauri::Manager;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

/// A folder stays allowed until the person removes it (#577), so its dialog does not say "once".
const ALLOW_EN: &str = "Allow";
const ALLOW_PT: &str = "Permitir";
const ALLOW_ONCE_EN: &str = "Allow once";
const ALLOW_ONCE_PT: &str = "Permitir uma vez";
const ALLOW_CONVERSATION_EN: &str = "Allow in this conversation";
const ALLOW_CONVERSATION_PT: &str = "Permitir nesta conversa";
const ALWAYS_AGENT_EN: &str = "Always for this agent";
const ALWAYS_AGENT_PT: &str = "Sempre para este agente";
const DENY_EN: &str = "Deny";
const DENY_PT: &str = "Negar";
/// What the server is told when the person presses Deny. It reaches the Bot, and the person reads it
/// on the Computer page and under the step in the conversation, so it names no "owner": the person
/// at this computer is the one reading it. The server knows both sentences (`DENIED_ON_DESKTOP` in
/// `server/src/host-access/tools.ts`) and records them as the person declining; change both together.
const DECLINED_EN: &str = "Declined in Turno.";
const DECLINED_PT: &str = "Recusado no Turno.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DialogLanguage {
    Portuguese,
    English,
}

impl DialogLanguage {
    fn from_tag(tag: Option<&str>) -> Self {
        if tag.is_some_and(|value| value.to_ascii_lowercase().starts_with("pt")) {
            Self::Portuguese
        } else {
            Self::English
        }
    }

    /// The personal edition's language. The interface choice lives in the webview, which this
    /// worker does not read; macOS keeps the person's language in `AppleLocale`, and the
    /// environment carries it on Linux. A person who chose English inside a Portuguese Mac gets
    /// the system language here, which is the best answer available before the page passes its own.
    fn system() -> Self {
        #[cfg(target_os = "macos")]
        {
            if let Ok(output) = std::process::Command::new("/usr/bin/defaults")
                .args(["read", "-g", "AppleLocale"])
                .output()
            {
                if output.status.success() {
                    let tag = String::from_utf8_lossy(&output.stdout);
                    return Self::from_tag(Some(tag.trim()));
                }
            }
        }
        let tag = std::env::var("LC_ALL")
            .ok()
            .or_else(|| std::env::var("LC_MESSAGES").ok())
            .or_else(|| std::env::var("LANG").ok());
        Self::from_tag(tag.as_deref())
    }

    fn pick(self, english: &'static str, portuguese: &'static str) -> &'static str {
        match self {
            Self::Portuguese => portuguese,
            Self::English => english,
        }
    }

    fn allow(self) -> &'static str {
        self.pick(ALLOW_EN, ALLOW_PT)
    }

    fn allow_once(self) -> &'static str {
        self.pick(ALLOW_ONCE_EN, ALLOW_ONCE_PT)
    }

    fn allow_conversation(self) -> &'static str {
        self.pick(ALLOW_CONVERSATION_EN, ALLOW_CONVERSATION_PT)
    }

    fn always_agent(self) -> &'static str {
        self.pick(ALWAYS_AGENT_EN, ALWAYS_AGENT_PT)
    }

    fn deny(self) -> &'static str {
        self.pick(DENY_EN, DENY_PT)
    }

    fn declined(self) -> &'static str {
        self.pick(DECLINED_EN, DECLINED_PT)
    }

    fn github_not_connected(self) -> &'static str {
        self.pick(
            openbot_desktop_lib::host_access::GITHUB_NOT_CONNECTED_EN,
            openbot_desktop_lib::host_access::GITHUB_NOT_CONNECTED_PT,
        )
    }

    fn github_separate(self) -> &'static str {
        self.pick(
            openbot_desktop_lib::host_access::GITHUB_SEPARATE_EN,
            openbot_desktop_lib::host_access::GITHUB_SEPARATE_PT,
        )
    }

    fn folder_title(self) -> &'static str {
        self.pick("Allow folder access?", "Permitir acesso à pasta?")
    }

    fn file_title(self) -> &'static str {
        self.pick("Allow this file change?", "Permitir esta alteração?")
    }

    fn command_title(self) -> &'static str {
        self.pick("Allow this command?", "Permitir este comando?")
    }

    fn member(self) -> &'static str {
        self.pick("Member", "Membro")
    }

    fn company(self) -> &'static str {
        self.pick("Company", "Empresa")
    }

    fn window_closed(self) -> &'static str {
        self.pick(
            "The local Turno window is closed.",
            "A janela do Turno está fechada.",
        )
    }

    fn no_folder(self) -> &'static str {
        self.pick("No folder was approved.", "Nenhuma pasta foi aprovada.")
    }

    fn too_large(self) -> &'static str {
        self.pick(
            "This operation is too large for native approval. Ask the Bot for a smaller edit or command.",
            "Esta operação é grande demais para a aprovação nativa. Peça ao Bot uma edição ou um comando menor.",
        )
    }

    fn never_run(self) -> &'static str {
        self.pick(
            "Commands on this computer are set to never run.",
            "Os comandos neste computador estão configurados para nunca rodar.",
        )
    }

    fn pick_folder_title(self, bot: &str) -> String {
        match self {
            Self::Portuguese => format!("Escolha uma pasta para {bot} ler"),
            Self::English => format!("Choose a folder for {bot} to read"),
        }
    }
}

/// What `gh` and git say in the sandbox when the person has no GitHub link (#570).
///
/// `locale` is the page's language when the webview started the worker; `None` is the personal
/// app, which reads the system language as its dialogs do.
pub(crate) fn github_not_connected(locale: Option<&str>) -> &'static str {
    locale
        .map(|tag| DialogLanguage::from_tag(Some(tag)))
        .unwrap_or_else(DialogLanguage::system)
        .github_not_connected()
}

/// What `gh` and git say when the command also runs another network program (#570).
pub(crate) fn github_separate(locale: Option<&str>) -> &'static str {
    locale
        .map(|tag| DialogLanguage::from_tag(Some(tag)))
        .unwrap_or_else(DialogLanguage::system)
        .github_separate()
}

/// The member and company a company worker speaks for, when the page passed them.
struct MemberIdentity {
    member: String,
    company: String,
}

fn identity_lines(identity: Option<(&str, &str)>, language: DialogLanguage) -> String {
    identity
        .map(|(member, company)| {
            format!(
                "\n{}: {member} · {}: {company}",
                language.member(),
                language.company()
            )
        })
        .unwrap_or_default()
}

/// The member and company as one short line, for the compact command dialog.
fn identity_short(identity: Option<(&str, &str)>) -> Option<String> {
    identity.and_then(|(member, company)| {
        let member = member.trim();
        let company = company.trim();
        match (member.is_empty(), company.is_empty()) {
            (true, _) => None,
            (false, true) => Some(member.to_string()),
            (false, false) => Some(format!("{member} · {company}")),
        }
    })
}

pub struct NativeApproval<R: tauri::Runtime> {
    pub app: tauri::AppHandle<R>,
    identity: Option<MemberIdentity>,
    language: DialogLanguage,
}

impl<R: tauri::Runtime> NativeApproval<R> {
    /// The personal edition's worker: one person, no member/company line.
    pub fn personal(app: tauri::AppHandle<R>) -> Self {
        Self {
            app,
            identity: None,
            language: DialogLanguage::system(),
        }
    }

    /// A company member's worker: the dialog names the member and the company, in the page's language.
    pub fn member(
        app: tauri::AppHandle<R>,
        member: Option<String>,
        company: Option<String>,
        locale: Option<&str>,
    ) -> Self {
        let identity =
            member.and_then(|member| company.map(|company| MemberIdentity { member, company }));
        Self {
            app,
            identity,
            language: DialogLanguage::from_tag(locale),
        }
    }

    fn identity(&self) -> Option<(&str, &str)> {
        self.identity
            .as_ref()
            .map(|identity| (identity.member.as_str(), identity.company.as_str()))
    }

    fn identity_lines(&self) -> String {
        identity_lines(self.identity(), self.language)
    }
}

fn refused(message: impl Into<String>) -> HostAccessError {
    HostAccessError::Denied(message.into())
}

/// The approved folder as a person reads it. The grant keeps it canonical, `\\?\C:\...` on Windows,
/// for its containment checks; the dialog shows it plain.
fn folder(root: &Path) -> String {
    paths::plain(root.to_path_buf()).display().to_string()
}

// A native message dialog is deliberately small. Refuse content that cannot be reviewed here;
// truncating it would authorize bytes the person never saw.
fn reviewable(value: &str, language: DialogLanguage) -> HostAccessResult<()> {
    if value.chars().count() > 2_000 || value.lines().count() > 24 || value.contains('\0') {
        return Err(refused(language.too_large()));
    }
    Ok(())
}

fn bot_label(name: Option<&str>, id: &str) -> String {
    name.unwrap_or(id)
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(120)
        .collect()
}

/// The "Allow folder access?" dialog's text.
///
/// The personal edition has one person, so it names nobody as the requester. A company member's
/// worker adds the member and company lines (`NativeApproval::member`), because the person at this
/// computer is asking on their own behalf inside a company. Access is revoked on Settings → Computer.
fn folder_access_message(
    bot: &str,
    folder: &str,
    identity: &str,
    language: DialogLanguage,
) -> String {
    match language {
        DialogLanguage::Portuguese => format!(
            "Agente: {bot}{identity}\n\nPasta: {folder}\n\nPermitir que este agente leia esta pasta? Ela continua liberada até você remover. Leituras rodam direto; gravações e envios pedem uma vez por conversa; comandos destrutivos sempre pedem. Você pode remover o acesso em Configurações → Computador."
        ),
        DialogLanguage::English => format!(
            "Agent: {bot}{identity}\n\nFolder: {folder}\n\nAllow this agent to read this folder? It stays allowed until you remove it. Reads run directly; writes and sends ask once per conversation; destructive commands always ask. You can revoke access in Settings → Computer."
        ),
    }
}

/// The name the person gave the folder, without the path that led to it.
fn folder_name(path: &Path) -> String {
    path.file_name()
        .filter(|name| !name.is_empty())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| folder(path))
}

/// The folder the command runs in, as the person named it: "turno-qa-manha" or, inside it,
/// "turno-qa-manha/reports". A path outside the approved folder is not expected; it falls back to
/// its own last name rather than showing a path the person did not approve.
fn command_folder(root: &Path, working_directory: Option<&Path>) -> String {
    let root_name = folder_name(root);
    let Some(directory) = working_directory.filter(|directory| *directory != root) else {
        return root_name;
    };
    let nested = directory
        .strip_prefix(root)
        .ok()
        .map(|relative| {
            relative
                .components()
                .filter_map(|component| match component {
                    std::path::Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("/")
        })
        .filter(|nested| !nested.is_empty());
    match nested {
        Some(nested) => format!("{root_name}/{nested}"),
        None => folder_name(directory),
    }
}

/// How much of the command the native dialog shows. The box is deliberately small; the person can
/// still decline, and the full command is the agent's own request, not a summary this dialog writes.
const COMMAND_PREVIEW_CHARS: usize = 200;
const COMMAND_PREVIEW_LINES: usize = 3;

/// The command cut to what the dialog can show, with an ellipsis when it was cut.
///
/// The chat's tool line names the folder, not the command (`ServerToolLine` draws no arguments), so
/// the dialog does not promise "the full command in the conversation" here. That gap is reported
/// with the delivery instead of writing a sentence that is not true.
fn command_preview(command: &str) -> String {
    let command = command.trim_end().replace("\r\n", "\n").replace('\r', "\n");
    let mut preview = String::new();
    let mut characters = 0;
    let mut lines = 1;
    let mut cut = false;
    for character in command.chars() {
        if characters == COMMAND_PREVIEW_CHARS
            || (character == '\n' && lines == COMMAND_PREVIEW_LINES)
        {
            cut = true;
            break;
        }
        if character == '\n' {
            lines += 1;
        }
        preview.push(character);
        characters += 1;
    }
    if cut {
        while preview.ends_with(' ') || preview.ends_with('\t') || preview.ends_with('\n') {
            preview.pop();
        }
        preview.push('…');
    }
    preview
}

/// What the command may do, as one short line: only the permissions that apply.
fn command_abilities(
    can_change_files: bool,
    can_use_internet: bool,
    language: DialogLanguage,
) -> Option<&'static str> {
    match (language, can_change_files, can_use_internet) {
        (DialogLanguage::Portuguese, true, true) => Some("Pode alterar arquivos e usar a internet"),
        (DialogLanguage::Portuguese, true, false) => Some("Pode alterar arquivos"),
        (DialogLanguage::Portuguese, false, true) => Some("Pode usar a internet"),
        (DialogLanguage::English, true, true) => Some("Can change files and use the internet"),
        (DialogLanguage::English, true, false) => Some("Can change files"),
        (DialogLanguage::English, false, true) => Some("Can use the internet"),
        (_, false, false) => None,
    }
}

/// The "Allow this command?" dialog's text.
///
/// The person reads the agent, the folder by the name they gave it, the command, and only the
/// permissions that apply. The full path, the Turno setting and the ten-minute window stay out:
/// the buttons and the wait are already the decision, and repeating them made the box nine lines.
fn command_message(
    bot: &str,
    root: &Path,
    working_directory: Option<&Path>,
    command: &str,
    can_change_files: bool,
    can_use_internet: bool,
    identity: Option<(&str, &str)>,
    language: DialogLanguage,
) -> String {
    let folder = command_folder(root, working_directory);
    let mut lines = vec![match language {
        DialogLanguage::Portuguese => format!("{bot} quer rodar um comando em {folder}"),
        DialogLanguage::English => format!("{bot} wants to run a command in {folder}"),
    }];
    if let Some(identity) = identity_short(identity) {
        lines.push(identity);
    }
    lines.push(String::new());
    lines.push(command_preview(command));
    if let Some(abilities) = command_abilities(can_change_files, can_use_internet, language) {
        lines.push(String::new());
        lines.push(abilities.to_string());
    }
    lines.join("\n")
}

/// What the person pressed on the command dialog. The plugin reports custom buttons by their
/// label; anything else, including a plain Yes or No, is a denial.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CommandChoice {
    Once,
    Conversation,
    Agent,
    Deny,
}

fn command_choice(result: &MessageDialogResult, language: DialogLanguage) -> CommandChoice {
    match result {
        MessageDialogResult::Custom(label) if label == language.allow_once() => CommandChoice::Once,
        MessageDialogResult::Custom(label) if label == language.allow_conversation() => {
            CommandChoice::Conversation
        }
        MessageDialogResult::Custom(label) if label == language.always_agent() => {
            CommandChoice::Agent
        }
        _ => CommandChoice::Deny,
    }
}

/// The labels on the four-button approval, in the order the person reads them.
fn choice_labels(
    language: DialogLanguage,
    offer_conversation: bool,
    offer_agent: bool,
) -> Vec<&'static str> {
    let mut labels = vec![language.allow_once()];
    if offer_conversation {
        labels.push(language.allow_conversation());
    }
    if offer_agent {
        labels.push(language.always_agent());
    }
    labels.push(language.deny());
    labels
}

fn choice_from_index(
    index: usize,
    offer_conversation: bool,
    offer_agent: bool,
    _language: DialogLanguage,
) -> CommandChoice {
    let mut choices = vec![CommandChoice::Once];
    if offer_conversation {
        choices.push(CommandChoice::Conversation);
    }
    if offer_agent {
        choices.push(CommandChoice::Agent);
    }
    choices.push(CommandChoice::Deny);
    choices.get(index).copied().unwrap_or(CommandChoice::Deny)
}

impl<R: tauri::Runtime> NativeApproval<R> {
    /// The desktop's own record of folders where the person stopped being asked about commands.
    fn allow_list(&self) -> HostAccessResult<LocalCommandAllowList> {
        let directory = self
            .app
            .path()
            .app_config_dir()
            .map_err(|error| refused(error.to_string()))?;
        Ok(LocalCommandAllowList::new(
            directory.join("host-command-approvals.json"),
        ))
    }

    fn window(&self) -> HostAccessResult<tauri::WebviewWindow<R>> {
        let window = self
            .app
            .get_webview_window("main")
            .ok_or_else(|| refused(self.language.window_closed()))?;
        window.show().map_err(|error| refused(error.to_string()))?;
        crate::focus(&window, "a Bot asks to use this computer");
        Ok(window)
    }

    fn confirm(&self, title: &str, message: String) -> HostAccessResult<()> {
        let window = self.window()?;
        let allowed = self
            .app
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                self.language.allow().into(),
                self.language.deny().into(),
            ))
            .parent(&window)
            .blocking_show();
        if allowed {
            Ok(())
        } else {
            Err(refused(self.language.declined()))
        }
    }

    /// The four-choice approval. On macOS it is one sheet with one to four buttons; elsewhere the
    /// plugin offers three, and choosing "this conversation" asks whether it is also for the agent.
    #[cfg(target_os = "macos")]
    fn ask_choice(
        &self,
        title: &str,
        message: String,
        offer_conversation: bool,
        offer_agent: bool,
    ) -> HostAccessResult<CommandChoice> {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSWindow;
        let window = self.window()?;
        let labels: Vec<String> = choice_labels(self.language, offer_conversation, offer_agent)
            .into_iter()
            .map(str::to_string)
            .collect();
        let (response, heard) = std::sync::mpsc::channel();
        let title = title.to_string();
        let labels_for_main = labels.clone();
        let window_for_main = window.clone();
        window
            .run_on_main_thread(move || {
                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = response.send(-1);
                    return;
                };
                let Ok(raw) = window_for_main.ns_window() else {
                    let _ = response.send(-1);
                    return;
                };
                let parent = unsafe { &*raw.cast::<NSWindow>() };
                let labels: Vec<&str> = labels_for_main.iter().map(String::as_str).collect();
                openbot_desktop_lib::native_alert::ask_choices_sheet(
                    mtm, parent, &title, &message, &labels, response,
                );
            })
            .map_err(|error| refused(error.to_string()))?;
        let response = heard.recv().map_err(|error| refused(error.to_string()))?;
        let index = openbot_desktop_lib::native_alert::chosen_index(response, labels.len());
        Ok(choice_from_index(
            index,
            offer_conversation,
            offer_agent,
            self.language,
        ))
    }

    #[cfg(not(target_os = "macos"))]
    fn ask_choice(
        &self,
        title: &str,
        message: String,
        offer_conversation: bool,
        offer_agent: bool,
    ) -> HostAccessResult<CommandChoice> {
        let window = self.window()?;
        let title = title.to_string();
        let dialog = || {
            self.app
                .dialog()
                .message(message.clone())
                .title(title.clone())
                .kind(MessageDialogKind::Warning)
                .parent(&window)
        };
        let result = if !offer_conversation && !offer_agent {
            dialog()
                .buttons(MessageDialogButtons::OkCancelCustom(
                    self.language.allow_once().into(),
                    self.language.deny().into(),
                ))
                .blocking_show_with_result()
        } else if !offer_conversation {
            dialog()
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    self.language.allow_once().into(),
                    self.language.always_agent().into(),
                    self.language.deny().into(),
                ))
                .blocking_show_with_result()
        } else {
            let first = dialog()
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    self.language.allow_once().into(),
                    self.language.allow_conversation().into(),
                    self.language.deny().into(),
                ))
                .blocking_show_with_result();
            match command_choice(&first, self.language) {
                CommandChoice::Conversation if offer_agent => {
                    let always = dialog()
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            self.language.always_agent().into(),
                            self.language.allow_conversation().into(),
                        ))
                        .blocking_show();
                    // Same type as the other branches (#596): the label is read back below.
                    MessageDialogResult::Custom(
                        if always {
                            self.language.always_agent()
                        } else {
                            self.language.allow_conversation()
                        }
                        .into(),
                    )
                }
                _ => first,
            }
        };
        Ok(match result {
            MessageDialogResult::Custom(label) if label == self.language.allow_once() => {
                CommandChoice::Once
            }
            MessageDialogResult::Custom(label) if label == self.language.allow_conversation() => {
                CommandChoice::Conversation
            }
            MessageDialogResult::Custom(label) if label == self.language.always_agent() => {
                CommandChoice::Agent
            }
            _ => CommandChoice::Deny,
        })
    }
}

impl<R: tauri::Runtime> HostApprovalUi for NativeApproval<R> {
    fn forget_folder(&self, bot_id: &str, root: &Path) {
        if let Ok(list) = self.allow_list() {
            if let Err(error) = list.forget(bot_id, root) {
                log::warn!("[host access] could not forget the write choices for a revoked folder: {error}");
            }
        }
    }

    fn choose_folder(&self, request: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        let window = self.window()?;
        let picked = self
            .app
            .dialog()
            .file()
            .set_title(self.language.pick_folder_title(&bot))
            .set_parent(&window)
            .blocking_pick_folder()
            .ok_or_else(|| refused(self.language.no_folder()))?;
        let root = picked
            .into_path()
            .map_err(|error| refused(error.to_string()))?;
        self.confirm(
            self.language.folder_title(),
            folder_access_message(&bot, &folder(&root), &self.identity_lines(), self.language),
        )?;
        Ok(ApprovedFolder { root })
    }

    fn confirm_write(&self, request: &WritePrompt) -> HostAccessResult<()> {
        let list = self.allow_list()?;
        if list.allows_write_for_agent(&request.bot_id, &request.root)
            || request
                .conversation_id
                .as_deref()
                .is_some_and(|conversation| {
                    list.allows_write_in_conversation(&request.bot_id, &request.root, conversation)
                })
        {
            return Ok(());
        }
        reviewable(&request.content, self.language)?;
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        let message = match self.language {
            DialogLanguage::Portuguese => format!(
                "Agente: {bot}{}\nPasta: {}\nArquivo: {}\n\nNovo conteúdo:\n{}\n\nPermitir esta alteração? Escolha uma vez, nesta conversa ou sempre para este agente. O Turno guarda o conteúdo anterior ao substituir um arquivo.",
                self.identity_lines(),
                folder(&request.root),
                request.relative_path,
                request.content
            ),
            DialogLanguage::English => format!(
                "Agent: {bot}{}\nFolder: {}\nFile: {}\n\nNew content:\n{}\n\nAllow this change? Choose once, for this conversation, or always for this agent. Turno keeps the previous contents when replacing a file.",
                self.identity_lines(),
                folder(&request.root),
                request.relative_path,
                request.content
            ),
        };
        match self.ask_choice(
            self.language.file_title(),
            message,
            request.conversation_id.is_some(),
            true,
        )? {
            CommandChoice::Once => Ok(()),
            CommandChoice::Conversation => {
                let Some(conversation) = request.conversation_id.as_deref() else {
                    return Err(refused(self.language.declined()));
                };
                list.remember_write_in_conversation(&request.bot_id, &request.root, conversation)
            }
            CommandChoice::Agent => list.remember_write_for_agent(&request.bot_id, &request.root),
            CommandChoice::Deny => Err(refused(self.language.declined())),
        }
    }

    fn confirm_command(&self, request: &CommandPrompt) -> HostAccessResult<()> {
        reviewable(&request.command, self.language)?;
        let list = self.allow_list()?;
        let conversation_available = request.conversation_id.is_some();
        let conversation_allowed = request
            .conversation_id
            .as_deref()
            .is_some_and(|conversation| {
                list.allows_write_in_conversation(&request.bot_id, &request.root, conversation)
            });
        let agent_allowed = list.allows_write_for_agent(&request.bot_id, &request.root);
        let (offer_conversation, offer_agent) = match command_approval(
            request.command_policy,
            request.destructive,
            request.write_intent,
            conversation_available,
            conversation_allowed,
            agent_allowed,
        ) {
            CommandApproval::Refuse => return Err(refused(self.language.never_run())),
            CommandApproval::Proceed => return Ok(()),
            CommandApproval::Ask {
                offer_conversation,
                offer_agent,
            } => (offer_conversation, offer_agent),
        };
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        // The same four cases the long sentence used to name: a command that changes files, one
        // that only sends data out, both, or neither. The dialog keeps the fact and drops the
        // explanation.
        let can_change_files = request.writable || request.destructive;
        let can_use_internet = !can_change_files && request.write_intent;
        let message = command_message(
            &bot,
            &request.root,
            request.working_directory.as_deref(),
            &request.command,
            can_change_files,
            can_use_internet,
            self.identity(),
            self.language,
        );
        match self.ask_choice(
            self.language.command_title(),
            message,
            offer_conversation,
            offer_agent,
        )? {
            CommandChoice::Once => Ok(()),
            CommandChoice::Conversation => {
                let Some(conversation) = request.conversation_id.as_deref() else {
                    return Err(refused(self.language.declined()));
                };
                list.remember_write_in_conversation(&request.bot_id, &request.root, conversation)
            }
            CommandChoice::Agent => list.remember_write_for_agent(&request.bot_id, &request.root),
            CommandChoice::Deny => Err(refused(self.language.declined())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_named_button_allows_a_command() {
        for (language, once, conversation, agent, deny) in [
            (
                DialogLanguage::English,
                ALLOW_ONCE_EN,
                ALLOW_CONVERSATION_EN,
                ALWAYS_AGENT_EN,
                DENY_EN,
            ),
            (
                DialogLanguage::Portuguese,
                ALLOW_ONCE_PT,
                ALLOW_CONVERSATION_PT,
                ALWAYS_AGENT_PT,
                DENY_PT,
            ),
        ] {
            assert_eq!(
                command_choice(&MessageDialogResult::Custom(once.into()), language),
                CommandChoice::Once
            );
            assert_eq!(
                command_choice(&MessageDialogResult::Custom(conversation.into()), language),
                CommandChoice::Conversation
            );
            assert_eq!(
                command_choice(&MessageDialogResult::Custom(agent.into()), language),
                CommandChoice::Agent
            );
            assert_eq!(
                command_choice(&MessageDialogResult::Custom(deny.into()), language),
                CommandChoice::Deny
            );
            assert_eq!(
                command_choice(&MessageDialogResult::Cancel, language),
                CommandChoice::Deny
            );
            assert_eq!(
                command_choice(
                    &MessageDialogResult::Custom("something else".into()),
                    language
                ),
                CommandChoice::Deny
            );
        }
    }

    /// The one macOS sheet, and the three-then-two fallback, must both offer the same choices in
    /// the same order: once, conversation (when there is one), agent, deny.
    #[test]
    fn the_choices_are_once_conversation_agent_and_deny() {
        let both = choice_labels(DialogLanguage::English, true, true);
        assert_eq!(
            both,
            vec![
                ALLOW_ONCE_EN,
                ALLOW_CONVERSATION_EN,
                ALWAYS_AGENT_EN,
                DENY_EN
            ]
        );
        assert_eq!(
            choice_from_index(1, true, true, DialogLanguage::English),
            CommandChoice::Conversation
        );
        assert_eq!(
            choice_from_index(2, true, true, DialogLanguage::English),
            CommandChoice::Agent
        );
        assert_eq!(
            choice_from_index(3, true, true, DialogLanguage::English),
            CommandChoice::Deny
        );
        let no_conversation = choice_labels(DialogLanguage::Portuguese, false, true);
        assert_eq!(
            no_conversation,
            vec![ALLOW_ONCE_PT, ALWAYS_AGENT_PT, DENY_PT]
        );
        assert_eq!(
            choice_from_index(1, false, true, DialogLanguage::Portuguese),
            CommandChoice::Agent
        );
        let destructive = choice_labels(DialogLanguage::English, false, false);
        assert_eq!(destructive, vec![ALLOW_ONCE_EN, DENY_EN]);
        assert_eq!(
            choice_from_index(1, false, false, DialogLanguage::English),
            CommandChoice::Deny
        );
    }

    /// A grant's folder is canonical, which Windows answers as `\\?\C:\Users\...`. The approval
    /// dialogs name it as a person reads it.
    #[test]
    fn approval_names_the_folder_without_the_windows_extended_length_prefix() {
        let root =
            std::env::temp_dir().join(format!("openbot-approval-folder-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let granted = std::fs::canonicalize(&root).unwrap();
        let shown = folder(&granted);
        assert!(!shown.starts_with(r"\\?\"), "{shown}");
        assert_eq!(std::fs::canonicalize(&shown).unwrap(), granted);
        #[cfg(windows)]
        assert_eq!(
            folder(Path::new(r"\\?\C:\Users\Administrator\Projects")),
            r"C:\Users\Administrator\Projects"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Found on Windows: the dialog read "Requested by: dev-local-user", the server's internal id for
    /// the one person, and sent them to "Computers", a page the personal edition calls Computer.
    #[test]
    fn folder_access_names_no_internal_requester_and_the_page_as_it_is_called() {
        assert_eq!(
            folder_access_message(
                "Personal Assistant",
                r"C:\acc\share",
                "",
                DialogLanguage::English
            ),
            "Agent: Personal Assistant\n\nFolder: C:\\acc\\share\n\nAllow this agent to read this folder? It stays allowed until you remove it. Reads run directly; writes and sends ask once per conversation; destructive commands always ask. You can revoke access in Settings → Computer."
        );
        let pt = folder_access_message(
            "Personal Assistant",
            r"C:\acc\share",
            "",
            DialogLanguage::Portuguese,
        );
        assert!(pt.contains("Pasta: C:\\acc\\share"), "{pt}");
        assert!(pt.contains("até você remover"), "{pt}");
        assert!(pt.contains("Configurações → Computador"), "{pt}");
    }

    /// The box names the folder as the person did ("turno-qa-manha"), not the path that led to it,
    /// and says "turno-qa-manha/reports" when the command runs in a subfolder.
    #[test]
    fn command_dialog_names_the_folder_as_a_person_did_and_not_its_path() {
        let root =
            std::env::temp_dir().join(format!("openbot-command-folder-{}", std::process::id()));
        let inner = root.join("reports");
        std::fs::create_dir_all(&inner).unwrap();
        let name = folder_name(&root);

        let en = command_message(
            "Personal Assistant",
            &root,
            None,
            "dir",
            false,
            false,
            None,
            DialogLanguage::English,
        );
        assert_eq!(
            en,
            format!("Personal Assistant wants to run a command in {name}\n\ndir")
        );
        // Asked to run in the approved folder itself, which is where it runs anyway.
        assert_eq!(
            command_message(
                "Personal Assistant",
                &root,
                Some(&root),
                "dir",
                false,
                false,
                None,
                DialogLanguage::English,
            ),
            en
        );

        let in_reports = command_message(
            "Personal Assistant",
            &root,
            Some(&inner),
            "dir",
            false,
            false,
            None,
            DialogLanguage::English,
        );
        assert_eq!(
            in_reports,
            format!("Personal Assistant wants to run a command in {name}/reports\n\ndir")
        );
        let pt = command_message(
            "Personal Assistant",
            &root,
            Some(&inner),
            "dir",
            false,
            false,
            None,
            DialogLanguage::Portuguese,
        );
        assert_eq!(
            pt,
            format!("Personal Assistant quer rodar um comando em {name}/reports\n\ndir")
        );

        for message in [&en, &in_reports, &pt] {
            assert!(!message.contains(&folder(&root)), "{message}");
            assert!(!message.contains("/workspace"), "{message}");
            assert!(!message.contains("/approved"), "{message}");
            assert!(!message.contains("Working folder"), "{message}");
            assert!(!message.contains("10 minutos"), "{message}");
            assert!(!message.contains("You have 10 minutes"), "{message}");
            assert!(!message.contains("Turno setting"), "{message}");
            assert!(!message.contains("somente leitura"), "{message}");
            assert!(!message.contains("read-only"), "{message}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The old box had a paragraph for each case. The new one says only what the command may do:
    /// nothing when it only reads, one permission when one applies, both when both apply.
    #[test]
    fn command_dialog_says_only_the_permissions_that_apply() {
        let root = std::env::temp_dir().join(format!(
            "openbot-command-permissions-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let name = folder_name(&root);
        let cases = [
            (
                DialogLanguage::Portuguese,
                false,
                false,
                "ls",
                format!("Personal Assistant quer rodar um comando em {name}\n\nls"),
            ),
            (
                DialogLanguage::Portuguese,
                true,
                false,
                "mkdir output",
                format!(
                    "Personal Assistant quer rodar um comando em {name}\n\nmkdir output\n\nPode alterar arquivos"
                ),
            ),
            (
                DialogLanguage::Portuguese,
                false,
                true,
                "curl https://example.com",
                format!(
                    "Personal Assistant quer rodar um comando em {name}\n\ncurl https://example.com\n\nPode usar a internet"
                ),
            ),
            (
                DialogLanguage::Portuguese,
                true,
                true,
                "npm install",
                format!(
                    "Personal Assistant quer rodar um comando em {name}\n\nnpm install\n\nPode alterar arquivos e usar a internet"
                ),
            ),
            (
                DialogLanguage::English,
                false,
                false,
                "ls",
                format!("Personal Assistant wants to run a command in {name}\n\nls"),
            ),
            (
                DialogLanguage::English,
                true,
                false,
                "mkdir output",
                format!(
                    "Personal Assistant wants to run a command in {name}\n\nmkdir output\n\nCan change files"
                ),
            ),
            (
                DialogLanguage::English,
                false,
                true,
                "curl https://example.com",
                format!(
                    "Personal Assistant wants to run a command in {name}\n\ncurl https://example.com\n\nCan use the internet"
                ),
            ),
            (
                DialogLanguage::English,
                true,
                true,
                "npm install",
                format!(
                    "Personal Assistant wants to run a command in {name}\n\nnpm install\n\nCan change files and use the internet"
                ),
            ),
        ];
        for (language, can_change_files, can_use_internet, command, expected) in cases {
            assert_eq!(
                command_message(
                    "Personal Assistant",
                    &root,
                    None,
                    command,
                    can_change_files,
                    can_use_internet,
                    None,
                    language,
                ),
                expected
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A long or many-line command stays inside the three-line box, ending in an ellipsis. The
    /// dialog does not claim the rest is in the conversation: the chat's tool line names only the
    /// folder today, and the delivery reports that gap to Atlas.
    #[test]
    fn a_long_command_is_cut_to_three_short_lines() {
        let root =
            std::env::temp_dir().join(format!("openbot-command-preview-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let message = |command: &str| {
            command_message(
                "Personal Assistant",
                &root,
                None,
                command,
                false,
                false,
                None,
                DialogLanguage::English,
            )
        };
        let preview = |command: &str| {
            message(command)
                .split("\n\n")
                .nth(1)
                .unwrap_or_default()
                .to_string()
        };

        let many_lines = "one\ntwo\nthree\nfour";
        let cut = preview(many_lines);
        assert_eq!(cut, "one\ntwo\nthree…");
        assert!(!message(many_lines).contains("four"), "{cut}");

        let long_line = "x".repeat(201);
        let cut = preview(&long_line);
        assert_eq!(cut.chars().count(), COMMAND_PREVIEW_CHARS + 1);
        assert!(cut.ends_with('…'), "{cut}");
        assert!(cut.starts_with(&"x".repeat(COMMAND_PREVIEW_CHARS)));

        // Exactly the limit is shown whole, with no ellipsis.
        let exact = "y".repeat(COMMAND_PREVIEW_CHARS);
        let shown = preview(&exact);
        assert_eq!(shown, exact);
        assert!(!shown.ends_with('…'));

        assert!(message("echo \r\nhi").contains("echo \nhi"));
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A company member's dialog keeps the member and company in one short line, and drops the line
    /// entirely when there is nothing to say.
    #[test]
    fn a_company_command_dialog_keeps_a_short_identity_line() {
        let root =
            std::env::temp_dir().join(format!("openbot-command-identity-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let name = folder_name(&root);
        let pt = command_message(
            "Personal Assistant",
            &root,
            None,
            "dir",
            false,
            false,
            Some(("Ana Souza", "Acme")),
            DialogLanguage::Portuguese,
        );
        assert_eq!(
            pt,
            format!("Personal Assistant quer rodar um comando em {name}\nAna Souza · Acme\n\ndir")
        );
        let en = command_message(
            "Personal Assistant",
            &root,
            None,
            "dir",
            false,
            false,
            Some(("Ana Souza", "Acme")),
            DialogLanguage::English,
        );
        assert!(en.contains("Ana Souza · Acme"), "{en}");
        assert!(!en.contains("Member:"), "{en}");
        assert!(!en.contains("Company:"), "{en}");
        let member_only = command_message(
            "Personal Assistant",
            &root,
            None,
            "dir",
            false,
            false,
            Some(("Ana Souza", "  ")),
            DialogLanguage::English,
        );
        assert!(
            member_only.contains(&format!("in {name}\nAna Souza\n\ndir")),
            "{member_only}"
        );
        let blank = command_message(
            "Personal Assistant",
            &root,
            None,
            "dir",
            false,
            false,
            Some(("  ", "Acme")),
            DialogLanguage::English,
        );
        assert!(blank.contains(&format!("in {name}\n\ndir")), "{blank}");
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Pressing Deny answered "The local owner denied this operation.", which the person read on the
    /// Computer page and under the step: about themselves, as somebody else.
    #[test]
    fn a_denial_says_where_it_was_declined_and_names_no_owner() {
        assert_eq!(DECLINED_EN, "Declined in Turno.");
        assert_eq!(DECLINED_PT, "Recusado no Turno.");
        for declined in [DECLINED_EN, DECLINED_PT] {
            assert!(!declined.to_lowercase().contains("owner"));
            assert!(declined.contains("Turno"));
        }
    }

    #[test]
    fn approval_never_silently_truncates_requested_changes() {
        assert!(reviewable("hello\nworld", DialogLanguage::English).is_ok());
        assert!(reviewable(&"x".repeat(2_001), DialogLanguage::Portuguese).is_err());
        assert!(reviewable(&"x\n".repeat(25), DialogLanguage::English).is_err());
        assert!(reviewable("hello\0hidden", DialogLanguage::English).is_err());
    }

    #[test]
    fn a_company_dialog_names_the_member_and_the_company_in_both_languages() {
        let pt = identity_lines(Some(("Ana Souza", "Acme")), DialogLanguage::Portuguese);
        assert_eq!(pt, "\nMembro: Ana Souza · Empresa: Acme");
        let en = identity_lines(Some(("Ana Souza", "Acme")), DialogLanguage::English);
        assert_eq!(en, "\nMember: Ana Souza · Company: Acme");
        assert_eq!(identity_lines(None, DialogLanguage::Portuguese), "");
        assert_eq!(
            identity_short(Some(("Ana Souza", "Acme"))).as_deref(),
            Some("Ana Souza · Acme")
        );
        assert_eq!(
            identity_short(Some((" Ana Souza ", " "))).as_deref(),
            Some("Ana Souza")
        );
        assert_eq!(identity_short(Some((" ", "Acme"))), None);
        assert_eq!(identity_short(None), None);
        assert_eq!(
            DialogLanguage::from_tag(Some("pt-BR")),
            DialogLanguage::Portuguese
        );
        assert_eq!(
            DialogLanguage::from_tag(Some("en-US")),
            DialogLanguage::English
        );
        assert_eq!(
            DialogLanguage::from_tag(Some("pt_BR@rg=frzzzz")),
            DialogLanguage::Portuguese
        );
    }
}
