# Privacy Policy

**Version 1.2** · Effective date: December 1, 2026 · First published: December 1, 2026 · Last updated: December 1, 2026

Version 1.0 was effective November 30, 2026 and first made publicly available on December 1, 2026. Version 1.1 added the login history described in section 1.7 and keeps sign-in records, including IP addresses, for five years (section 8). Version 1.2 removes references to two-factor sign-in, which BillieWeather no longer offers. This policy does not treat anyone as having agreed to it before they actually accepted it or used the Service after publication.

This policy covers the BillieWeather website (billieweather.com) and its WebApp. BillieWeather is a free, early academic beta for people aged 18 or older in the United States. It is operated by **Jyun Zhou**, an independent individual operator (“we”, “us”). BillieWeather is not operated, sponsored or endorsed by any university or other institution, and no institution is responsible for it. Contact us at **support@billieweather.com**.

You can read public pages without signing in. Our network providers process connection information such as your IP address and requested URL to deliver those pages. The financial workspace stores records you enter in our cloud database. We do not sell personal information, use advertising trackers, or display ads. Settings provides tools to correct, export and delete financial records.

## 1. Information we collect

### 1.1 Account information

When you create an account we collect:

- **Email address** (required).
- **Password**, if you sign up with email. We store only a one-way hash (bcrypt), never the password itself.
- **Nickname** that you choose (required). We do not ask for your legal name.
- **Usage region**: the country or region you pick at sign-up (or "Global Citizen" / "Other").
- **Language and time zone** preferences.

When you sign up or change your password, we check whether the password has appeared in a known data breach using the "Have I Been Pwned" service. Only the first five characters of a one-way hash of your password are sent. Your password itself and your email address are never sent.

### 1.2 Email registration and verification links

When you register with email on the website, we email a single-use verification link to the address you entered. Your account is created only after the link is used. Until then your registration is kept as a pending record holding your email address, nickname, usage region, language and the password hash. The link expires after 24 hours, and only the newest link works if you request another one. The password hash is erased when the registration ends, and pending records are deleted after they expire. If an account already exists for the address, that address receives a notice instead of a link.

While a registration is pending, the browser you registered in keeps a temporary registration reference and your email address in its local storage. That lets it finish the sign-up after you open the link. The reference is cleared when the registration ends.

When you register on the website you must confirm that you have read this Privacy Policy and agree to the Terms of Service. We record the version of the documents you accepted (a fingerprint of their exact text) and the time you submitted the registration. We keep that record with your account while it exists.

If you choose **Explore Demo**, we create a temporary account for your browser, prefilled with invented accounts and transactions. Demo edits are stored in that account. Use invented information. Demo accounts become eligible for cleanup after 24 hours.

### 1.3 Sign in with Google

Sign in with Google is offered only when it is enabled on the live service. If you use it, Google asks you to share basic profile information with us. The website requests the Google scopes `openid`, `email` and `profile`. Google One Tap on the website returns a signed Google ID token.

From Google we keep only:

- your **Google account ID** (the unique "subject" identifier), so we can recognize you next time, and
- your **email address**, and only if Google confirms it is verified.

We do **not** store your Google name or profile picture, even though the `profile` scope makes them available during sign-in. We do not keep Google access or refresh tokens, and we do not access your Gmail, Google Drive, contacts, calendar or any other Google data. We use the information received from Google only to sign you in and to keep your account linked to your Google account. We do not sell it, use it for advertising, or transfer it to anyone except as needed to provide sign-in or as required by law. If your Google email matches an existing BillieWeather account, we link the two only after you confirm with that account's password.

BillieWeather's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including its Limited Use requirements.

### 1.4 Financial information you provide

BillieWeather handles the personal or business financial information you choose to add:

- **Transactions**: dates, amounts, descriptions, merchants, categories, tags, projects, notes and your corrections.
- **Bank statements** you import (CSV, Excel or PDF). We read the statement, extract the transaction rows, and save those rows. **We do not keep the uploaded statement file itself.**
- **Bank accounts** detected in your statements, including names you give them and, where shown on a statement, the last digits of the account number.
- **Balances, cash on hand, budgets, recurring payments, currency positions**, and your tax context (tax country and taxpayer type) if you provide it.
- **Receivables**, where available: customer names and notes, invoice numbers, currencies, amounts, due dates, payments, linked transactions, and reasons you record for collection holds or write-offs. We use these records to show aging, collection estimates and cash-flow scenarios. The workspace records changes to invoices and payments in its audit history.
- **Fixed assets**, where available: the assets you record, with their values, related cash flows and liabilities, and any documents you attach.
- **Category rules and learning** (see section 3).
- **Insights** generated for you, and tax-preparation notes.

We do not connect to your bank, and we never ask for your online banking credentials.

### 1.5 Receipts

You can enter receipt details or upload a receipt image or PDF. Automatic text recognition of receipts is off by default during the beta. When it is available, it runs on our own server. Uploaded receipts, recognized text and fields are kept with your account so you can view them and match them to transactions. Receipt files and statement files are never sent to a third-party OCR or AI service. If you create a receipt capture token, we store a one-way hash so you can revoke it. The token permits adding receipts to your account.

### 1.6 Device information already in your workspace

If your account includes a report from a previously connected device, the website can display its device ID, name, platform, database size, counts, date range and timestamps. These reports exclude individual transactions, amounts and file paths.

### 1.7 Sign-in, security and technical information

- **Login history**: for every sign-in attempt, successful or failed, on the website or in our apps, we record the date and time, the **IP address** (IPv4 or IPv6), the sign-in method (for example password or Google), whether it succeeded and, if not, a short reason (such as "wrong password"), coarse device details derived from your browser's or app's user-agent (device type, operating system, browser, and whether you used the website or an app), and a reference to the session it opened. For a failed attempt we also record the email address that was entered. Sign-ins made before December 1, 2026 were reconstructed from our session records and server logs where those still existed; nothing missing was estimated. We never store your password, verification codes, session secrets, tokens or cookies in these records.
- **Sign-in summary on your account**: the number of website sign-ins and the date, time and **IP address** of your current and previous sign-in.
- We use login history and sign-in records for security auditing, investigating unauthorized access, preventing fraud and protecting your account. Only authorized administrators can view them, and every view and export is itself logged.
- **Sessions**: for each signed-in session we store a one-way hash of the session secret, when it was created, last used, expires and was revoked. The session record itself holds no IP address or browser details; the login history above refers to it.
- **Failed sign-in attempts and account lock status**, to stop password-guessing.
- **Server logs**: like most web services, our servers record requests, which include your IP address and the page requested. We filter sensitive fields (such as passwords, codes, tokens, email addresses, amounts, descriptions and merchant names) out of these logs.
- **AI usage records** (see section 2.5).

### 1.8 Information you send us

If you email support@billieweather.com, we receive your email address and whatever you include in your message.

### 1.9 Payments

Voluntary payments are disabled for this beta. The service does not collect billing details or process subscriptions.

## 2. Optional AI processing

AI features that use your real financial data are **off by default**. They work only after you give explicit permission in Settings › Privacy & Permissions, and you can withdraw that permission there at any time. During the beta, external AI processing of real financial data may be unavailable even with your permission. We keep it closed until provider billing, data terms and opt-in controls are verified for the live service. Local rules categorize data without contacting any AI provider. Explore Demo accounts never use an external AI provider.

### 2.1 Data excluded from automatic AI inputs

- your name, email address, or account ID
- receipt images or receipt text
- bank statement files or statement text
- account numbers or card numbers

These exclusions apply to fields the service supplies automatically. Messages and labels that you enter yourself may contain identifiers. Before an AI request leaves our server, we check it automatically. If it appears to contain a card or account number (a run of 13 to 19 digits) or a credential (such as a password, API key, token or security code), the **whole request is refused** and nothing is sent.

### 2.2 Data each feature sends when it is available and you have given permission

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

Google Gemini is the only external AI provider used by the public Service. Production requests use API keys in a billing-enabled Google Cloud project, which places them under Google's terms for paid Gemini API services. Under those terms, Google states that it does not use prompts or responses to improve its products. It may keep them for a limited period to detect abuse and to meet legal requirements. Google's own terms and privacy policy govern its processing. If the provider or these terms change, we will update this section before sending data under the new arrangement.

### 2.4 We do not train AI models on your data

BillieWeather does not train or fine-tune any AI model with your data, and we do not share your financial data with other users.

### 2.5 What we keep about AI use

- When Ask Billie answers through the floating panel, we save your question and its reply in our cloud database under your account so the conversation can resume across pages. Saved messages can include financial information you type or that appears in the reply. Select **Clear history** in the panel to delete the conversation from your account.
- We **do** store generated insights so you can read them again, and suggested new categories together with the cleaned merchant descriptions they apply to.
- For each AI request we keep a usage record: the feature, the model, the result status, token counts, cost, duration and the names of any tools used. These records do not contain your messages or financial details. They are removed when you delete your account. Section 8 describes our retention target.

### 2.6 Custom AI Connections are not part of the public Service

The public website does not accept user-supplied AI keys or offer custom AI providers.

## 3. Categorization memory and learning

BillieWeather learns how **you** categorize your spending:

- When you correct a transaction's category, we remember a rule for that merchant. Your rules belong to your account only and are never shared with other users.
- We also keep short-lived "learned" entries: a normalized merchant name, the category, and references to up to three of your own transactions that support it. A merchant rule becomes active only after three of your own confirmed transactions agree. These entries expire after 90 days (merchant rules) or one year (monthly patterns) unless they are confirmed again. Monthly patterns are stored as month labels only, without amounts.
- Everyone also receives a small built-in list of well-known merchants written by our team. It is not built from any user's data, and your own rules always take priority.

Most categorization runs on our server using these rules, without any AI. AI is used only when you choose "Categorize with AI" or turn on the monthly AI review, and only with your permission (section 2).

## 4. Where your data is processed and stored

BillieWeather processes your data in the cloud, not on your device. The website stores account information, financial records and private receipt files in Neon PostgreSQL in Ohio, United States. Cloudflare delivers public website content and handles inbound email routing. Google Cloud Run hosts the production application services in Ohio. A legacy Render application remains hosted in Oregon and processes requests directed to it. Service secrets are kept in restricted hosting settings or Google Secret Manager.

Your browser stores a few items locally (section 6). Files you export are stored wherever you save them.

## 5. Service providers we share data with

We share information only with the service providers we need to run BillieWeather, and only for that purpose:

| Provider | What it does for us | Information involved |
| --- | --- | --- |
| **Neon** | Cloud database | All cloud-stored account and financial data |
| **Render** | Legacy application hosting | Requests directed to the legacy host and its server logs |
| **Google Cloud** (Cloud Run and Secret Manager) | Application hosting and secret storage | Requests to the application, including submitted data, and server logs |
| **Cloudflare** | Public website delivery, domain name service, network proxy and email forwarding | Your IP address and requests (when the proxy is active); emails you send us |
| **Google** (Sign in with Google) | Signing you in, if you choose to | Google account ID and verified email |
| **Google** (Gemini API) | Optional AI features, if available and permitted | Only the data described in section 2 |
| **Postmark** | Sending account emails (verification links, password resets, security notices, welcome email) | Your email address, nickname and the email content. Open and link tracking are turned off. |
| **Have I Been Pwned** | Breached-password check | The first five characters of a one-way hash of your password |

Emails you send to support@billieweather.com are forwarded by Cloudflare Email Routing to a mailbox operated by Google Gmail.

We also download public currency exchange rates from Frankfurter and the European Central Bank. No information about you is sent in those requests.

We do **not** sell or rent your personal information, share it for advertising, or use it for advertising. We may disclose information if required by law, to protect the rights and safety of our users or others, or as part of a transfer of the Service to a new operator, in which case we will tell you before your information becomes subject to a different privacy policy.

## 6. Cookies, browser storage and analytics

We use only cookies that are needed to run the website. We do not use analytics, advertising or tracking cookies, and the public information pages set no cookies and load no scripts.

| Cookie | Purpose | Lasts |
| --- | --- | --- |
| `_billieweather_session` | Keeps you signed in and protects forms from forgery. Encrypted. | Until you close your browser |
| `remember_user_token` | "Remember me" sign-in | 2 weeks, or until you sign out |
| `billie_locale` | Remembers your language | 1 year |
| `billie_google_signed_out` | Stops Google One Tap from signing you back in right after you sign out | 1 day |

Your browser's own storage also holds, without sending it to us on its own: your theme and sidebar preferences, the pending-registration reference described in section 1.2, and, for the current tab only, unsaved form drafts and the open state of the Ask Billie panel.

If you use "Sign in with Google", Google's sign-in script is loaded on the sign-in and sign-up pages, and Google may set its own cookies under [Google's Privacy Policy](https://policies.google.com/privacy).

Because we do not track you across websites, we do not change our practices in response to "Do Not Track" browser signals.

Sessions on the server last up to 30 days and end early after 14 days without use. Signing out ends the session immediately, and changing your password ends all sessions. You can also sign out all other sessions from Settings.

## 7. How we use your information

We use your information to:

- create and secure your account and sign you in,
- provide the Service: store, organize, categorize, report on and forecast your finances,
- provide the AI features you choose to use,
- send you account emails (verification links, password resets, security notices and a welcome message),
- prevent abuse, fraud and unauthorized access, and keep the Service running,
- respond to your messages, and
- comply with the law.

We do not use your financial data for advertising or profiling, and we do not make decisions about you that have legal or similarly significant effects based solely on automated processing.

## 8. How long we keep information

| Information | How long |
| --- | --- |
| Account and financial data | Until you delete it or delete your account |
| Policy acceptance record | While your account exists |
| Pending email registrations | The password hash is erased when the registration ends; the record is deleted 7 days after its link expires |
| Uploaded statement files | Not kept; only the extracted rows are saved |
| Learned merchant entries | 90 days (monthly patterns: 1 year) unless confirmed again |
| Ended or revoked sessions | 90 days after they end, then removed |
| Receipt capture tokens | Up to 1 year, or until you revoke them |
| Cached forecasts | Up to 12 hours |
| Ask Billie floating-panel history | Until you clear the history, delete your financial data, or delete your account. Recovery copies are described below. |
| AI usage metadata | Removed on account deletion. The intended limit is 90 days. Older records can remain until the retention job is deployed and verified. |
| Login history and sign-in IP addresses | Five years from each sign-in, then deleted automatically. This includes the IP addresses in the login history and the current and previous sign-in IP address on your account. The date and time of a sign-in is never deleted before its IP address. Deleting your account deletes its login history at once; failed attempts that used an email address belonging to no account follow the five-year period. Records may be deleted sooner on a valid deletion request, or kept longer only where the law requires. |
| Login history access log | Five years (who viewed or exported login history, when, and with which filters) |
| Database backups | Neon point-in-time history is seven days. The daily archive policy keeps 30 days and always preserves the seven newest. Separate release backups and historical recovery copies may remain longer, including earlier versions of deleted records. Historical local backups include files stored without separate backup encryption. |
| Server logs | Google Cloud ordinary logs are configured for 30 days and required audit logs for 400 days. Other providers may use different periods. |
| Support emails | Our target is 180 days, with longer retention for legal obligations or security incidents. This limit is not yet enforced across the mailbox. |

## 9. Your choices and rights

From **Settings** you can:

- **Export your data**: download your transactions as CSV or a report as an Excel workbook.
- **Correct your data**: edit your nickname, email, password, transactions, categories and rules.
- **Turn AI off**: in Settings › Privacy & Permissions.
- **Delete your financial data**: removes your transactions, statements, bank accounts, rules, budgets, receipts and receipt files, insights and learned entries from our cloud, while keeping your login.
- **Delete your account**: removes your account, sign-in methods (including the Google link), your login history, your personal workspace and all of the financial data above. If you signed up with a password you must confirm it. If deletion is unavailable in Settings, contact support.

After successful account deletion, the account and its personal workspace are removed from the application. Identity verification and registration records may persist until maintenance removes them. We have not verified a fixed removal schedule. Recovery copies may contain earlier records for the periods described in section 8. Files you exported to your own devices remain under your control.

Depending on where you live, you may have legal rights to access, correct, delete, or receive a copy of your personal information, to object to or restrict some processing, to withdraw consent, and to complain to a regulator. To use any of these rights, or if you cannot do something yourself in Settings, email support@billieweather.com. We will respond within 30 days, or sooner if the law requires it. We may need to confirm your identity first. We will not treat you differently for using your privacy rights.

## 10. Security

We protect your information with measures that include:

- encrypted connections (HTTPS) for the website, with HTTP Strict Transport Security, and verified encrypted connections to our database,
- passwords stored only as bcrypt hashes, breached-password checks, and account locking after repeated failed sign-ins,
- verification links, sessions and capture tokens stored only as one-way digests, with sign-out ending a session everywhere,
- encrypted session cookies,
- login history and other administrator pages that only accounts the server lists as administrators can open, with every view and export of login history logged,
- an automatic check that blocks AI requests that appear to contain account numbers or credentials,
- application secrets kept in secret managers rather than in our code, and least-privilege database access for the running application.

Neon encrypts stored database data at rest. Local backup protection is described in section 8. BillieWeather holds no security certification and has not undergone an independent security audit.

No system is perfectly secure. If we learn of a security breach affecting your personal information, we will notify you as required by law.

## 11. Beta service

BillieWeather is an early beta run by one person. Features may change, be unavailable or be removed, and data may be lost despite our backups. Keep your original statements and the exports you want to retain. The Terms of Service describe the beta in more detail.

## 12. Children

BillieWeather is not intended for anyone under 18, and we do not knowingly collect information from them. If you believe a child has given us personal information, contact support@billieweather.com and we will delete it.

## 13. Changes to this policy

We may update this policy. If we make significant changes, we will tell you through the Service or by email before they take effect. The version and dates at the top show which version you are reading. We keep earlier versions and will provide them on request.

## 14. Contact

Jyun Zhou, operator of BillieWeather
Email: **support@billieweather.com**

Email is the contact channel for privacy questions, requests and notices.
