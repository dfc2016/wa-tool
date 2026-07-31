# Development-Tracker

---

## Directions

1. This file Development-Tracker.md is used to track all new requirements, features, fixes, and changes.

2. Follow this workflow. I give you a file named like this:*-rtc.zip, which stands for request to change. Use it as a clean source baseline. Look at the NEXT-STEP in Development-Tracker.md for directions on my request to change. Stick to the instructions described in NEXT-STEP. Apply the changes required.

3. Edit Development-Tracker.md.
   1. Move the content of NEXT-STEP to a new previous heading named STEP-X of Development-Tracker.md where X represents the step number. Example STEP-0,STEP-1,STEP-2,... Follow the numeration and style.
   2. Create a new NEXT-STEP in blank.

4. Package all changes, fixes, and requirements applied into a new file named like this:*-done.zip.

Example: I give you wa-tool-V-X-Y-rtc.zip. You make the NEXT-STEP. Then you will give me back wa-tool-V-X-Y-done.zip.

---

### STEP-0

New request to change: First, analyze the data in the /backups directory. These are real data from a WhatsApp account. There are two types of chat data: 1-to-1 chat by contact and 1-to-many chat by group. Second, add a new command to wa-tool to look up messages by user in a group chat.

### NEXT-STEP

Issue: the lookup feature don't work You must use my test data in the /wa-tool/backups directory. Look at messages.jsonl, line 163 in the **/wa-tool/backups/51942152182-1528903020_g.us** directory This object It'a a message send by contact "Milton T Prj Lead Venta Digital IBK NTT-DATA LIMA".

Look at /wa-tool/backups/contacts.json start from line 2290.
...
  "51965773045@s.whatsapp.net": {
    "name": "Milton T Prj Lead Venta Digital IBK NTT-DATA LIMA",
    "notify": null
  },
  "137567970283665@lid": {
    "name": "Milton T Prj Lead Venta Digital IBK NTT-DATA LIMA",
    "notify": null
  },
...

Log:
$npm run lookup -- --chats "NTTData - Venta Digital" --from "51965773045"
> wa-tool@1.0.0 lookup
> node bin/lookup.js --chats NTTData - Venta Digital --from 51965773045

2026-07-31T07:27:27.173Z - Chat filter active — only searching: NTTData - Venta Digital
2026-07-31T07:27:27.174Z - Author filter active — only messages from: 51965773045

2026-07-31T07:27:27.198Z - No matching messages found in your local backup.
