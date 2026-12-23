# Jarvis Business Edition

Jarvis is a voice assistant for your business. It runs on your own Mac. You talk to it, or type.

It can:
- Learn about your business from your website, then answer questions about your prices and services.
- Find new enquiries in your email and write replies for you.
- Check your website for problems.
- Write quotes.
- Give you a morning summary, remind you of things and tell you before meetings.
- Read your calendar and email, and add events or send emails.

**Nothing is sent, booked or deleted until you say yes.**

Version 1.0.0

---

## Voice and name

**Settings → Voice** chooses the voice: Built-in Mac (free), ElevenLabs or Fish Audio. The saved
choice is the only voice used. For Fish Audio, add your key and a voice ID, press **Test voice**, then
choose it. `s3-pro-free` costs nothing (fair-use limits); `s3-pro` is paid. If Fish Audio fails, replies
show as text and a **Use Mac voice** button appears.

If you interrupt a Fish Audio sentence while it is still arriving, what is saved as heard is an
estimate from the time played. It is deliberately on the short side, and never the whole sentence.

**Settings → Assistant** changes the assistant's name (ATLAS unless you change it).

## Workspaces

The **Workspace** menu at the top keeps separate parts of your life apart: Personal, BODYiQ and Freelance
(which has its own **Project** menu). Each has its own memory, conversations, instructions and, apart from
Personal, business pages. Your keys, voice, spending limit and reminders are shared, and so is the short **Profile**,
which only changes when you type in it.

### A different Google account per workspace

The account you signed in with at Step 8 is the default, and every workspace uses it until you choose
otherwise. To give a workspace or project its own, open it, then **Business → Google** (**Workspace → Google**
in Personal) and click **Connect a different account**. A project uses its own account if it has one, else its
workspace's, else the default. An account that is disconnected shows as not connected; it never switches to
another one by itself.

- Email and Drive follow the workspace you are in.
- Changing an account starts a fresh chat and cancels approval cards made under the old one.
- Use **Reconnect** in Jarvis rather than Terminal when you change accounts.
- Extra sign-ins are kept in `business-data/google/`, encrypted by `gws`, and never go into git.
- If your Google Cloud app is in "Testing", add each new address as a test user. Google then asks you to sign
  in again after 7 days.

### One agenda across your calendars

With more than one account connected, "What's on today?" or "What's my week look like?" reads every calendar,
in time order, with each event labelled. "What BODYiQ meetings do I have?" reads only BODYiQ's. "When am I
free?", meeting heads-ups and the morning brief also cover them all. A shared invitation shows once when Google
confirms it is the same event. If one calendar can't be read, you get the others and Jarvis says which is missing.

- A new event goes on the current workspace's calendar unless you name another. The approval card shows which.
- Another workspace's event details are used for that one answer. The chat history only records that a combined
  agenda was shown, so ask again if you want to follow up.
- Only each account's main calendar is read.

To change the list of workspaces, edit `server/workspace-seed.js`.

## Linear (BODYiQ)

BODYiQ can read your Linear tickets: "what should I work on next?", "what's blocking me?", "give me the context for BIQ 123". It is read only.

Connect it on the BODYiQ Business page, **Connected Sources** tab, with a Linear personal API key (Linear: Settings, Account, Security & access). Allow **Read** only, limited to your BODYiQ team. The key is kept in `business-data/sources/`, readable by your Mac account only, not encrypted, and is never shown again. **Disconnect** removes it from this computer; delete the key in Linear to cancel it for good.

A ticket counts as blocked only when Linear records it: an unfinished "blocked by" ticket, or a status or label named Blocked.

The **Roadmap** tab shows the work in order, what is blocked, due and stale, and which tickets belong to Partner Program and D2D. The order is: urgent or overdue, then a confirmed launch within 14 days, in progress, unblocks your other work, high priority or due within 7 days, and the rest. Your pins go on top ("put BIQ 12 first today"). A ticket joins a launch only when you confirm it; word matches are shown as suggestions. Pins and links are ATLAS's own notes, kept as ticket ids in `business-data/sources/bodyiq/linear-roadmap.json`, and never change Linear. **Refresh Linear** reads again without using Claude.

While ATLAS is running it checks Linear quietly at **9:00 AM and 4:00 PM Denver time** (one catch-up after sleep; a failed read is retried after 15 minutes). Attention then lists, at most five at a time: newly assigned urgent or high tickets, tickets that became blocked or unblocked, due within 3 days or overdue, in-progress tickets with no update for 5 days, and launch-linked tickets at risk. The first check only records a starting point for changes. Dismiss hides a row until something new happens. Only ids and short fingerprints are kept (`linear-monitor.json`).

## The easy way: let Claude set it up for you

1. Download `jarvis-business-edition-1.0.0.zip` from the **Releases** part of this page.
2. Double-click the zip to open it. Move the `jarvis-business-edition` folder into your **Documents** folder.
3. Open Claude. The best is the **Claude desktop app** (the **Code** tab) or **Claude Code**, because they can do
   the steps for you. Choose the `jarvis-business-edition` folder when it asks which folder to work in.
4. Type this and press Enter:

   > Read README.md in this folder and set up Jarvis for me, step by step.

5. Claude will guide you. You will click a few things yourself, such as signing in to websites and pasting
   your keys into Jarvis.

If you use Claude in a normal chat, paste this whole file in instead. Claude will tell you what to do at each step.

It takes about 20 to 30 minutes. Google (calendar and email) can take longer.

## What you need
- A **Mac** with **Google Chrome**.
- A **Claude account with a little credit** ($5 is enough to start). Jarvis uses it to think. Most people spend
  a few dollars a month. Jarvis has its own monthly limit, so it can't spend more than you allow.
- Optional: **ElevenLabs** or **Fish Audio** for a natural voice, and **Deepgram** for better listening. Without them, Jarvis uses the
  Mac's voice and Chrome's listening, which are free.
- Optional: **Google**, for calendar, email and saving quotes to Google Drive.

## Your privacy
- Everything stays on your Mac, in the `jarvis-business-edition` folder: your conversations, memory, business
  details, settings and keys. Nothing comes back to the people who made Jarvis.
- To answer you, what you say goes to Claude (by Anthropic). If you add those keys, your voice also goes to
  Deepgram, and replies go to the voice service you choose (ElevenLabs or Fish Audio). Only the parts of your calendar and email that are needed for
  an answer go to Claude.
- **Business → Privacy → Delete everything** removes what Jarvis keeps about you and your business (memory,
  conversations, reminders, enquiries, quotes, reports and logs). Your keys and settings stay, so Jarvis still works.
  To remove everything, delete the whole `jarvis-business-edition` folder.

## Licence
Free to use for yourself and your business. Not for resale. See `LICENSE.txt`.

---

# Setup steps (for Claude)

**Claude: the person you are helping owns a small business and has probably never used Terminal. Follow
these steps in order, one at a time. Before each step, say in one simple sentence what it does and why.
After each step, check it worked before you go on. Use short sentences and everyday words.**

**Rules for you, Claude (read these first):**
- **Never ask the person to paste a key, password or code into this chat.** Never read, print, open or edit
  the `.env` file. Keys are pasted only into Jarvis's own setup screen, in Chrome.
- The person makes their own accounts, signs in, and types any password or card number themselves, on the
  service's own website. You only tell them what they will see and where to click.
- Install only what these steps name. Ask before you install anything else.
- If you can run commands, run them yourself and explain each one first. If you can't (for example in a normal
  chat), tell the person exactly what to type, where, and what they should see.
- If a step fails, say what went wrong in one sentence and try the fix under that step. If it still fails, stop
  and tell them exactly what to send to the person who gave them Jarvis.
- This is for a Mac only. On Windows, stop and say it isn't supported yet.

## Step 1. Check the Jarvis folder
The folder should be called `jarvis-business-edition` and hold `Start Jarvis.command`, `server` and `public`.
If it is still in Downloads, suggest moving it to Documents first.

## Step 2. Check the Mac has Node.js (the engine Jarvis runs on)
Run `node --version` in Terminal.
- If it shows `v20.12` or higher (for example `v22.11.0`), go to Step 3.
- If it says "command not found" or shows a lower number: ask them to download the **LTS** installer from
  https://nodejs.org, open it and click through. They type their Mac password themselves if asked. Then close
  Terminal, open it again, and run `node --version` again.

## Step 3. Get a Claude key (required)
Explain, then let them do it in Chrome:
1. Open https://platform.claude.com and sign up or sign in.
2. Under **Billing**, add credit ($5 is plenty to start). They type their card details themselves.
3. Recommended: under **Limits**, set a monthly spend limit (for example $25), as a safety net.
4. Under **API keys**, click **Create key**, name it "Jarvis" and **copy** it. They don't paste it anywhere yet.

## Step 4. Optional: a natural voice (ElevenLabs) and better listening (Deepgram)
Both are optional. Ask if they want them. Without them, Jarvis is free to use apart from Claude.
- **ElevenLabs** (voice): sign up at https://elevenlabs.io, then copy an API key from the **API Keys** page in
  their profile.
- **Deepgram** (listening): sign up at https://console.deepgram.com/signup (free credit, no card needed), then
  **Settings → API Keys → Create a New API Key**, and copy it. It is shown only once.

## Step 5. Start Jarvis
Ask them to double-click **Start Jarvis** in the folder.
- The first time, macOS may say it can't check the developer. They click **Done**, open
  **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to "Start Jarvis".
  This only happens once.
- A Terminal window opens. The first start takes a little longer while it gets ready. **They keep this window
  open while they use Jarvis.** Closing it stops Jarvis.
- Chrome opens at http://localhost:8766. If it doesn't, they open Chrome and go to that address.
- If it says something else is using the address, Jarvis is already running in another window.
(If you can run commands, `npm install` then `npm start` in the folder does the same thing.)

## Step 6. Finish on Jarvis's setup screen (the person does this, in Chrome)
The setup screen asks, one step at a time, for:
1. **Their name and business name.**
2. **Claude key:** they paste it into the box and click **Save**.
3. **Google:** skip it for now unless they want it (Step 8).
4. **Voice and listening:** paste the optional keys, or continue without them.
5. **Microphone:** click **Allow** when Chrome asks.
Then click **Check my setup**. Every line should say **Working** or **Optional**. If a line says
**Needs fixing**, read it to them: it says what to do.

## Step 7. First ten minutes
Suggest they try:
1. Click **Business**, type their website address and click **Read my website**. Check the "About your
   business" page Jarvis writes, fix anything wrong, then click **Save**.
2. Press the Space bar (or click **Talk**) and ask "What do we charge for…?" about one of their services.
3. On the Business page, click **Check my website**.

## Step 8. Optional: connect Google (calendar, email, Drive)
This is the hardest step. Tell them first that it can take 30 minutes or more, and they can skip it and do
it later. Everything else works without Google.
Jarvis reads Google through Google's free command-line tool, `gws`, on this Mac.
1. Check if it is already there: `~/.local/bin/gws --version`. If it shows a version, go to point 4.
2. If not, open the tool's official page (https://github.com/googleworkspace/cli), read its current install
   steps and install it. Explain each command before you run it.
3. If it ends up somewhere other than `~/.local/bin/gws`, note the full path. Jarvis's `.env` file has a line
   `GWS_PATH=` for it. Ask the person to add the path themselves. Don't do it yourself.
4. Sign in: ask them to run `gws auth login -s drive,gmail,sheets,docs,calendar` themselves. Their browser opens.
   They sign in with the Google account the business uses and **tick every box** Google shows. If Terminal
   first shows a list of choices, they press Return.
   - If `gws` says it needs a Google Cloud project or "client" first, follow the tool's own guide for that,
     step by step, explaining each screen. The person clicks and confirms everything themselves.
5. In Jarvis, open **Business → Setup** and click **Check again** next to Google.
6. Other accounts for other workspaces are added inside Jarvis, on the **Google** tab. They sign in themselves.

## If something goes wrong later
- "Google sign-in needed": open that workspace, then **Business → Google** and click **Reconnect**. They sign in themselves.
- Any key problem: in Jarvis, open **Business → Setup** and click **Check my setup**. They can paste a new key there.
- Jarvis doesn't open: check the Terminal window from Step 5 is still open, or double-click **Start Jarvis** again.
