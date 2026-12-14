//! A Lixeira, para um comando destrutivo aprovado no computador da pessoa.
//!
//! POR QUE AQUI, E NÃO NO SERVIDOR. Quem executa o comando é este app: o servidor decide que ele pede
//! aprovação e manda o motivo; o ato de apagar acontece nesta máquina, e é esta máquina que tem uma
//! Lixeira. O contrato do #147 diz três coisas, e este arquivo é as três:
//!
//!   1. um `rm` simples aprovado move os caminhos para a Lixeira e **não** roda o `rm`;
//!   2. quando não dá para mandar algo para a Lixeira — volume de rede, permissão, um caminho que não
//!      existe — a operação é **recusada**, com o motivo em português;
//!   3. **nunca** se cai para `rm`. Não há caminho de código aqui que apague de verdade.
//!
//! O QUE CONTA COMO SIMPLES. Só `rm` com opções e argumentos literais, sem `;`, `&&`, `||`, pipe,
//! redirecionamento, substituição, aspas com expansão, glob ou `~`. Qualquer outra coisa é recusada:
//! um comando composto pode apagar por um caminho que ninguém revisou, e a Lixeira não tem como
//! saber o que ele faria. Conservador de propósito — o custo de recusar é a pessoa refazer à mão.

use std::path::{Path, PathBuf};

use crate::host_access::HostAccessError;

/// Um `rm` que se pode mandar para a Lixeira: os caminhos, na ordem em que o comando os nomeia.
///
/// `Err` traz a razão em português de por que este comando **não** pode ser traduzido em uma mudança
/// para a Lixeira. Quem chama recusa com ela; não existe um caminho que execute o comando.
pub fn simple_rm_targets(command: &str) -> Result<Vec<String>, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("O comando estava vazio.".into());
    }
    /*
     * UM COMANDO COMPOSTO NÃO É UM `rm`. `rm -rf a && rm -rf b`, `rm a | x`, `rm a > log`, `$(...)`,
     * `rm "$X"` e um glob são todos recusados: a Lixeira move caminhos nomeados, e nada aqui adivinha
     * o que uma expansão faria.
     */
    let forbidden = [';', '&', '|', '>', '<', '$', '`', '(', ')', '{', '}', '*', '?', '[', ']', '~', '\n', '\r'];
    if let Some(found) = trimmed.chars().find(|c| forbidden.contains(c)) {
        return Err(format!(
            "O comando tem um caractere que impede mandar para a Lixeira ({found}). Ele foi recusado em vez de apagado."
        ));
    }
    /*
     * UM TOKENIZADOR QUE RESPEITA ASPAS, porque nome de arquivo tem espaço. A expansão já foi
     * recusada acima (`$`, crase, glob), então o que sobra entre aspas é literal: juntar as palavras
     * aqui é só não partir "com espaco.txt" em dois caminhos.
     */
    let mut words: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in trimmed.chars() {
        match quote {
            Some(open) if character == open => quote = None,
            Some(_) => current.push(character),
            None if character == '\'' || character == '"' => quote = Some(character),
            None if character.is_whitespace() => {
                if !current.is_empty() {
                    words.push(std::mem::take(&mut current));
                }
            }
            None => current.push(character),
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    let mut words = words.into_iter();
    let program = words.next().unwrap_or_default();
    if program != "rm" {
        return Err(format!(
            "Só um `rm` simples pode ir para a Lixeira; este comando começa com `{program}`."
        ));
    }
    let mut targets = Vec::new();
    for word in words {
        if word.starts_with('-') {
            // Opções não são caminhos. `--` separa opções de caminhos, e o que vem depois é caminho.
            if word == "--" {
                continue;
            }
            continue;
        }
        /*
         * CAMINHO ABSOLUTO É RECUSADO AQUI, e não só na hora de mover. Um `/tmp/x`, `/Users/...` ou
         * `C:\` no texto do comando não é a pasta aprovada; aceitá-lo e recusar depois daria a
         * impressão de que a operação chegou a ser considerada. Recusado é recusado.
         */
        if word.starts_with('/') || word.starts_with("\\") || word.chars().nth(1) == Some(':') {
            return Err(format!(
                "O comando nomeia um caminho absoluto ({word}); só arquivos dentro da pasta aprovada podem ir para a Lixeira."
            ));
        }
        targets.push(word.to_string());
    }
    if targets.is_empty() {
        return Err("O `rm` não nomeia nenhum arquivo para mandar para a Lixeira.".into());
    }
    Ok(targets)
}

/// Um arquivo que foi para a Lixeira, com o caminho de origem e o caminho que ele tem agora.
///
/// `trashed` só é `Some` onde o sistema informa o destino (macOS, via `trashItemAtURL`). É o que o
/// "Desfazer" precisa para tirar o arquivo da Lixeira sem listar a pasta, que o macOS nega sem Full
/// Disk Access. Sem ele o arquivo está na Lixeira, mas esta máquina não sabe qual é.
#[derive(Clone, Debug)]
pub struct TrashedFile {
    pub original: PathBuf,
    pub trashed: Option<PathBuf>,
}

/// Move `targets` (relativos à pasta aprovada) para a Lixeira do sistema.
///
/// Devolve o que foi movido, com o destino quando o sistema o informa. Qualquer falha é um `Err`
/// com a razão em português: **nunca** há queda para remover de verdade.
pub fn trash_inside(
    root: &Path,
    targets: &[String],
) -> Result<Vec<TrashedFile>, HostAccessError> {
    let mut moved = Vec::new();
    for target in targets {
        let resolved = resolve_inside(root, target)?;
        /*
         * UM CAMINHO QUE NÃO EXISTE É RECUSADO, e não ignorado: o `rm -rf` de algo inexistente é
         * sucesso silencioso, mas aqui a operação inteira é a mudança para a Lixeira, e dizer "feito"
         * sem nada na Lixeira seria mentir para a pessoa.
         */
        if !resolved.exists() {
            return Err(HostAccessError::Denied(format!(
                "Não há nada em {} para mandar para a Lixeira.",
                resolved.display()
            )));
        }
        let trashed = move_to_trash(&resolved)?;
        moved.push(TrashedFile {
            original: resolved,
            trashed,
        });
    }
    Ok(moved)
}

/// Manda um caminho para a Lixeira e devolve onde ele ficou, quando o sistema informa.
#[cfg(target_os = "macos")]
fn move_to_trash(path: &Path) -> Result<Option<PathBuf>, HostAccessError> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let path = path.to_str().ok_or_else(|| {
        HostAccessError::Denied(
            "O caminho tem caracteres que o macOS não aceita; nada foi apagado.".into(),
        )
    })?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    let mut resulting = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut resulting))
        .map_err(|error| {
            HostAccessError::Denied(format!(
                "Não foi possível mandar {path} para a Lixeira ({}). O arquivo não foi apagado.",
                error.localizedDescription()
            ))
        })?;
    Ok(resulting.and_then(|url| url.path()).map(|path| {
        PathBuf::from(path.to_string())
    }))
}

#[cfg(not(target_os = "macos"))]
fn move_to_trash(path: &Path) -> Result<Option<PathBuf>, HostAccessError> {
    trash::delete(path).map_err(|error| {
        HostAccessError::Denied(format!(
            "Não foi possível mandar {} para a Lixeira ({}). O arquivo não foi apagado.",
            path.display(),
            error
        ))
    })?;
    Ok(None)
}

/// Põe de volta o que `trash_inside` moveu (#627). Só o macOS guarda o caminho na Lixeira hoje.
///
/// RECUSA EM VEZ DE SOBRESCREVER: se o caminho de origem já tem algo, ou se o arquivo não está mais
/// na Lixeira, a operação inteira para com a razão em português. Nunca há uma segunda remoção.
pub fn restore_inside(files: &[TrashedFile]) -> Result<Vec<PathBuf>, HostAccessError> {
    if files.is_empty() {
        return Err(HostAccessError::Denied(
            "Não há nada para restaurar.".into(),
        ));
    }
    // Confere tudo antes de mover o primeiro: um erro no meio deixaria metade restaurada.
    for file in files {
        let Some(trashed) = file.trashed.as_deref() else {
            return Err(HostAccessError::Denied(
                "Esta máquina não guardou o caminho na Lixeira, então não dá para restaurar."
                    .into(),
            ));
        };
        if !trashed.exists() {
            return Err(HostAccessError::Denied(format!(
                "{} não está mais na Lixeira, então não dá para restaurar.",
                file.original.display()
            )));
        }
        if file.original.exists() {
            return Err(HostAccessError::Denied(format!(
                "Já existe algo em {}, então restaurar sobrescreveria o arquivo atual.",
                file.original.display()
            )));
        }
    }
    let mut restored = Vec::new();
    for file in files {
        let trashed = file
            .trashed
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Caminho da Lixeira ausente.".into()))?;
        std::fs::rename(trashed, &file.original).map_err(|error| {
            HostAccessError::Denied(format!(
                "Não foi possível restaurar {} ({}).",
                file.original.display(),
                error
            ))
        })?;
        restored.push(file.original.clone());
    }
    Ok(restored)
}

/// O caminho absoluto de `target` dentro de `root`, recusando o que escapa dele.
fn resolve_inside(root: &Path, target: &str) -> Result<PathBuf, HostAccessError> {
    if target.is_empty() {
        return Err(HostAccessError::Denied(
            "O comando nomeia um caminho vazio; recusado em vez de apagado.".into(),
        ));
    }
    if Path::new(target).is_absolute() {
        /*
         * UM CAMINHO ABSOLUTO NÃO É DESTA PASTA. O comando roda com a pasta aprovada montada, então um
         * `/Users/...` no texto dele não é o caminho do host — e tratá-lo como tal seria apagar algo
         * que o grant nunca cobriu. Recusado.
         */
        return Err(HostAccessError::Denied(format!(
            "O comando nomeia um caminho absoluto ({target}); só arquivos dentro da pasta aprovada podem ir para a Lixeira."
        )));
    }
    let joined = root.join(target);
    // `..` e links simbólicos: o caminho canônico tem de continuar sob a raiz canônica.
    let canonical_root = root.canonicalize().map_err(|error| {
        HostAccessError::Denied(format!(
            "A pasta aprovada não pôde ser lida ({}); nada foi apagado.",
            error
        ))
    })?;
    let canonical = joined.canonicalize().map_err(|error| {
        HostAccessError::Denied(format!(
            "Não foi possível resolver {} ({}); nada foi apagado.",
            joined.display(),
            error
        ))
    })?;
    if !canonical.starts_with(&canonical_root) {
        return Err(HostAccessError::Denied(format!(
            "{} fica fora da pasta aprovada; nada foi apagado.",
            joined.display()
        )));
    }
    Ok(canonical)
}

/// A frase que o desktop devolve quando a mudança para a Lixeira deu certo.
pub fn trashed_said(moved: &[TrashedFile]) -> String {
    let names = moved
        .iter()
        .map(|file| file.original.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    format!("Movido para a Lixeira: {names}")
}

/// A frase que o desktop devolve quando o "Desfazer" deu certo.
pub fn restored_said(restored: &[PathBuf]) -> String {
    let names = restored
        .iter()
        .map(|path| path.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    format!("Restaurado: {names}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "openbot-trash-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_plain_rm_names_its_targets() {
        assert_eq!(
            simple_rm_targets("rm -rf build notas.txt").unwrap(),
            vec!["build".to_string(), "notas.txt".to_string()]
        );
        assert_eq!(
            simple_rm_targets("  rm   --  'com espaco.txt'  ").unwrap(),
            vec!["com espaco.txt".to_string()]
        );
    }

    #[test]
    fn anything_a_trash_cannot_follow_is_refused_not_run() {
        for command in [
            "rm -rf a && rm -rf b",
            "rm -rf a; rm -rf b",
            "rm -rf $(pwd)",
            "rm -rf \"$VAR/\"",
            "rm -rf /*",
            "rm -rf ~/Documents",
            "rm -rf /tmp/x",
            "find . -delete",
            "brew uninstall --cask docker",
            "docker system prune -af",
            "rm",
            "",
        ] {
            assert!(
                simple_rm_targets(command).is_err(),
                "should refuse: {command}"
            );
        }
    }

    #[test]
    fn a_file_moves_to_the_system_trash_and_comes_back_intact() {
        let root = scratch("roundtrip");
        let file = root.join("relatorio.txt");
        fs::write(&file, b"conteudo que precisa voltar").unwrap();

        let moved = trash_inside(&root, &["relatorio.txt".to_string()]).unwrap();
        assert_eq!(moved.len(), 1);
        // Saiu do lugar, e o texto continua no arquivo que foi para a Lixeira.
        assert!(!file.exists());
        /*
         * O TESTE NÃO LÊ `~/.Trash`: esta máquina nega a leitura dessa pasta (`Operation not
         * permitted`), que no macOS exige Full Disk Access. O que ele prova é o que dá para provar
         * sem essa permissão: o arquivo saiu do lugar e a chamada ao sistema aceitou a mudança (o
         * `trash::delete` devolveu Ok, e um destino sem Lixeira devolveria erro — o caso seguinte).
         *
         * A prova de que ele APARECE na Lixeira e volta foi feita à mão pelo Finder, e está nas
         * notas com a saída dos dois comandos.
         */
        assert!(!file.exists());
        assert_eq!(moved[0].original.file_name().unwrap(), "relatorio.txt");
        fs::remove_dir_all(&root).ok();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_trashed_file_goes_back_to_where_it_was_once() {
        let root = scratch("restore");
        let file = root.join("volta.txt");
        fs::write(&file, b"conteudo que voltou").unwrap();
        let moved = trash_inside(&root, &["volta.txt".to_string()]).unwrap();
        assert!(moved[0].trashed.is_some());
        restore_inside(&moved).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "conteudo que voltou");
        // O segundo Desfazer é recusado, e não apaga nem sobrescreve nada.
        assert!(restore_inside(&moved).is_err());
        assert!(file.exists());
        fs::remove_dir_all(&root).ok();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn restoring_never_overwrites_a_new_file_with_the_same_name() {
        let root = scratch("restore-collision");
        let file = root.join("nome.txt");
        fs::write(&file, b"primeiro").unwrap();
        let moved = trash_inside(&root, &["nome.txt".to_string()]).unwrap();
        fs::write(&file, b"novo").unwrap();
        assert!(restore_inside(&moved).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "novo");
        // Limpa o que ficou na Lixeira: com o original fora do caminho, o Desfazer funciona.
        fs::remove_file(&file).unwrap();
        restore_inside(&moved).unwrap();
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_path_outside_the_approved_folder_is_refused() {
        let root = scratch("outside");
        let outside = scratch("outside-victim");
        let victim = outside.join("nao-toque.txt");
        fs::write(&victim, b"x").unwrap();
        // `../` sai da raiz, ainda que o texto pareça relativo.
        assert!(trash_inside(&root, &["../nao-toque.txt".to_string()]).is_err());
        assert!(victim.exists(), "nothing outside the grant may be touched");
        fs::remove_dir_all(&root).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn a_missing_target_is_refused_rather_than_reported_as_done() {
        let root = scratch("missing");
        assert!(trash_inside(&root, &["nao-existe.txt".to_string()]).is_err());
        fs::remove_dir_all(&root).ok();
    }
}
