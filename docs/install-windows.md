# Installing Turno on Windows

Turno runs on your own computer. The first time it downloads a few gigabytes: set some time aside, and
more on a slow connection. The preparation may ask for one Windows restart.

## What you need

- **Windows 11**, or Windows 10 from 21H2, on **64 bits**. Windows on ARM is not supported.
- **4 cores** and **8 GB of memory** (16 GB make the computer more comfortable).
- **40 GB of free disk space.**
- **Administrator permission** for the first preparation. If your account is not an administrator,
  ask someone who is.
- **The invitation email**, and the link that came in it.

## 1. Create the account

The invitation link opens Turno's sign-in page in your browser.

1. Choose **Create account** and set a password, or continue with Google — always with the **same
   email** as the invitation. The address is already filled in and cannot be changed.
2. When the account exists, the page shows **"Your account is ready"**, with your email, and the
   **Download Turno** button.

This is the account that opens Turno on the computer. After signing in once, the app opens without
the internet.

## 2. Install

1. On the **"Your account is ready"** page, click **Download Turno**, then **Download for Windows**
   (https://turnoagents.com/en/baixar). The file is called
   `Turno-windows-x64-setup.exe`.
2. Open the file. Windows shows **"Windows protected your PC"**.
3. Click **More info**, then **Run anyway**.

That warning appears because this version has no paid code signature yet, not because the file is
damaged. Check that you downloaded it from the invitation page before you continue.

The installation is per user and takes less than a minute.

## 3. Opening it for the first time

Open **Turno** from the Start menu. It asks for your account and only then prepares the computer —
nothing is downloaded before that.

1. On the entry screen, choose **Sign in**. The browser opens Turno's page.
2. Sign in with the same account as the invitation. When you are done, come back to Turno: it
   continues by itself.

The setup opens in Portuguese: choose **EN** at the top to read it in English. The menu next to the
clock stays in Portuguese in this version.

After that, the preparation runs in five steps:

| Step | What happens |
|---|---|
| **Checking the required software** | Checks Windows, virtualization and space. |
| **Downloading Turno** | Downloads the services version that matches the app. |
| **Downloading the images** | Downloads the service images. This is the longest step. |
| **Saving the settings** | Writes the installation's configuration. |
| **Starting the services** | Starts the database and the Turno server. |

Partway through, Windows may ask to **restart**, because Turno needs to turn on a system feature.
Save anything open, choose **Restart now** and open Turno again. The preparation continues where it
stopped.

When it finishes, the window becomes Turno. Connect your AI account in **Settings** and start a
conversation.

**If a warning about virtualization appears:** it must be turned on. Restart the computer, open the
motherboard settings (the key is usually F2, F10, F12 or Delete) and turn on **Intel VT-x** or
**AMD-V**.

## 4. Closing, stopping and signing out

| What you do | What happens |
|---|---|
| **Close the window** (the X, or Alt+F4) | The window disappears and Turno keeps running. To come back, click the icon next to the clock and choose **Mostrar janela** (Show Window). |
| **Stop Turno** (on the start screen) | Stops the services and leaves the app open, with **Start Turno** to come back. |
| **Encerrar tudo** (Quit all, in the icon's menu next to the clock) | Stops the services and closes the app. |

Signing out is a different thing: click your name at the bottom of Turno's sidebar, then **Sign out**. Turno goes
back to the entry screen and asks for the account again, but deletes nothing — the services and your
data stay as they are, and **Sign in** opens the app already running.

## 5. Updating

When a new version exists, a card appears with **Atualizar** (Update), or **Atualizar e reiniciar**
(Update and restart). You can also ask from the icon's menu next to the clock, under
**Verificar atualizações…** (Check for Updates…).

The update does not touch your data: conversations, AI accounts and settings stay. Before replacing
the services, Turno keeps a copy of the database; if something fails halfway, it puts the previous
version back by itself.

## 6. Uninstalling

Quit Turno first (**Encerrar tudo**, in the icon's menu next to the clock). Then, in
**Settings › Apps › Installed apps**, find **Turno**, click the three dots and choose **Uninstall**.

That removes the program. **Your data stays on the computer:** it lives inside the services Turno
installed, not in the program's folder.

### Deleting everything, with no way back

> This deletes the conversations, the agents' files, the AI accounts and the settings. There is no
> way to recover them.

1. Quit Turno and make sure no Turno icon is next to the clock.
2. Delete the folder `C:\Users\<your-user>\Turno`.
3. In **PowerShell**, run:

   ```powershell
   podman machine rm -f openbot
   ```

The command deletes the whole `openbot` machine, with everything inside it — including the images
Turno downloaded. Podman itself stays installed. If you use Podman for anything else, do not run it.

## 7. When something goes wrong

The error screen shows one sentence, a **Technical details** button with the
command's output, and a **Copy logs** button. Use **Copy logs** before asking for help:
it is what makes the cause findable.

When you ask for help, send the sentence that appeared, the text of **Technical details**, and the
copied logs, together with your Windows version (Settings › System › About).

**Never send your AI key, your password or the contents of your conversations.** The logs are in
`%LOCALAPPDATA%\app.turno.desktop\logs\openbot-desktop.log`, and Turno removes keys, passwords and
your email address from them before copying.

| What you see | What to do |
|---|---|
| The entry screen cannot reach the server | That is no connection, not a wrong password. Check the internet and choose **Try again**. |
| The screen says your account has no access | Sign in with the email that received the invitation. Another account does not open it. |
| The app does not open, and there is no icon next to the clock | Open it from the Start menu. If it does not open, check Task Manager: if Turno is there, end it and open it again. |
| The screen says virtualization is off | Turn virtualization on in the motherboard settings, as in section 3. |
| The preparation stops on a step and does not move | Large downloads take time. If the bar does not change for more than 10 minutes, use **Copy logs** and ask for help. |
| Windows shows "Windows protected your PC" | **More info** › **Run anyway**. This is expected in this version. |

## Where things live

- **The program:** `%LOCALAPPDATA%\Turno`.
- **The installation's configuration:** `C:\Users\<your-user>\Turno`.
- **Your data** (conversations, the agents' files, AI accounts): inside the services Turno
  installed, in a machine named `openbot`. It does **not** live in the program's folder.

That is why uninstalling does not delete your data, and why deleting the `Turno` folder alone does
not either.

## For whoever administers the computer

- Turno installs **Podman** on Windows, from an `.msi` package for your user, and turns on the
  **Windows Subsystem for Linux** and **Virtual Machine Platform** features with `dism.exe`. Then it
  installs WSL and its kernel with `wsl --install --no-distribution` and `wsl --update`. All of that
  needs an administrator once and a restart.
- Inside WSL it creates the `openbot` machine, with **4 processors, 6 GB of memory and 60 GB of
  disk**.
- The Turno server answers on `127.0.0.1:3601` and the page on `127.0.0.1:3610`, on this computer
  only: other computers on the network cannot reach them.
- The account belongs to Turno, not to the computer: without it the app does not open the local
  page. After signing in once, it opens without the internet.
