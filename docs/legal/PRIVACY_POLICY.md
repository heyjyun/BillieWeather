# Privacy Policy

_Draft for owner review — not yet published. Last updated: [OWNER: effective date]_

This Privacy Policy explains what information BillieWeather collects, how we use it, who we share it with, how long we keep it, and the choices you have. It applies to the BillieWeather website and to the BillieWeather apps (together, "BillieWeather" or "the Service").

BillieWeather is operated by [OWNER: legal entity name], [OWNER: registered address] ("we", "us", "our"). If you have any question about this policy or your information, email **support@billieweather.com**.

The public information pages can be read without creating an account. To deliver a page, the network provider processes connection information such as your IP address and the requested URL. The sections on accounts, uploads, Google sign-in and AI apply when those features are available and you use them.

## The short version

- When account access is available, the sign-in page shows the supported methods. Google sign-in is optional. With Google we receive only your verified email address and your Google account ID. We do not keep your Google name or profile photo.
- Financial data you add on the **website** is stored in our cloud database. Financial data you add in a **desktop or mobile app** stays on that device unless you choose to upload it.
- Receipt text recognition happens on your device (or on our own server). Receipts and bank statements are never sent to an AI provider.
- When a Gemini-backed feature is enabled and you authorize it, it uses Google Gemini. We send Gemini only what each feature needs, such as cleaned merchant names, category names, totals, and the questions you type. We do not send your name, email address, or account numbers.
- We do not sell your information. We do not show ads. We do not use analytics or advertising trackers.
- You can export your data and delete your financial data or your whole account at any time from Settings.

## 1. Information we collect

### 1.1 Account information

When you create an account we collect:

- **Email address** (required).
- **Password**, if you sign up with email. We store only a one-way hash (bcrypt), never the password itself.
- **Nickname** that you choose (required).
- **Usage region**: the country or region you pick at sign-up (or "Global Citizen" / "Other").
- **Language and time zone** preferences.

When you sign up or change your password, we check whether the password has appeared in a known data breach using the "Have I Been Pwned" service. Only the first five characters of a one-way hash of your password are sent. Your password itself and your email address are never sent.

For verified website registrations, the identity service records the version of the Privacy Policy and Terms you accepted and the time you submitted the registration. It uses temporary verification records to confirm control of your email address.

If you choose **Explore Demo**, we create a temporary account for your browser, prefilled with invented accounts and transactions. Demo edits are stored in that account. Use invented information. Demo accounts become eligible for cleanup after 24 hours.

### 1.2 Sign in with Google

If you choose "Sign in with Google", Google asks you to share basic profile information with us. The website requests the Google scopes `openid`, `email` and `profile`. The apps request only `openid` and `email`. Google One Tap on the website returns a signed Google ID token.

From Google we keep only:

- your **Google account ID** (the unique "subject" identifier), so we can recognize you next time, and
- your **email address**, and only if Google confirms it is verified.

We do **not** store your Google name or profile picture, even though the `profile` scope makes them available during sign-in. We do not keep Google access or refresh tokens, and we do not access your Gmail, Google Drive, contacts, calendar or any other Google data. If your Google email matches an existing BillieWeather account, we link the two only after you confirm with that account's password.

### 1.3 Financial information you provide

BillieWeather handles the personal or business financial information you choose to add:

- **Transactions**: dates, amounts, descriptions, merchants, categories, tags, projects, notes and your corrections.
- **Bank statements** you import (CSV, Excel or PDF). We read the statement, extract the transaction rows, and save those rows. **We do not keep the uploaded statement file itself.**
- **Bank accounts** detected in your statements, including names you give them and, where shown on a statement, the last digits of the account number.
- **Balances, cash on hand, budgets, recurring payments, currency positions**, and your tax context (tax country and taxpayer type) if you provide it.
- **Receivables**, where available: customer names and notes, invoice numbers, currencies, amounts, due dates, payments, linked transactions, and reasons you record for collection holds or write-offs. We use these records to show aging, collection estimates and cash-flow scenarios. The workspace records changes to invoices and payments in its audit history.
- **Category rules and learning** (see section 3).
- **Insights** generated for you, and tax-preparation notes.

We do not connect to your bank, and we never ask for your online banking credentials.

### 1.4 Receipts

You can add receipts by photo, image, PDF, screenshot, an iOS Shortcut, or by typing the details.

- **Text recognition (OCR) happens on your device.** On Mac and iPhone we use Apple's built-in Vision framework. On Android we use the on-device ML Kit. On other systems the app uses a text-recognition engine (Tesseract) bundled inside the app. These engines run locally and do not send your receipt to anyone.
- On the website, text recognition is either not available (you type the details) or runs only on our own server. **Receipts are never sent to a third-party OCR or AI service.**
- If you upload a receipt to your website account, we store the **receipt file** (image or PDF, up to 8 MB from the apps) in our database together with the recognized text and fields, so you can view it and match it to a transaction.
- If you create an iOS Shortcut capture token, we store only a one-way hash of the token. It can only add receipts to your account and can be revoked at any time.

### 1.5 Information the apps send about your device

The desktop and mobile apps keep your financial data on your device (see section 4). When you are signed in, the app sends your account a small report about each local database so you can see it on the website. This report contains only:

- a random device ID and database name,
- your **device's name** (for example, the computer name shown in your system settings),
- the platform, database size, number of statements, transactions and rules, the date range covered, and a few timestamps.

It never contains transactions, amounts, descriptions, file names or file paths.

### 1.6 Sign-in, security and technical information

- **Sign-in records**: the date and time of your current and previous sign-in, the number of sign-ins, and the **IP address** of your current and previous sign-in. We use these to protect your account.
- **Sessions**: for each signed-in browser or app we store a one-way hash of the session secret, when it was created, last used, expires and was revoked. We do not store your IP address or browser details with a session.
- **Failed sign-in attempts and account lock status**, to stop password-guessing.
- **Server logs**: like most web services, our servers record requests, which include your IP address and the page requested. We filter sensitive fields (such as passwords, codes, tokens, email addresses, amounts, descriptions and merchant names) out of these logs.
- **AI usage records** (see section 2.5).

### 1.7 Information you send us

If you email support@billieweather.com, we receive your email address and whatever you include in your message.

### 1.8 Voluntary community support

BillieWeather may show payment QR codes (for example Alipay, WeChat Pay, Zelle or Venmo) to people who want to support the project voluntarily. **BillieWeather does not process these payments.** The payment goes directly through the payment service you choose, under its own privacy policy. If you send support, we may record an honorary badge on your account, the payment method used and an internal note so we can match your transfer by hand. Your nickname appears on the public website as a supporter **only if you turn on "Supporter Recognition"** in Settings.

## 2. AI features and what we send to AI providers

BillieWeather's AI features ("BillieWeather AI") are optional. The website and the public apps use **only one AI provider: Google, through the Gemini API**. You can turn BillieWeather AI off at any time in **Settings › Privacy & Permissions**. Each AI feature also asks for your confirmation before it sends anything.

### 2.1 What is never sent to AI

- your name, email address, or account ID
- receipt images or receipt text
- bank statement files or statement text
- account numbers or card numbers

Before any request leaves our server, we check it automatically. If it appears to contain a card or account number (a run of 13 to 19 digits) or a credential (such as a password, API key, token or security code), the **whole request is refused** and nothing is sent.

### 2.2 What each feature sends

| Feature | What is sent to Google Gemini |
| --- | --- |
| **Categorize with AI** | For each uncategorized merchant: a cleaned version of the transaction description (email addresses, numbers and symbols removed, limited to 80 characters) and whether money went in or out. Also your list of category names, including any you created. **No amounts, dates, balances or account names.** |
| **Insights and tax preparation** | Summary totals: income, expenses and net for the period, per-category totals, monthly totals for up to the last 12 months, transaction counts, the period dates, and your tax country and taxpayer type if set. **No individual transactions, merchants or descriptions.** |
| **Ask Billie (chat)** | The messages you type (recent conversation only), plus the same kind of summary totals and monthly category spending. |
| **Ask Billie with Financial Tools** | The messages you type, plus results of read-only lookups the AI asks for to answer you. These can include totals and counts matching a search, your balance, category names, forecast balances, budgets and their labels, recurring payments (including the names you gave them, amounts, categories and next dates), currency totals, and your tax country and profile. Any change the assistant proposes is applied only if you confirm it. |
| **Ask Billie floating panel** | Your question, recent messages from your conversation, and the type of page you are on. When you choose **Use my financial data**, Gemini may also receive results from the read-only financial lookups needed to answer your question. |
| **Monthly AI review** (off unless you turn it on) | Only two yes/no facts: whether both of the last two months had negative net cash flow, and whether spending increased. Your authorization expires after 90 days. |

Please do not type personal details you do not want shared (such as other people's names or your address) into Ask Billie. Names you give to categories, budgets and recurring payments are sent as you typed them.

### 2.3 How Google handles this data

Google processes these requests as our AI service provider under its Gemini API terms. [OWNER: confirm which Gemini API billing tier the Production keys use, and whether Google may use API content to improve its products under that tier. Replace this sentence with the accurate statement, for example: "Under the terms that apply to our account, Google does not use this content to train its models."]

### 2.4 We do not train AI models on your data

BillieWeather does not train or fine-tune any AI model with your data, and we do not share your financial data with other users.

### 2.5 What we keep about AI use

- When Ask Billie answers through the floating panel, we save your question and its reply in our cloud database under your account so the conversation can resume across pages. Saved messages can include financial information you type or that appears in the reply. Select **Clear history** in the panel to delete the conversation from your account.
- We **do** store generated insights so you can read them again, and suggested new categories together with the cleaned merchant descriptions they apply to.
- For each AI request we keep a usage record: the feature, the model, the result status, token counts, cost, duration and the names of any tools used. These records do not contain your messages or financial details. They are kept until you delete your account.

### 2.6 Custom AI Connections are not part of the public Service

The public website, the public apps, and the Stable app do not let you connect your own AI provider or API keys. A separate developer build of the Mac app ("BillieWeather Dev") has developer-only "Custom AI Connections" and local AI tools used by our own team for development. They are not available to the public.

[OWNER: earlier versions of the website let people save their own AI API keys. If any are still stored, describe here how they are protected (they are encrypted) and when they will be deleted.]

## 3. Categorization memory and learning

BillieWeather learns how **you** categorize your spending:

- When you correct a transaction's category, we remember a rule for that merchant. Your rules belong to your account only and are never shared with other users.
- We also keep short-lived "learned" entries: a normalized merchant name, the category, and references to up to three of your own transactions that support it. A merchant rule becomes active only after three of your own confirmed transactions agree. These entries expire after 90 days (merchant rules) or one year (monthly patterns) unless they are confirmed again. Monthly patterns are stored as month labels only, without amounts.
- Everyone also receives a small built-in list of well-known merchants written by our team. It is not built from any user's data, and your own rules always take priority.

Most categorization runs on your device or on our server using these rules, without any AI. AI is used only when you choose "Categorize with AI" or turn on the monthly AI review.

## 4. Where your data is stored

### 4.1 On your device (desktop and mobile apps)

The BillieWeather apps store your financial data in a database file on your device (for example, on a Mac, in `~/Library/Application Support/com.billieweather.client/`). Your sign-in token is stored in your system's secure credential store (for example the macOS Keychain or Windows Credential Manager). The local database file is **not encrypted by BillieWeather**; it is protected by your device's own security (such as your login password and disk encryption, if you turn it on).

Data in an app leaves your device only when:

- you choose to upload a statement or receipt to your website account,
- you choose to use an AI feature (section 2), or
- the app sends the device report described in section 1.5.

If you are signed in, the app may also **download** a copy of the financial data in your website account so you can see it on the device. The apps do not include crash reporting, analytics or telemetry.

### 4.2 In our cloud

Your account information and any data you add on the website, or upload from an app, is stored in our cloud database:

- **Database**: Neon (managed PostgreSQL), hosted in the United States (AWS us-east-2, Ohio).
- **Website delivery**: Cloudflare serves public pages. The release configuration places the dynamic application on Google Cloud Run in the United States (us-east5, Ohio). [OWNER: confirm the live application host and any continuing Render processing at the effective date.]
- **Receipt files** are stored inside the database, not on a public file server, and are shown only to you after you sign in.
- **Secrets** such as API keys and encryption keys are kept in Google Secret Manager (for Google Cloud) or the hosting provider's protected settings, not in our code.

If you live outside the United States, your information will be transferred to and processed in the United States. [OWNER: add the legal transfer mechanism you rely on, if required for your users, for example EU Standard Contractual Clauses.]

## 5. Service providers we share data with

We share information only with the service providers we need to run BillieWeather, and only for that purpose:

| Provider | What it does for us | Information involved |
| --- | --- | --- |
| **Neon** | Cloud database | All cloud-stored account and financial data |
| **Render** | Legacy application hosting, while in use | All data passing through the website and app servers, server logs |
| **Google Cloud** (Cloud Run, Secret Manager, Cloud Storage) | Application hosting and secret storage, when enabled | Data passing through the servers, uploaded files, server logs |
| **Cloudflare** | Public website delivery, domain name service, network proxy and email forwarding | Your IP address and requests (when the proxy is active); emails you send us |
| **Google** (Sign in with Google) | Signing you in, if you choose to | Google account ID and verified email |
| **Google** (Gemini API) | Optional AI features | Only the data described in section 2 |
| **Postmark** | Sending account emails (verification codes, password resets, security notices, welcome email) | Your email address, nickname and the email content. Open and link tracking are turned off. |
| **Have I Been Pwned** | Breached-password check | The first five characters of a one-way hash of your password |

Emails you send to support@billieweather.com are forwarded by Cloudflare Email Routing to a mailbox operated by [OWNER: confirm mailbox provider, e.g. Google Gmail].

We also download public currency exchange rates from Frankfurter and the European Central Bank. No information about you is sent in those requests.

We do **not** sell or rent your personal information, share it for advertising, or use it for advertising. We may disclose information if required by law, to protect the rights and safety of our users or others, or as part of a merger or sale of the Service, in which case we will tell you before your information becomes subject to a different privacy policy. [OWNER: confirm this statement.]

## 6. Cookies and similar technologies

We use only cookies that are needed to run the website. We do not use analytics, advertising or tracking cookies.

| Cookie | Purpose | Lasts |
| --- | --- | --- |
| `_billieweather_session` | Keeps you signed in and protects forms from forgery. Encrypted. | Until you close your browser |
| `remember_user_token` | "Remember me" sign-in | 2 weeks, or until you sign out |
| `billie_locale` | Remembers your language | 1 year |
| `billie_google_signed_out` | Stops Google One Tap from signing you back in right after you sign out | 1 day |

Your theme and sidebar preferences are stored in your browser's local storage and are not sent to us.

If you use "Sign in with Google", Google's sign-in script is loaded on the sign-in and sign-up pages, and Google may set its own cookies under [Google's Privacy Policy](https://policies.google.com/privacy).

Sessions on the server last up to 30 days and end early after 14 days without use. Signing out ends the session immediately, and changing your password ends all sessions. You can also sign out all other sessions from Settings.

## 7. How we use your information

We use your information to:

- create and secure your account and sign you in,
- provide the Service: store, organize, categorize, report on and forecast your finances,
- provide the AI features you choose to use,
- send you account emails (verification codes, password resets, security notices and a welcome message),
- prevent abuse, fraud and unauthorized access, and keep the Service running,
- respond to your messages, and
- comply with the law.

We do not use your financial data for advertising or profiling, and we do not make decisions about you that have legal or similarly significant effects based solely on automated processing.

[OWNER: if you need to state legal bases for processing (for example for users in the EU or UK), add them here: contract for providing the Service, legitimate interests for security, consent for optional AI features and supporter recognition, and legal obligation.]

## 8. How long we keep information

| Information | How long |
| --- | --- |
| Account and financial data | Until you delete it or delete your account |
| Uploaded statement files | Not kept; only the extracted rows are saved |
| Learned merchant entries | 90 days (monthly patterns: 1 year) unless confirmed again |
| Ended or revoked sessions | 90 days after they end, then removed |
| iOS Shortcut capture tokens | Up to 1 year, or until you revoke them |
| Cached forecasts | Up to 12 hours |
| Ask Billie floating-panel history | Until you clear the history, delete your financial data, or delete your account. Backup copies expire on the schedule below. |
| AI usage records | Until you delete your account |
| Database backups | [OWNER: confirm the effective retention periods for point-in-time history, daily dumps, release restore points and historical rehearsal copies.] |
| Server logs | [OWNER: log retention period] |
| Support emails | [OWNER: retention period] |

## 9. Your choices and rights

From **Settings** you can:

- **Export your data**: download your transactions as CSV or a report as an Excel workbook.
- **Correct your data**: edit your nickname, email, password, transactions, categories and rules.
- **Turn AI off**: in Settings › Privacy & Permissions.
- **Delete your financial data**: removes all your transactions, statements, bank accounts, rules, budgets, receipts and receipt files, insights and learned entries from our cloud, while keeping your login.
- **Delete your account**: removes your account, sign-in methods (including the Google link), your personal workspace and all of the financial data above. If you signed up with a password you must confirm it. If you share a team with other people, you must leave it or remove its other members first, so shared data is never deleted on one person's request.

After successful account deletion, the account and its personal workspace are removed from the application. Identity verification and registration records may persist until maintenance removes them. [OWNER: confirm the running cleanup schedule and retention window before publication.] Recovery copies may contain earlier records for the periods described in section 8. Data on your devices is not deleted by these actions: copies an app downloaded from your website account are removed the next time the app syncs, and data you imported directly in an app stays on that device until you delete it there (or uninstall the app and remove its data).

Depending on where you live, you may have legal rights to access, correct, delete, or receive a copy of your personal information, to object to or restrict some processing, to withdraw consent, and to complain to a data protection authority. To use any of these rights, or if you cannot do something yourself in Settings, email support@billieweather.com. We will respond within [OWNER: response period, e.g. 30 days]. We may need to confirm your identity first.

## 10. Security

We protect your information with measures that include:

- encrypted connections (HTTPS) for the website and apps, with HTTP Strict Transport Security, and verified encrypted connections to our database,
- passwords stored only as bcrypt hashes, breached-password checks, and account locking after repeated failed sign-ins,
- optional two-factor authentication [OWNER: confirm two-factor authentication is enabled in Production before publishing this item],
- sessions and capture tokens stored only as one-way hashes, with sign-out ending a session everywhere,
- encrypted session cookies,
- an automatic check that blocks AI requests that appear to contain account numbers or credentials,
- application secrets kept in secret managers rather than in our code, and least-privilege database access for the running application.

Your financial data in our database is not separately encrypted by BillieWeather; it relies on the encryption and security provided by our database provider. [OWNER: confirm Neon's encryption at rest for your plan before adding a statement about it.]

No system is perfectly secure. If we learn of a security breach affecting your personal information, we will notify you as required by law.

## 11. Children

BillieWeather is not intended for children under [OWNER: minimum age, e.g. 13 or 16], and we do not knowingly collect information from them. If you believe a child has given us personal information, contact support@billieweather.com and we will delete it.

## 12. Changes to this policy

We may update this policy. If we make significant changes, we will tell you through the Service or by email before they take effect. The date at the top shows when it was last updated.

## 13. Contact

[OWNER: legal entity name]
[OWNER: postal address]
Email: **support@billieweather.com**

[OWNER: if required, name your EU/UK representative or data protection officer here.]
