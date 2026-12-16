# What's new in MiniNet Browser

## 1.30.5 — Website "Sign in with Google" no longer loops

Some websites (notrack.ai and others) send you to Google through their own redirect. MiniNet missed that step, so after you typed your Google password (or tapped Yes on your phone) it reloaded the website instead of handing it Google's answer, and Google asked for the password again — round and round, until Google said "Too many failed attempts". MiniNet now notices those redirects too, so the whole website sign-in runs in the Google window and the website gets its answer straight away. If Google's redirect goes straight to its password page, that page now opens in the Google window too.

## 1.30.4 — MiniNet no longer keeps opening and closing

A second copy of MiniNet (started when another app opens a link, at Windows sign-in, or by the away-mode watchdog) now closes at once. Before, it carried on starting up and started its own watchdog; when it closed, that watchdog took it for a crash and started another copy, every ~17 seconds, so the window kept flashing.

## 1.30.3 — Desktop apps can sign in with Google

- When a program on the laptop (Antigravity, Gemini CLI, gcloud and the like) opens its "Sign in with Google" page in MiniNet, MiniNet now hands that one page to the laptop's Chrome (or Edge), and the program gets its answer straight back. Google refuses to finish these app sign-ins inside MiniNet ("Your browser is not supported"), so before they got stuck. Websites' "Sign in with Google" still happens in MiniNet.

## 1.30.2 — Laptop input is never sent to the wrong window

- When an AI names a window and a popup (an antivirus alert, say) keeps it from coming to the front, MiniNet tries three times, then sends nothing and tells the AI which window is in the way.

## 1.30.1 — Laptop input goes to the right window

- desktop_type, desktop_key, desktop_click and desktop_scroll take a window (e.g. "Notepad"): MiniNet brings it to the front first, and every answer says which program the input went to. Before, a shortcut like alt+f4 went to whatever window happened to be in front.

## 1.30.0 — AIs can use the whole laptop

- AIs with a **Full** link (Gemini, Claude and others) can now work in any program on the laptop, not only browser tabs: **desktop_screenshot** (the whole screen), **desktop_click**, **desktop_type**, **desktop_key** (shortcuts like ctrl+s, alt+tab), **desktop_scroll**, **desktop_focus** (bring a window to the front), **desktop_open** (start a program) and **desktop_windows** (what is open).
- As the owner chose, these work straight away for Full links, with no asking. Links set to Look only, Browser or Business do not get them. Every desktop action is written to the audit log.

## 1.29.3 — Cleaner Gemini answers in the wake-up list

- When Gemini answers a wake-up, wake_list shows just its answer, without the app's buttons ("Copy prompt", "Redo"…).

## 1.29.2 — Gemini wake-ups arrive

- The Gemini app's empty message box says "Ask Gemini", which MiniNet took for an unsent draft and so never sent the wake-up. It now sees the box as empty, and wake-ups reach the Gemini chat.
- mission_verify can check the page title (title_contains), and a wrong check name now lists the right ones.

## 1.29.1 — Gemini fine-tuning

- Gemini gives up on a tool after about 20 seconds, so slow jobs now hand Gemini a job number after 12 seconds, and get_result waits at most 10 seconds each time.
- Tools that only look are also marked as not destructive, so Gemini no longer labels list_tabs and friends "Destructive".

## 1.29.0 — Gemini can use everything MiniNet offers

**Gemini (desktop app)**
- Gemini can do many steps in one go with the new **run_steps** tool, so it no longer stops halfway with "Maximum number of tool calls reached".
- Slow jobs (reading Gmail, waiting for a page) no longer fail in Gemini with "MCP request timed out": MiniNet answers with a job number and Gemini collects the result with **get_result**.
- **wake_me works in Gemini**: when the thing it waited for happens, MiniNet writes the wake-up into the same Gemini chat (keep that chat open in the Gemini app).
- Tools that only look (read a page, list tabs, check accounts…) are marked as read-only, so AI apps can let them run without a permission card.

**Everyone**
- Screenshots and read_screen now work while another window (Gemini, Claude, Codex…) covers MiniNet. Before, they timed out with "Could not take a picture of this tab in time".
- In AI control → One link per AI app, the access choice (Look only / Browser / Business / Full) is shown in full instead of being cut off as "…".
- AI control shows how to add MiniNet to Gemini.

## 1.28.0 — AIs can manage your downloads and the browser's own settings

**Downloads**
- AIs can list, pause, resume, cancel and retry downloads, open files, and install programs. Before any program or installer runs, you get a "Run it?" box and decide.
- AIs can delete downloaded files. Deleted files go to the Recycle Bin, so you can always get them back.
- The Downloads panel has its own Pause, Resume, Cancel, Retry and Delete buttons.
- Downloads cut off by closing the browser now show as "Stopped · Retry" instead of being stuck at the same size forever.
- The same file is never listed twice, and each row shows the real file name (for example "GeminiSetup (1).exe").

**The rest of the browser**
- AIs can read and change bookmarks, search or remove history pages, and change settings (theme, search engine, home page, ad blocker, data saver, tab sleeping and more).
- Clearing all history asks you first.
- Saved passwords (the vault) stay completely off limits to AIs.

## 1.19.0 — Safer browsing

Your AI can still do everything it did before. This update protects you from hackers and leaks.

**Your files and secrets**
- Tabs can only open files from your Downloads folder. The rest of your computer stays private, whoever asks.
- AIs never see what's typed in password or card boxes. They can still fill them in.
- Passwords an AI types are hidden in the activity bar, the audit log and mission records.
- Bank logins are no longer kept after you close the browser. Google, WhatsApp and the other sites in Accounts still stay signed in.

**Websites ask first**
- A site that wants your camera, microphone, location, notifications or what you copied now asks you once. Your answer is remembered, and you can change it in Settings → Site permissions.

**You stay in charge of AIs**
- "Are you sure?" pop-ups that can't be undone (delete, pay, transfer, cancel your account…) now come to you, unless the AI chose the answer on purpose. Pop-ups that nobody answers close themselves after 3 minutes, so a page never stays frozen.
- A new AI app needs your OK once before it can read your tabs, not only before it clicks.
- "Just this time" is now the main button on approval cards.
- **Action needed if you use the internet link:** the link you paste into Claude.ai, ChatGPT and other AI apps no longer contains your master key. Copy the new link from AI control and paste it into your AI app once. MiniNet shows a reminder the first time it opens.

**Downloads**
- A new download never replaces a file with the same name. It's saved as "name (1)".
- Before opening a program or script from the Downloads list, MiniNet asks you first.

**Fixes**
- A new install no longer opens a WhatsApp tab by itself before you set up Business.
- Extensions only run on the sites they were made for.
