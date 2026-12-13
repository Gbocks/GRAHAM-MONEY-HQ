# Money HQ: setup guide

Money HQ is a web app. It lives on a free GitHub Pages link, installs like an app on
Windows, Android and iPhone/iPad, and keeps everyone's data in sync through a free
Firebase database. Dad and Graham each get their own login.

```
 Graham's phone ─┐
 Dad's phone ────┼──>  https://YOURNAME.github.io/money-hq/  (the app: GitHub Pages)
 Windows PC ─────┘                    │
                                      ▼
                          Firebase (logins + database)
                    rules: only Dad can create money,
                    approve tasks, run payday or load vouchers
```

Time needed: about 30 to 45 minutes, once. You need a Google account (for Firebase)
and a GitHub account (free; sign up at github.com).

---

## Part A: put the app online (GitHub Pages)

You can do this first and try the app straight away. Until Part B is done it runs in
**demo mode**, which saves data only in the browser you're using.

1. Sign in at **github.com**, click **+** (top right), then **New repository**.
   - Repository name: `money-hq`
   - Choose **Public**. Free GitHub Pages needs a public repository. Only the app's
     code is public: Graham's money data lives in Firebase, protected by logins.
   - Click **Create repository**.
2. On the new repository page, click **uploading an existing file**.
   Drag **everything inside the `MoneyHQ-App` folder** into the page, including the
   `lib` and `icons` folders. Click **Commit changes**.
3. Go to **Settings**, then **Pages** (left menu). Under "Build and deployment",
   set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**,
   then **Save**.
4. After 1 to 2 minutes, your app is at **https://YOURNAME.github.io/money-hq/**
   (the Pages screen shows the exact link). Open it: you'll see the orange
   "Demo mode" banner.

## Part B: set up Firebase (sync and logins)

### Step 1: Create the project
1. Go to **console.firebase.google.com** and sign in with your Google account.
2. Click **Create a project** (or **Add project**). Name it `money-hq`.
   Turn **off** Google Analytics (not needed), then create it.
   The free "Spark" plan is enough; you don't need to add a card.

### Step 2: Turn on email logins
1. Left menu: **Build**, then **Authentication**, then **Get started**.
2. **Sign-in method** tab, then **Email/Password**. Turn on the first switch (not
   "Email link") and **Save**.

### Step 3: Create the two accounts
1. **Users** tab, then **Add user**. Enter your email and a password.
2. **Add user** again for Graham: his email and a password he'll remember.
3. Each user now shows a **User UID** (a long code like `k3Jd9...`). Keep this page
   open: you'll copy both UIDs in steps 5 and 6.

### Step 4: Register the web app and copy its settings
1. Click the **gear icon** (top left), then **Project settings**.
2. Under "Your apps", click the **web icon `</>`**. App nickname: `Money HQ`. Leave
   "Firebase Hosting" **unticked**. Click **Register app**.
3. Firebase shows a block of code with `const firebaseConfig = { apiKey: "...", ... }`.
   You'll need these six values.

### Step 5: Fill in `config.js`
Open `config.js` (in Notepad, or on GitHub: click the file, then the pencil icon).
Copy each value from Firebase between the quotes, and add both UIDs:

```js
window.MHQ_CONFIG = {
  firebase: {
    apiKey: "AIza....",
    authDomain: "money-hq-xxxx.firebaseapp.com",
    projectId: "money-hq-xxxx",
    storageBucket: "money-hq-xxxx.firebasestorage.app",
    messagingSenderId: "1234567890",
    appId: "1:1234567890:web:abcd..."
  },
  dadUid: "YOUR UID FROM STEP 3",
  grahamUid: "GRAHAM'S UID FROM STEP 3"
};
```
If you edited it on GitHub, click **Commit changes**. If you edited it on your PC,
upload the new `config.js` the same way as in Part A, step 2.

### Step 6: Create the database and lock it down
1. Left menu: **Build**, then **Firestore Database**, then **Create database**.
2. Location: pick the closest one offered (for example `africa-south1`,
   Johannesburg, if it's in the list). The location can't be changed later.
3. Choose **Start in production mode**, then **Create**.
4. Open the **Rules** tab. Delete what's there and paste the whole of
   `firestore.rules`. In the pasted text, replace `DAD_UID` and `GRAHAM_UID` with the
   two UIDs from step 3 (keep the single quotes). Click **Publish**.

### Step 7: Allow your GitHub link
**Authentication**, then **Settings**, then **Authorized domains**, then
**Add domain**. Enter `YOURNAME.github.io` (no https://, no /money-hq).

## Part C: first run

1. Open your link. The demo banner is gone and a sign-in screen appears. Sign in
   with **your** account.
2. Open the **Dad** tab and click **Load starter setup**. This loads the 8 tasks
   (R1,500 a month), the 10% interest rule with its R150 cap, and Graham's
   subscriptions.
3. Still on the Dad tab:
   - **Opening balance:** GTA+ renews before the first payday, so record Graham's
     starting money under "Gift, opening balance or deduction".
   - **Parent PIN:** set one, so "Hand over to Graham" can be locked on your own
     devices.
   - **Check subscription dates** on the Subs & PSN tab (use **Edit**).
4. On Graham's devices, open the link and sign in with **his** account. He sees
   everything except the Dad tab, and the database refuses any parent action from
   his account.

## Part D: install it as an app

| Device | How |
|---|---|
| Windows (Chrome or Edge) | Open the link, then click **Install app** at the top (or the install icon in the address bar). It gets a Start-menu and desktop icon. |
| Android (Chrome) | Open the link, then tap **Install app**, or the ⋮ menu and **Install app / Add to Home screen**. |
| iPhone / iPad | Open the link in **Safari**, tap **Share**, then **Add to Home Screen**. (It must be Safari.) |
| PlayStation 5 | Not supported. The PS5 has no proper web browser and can't install web apps. |

Each device signs in once and then stays signed in. The app also opens without
internet: changes made offline sync when the device is back online.

## Monthly routine
- **During the month:** Graham ticks off tasks; you approve them on the Dad tab
  (a red badge shows how many are waiting).
- **Vouchers:** Graham requests one; you buy it on Pregamer, give him the code, and
  tap **Bought & loaded**.
- **On the 1st:** Dad tab, then **Run payday** for last month. That pays his
  earnings into his wallet and adds interest (10% of the lowest savings balance
  during the month, capped at R150).
- **Money meeting:** go through the Budget tab together (plan vs actual).

## Changing the app later
Edit a file on GitHub (pencil icon, then **Commit changes**). Then open `sw.js` and
change `mhq-v1` to `mhq-v2` (and so on each time), so installed copies fetch the
new version. Close and reopen the app twice to see it.

## Troubleshooting
- **"This account is not set up for Money HQ":** the UID in `config.js` doesn't
  match the account. Copy it again from Authentication > Users.
- **"Not allowed for this account" when saving:** the UIDs in the Firestore Rules
  are wrong or weren't published (step 6.4).
- **Still shows Demo mode:** `config.js` on GitHub still has an empty `apiKey`, or
  the browser has an old copy (reload twice).
- **Forgot a password:** type the email on the sign-in screen and tap **Forgot
  password**, or reset it in Firebase > Authentication > Users.
