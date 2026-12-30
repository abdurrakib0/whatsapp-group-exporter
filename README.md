# WhatsApp Group Exporter

A Chrome and Brave extension that exports the member list of the WhatsApp Web group you have open to a CSV file: name, phone, username, admin status. Manifest V3, plain JavaScript, no build step, no dependencies.

> **Status: v1.3.1, mock-tested. Live proof pending.** Finding and scrolling the member list has worked on real WhatsApp Web. Opening member profiles to read numbers has been tested only on a mock page so far. Try one small group first and check the result by hand.

> Not affiliated with, endorsed by or connected to WhatsApp or Meta. Read [Safety limits](#safety-limits) before you use it.

## Privacy

- Everything runs locally. No data leaves your browser.
- No server, no analytics, no tracking, no network calls of its own.
- The CSV and log files are saved only to your own download folder.
- Read only. It never messages, calls, adds or removes anyone.

## Install in Brave

1. Click **Code > Download ZIP** on this page and unzip it, or clone the repository. Keep the folder somewhere permanent. If you delete it, the extension stops working.
2. Open `brave://extensions` (Chrome: `chrome://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the folder that holds `manifest.json`.
5. Click the puzzle icon in the toolbar and pin **Group Exporter**.

Needs Chrome or Brave with Chromium 116 or newer.

### Update from an older version

1. Remove the old version in `brave://extensions`, then load the new folder as above.
2. Reload the WhatsApp tab once.

## Use

1. Open https://web.whatsapp.com and open the group chat yourself.
2. Click the Group Exporter icon. The panel opens beside the chat. Check the group name.
3. Leave **Check profiles for missing numbers** on for the fullest file. Turn it off for a fast one.
4. Click **Export group members to CSV**.
5. Keep the WhatsApp tab in front until the panel says it is finished. The CSV is in your download folder.

If the panel says **Open the member list**, click the group name in WhatsApp, then **View all**. The export continues by itself.

**Stop** ends the run at any time and saves what was found. Set WhatsApp Web to English for the best match.

### How long it takes

Reading the list takes about 1 to 3 minutes for 160 members. Each profile check takes roughly 15 to 35 seconds, because it moves slowly. A group with 50 missing numbers can take 15 to 25 minutes. These are estimates. The panel shows the time left.

## The CSV

File name: `<group-name>-members-YYYY-MM-DD.csv`, with `_partial` added when something is missing.

| Column | Meaning |
|---|---|
| name | Saved contact name, or the member's own WhatsApp name without the `~` |
| phone | `+8801XXXXXXXXX` format, no spaces. Other countries: `+` and digits |
| username | The member's `@username`, when WhatsApp shows one |
| is_admin | yes or no |
| number_hidden | yes: the profile was opened and shows no number. not checked: the profile was not opened. no: the number is in the file |

- One member is one row. Letter headings (S, #, ~) are dropped.
- A blank name means WhatsApp shows only the number for that member.
- Records that share a phone or username are merged. A shared name alone is not merged, because two members can have the same name.
- **Excel:** double-clicking the file can show long numbers as 8.8E+12 and drop the +. Use **Data > From Text/CSV** and set the phone column to **Text**.
- Your own row is named `You` and has no number.
- A name that starts with `=`, `+`, `-` or `@` gets a leading `'` so Excel cannot run it as a formula.

After an export the panel shows five check numbers: rows in the file, name and phone, phone only, name or username only, junk rows dropped. The middle three add up to the first. The first should match the member count in group info.

### Saved contacts

WhatsApp shows only the name of a saved contact in the list. The extension first reads the whole list, then opens each of those profiles one at a time, reads the number, goes back and scrolls to the next one. It looks in the profile header, then the "Phone number" row, then a wa.me link. A profile that does not open gets one more try at the end.

If more than 5 percent of members have a name but no number, the export ends as Partial, not Done. Members with a username and your own row are left out of that count. **Retry** checks the missing ones again.

## How the pace works

The extension moves at the speed of a person reading, and every wait is picked at random from a range, so no two runs have the same timing.

| Moment | Wait |
|---|---|
| Between small actions | 0.4 to 0.9 seconds |
| Reading something | 1.2 to 2.8 seconds |
| After opening a profile | 1.8 to 3.5 seconds |
| Between scroll steps | 0.9 to 2.2 seconds |
| Pointer on a button before the click | 0.08 to 0.2 seconds |
| Long pause, after every 15 to 25 profiles | 6 to 14 seconds |

- It scrolls 60 to 85 percent of the visible list at a time, and sometimes goes back up a little.
- It starts slowest and speeds up slightly after the first 10 rows.
- It does one thing at a time, with at least 0.8 seconds between clicks.

## Safety limits

| Limit | Value |
|---|---|
| Members per run | 300 |
| Profiles opened per run | 120 |
| Minutes per run | 45 (paused time is not counted) |
| Wait between exports | 10 minutes, or press **Start anyway** |
| Exports per day before a warning | 5 |

When a limit is reached, it saves a `_partial` file and says which limit. **Retry** later carries on: members and numbers already read are kept until you reload the WhatsApp tab. For a group of more than 300 members, run it, wait, then press Retry.

It stops at once and saves what it has when:

1. WhatsApp shows a warning, a ban or an account notice.
2. The login or QR screen appears, or WhatsApp opens somewhere else.
3. WhatsApp shows an error message.
4. The member list fails to load 3 times in a row.
5. The internet connection drops.

It pauses when the WhatsApp tab is hidden, or when you work in another window for more than 60 seconds. It continues when you come back.

## When to stop for the day

- WhatsApp shows any warning. Use WhatsApp normally for at least a day.
- The panel says **Stopped for safety** twice.
- You have exported 5 groups.

Also: use it on a day when you use WhatsApp normally. Do not export many large groups in one hour.

**What this cannot promise:** WhatsApp's terms restrict automated collection of user information. A slow pace and limits lower the load on your account. They do not hide the extension, and they do not guarantee that WhatsApp will not restrict you. Export only groups you run.

## The two logs

- **Human log:** plain English, one line per event. The newest line also shows above the logs, so this is all most people need. It contains the group name, and the names of members whose number was not visible.
- **Technical log:** for bug reports. It has times, selectors, counts, scroll positions and waits. It has no names or phone numbers.

**Copy** copies the open tab. **Download logs** saves both in one .txt file. **Clear** empties both. Each log keeps the last 500 lines and says when older lines were trimmed. To report a problem, copy the Technical log.

## Permissions

| Permission | Why |
|---|---|
| `sidePanel` | Shows the panel beside the chat |
| `scripting` | Starts the reader in a WhatsApp tab that was open before you installed the extension |
| `downloads` | Saves the CSV and the log file |
| `storage` (new) | Remembers the last export time for the 10 minute wait, today's export count and the profile option |
| `https://web.whatsapp.com/*` | The only site it can read |

## What it clicks

Only these: the chat header (and its menu's "Group info" item), "View all", a member's menu, its "View" or "Contact info" item, a member row, and back or close. It has no code for message, call, add, remove or admin actions.

A member row is clicked only when its menu has no "View" item. If that click opens a chat, unread messages in that one chat may be marked as read. The extension then stops the profile checks at once and saves a `_partial` file.

## Test checklist (one small group first, about 5 minutes)

- [ ] Open a one-to-one chat. The export button is disabled.
- [ ] Open a group of 5 to 15 members. The panel shows the right name.
- [ ] Export. Watch the first profile open. No chat opens and nothing is sent.
- [ ] Rows in the file equals the member count in group info.
- [ ] Open the CSV in Excel. Bangla names are readable. Check 3 rows by hand.
- [ ] **Saved contacts test:** use a group with 3 saved contacts and 3 unsaved ones. After the export, every saved contact row has its number, and the panel says Export complete.
- [ ] Export again. The 10 minute warning appears.
- [ ] Press **Start anyway**, then **Stop**. A `_partial` file is saved.

## Your members' data

The file holds other people's phone numbers. Tell members why you keep it, store it safely, and get their consent before you message them or use the numbers for ads.

## Remove

1. Open `brave://extensions` and click **Remove** on Group Exporter.
2. Delete the folder and any CSV files you no longer need.

## Files

| File | Job |
|---|---|
| `manifest.json` | Extension settings and permissions |
| `popup.html`, `popup.css`, `popup.js` | The panel beside the chat |
| `content.js` | Reads the member list and profiles, builds the CSV |
| `background.js` | Opens the panel and saves the CSV |
| `icons/` | Toolbar icons |

## Reporting a problem

Open an issue and paste the **Technical log**. Do not post the Human log or a CSV, because they contain names or phone numbers.

## License

[MIT](LICENSE)
