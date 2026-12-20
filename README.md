# sahrab-data-sub-backend
SAHRAB DATA SUB Production Backend API

## CEO account seed

Set `CEO_INITIAL_PASSWORD` in the environment, then run `node seed-ceo.js`
from the repository root. The seed creates the configured CEO account only
when the email is unused; subsequent runs leave the existing account unchanged.
The password is hashed before saving. Do not commit the password.

## OTP and wallet withdrawals

Customer registration, customer activation, and forgot-PIN requests use the
Gmail SMTP service to send OTPs. Configure `EMAIL_USER` and `EMAIL_PASS` with
the Gmail address and a Google app password, not the normal Gmail password.
OTP codes are salted and hashed in the database, expire after five minutes, and
allow three verification attempts. Staff-created customers must choose a
password when submitting their OTP to `POST /api/v1/auth/activate`.

MELE provides data and airtime service methods; its data purchase route remains
disabled until the supplier purchase/status contract is verified. Configure
`MELE_BASE_URL`, `MELE_API_KEY`, and `MELE_SECRET`; an unavailable catalog
returns an empty plan list. 2FAST handles airtime-to-cash (A2C), while Paystack
handles wallet funding. Submit an A2C request at `POST /api/v1/a2c/submit` with
a network ID and `phone_number`, plus an `Idempotency-Key`; check its provider
status at `GET /api/v1/a2c/:id/status`. A2C status tracking does not credit
wallets.

Firebase Admin is used only for FCM push notifications. Configure
`FIREBASE_SERVICE_ACCOUNT_JSON` and `FIREBASE_PROJECT_ID`; Firebase is not used
for authentication or OTP delivery. FCM tokens and notification preferences
are managed at `/api/v1/notifications/fcm-token` and
`/api/v1/notifications/preferences`; notifications are listed at
`GET /api/v1/notifications`. `DASHBOARD_UPDATE` pushes are sent to the
affected management hierarchy after successful data purchases, customer
creation, and withdrawal decisions.

Staff can create lower-level users at `/api/v1/users/create`, create customers
at `/api/v1/users/create-customer`, and view scoped team membership at
`GET /api/v1/users/my-team`. The role-scoped dashboard is available at
`GET /api/v1/dashboard`. The CEO dashboard also lists the latest 100 locally
successful A2C requests tracked from provider `2FAST`.

Sales commissions are percentages of the stored company profit in kobo:
Agent 5%, Team Leader 2%, State Manager 1%, and Admin 0.5%; the CEO receives
the remaining profit.

Customers can request withdrawals through `POST /api/v1/wallet/withdrawals`
with an `Idempotency-Key`, `amount_kobo`, bank details, and transaction PIN.
The minimum is N1,000 and the N100 fee is deducted at request time. The CEO
can review requests through `/api/v1/ceo/withdrawals`; approval records the
decision but requires the bank transfer to be completed manually. Rejection
returns the amount and fee to the customer's wallet.

The CEO can issue full-wallet refunds for successful data purchases with
`POST /api/v1/ceo/transactions/:id/refund` and a reason. The CEO can read and
update network-specific data profit margins at `/api/v1/ceo/data-rates`;
changing a margin changes the derived customer price for subsequent quotes
and purchases.
