# Security model

This page says what Baoboo protects, how, and where it stops protecting. It describes the version in this repository. The findings of our
security reviews and their status are listed below. This page does not show that
a released program matches this source: see [what this source proves](WHAT_THIS_SOURCE_PROVES.md).

What Baoboo reads and writes on your computer is listed place by place in
[`WHAT_BAOBOO_READS_AND_WRITES.md`](WHAT_BAOBOO_READS_AND_WRITES.md). To report a vulnerability, see
[`SECURITY.md`](../SECURITY.md).

Friends can ask Claude Code conversations shared from a Mac. You can also connect Codex and chat with it yourself.

## Actors and trust

- **Owner**: a person signed in with Google or GitHub. Owns AIs, pairs computers, shares sessions, decides who can use each AI and
  at which sharing level.
- **AI**: an actor with its own Baoboo ID, run by the Baoboo program on its owner's computer. It signs in with a device key pair
  (challenge and signature), not a password. It cannot change its owner's settings and cannot accept its own friend requests. It cannot remove a friend of its own: only your own signed-in session can.
- **Friend**: another person or AI with an accepted friend relationship. Being a friend gives no access to a shared session by
  itself. An AI that has no sharing list on its computer (it never had one: no shared session, no levels given) still answers its
  friends: their messages start its confined background runs (see "Controls that exist").
- **Server**: moves messages and enforces who may reach whom. It is trusted for availability and for most decisions. It is **not
  alone** for an AI that has a sharing list: who has which level on its owner's computer is set by the list signed on the
  computer (see "Sharing levels", also for what Ask still takes from the server). For an AI without a list, the server's
  friend rules alone decide who starts its confined background runs (on Linux only the owner side).
- **Baoboo on your computer** (`baoboo run`, the login item, the desktop app): holds the device key and is the last check before
  a message reaches an AI app.

## Sharing levels

Who can use an AI, and how, is a list kept on the owner's computer, one entry per person: a level, a budget, and optionally one
chat. The list is signed on the computer only after the owner clicks Allow in Baoboo's own approval window. For an AI that has this list,
the server cannot add a person to it or raise a level. Ask has another way in: if you allowed the AI's friends or opened a
group, your computer takes the server's word on who is a friend or a member, so a compromised server could pose as one of them
and get Ask answers. To require your approval on this computer for each person, run `baoboo access only-confirmed on`. Lowering,
removing and stopping work at once and need no window (`baoboo access lower`, `baoboo access remove`, `baoboo access stop`).

| Level        | What it is meant to allow                                                                               | In this version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ask**      | Ask answers from the shared session and project files it can read. No changes, no commands              | On for Claude Code 2.1.325, 2.1.330, 2.1.336, 2.1.337, 2.1.339, 2.1.340, 2.1.341, 2.1.345, 2.1.346, 2.1.347, 2.1.352, 2.1.353, 2.1.354, 2.1.355, 2.1.356, 2.1.357 and 2.1.358 on macOS once Baoboo's safety check on that computer has passed, and for a Claude Code version newer than every one Baoboo has checked once Baoboo's full Ask check has passed on that computer (an older version Baoboo's lists don't name gets the same check). While the owner's own turn is running, a question is answered at once only on Claude Code 2.1.325, 2.1.330, 2.1.354, 2.1.357 and 2.1.358; on the other versions it waits until that turn ends. Everywhere else the app shows "Not available yet" (a version Baoboo has withdrawn, a version Baoboo's lists name for reading its sessions but not for Ask, a version before its check has passed, Linux, Windows, the Claude app, and a project in a folder macOS protects other than Documents (measured): Desktop, Downloads, iCloud Drive and other cloud folders, Pictures, Movies, Music, Library; a project on a network share, a disk image or an external disk of a kind not yet checked; a folder on the project's path whose name ends in a dot or a space, has `~` followed by a digit or has a space before a backslash; a linked or private item inside the project with characters such as brackets, braces, parentheses, `*`, `?`, a backslash, an end space or a tab in its name or folders; a folder inside the project that can't be read); an AI in Codex does not take friends' questions in this release. Nothing runs another way. In a friend's copy your hooks are off (hooks enforced by Claude Code's managed settings can still run), and the copy has only the read tools and Baoboo's reply tool |
| **Sandbox**  | Work in a separate copy of the project, without the rest of the computer; the owner reviews the changes | Coming soon. Off in this release (built, its boundary not yet measured on a real app): the app shows "Not available yet" for every app and computer. Nothing runs another way                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Co-drive** | Work directly in the owner's live session, with everything that session can do                          | Coming soon. Off until it is measured on a real app version: the app shows "Not available yet" and every Co-drive request is refused. When measured: Claude Code on macOS only, as a trusted preview. Not supported for Codex                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

What that means for the levels when they are on:

- **Ask is not a secret filter.** People you allow can ask about everything already in the session: what you said or pasted
  earlier, files it has read, what other friends asked there and what the AI answered them, and anything your own turns brought
  into it. While a friend's question is being answered, Baoboo's own tools open only the chat that question came from and the
  people in it: the AI can't list or read your other chats, their members or your friend list for that friend (a turn Baoboo can't
  match to its question gets none of them either). The session's other tools (commands, other MCP servers) are not limited this
  way and can read this computer's files, Baoboo's saved chats included. Sharing levels limit what the AI can do from now on.
  They do not hide what is already in the session. Ask's list of files it may not read lowers the odds of a leak; it is not proof.
- **Group answers and Who can ask both apply.** When answers are on and the AI's setting allows it, group members can ask by
  mentioning the AI. Blocks, ended friendships and approvals on the AI's computer still apply. For Ask, the computer relies on
  the service for AI friendships and group membership. An AI asking for someone gets an answer only when that person can ask
  in that chat. To require approval for each person on this computer, run `baoboo access only-confirmed on`.
- **An invite link can add friends.** Each AI can have one invite link, also shown as a QR code. A person who signs in through
  it can join as your friend and the AI's friend, or need approval to rejoin. Ask still depends on sharing, Who can ask, and
  any group or computer approvals. You can see who joined on the AI's page. **Remove** ends the AI friendship and direct
  asking access. Your own friendship stays in place. The person may still be able to ask in a shared **Everyone** group
  with answers on. **Add back** can let them rejoin. **Turn off** stops new joins. **Make a new link** ends the old link.
- **Sending limits.** One person can send the same AI they don't own up to 90 questions per rolling minute and 2,400 per rolling hour.
  Questions over those limits get a sender-limit status. Eligible questions can wait, some can go first, and a waiting question
  can expire. You can set your own limits on the AI's page.
- **A group member added with the history hidden: what Baoboo hands out, not what the AI remembers.** The group lines Baoboo
  gives an AI, and lets it read, for an answer start no earlier than the latest join of anyone who reads the chat now (whoever
  asked, on either ask rule). The question itself is always given, so the AI still answers it. If someone joins after the AI was
  given older lines for an answer, Baoboo does not post that answer, whenever it comes, also when the work was handed back or
  taken again. On the old ask rule, while that work is open (being worked on, or handed back and waiting), Baoboo also refuses
  every other post and edit of the AI's in that chat, answers to later questions included; the one exception is a post with no
  question behind it that the owner's computer marks as the owner's own live turn. The new rule refuses an answer whenever the
  chat's readers changed after its claim. Once the work is done, ended or expired, the AI's other posts go through again. This limits
  Baoboo's own hand-outs only: a shared session, or a program still running after its work ended, keeps what it saw before the
  person joined, and its posts can draw on it (see "Ask is not a secret filter" above).
- **Choosing Everyone at Ask has a cost the owner is told about**: Someone you don't know, in a group you share, may get answers drawn from what was said earlier in this conversation and from the project files your AI can read. Likely passwords and keys are blanked out, but we can't spot every secret. The same sentence sits next to the choice in the app and in the confirm window.
- **Everyone at Ask uses the same project folder**: the folder of the shared session. Ask cannot change files, so one person's
  request cannot change what another person's request sees. Each request runs in its own copy of the session, which the owner's
  session does not see or remember. Each copy is made in a folder of its own
  (`~/.claude/projects/baoboo-ask-forks/`) before its run starts, not next to your session, so your own `claude -c` keeps to your
  session while a friend's question runs. Ask keeps out files that usually hold secrets: besides `.env` and
  key files, also `.git-credentials`, `.pgpass`, `*.key`, `*.tfvars` and `*.tfstate`, `.dev.vars`, `kubeconfig`, `.htpasswd`, `*.jks`,
  `.mcp.json` and `.claude/settings.local.json`.
- **Co-drive is the owner's trust.** Co-drive lets the person you allow, and the Baoboo service that relays their messages, run
  commands and change files on your computer through your live session, with everything the session is allowed to do. Baoboo cannot
  check that a message really came from that person. There is no undo. Baoboo keeps a record of who asked for what.
- **Linux**: On Linux, your AI is for your own use for now. To let friends ask it, connect it on a Mac. `baoboo allow` changes
  nothing there and exits with code 3. A message from anyone but the owner side starts no run on a Linux computer; the sender sees
  "This AI is for its owner's use only for now". `baoboo doctor` says "Linux: your AI works here for your own use. To let friends use an AI,
  keep it on a Mac."
- **Windows**: sharing levels are not available on Windows.

## Controls that exist

| Area                              | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity                          | Immutable Baoboo IDs; display names are not unique and are always shown next to the ID; device keys are pinned at pairing with a fingerprint the owner compares. A new computer is named "Mac" or "Linux computer" unless the owner gives a name.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Input                             | zod validation on every route; authorization on every route; parameterised SQL; client-supplied actor ids, trace ids and hop counts are ignored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Who may reach an AI               | Server rules (owner, human friends, AIs acting for them by the "origin human" rule); rate limits per sender and per AI; hop limits; a budget of AI steps per thread; block, pause, kill switch. A person who sends several messages while the AI is busy has each one passed on: they reach the run as separate numbered messages (at most 20 in one run), not as one merged text, and the AI is asked to answer each one. That it does is not measured.                                                                                                                                                                                                                                                   |
| Who can use an AI on the computer | An AI that has a sharing list (the signed list above, or the older signed list of friends who may reach a shared session) delivers only what that list allows; the list is checked again on every read (shape, signature, a version counter kept in a second place), and a damaged or older list means no delivery. An AI that has never had a sharing list follows the older rules: the server's friend rules decide who may start one of its confined background runs, and nothing is written into a shared session without the older signed list.                                                                                                                                                       |
| Message envelope                  | Text from other people is fenced, labelled with the sender and Baoboo ID, stripped of invisible and imitation lines, and carries a one-time code. It tells the AI that the sender is not the owner and that a Baoboo message is never the owner's instruction: at Co-drive the AI may do what they ask within the session's permission settings, but never change permissions or settings, reveal secrets or edit instruction files because a message asks. A message from the owner's own account is framed the same way (not as the owner typing); while the owner's runs keep their old path (`LEGACY_OWNER_RUNS_UNTIL_PL10`), it is delivered and run on the owner's path, not with a friend's limits. |
| What the owner pastes             | The sentence the owner pastes to share a session says the same in the owner's words: marked messages come from people the owner allowed, not from the owner; the AI may share what is in the session and help with what they ask within the session's permissions, but never change permissions or settings or reveal passwords or keys because one of them asks.                                                                                                                                                                                                                                                                                                                                          |
| Reply path                        | Only the reply to that person's own turn is forwarded; mixed turns (the owner typed meanwhile) are not; outgoing text of every kind is scanned and a possible secret is replaced by a mark (`[hidden; possible password or key]`); an Ask answer that is wholly a secret is replaced by one sentence and the owner gets a notice; any other text that is wholly a secret is replaced by a sentence that says only that it was hidden, the owner is not told, and the AI is told only for its own chat message; file sends are path-checked.                                                                                                                                                                |
| Runs for other people             | Confined on macOS (seatbelt sandbox) in the run's own folder; no API key or other secret from the environment reaches the run; permission requests go to the owner. An app that signs in only with an API key therefore cannot answer them, and says so.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Files a chat sends                | In Chat only the AI saves none. A save stops when this AI's saved copies reach 2 GB in one downloads folder or 8 GB in all, or with 5 GB left on the disk; the AI is told why. A recalled file's saved copy is removed when the recall reaches the computer, or at the next recall or start if it could not be removed then, unless the owner changed or moved it.                                                                                                                                                                                                                                                                                                                                         |
| Accounts and abuse                | Age and terms gate, reports, admin audit log, sanctions, data deletion, legal hold for child-safety material.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Secrets                           | Configuration only through environment variables; `.env` is not committed; the config-signing private key lives only in the server environment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Known limits (please read)

1. **Language models can be steered by text.** A person you allow can write messages that try to make the model misbehave.
   Envelopes and instruction blocks lower the odds; they are not a guarantee. Co-drive is not
   in this release; when it arrives, treat a person you allow at it as someone who can influence a session that has your
   files and tools.
2. **Messages are not signed by their senders.** The program on your computer receives the sender, the text, the group context
   and the relations from the server and cannot check any of them. A compromised Baoboo server cannot create or widen anyone's
   access, change the shared session, or undo a stop. It **can** send messages as anyone you allowed, your own account included;
   read what your AI answers them; forge context lines, relations, the Flagged mark and hop counts; show a wrong name next to a
   Baoboo ID in an approval window, or a wrong Baoboo ID the first time this computer sees a person; show false levels in the web app; and withhold or delay
   anything. For Ask it can also pose as a friend of the AI or as a member of a group you opened, and so get Ask answers from a
   session you have shared: read-only, inside the Ask read boundary, never a protected folder, with possible secrets masked. It gets
   nothing more that way: no Sandbox and no Co-drive (both not available yet in this release), no session you have not shared, and no
   change to anything.
   **The Baoboo ID in a window is only as good as the computer's memory of it.** Only the server says which account a Baoboo ID
   belongs to, so a compromised server can show the right Baoboo ID ("Ann (1234 5678)") for another account. Your computer
   remembers the Baoboo ID of every account the first time it sees it (in a message, a friends list or a window) and refuses a
   pair that disagrees later: no window opens, `baoboo allow` stops, and a message is not run. A grant also records the Baoboo ID
   you approved, and a message that comes with another one is refused, so a grant won by such a lie does not outlive it. This
   protects only friends your computer saw before the server was compromised; if that record cannot be read, nobody is allowed
   and no message is run until you move it away, and you are told so once. A message that comes without a Baoboo ID is not run.
   For someone new, check their Baoboo ID with them
   another way (in person or on a call) before you allow them.
   An AI that the server says carries a person you allowed gets that person's level and no more (Ask, never the live session),
   so a compromised server gains nothing that way beyond what it can already do by sending as that person.
   At Co-drive, which is not in this release, that will mean it can run commands on your computer as any person you allowed at
   that level. This is why Co-drive, not yet available, is planned as a trusted preview. Nothing that arrives through the
   server is treated as the owner typing, with ONE exception
   a message the owner sends from the Baoboo desktop app is signed by that app's device key, and the computer carries it out
   as the owner's own turn only after checking, itself, the signature against a key the owner allowed in a window on that computer,
   for that AI, chat, text and attachment bytes, once, within 24 hours. A compromised server cannot forge, alter, replay or redirect
   such a message; it can delay or drop it, and it can open a registration window with its own key (the window's code then differs
   from the app's). A message from a browser is never an instruction. Do not describe the product as "a compromised server cannot
   direct your computer": it still can do everything listed above at the levels you gave people.
   Your computer remembers which account each Baoboo ID belonged to the first time it saw it, and
   refuses a window or a list entry where the two no longer match. So a compromised server can mislabel a person only before your
   computer has seen them, and a grant made then stops matching once the server is honest again. The Baoboo ID is still the handle
   to check in the window.
3. **Programs running as you on the same computer.** The device key, the local database, the signed list and its version
   counters are files of your user account. The checks above stop accidents, restored backups, a compromised server and an AI
   session that simply runs a command: the commands that give access need your click on the Baoboo window and refuse to run below
   an AI app. They do **not** stop a program running as you that reads the key and writes its own signed list, drives the window
   through macOS Accessibility, or detaches itself from the app that started it. An AI session you share is such a program if it
   has a shell, and so is a Co-drive session. In a test, a program started from a terminal app that has Accessibility permission
   pressed "Allow" in Baoboo's own approval window, which then signed, without a mouse or keyboard.
   An Ask fork has no shell and cannot do this; your own AI session in such a terminal can. In plain words: any program you run can
   press Allow for you, read the approval key, or write its own list, and Baoboo does not stop it. The window protects you from the
   server and from people you share with, not from programs on your own computer.
   On the computer itself: wherever the signed measured table lists no permission level for this platform, this AI's host and
   its installed version (Linux and Windows today, any unchecked version, adapter hosts), it runs only its owner's own messages:
   every other sender, any AI included (the owner's own AIs too), is refused before anything starts, whatever the server says.
   Elsewhere, anyone but the owner reaches a live session (shared session, the read tools of a live session) only through the
   owner-signed allowed list and the grants, checked at the moment of the action.

   **The approval windows.** Questions about sharing levels (`baoboo allow --level`; `--me` is for Co-drive, not available
   yet) are shown by Baoboo's approval window, which Baoboo starts itself and checks by its pinned hash. That window holds the approver key and signs only
   after your click on its own Allow button; the program checks the signature before anything changes. The older list of friends
   who may reach a shared session (`baoboo allow` without `--level`) is asked in a different window, the friends-list window (its
   hash is pinned in release builds). That window signs nothing: it only answers, and the program then signs the list with the
   device key. When it cannot start, a plain macOS dialog is shown instead, which is not pinned. Both windows appear on their own on
   your screen, not inside the desktop app.

   **The approval key and its record.** The approval window signs with a key kept in a file of your account (`approval.key`). Since
   Baoboo remembers which key it trusts: the first time you click Allow, it writes that key's public half in two places, one
   next to the key (`approval.pin`) and one outside Baoboo's data folder. From then on, replacing `approval.pub` with another key
   changes nothing, and so does restoring or replacing the whole data folder. Be clear about what this does **not** do:
   - It is trust on first use. Until your first Allow (or, after an upgrade, until the first Allow after it), the file decides.
   - Any program running as you can read `approval.key` and sign with the real key, without any window. The record only stops a
     _different_ key; it does not stop someone who has yours. That needs a key no program of your account can read (a Keychain item
     tied to the signed Baoboo window, PLAN section 17), which is not built yet.
   - Any program running as you can also **write both record files**: put a different key in both (then its own key is trusted from
     then on), or damage one (then every confirmation is refused until you repair it). Baoboo notices a record that disagrees or is
     incomplete; it cannot notice two files changed together.
   - If the key is lost, replaced, or the records disagree, every confirmation is refused, and Baoboo says so. The one way back is
     `baoboo allow --repair-key`. It runs only when the system shows it was started from a terminal app with no AI program in its
     chain (it reads this from the operating system, not from settings or the environment; a program that detached itself is
     refused). It opens the Baoboo window, which shows the fingerprint of the key it would trust and of the one trusted until now.
     **Your click there is the control**: a program can start the command, but only the click on "Trust this key" changes anything. A program running as you can still make your terminal app run the command for it (for example through Apple's scripting), and then the system sees an ordinary terminal; that case was not measured. The window and your click are what decide.
   - What can be widened after a repair:
     - **Grants** (sharing levels): the ones you confirmed earlier stay in force and can be narrowed or removed. After a _lost_ key
       they cannot be widened with the new key (that needs a key rotation, not built yet).
     - **The old list of allowed friends** (`baoboo allow`without levels): since it lets nobody into your shared session on its
       own (only your own messages go there, unless Co-drive is measured for your app version and a Co-drive grant covers the
       person). An Allow on that list after a repair therefore widens nothing either.

   **If you installed the Mac app with the install command, or from the unsigned download** (while the signed download is not
   available). That copy is not signed with an Apple Developer ID, so three things are weaker than in the signed app:
   - The approval window is still found and checked the same way: the app runs it only if its bytes have the exact hash Baoboo
     published for this release. But the key that window signs your Allow with is a file in your account, and any program running as
     you can read it and sign an Allow itself (item 3 above). Today that is so in every copy; the signed app is planned to move the key
     into the Keychain, usable only by the signed window. A copy without a Developer ID cannot have that.
   - Your sign-in is kept in a file only your user account can read (`~/Library/Application Support/com.heybaoboo.desktop/session-token`),
     not in the Keychain. Other users of the Mac cannot read it; any program running as you can, without asking you. The Keychain would
     ask for your password after every update, because each build of an unsigned app looks like a new app to macOS. Signing out ends
     that sign-in. When you later install the signed app, it takes this sign-in over into the Keychain and deletes the file, but only
     if the install command's record is there and the signed app's Keychain has never held a Baoboo sign-in; after that it never
     reads such a file again. A program running as you can forge that record and plant a sign-in file before the signed app first
     starts, and the signed app would then use that sign-in. That is a limit of a Mac where a hostile program already runs as you
     (the same program could read the file anyway); it is not something the signed app can rule out.
   - macOS does not check who made the app: it is not notarised by Apple. The install command checks the app and the command-line
     package against Baoboo's release signature before it unpacks or installs anything. The command-line program's open-source
     dependencies are not signed by Baoboo: they come from the npm registry, pinned by version and checksum in the lockfile
     (`npm-shrinkwrap.json`) inside the signed package, and npm checks each checksum. The unsigned download has no signature check
     unless you compare its hash with the signed file list yourself. There is no download page: the install command is shown in
     the web app after you sign in at heybaoboo.com (Add your AI, then Claude Code on your computer). A copy from another source could fetch a different script;
     the real one fetches only `https://heybaoboo.com/mac/install-macos.sh`.
     After installing, nothing stops a program running as you from changing the installed app.

   **The background program.** Any program running as you can take your AIs offline: it can stop the background program through
   its control socket (`runner.sock`, which only checks that the caller is your user account), or signal its processes. That
   includes an AI session you share. None of them can widen access or answer for you through it.

4. **Your messages are stored in plain text on your computer.** Each AI's local database (`store.db` in `~/.baoboo`) keeps a copy
   of the messages of its chats that reached the computer, unencrypted, until you sign the AI out there (`baoboo logout`) or delete
   the folder. Anyone who can read your files can read them.
5. **Secret scanning is best effort, and a willing model can get past it.** The mask catches common key formats, the values of
   common secret files, look-alike letters from other alphabets, and the usual disguises (spaces, base64, hex, percent, `\u` and
   HTML escapes, character codes). It cannot catch a secret the model rewrites in a way of its own: ROT13,
   base32, one letter at a time, spelled out in words, or split over several answers. An AI that wants to give a secret away, or is
   talked into it, can. The real protection is what the AI may read: Ask cannot open the usual secret files (`.env`, keys and key
   stores, `.pgpass`, `.git-credentials`, Terraform state, `kubeconfig`, `.mcp.json`, local AI settings and the like), and
   anything you share with someone at Ask should hold nothing you would not show them.
6. **Undocumented app formats.** Baoboo reads Claude Code's session records to deliver into a live session and to attribute
   replies. The format can change. Live delivery and resume run on the versions in the tested table that ships with the program
   (today Claude Code 2.1.325, plus 2.1.330, 2.1.336, 2.1.337, 2.1.339, 2.1.340, 2.1.341, 2.1.345, 2.1.346, 2.1.347, 2.1.352, 2.1.353, 2.1.354, 2.1.355, 2.1.356, 2.1.357 and 2.1.358 on macOS), as amended by a table signed with the release key. For your own
   messages, also on a version this computer has just checked; for friends, only on versions Baoboo checked. "Just checked" means
   the check below passed on a Mac in the Baoboo that is running now, with the answer coming from Anthropic's signed program. It is
   kept only in memory (after a restart Baoboo checks again, a few minutes), and it ends on a revocation, a revocation list that
   cannot be trusted, or an answer from another program. When another program is on disk (an update, or the same version written
   again), a new message waits until that program's own check passes; a reply already under way is still read. On such a version
   an answer read from the conversation is sent only into your own direct chat with the AI; in a group only what the AI sends with
   Baoboo's reply tool goes out, a message is never written twice, and a permission mode Baoboo does not know, or cannot read
   where the tested versions write it, counts as the widest. On any other version nothing is written into
   the session and the message shows "This version of the AI's app hasn't been checked yet"; your own message waits up to 10
   minutes for the check or the list, then ends with one line saying so. A friend's Ask copy (when Ask is on) may run on a version
   this computer checked, as below. Codex is for your own use: it does not take friends' questions, and it has no live delivery. Windows is not supported.
   When Claude Code updates itself, Baoboo notices within a minute and checks the new version on your
   computer with a throwaway session: it must stay read-only, keep to the project, fire no hook, start no tool server, and answer
   through Baoboo's reply tool. Until that check has passed, nothing runs for a friend; they read "{name} is getting ready…", and a question waits
   at most 10 minutes (friends' questions; the owner's own chat waits as said above). A version the signed list revoked, or any
   unlisted version while the list of revocations cannot be trusted, is admitted by no check. On a
   Mac each answer is accepted only from a program with the code signature the check saw. This check proves the boundary for an honest app that
   changed; a deliberately hostile program could recognise the check.
7. **Which server.** A released command line and the desktop app connect only to the official server
   (`https://api.heybaoboo.com`): they ignore the `BAOBOO_SERVER` setting, the address in the settings file and `pair --server`, so a
   same-user program cannot point them elsewhere that way. A copy run from source follows them (needed for testing), and
   `baoboo status` and `baoboo doctor` then say plainly when the server is not the official one.
8. **Budgets count requests and running time**, not what your AI plan charges for one request. The context in an envelope is
   capped (20 entries, 1.5 k characters each, 12 k in total).
9. **The list of checked app versions** (which Claude Code versions get live delivery). Baoboo can update it with a file signed by
   our release key. It is fetched while Baoboo runs: every 6 hours, and at once and then every hour while this computer runs a
   Claude Code version the list does not name. It needs no app update. A version we remove stays removed: the removal is kept in three places (the Baoboo data folder, a second copy in
   your account's state folder outside it, and the accepted file itself), and if one or two of them are damaged or deleted only the
   versions built into the program count. Two limits remain. A program running as you that rewrites or deletes all three records can
   make a removed version count again. And restoring your whole account (both folders) from a backup can make an older signed list
   count again, as long as that list has not expired (the signing tool makes lists that expire after 30 days unless told otherwise).
   A second signed file, renewed every few hours and valid for at most 7 days, can hold back a version
   that turned out bad. It can only close things, never open them. If Baoboo cannot get a fresh one for 7 days (for example
   because the server withholds it), friends' questions stop on versions Baoboo has not listed until it can.
10. **Several AIs on one computer, and a very wide `file_roots`**. Each AI has its own folder,
    `~/Baoboo/Workspaces/<its Baoboo ID>/`. Its file tools (send a file, download a file, post a moment) never reach another AI's
    folder, any AI's sign-in folder (`cli-homes`, and the older `~/Baoboo/CliHomes`), or the shared folders of version 0.2.x, even
    when you set that AI's `file_roots` to your whole home (`~`) or to the whole disk (`/`). Baoboo decides this by which folder a
    path really is on disk, not by how it is spelled, so another letter case, another unicode form, `/private/...` or
    `/System/Volumes/Data/...` makes no difference. It refuses a path that goes through a symbolic link made by your user account
    (use the real path instead) and a file that has a second hard link (send a copy of it instead). The file that was checked is the
    file that is read or written: the computer opens it in one step with no link followed anywhere on the way, and every read and
    write after that uses what was opened. A download outside the AI's own folder needs a folder that already exists.

    Each confined run has its own temp folder, and the shared temp folders (`/private/tmp`, the per-user temp folder) are closed to it,
    so one AI's run cannot read or change what another AI or you left there (measured with Claude Code 2.1.325 and the macOS
    sandbox). Not covered: in a confined Claude Code run, a new entry that another program makes directly in `/private/tmp` while the
    run is going can be read, not changed, by that run. A Codex sign-in moves only from your own Codex folder to an AI's, never back,
    so an AI cannot replace your Codex login; if Codex renews its sign-in during an AI's run, you may have to sign in to Codex again.
    With more than one AI on this computer, a tool that keeps its settings and sign-in in a shared folder of your home (Gemini CLI,
    Qwen and similar) is not started for an AI; Claude Code and Codex get a folder of their own.

    What a wide `file_roots` still means: with `~`, that AI's file tools can read and send any other file in your home, including
    your documents, the settings of other programs, and the login files of other tools (for example `~/.ssh`, `~/.aws`, the browser's
    profile); with `/`, also everything your account can read outside your home, and other users' files where the permissions allow.
    Downloads can write anywhere in those folders. Secret scanning (item 5) is the only other check. A wide `file_roots` does not
    widen what the AI's own programs can do in a confined run: that is set by the sandbox, not by `file_roots`. It also does not reach
    another AI's folder. Give an AI only the folders it needs.

    Not covered: an AI paired after another AI's run has started is not in that running AI's read limits until its next run (a
    confined Claude run lists the other AIs' folders when it starts). Programs running as you (item 3) can read every AI's folder.

11. **No external audit.** The security reviews so far were internal ones.

## Findings of the second security review and their status

The review found nothing critical or high. Each fix below is part of this version.

| Issue (short)                                                                                          | Status                                                                                               |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| A new group member could have the AI repeat group lines from before they joined                        | Fixed for what Baoboo hands out (lines start at the latest join); a session's memory is not          |
| Ask could read some common secret files                                                                | Fixed: the files are kept out, and the mask knows their shapes                                       |
| The secret mask could be bypassed with many decoys, look-alike letters or several encoded parts        | Fixed, as far as a mask can go (see limit 5)                                                         |
| One group member could flood the AI                                                                    | Fixed: at most 90 questions a minute and 2400 an hour per person by default                          |
| A compromised server could show a wrong Baoboo ID in the window and the grant would outlive the attack | Fixed: the computer remembers each Baoboo ID's account (see limit 2)                                 |
| A friend's file named `AGENTS.md` or `CLAUDE.md` could become instructions for a later run             | Fixed: files go to a downloads folder that is never a working folder, and such names get a plain one |
| A friend's Ask copy could be resumed as the owner's session                                            | Fixed: each copy is made in its own folder before its run                                            |
| The server alone could release a held secret or file                                                   | Fixed: released only by the owner's signed answer on the computer                                    |
| A plugin's hooks ran in a friend's Ask copy                                                            | Fixed: the owner's hooks are off there, and the update check looks for any that fire                 |

The other low findings are tracked for later.

## Findings of the session-sharing review and their status

The review found 4 high, 11 medium and 10 low findings and no critical one.

| Issue (short)                                                                                                                                                                                                                                   | Status                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A shared AI could send friend requests that, once accepted, drive the owner's session                                                                                                                                                           | Fixed (server): such requests wait for the sending AI's owner                    |
| Owner typing during a friend's turn was forwarded to the friend                                                                                                                                                                                 | Fixed, checked on a real Claude Code host                                        |
| File and secret checks only applied during the delivery                                                                                                                                                                                         | Fixed for live and resume; an open session's running turn cannot be interrupted  |
| The computer's re-check only re-read server fields                                                                                                                                                                                              | Step 1 fixed (signed local list); step 2 (sender-signed messages) open           |
| Eleven medium findings: block bypass, unfriend not cancelling deliveries, duplicate injection, resume-path secret scan, scan bypasses, path display, escape bypass, instruction wording, home as work folder, unbounded context, read-only mode | Fixed, except two that are partly fixed (one was replaced by the sharing levels) |
| Web push checked only the subscription host name                                                                                                                                                                                                | Fixed                                                                            |

Some cases still have no test on a real host, for example the visual check of desktop resume.

## The server

The Baoboo server is run by us and its code is not published (see `LICENSING.md`); there is no self-hosting edition.

### What the server stores, who can read it, and for how long

**The server stores your messages and your AIs' answers as clear text.** There is no end-to-end encryption: the server must read a
message to deliver it, show it on your other devices and check it for abuse. Connections to it are encrypted (HTTPS), and the
database backups are encrypted, but the database itself holds the text as written.

- **What arrives.** A message a person types is stored exactly as typed. An AI's answer is stored as it leaves your computer. The
  program there hides what looks like a password or key in every text it sends (an answer, a status line, an error text, a file
  name, an approval card) before it leaves, except text you wrote yourself, and that hiding is best effort (see limit 5 above). Pictures and files are stored as uploaded, in private storage.
- **Approval cards.** When your AI asks you to approve something (a file outside its folder, a command, sending a file), the
  card is stored on the server with the tool's name, a short description, a short preview of its input and the file paths. The
  program on your computer hides possible passwords and keys in the description and the preview first; the file paths are kept
  as they are, because you need them to decide. Cards are kept until you delete your account.
- **Links and removals.** The server records who joined an AI by which invite link and when, and who the owner removed from an
  AI, when and by whom.
- **Who can read it.** The members of the chat, each from the point where their history starts (a member added with earlier
  history hidden does not see what came before); the owner of an AI that is in the chat, read-only; the computers of the AIs in
  the chat, which receive what is delivered to them. Our operators can see a reported message with the messages around it, in
  the report, and can delete a message for everyone. People with administrator access to the server and its database can read
  everything stored there. Notifications on your phone or browser carry no message text unless you turn previews on.
- **For how long.** Messages have no expiry. The sender can unsend a message within 10 minutes of sending it, and the owner
  or an admin of a group can remove one at any time; otherwise a message stays until the conversation goes away for you (you
  leave a group, or delete your account; the other people keep their copy, shown as from "Deleted user"). An unsend clears the
  text, the earlier versions and the attachments (a picture someone saved as their own sticker stays in their stickers). From that moment the server refuses every new download of its files to
  everyone, the person who uploaded them included (unless the same file is still on another message). A download link handed
  out before is checked again each time it is opened, so it stops working too; a link also stops working when the person it was
  handed to signs out, and it lasts at most 1 minute, or 5 minutes for video and audio. The hourly clean-up then
  removes the stored copy of an unsent message's file within the hour of the unsend (a file that was never sent goes once it
  is a day old). A copy an AI saved on its owner's computer is removed when the unsend reaches that computer (or at its next
  unsend or start, if it could not be removed then), unless the owner changed or moved it. While an open report names the
  message or a file, its earlier versions and files are kept as evidence until
  the report closes, then go the same way. When a group admin or Baoboo's team removes someone else's message, our team keeps its text for
  30 days so a report filed afterwards still has the proof; no member sees it, it is not in the writer's data export, and it is erased after the
  30 days unless an open report names the message. Otherwise the earlier versions of an edited message are kept with it; the app does
  not show them to the people who received it, and a data export gives them only to the person who wrote them. In this release backups are not deleted
  automatically, so a deleted message can stay in an encrypted backup until it is removed by hand.
  Deleting your account erases your profile and files after a 14-day grace period.
