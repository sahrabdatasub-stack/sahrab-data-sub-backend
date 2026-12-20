
CREATE EXTENSION IF NOT EXISTS pgcrypto;
    
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(255) NOT NULL,
    phone VARCHAR(30) UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(30) NOT NULL DEFAULT 'CUSTOMER',
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT valid_user_status
      CHECK (status IN ('ACTIVE', 'SUSPENDED', 'PENDING'))
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
ON users (LOWER(email));

ALTER TABLE users
DROP CONSTRAINT IF EXISTS valid_user_status;

ALTER TABLE users
ADD CONSTRAINT valid_user_status
CHECK (status IN ('ACTIVE', 'SUSPENDED', 'PENDING', 'INACTIVE'));

ALTER TABLE users
ADD COLUMN IF NOT EXISTS must_set_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE REFERENCES users(id),
    balance_kobo BIGINT NOT NULL DEFAULT 0,
    currency CHAR(3) NOT NULL DEFAULT 'NGN',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT wallet_balance_nonnegative
      CHECK (balance_kobo >= 0)
);

CREATE TABLE IF NOT EXISTS transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    reference VARCHAR(120) NOT NULL UNIQUE,
    type VARCHAR(40) NOT NULL,
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    provider VARCHAR(40),
    provider_reference VARCHAR(150),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID NOT NULL REFERENCES transactions(id),
    account_code VARCHAR(60) NOT NULL,
    entry_type VARCHAR(10) NOT NULL,
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT valid_entry_type
      CHECK (entry_type IN ('DEBIT', 'CREDIT'))
);

CREATE INDEX IF NOT EXISTS transactions_user_created_idx
ON transactions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ledger_transaction_idx
ON ledger_entries (transaction_id);

-- DATA PURCHASE SAFETY FIELDS
ALTER TABLE transactions
ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120);

ALTER TABLE transactions
ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- PREVENT DUPLICATE PURCHASE REQUESTS
CREATE UNIQUE INDEX IF NOT EXISTS transactions_user_idempotency_unique
ON transactions (user_id, idempotency_key)
WHERE idempotency_key IS NOT NULL;

-- SPEED UP PENDING TRANSACTION LOOKUPS
CREATE INDEX IF NOT EXISTS transactions_pending_idx
ON transactions (status, created_at)
WHERE status = 'PENDING';
-- DATA PURCHASE REFUND PROTECTION

ALTER TABLE transactions
ADD COLUMN IF NOT EXISTS refund_of_transaction_id UUID
REFERENCES transactions(id);

-- Prevent multiple refunds for one transaction
CREATE UNIQUE INDEX IF NOT EXISTS transactions_single_refund_unique
ON transactions (refund_of_transaction_id)
WHERE refund_of_transaction_id IS NOT NULL;

-- TRANSACTION PIN SECURITY (ADDITIVE; PRESERVES EXISTING USERS)
ALTER TABLE users
ADD COLUMN IF NOT EXISTS transaction_pin_hash TEXT;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS pin_failed_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS transaction_pin_updated_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_pin_failed_attempts_nonnegative'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_pin_failed_attempts_nonnegative
        CHECK (pin_failed_attempts >= 0);
    END IF;
END
$$;

-- ADDITIVE STAFF ORGANIZATION FIELDS
ALTER TABLE users
ADD COLUMN IF NOT EXISTS recruited_by UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_recruited_by_fkey'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_recruited_by_fkey
        FOREIGN KEY (recruited_by) REFERENCES users(id) ON DELETE RESTRICT;
    END IF;
END
$$;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS operating_state VARCHAR(100);

ALTER TABLE users
ADD COLUMN IF NOT EXISTS team_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_team_id_fkey'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_team_id_fkey
        FOREIGN KEY (team_id) REFERENCES users(id) ON DELETE RESTRICT;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS users_recruited_by_idx
ON users (recruited_by);

CREATE INDEX IF NOT EXISTS users_role_status_idx
ON users (role, status);

CREATE INDEX IF NOT EXISTS users_operating_state_idx
ON users (operating_state);

CREATE INDEX IF NOT EXISTS users_team_id_idx
ON users (team_id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_recruited_by_not_self'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_recruited_by_not_self
        CHECK (recruited_by IS NULL OR recruited_by <> id);
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_team_id_not_self'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_team_id_not_self
        CHECK (team_id IS NULL OR team_id <> id);
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_valid_role'
    ) AND NOT EXISTS (
        SELECT 1
        FROM users
        WHERE role NOT IN ('CEO','ADMIN','STATE_MANAGER','TEAM_LEADER','AGENT','CUSTOMER')
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_valid_role
        CHECK (role IN ('CEO','ADMIN','STATE_MANAGER','TEAM_LEADER','AGENT','CUSTOMER'));
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS staff_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID NOT NULL REFERENCES users(id),
    target_staff_id UUID NOT NULL REFERENCES users(id),
    action VARCHAR(60) NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS staff_audit_actor_idx
ON staff_audit_log (actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS staff_audit_target_idx
ON staff_audit_log (target_staff_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_otps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose VARCHAR(30) NOT NULL
      CHECK (purpose IN ('CUSTOMER_ACTIVATION', 'FORGOT_PIN')),
    code_hash CHAR(64),
    provider_pin_id VARCHAR(120),
    expires_at TIMESTAMPTZ NOT NULL,
    attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_otps
ALTER COLUMN code_hash DROP NOT NULL;

ALTER TABLE user_otps
ADD COLUMN IF NOT EXISTS provider_pin_id VARCHAR(120);

ALTER TABLE user_otps
ADD COLUMN IF NOT EXISTS code_salt CHAR(32);

UPDATE user_otps
SET used_at = NOW()
WHERE used_at IS NULL
  AND provider_pin_id IS NOT NULL
  AND code_salt IS NULL;

UPDATE user_otps
SET used_at = NOW(),
    code_hash = NULL
WHERE used_at IS NULL
  AND provider_pin_id IS NULL
  AND code_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS user_otps_user_purpose_created_idx
ON user_otps (user_id, purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS user_fcm_tokens (
    fcm_token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_fcm_tokens_user_idx
ON user_fcm_tokens (user_id);

CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data_purchase BOOLEAN NOT NULL DEFAULT TRUE,
    withdrawals BOOLEAN NOT NULL DEFAULT TRUE,
    airtime_to_cash BOOLEAN NOT NULL DEFAULT TRUE,
    team_updates BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category VARCHAR(30) NOT NULL
      CHECK (category IN ('data_purchase', 'withdrawals', 'airtime_to_cash', 'team_updates')),
    title VARCHAR(150) NOT NULL,
    body TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS commission_payouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID NOT NULL REFERENCES transactions(id),
    beneficiary_id UUID NOT NULL REFERENCES users(id),
    role VARCHAR(30) NOT NULL
      CHECK (role IN ('AGENT', 'TEAM_LEADER', 'STATE_MANAGER', 'ADMIN', 'CEO')),
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (transaction_id, beneficiary_id)
);

CREATE INDEX IF NOT EXISTS commission_payouts_beneficiary_created_idx
ON commission_payouts (beneficiary_id, created_at DESC);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    transaction_id UUID NOT NULL UNIQUE REFERENCES transactions(id),
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo >= 100000),
    fee_kobo BIGINT NOT NULL CHECK (fee_kobo = 10000),
    bank_name VARCHAR(100) NOT NULL,
    account_number VARCHAR(10) NOT NULL
      CHECK (account_number ~ '^[0-9]{10}$'),
    account_name VARCHAR(150) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
      CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    reviewed_by UUID REFERENCES users(id),
    reviewed_at TIMESTAMPTZ,
    review_note VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS withdrawal_requests_user_created_idx
ON withdrawal_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS withdrawal_requests_status_created_idx
ON withdrawal_requests (status, created_at DESC);

CREATE TABLE IF NOT EXISTS data_profit_rates (
    network VARCHAR(20) PRIMARY KEY
      CHECK (network IN ('mtn', 'airtel', 'glo', '9mobile')),
    profit_percent SMALLINT NOT NULL
      CHECK (profit_percent BETWEEN 0 AND 100),
    updated_by UUID REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO data_profit_rates (network, profit_percent)
VALUES
    ('mtn', 10),
    ('airtel', 10),
    ('glo', 12),
    ('9mobile', 12)
ON CONFLICT (network) DO NOTHING;

CREATE TABLE IF NOT EXISTS a2c_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    idempotency_key VARCHAR(120) NOT NULL,
    network INTEGER NOT NULL CHECK (network > 0),
    phone_number VARCHAR(15) NOT NULL,
    provider_reference VARCHAR(150) UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
      CHECK (status IN ('PENDING', 'SUCCESSFUL', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS a2c_requests_user_created_idx
ON a2c_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS a2c_requests_status_created_idx
ON a2c_requests (status, created_at DESC);
