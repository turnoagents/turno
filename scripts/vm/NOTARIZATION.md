# Notarização do `vfkit` e do `Turno.app` (macOS — #491 M7)

Este guia documenta o processo de notarização junto à Apple quando o projeto passar da assinatura
privada de beta (`Turno Beta Signing`) para um certificado `Developer ID Application`. **Nada aqui
deve ser executado sem aprovação explícita do Atlas/CEO** (exige conta Apple Developer paga e envia
artefatos aos servidores da Apple).

## Pré-requisitos

1. Certificado **Developer ID Application** instalado no Keychain de login (ex.:
   `Developer ID Application: Turno Agents Inc. (TEAMID)`).
2. Credencial de App Store Connect configurada no Keychain via `notarytool`:
   ```bash
   xcrun notarytool store-credentials "turno-notary" \
     --apple-id "<apple-id@dominio>" \
     --team-id "<TEAM_ID>" \
     --password "<app-specific-password>"
   ```
3. `APPLE_SIGNING_IDENTITY="Developer ID Application: ..."` definido no ambiente antes de rodar
   `scripts/vm/build-assets.sh` e `desktop/scripts/beta-release.sh` (com `Developer ID`, os scripts
   passam `--timestamp` automaticamente ao `codesign`).

## O que é enviado à Apple

- **`vfkit` (binário Mach-O arm64)** compactado em `.zip` — é o único binário executável macOS
  entre os ativos da VM (`kernel`, `initrd`, `rootfs.zst` e `app.zst` são dados/imagens Linux e não
  são executados pelo Gatekeeper).
- **`Turno.app`** (em `.zip` ou `.dmg`) — o aplicativo desktop que baixa e executa o `vfkit`.

## Passo a passo (`notarytool`)

### 1. Assinar e conferir o `vfkit`

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: <Nome> (<TEAM_ID>)" \
  codesign --force --options runtime --timestamp \
  --entitlements scripts/vm/virtualization.plist \
  --sign "$APPLE_SIGNING_IDENTITY" \
  dist/vm/<versao>/arm64/vfkit

codesign --verify --strict --verbose=2 dist/vm/<versao>/arm64/vfkit
codesign -dv --entitlements - dist/vm/<versao>/arm64/vfkit
```

### 2. Empacotar e enviar o `vfkit` para notarização

```bash
ditto -c -k --keepParent dist/vm/<versao>/arm64/vfkit /tmp/vfkit-notarize.zip
xcrun notarytool submit /tmp/vfkit-notarize.zip \
  --keychain-profile "turno-notary" \
  --wait
```

Em caso de recusa, inspecionar o log retornado pelo `<submission-id>`:

```bash
xcrun notarytool log <submission-id> --keychain-profile "turno-notary"
```

> Nota: `xcrun stapler staple` **não** se aplica a binários Mach-O soltos (apenas a `.app`, `.dmg`,
> `.pkg`). A notarização do `vfkit` fica registrada nos servidores da Apple pelo CDHash do binário
> assinado; o Gatekeeper consulta o ticket online na primeira execução.

### 3. Notarizar e grampear o `Turno.app`

```bash
ditto -c -k --keepParent desktop/src-tauri/target/release/bundle/macos/Turno.app /tmp/Turno-notarize.zip
xcrun notarytool submit /tmp/Turno-notarize.zip \
  --keychain-profile "turno-notary" \
  --wait
xcrun stapler staple desktop/src-tauri/target/release/bundle/macos/Turno.app
spctl -a -vvv -t exec desktop/src-tauri/target/release/bundle/macos/Turno.app
```

## Pendente

- **Teste em Mac limpo (sem Xcode e sem certificado local):** baixar o `Turno.app` notarizado e o
  `vfkit` notarizado de `turnoagents/releases`, abrir pelo Finder sem `xattr -c`, confirmar que o
  Gatekeeper aceita ambos e que a VM sobe com `/health` 200.
