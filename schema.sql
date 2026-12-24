BEGIN IMMEDIATE;
CREATE TABLE accounts (
    name TEXT PRIMARY KEY, anchor_date TEXT, anchor_cents INTEGER,
    CHECK ((anchor_date IS NULL) = (anchor_cents IS NULL))
) STRICT;

CREATE TABLE categories (
    kind TEXT NOT NULL CHECK(kind IN ('支出','收入')),
    name TEXT NOT NULL, sub TEXT NOT NULL DEFAULT '—',
    PRIMARY KEY(kind, name, sub)
) STRICT;
CREATE TABLE projects (name TEXT PRIMARY KEY) STRICT;
CREATE TABLE merchants (name TEXT PRIMARY KEY) STRICT;

CREATE TABLE rules (
    merchant TEXT PRIMARY KEY REFERENCES merchants(name),
    kind TEXT NOT NULL DEFAULT '支出' CHECK(kind='支出'),
    category TEXT NOT NULL, sub TEXT NOT NULL,
    FOREIGN KEY(kind,category,sub) REFERENCES categories(kind,name,sub)
) STRICT;
CREATE TABLE import_batches (
    id TEXT PRIMARY KEY, item_count INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE budgets (
    month TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL CHECK(amount_cents>0)
) STRICT;

CREATE TABLE change_logs (
    seq INTEGER PRIMARY KEY, timestamp_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    action TEXT NOT NULL, target TEXT NOT NULL, before_json TEXT, after_json TEXT, reason TEXT
) STRICT;

-- Transaction schema (also used for upgrades)
CREATE TABLE transactions (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL CHECK(date(day) IS day), clock TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('支出','收入','转账','还款','退款','报销回款')),
    purpose TEXT CHECK(purpose IS NULL OR
        (kind='支出' AND purpose IN ('公司代报销','个人日常支出','家庭共同开支','fucking money'))),
    amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
    category TEXT, sub TEXT,
    account TEXT REFERENCES accounts(name), to_account TEXT REFERENCES accounts(name),
    project TEXT REFERENCES projects(name), merchant TEXT REFERENCES merchants(name),
    nature TEXT CHECK(nature IN ('刚性','弹性','一次性')),
    note TEXT, exclude_budget INTEGER NOT NULL DEFAULT 0 CHECK(exclude_budget IN (0,1)),
    original_id TEXT REFERENCES transactions(id),
    source TEXT NOT NULL, trade_no TEXT, batch_id TEXT REFERENCES import_batches(id),
    voided INTEGER NOT NULL DEFAULT 0 CHECK(voided IN (0,1)),
    UNIQUE(source, trade_no),
    FOREIGN KEY(kind,category,sub) REFERENCES categories(kind,name,sub),
    CHECK((kind IN ('收入','支出')) = (category IS NOT NULL)),
    CHECK((category IS NULL) = (sub IS NULL)),
    CHECK((kind IN ('退款','报销回款')) = (original_id IS NOT NULL)),
    CHECK(to_account IS NULL OR (kind IN ('转账','还款') AND account IS NOT to_account))
) STRICT;
CREATE INDEX by_date ON transactions(day) WHERE voided=0;
CREATE INDEX duplicate_candidates ON transactions(amount_cents, day) WHERE voided=0;
CREATE INDEX refund_links ON transactions(original_id) WHERE voided=0;
CREATE INDEX by_project ON transactions(project) WHERE project IS NOT NULL;

CREATE VIEW net_flows AS
SELECT t.id, t.day, t.kind, t.category, t.project, t.exclude_budget,
       t.amount_cents - COALESCE(r.refunded,0) AS net_cents
FROM transactions t LEFT JOIN (
    SELECT original_id, SUM(amount_cents) AS refunded FROM transactions
    WHERE voided=0 AND kind='退款' GROUP BY original_id
) r ON t.id=r.original_id
WHERE t.voided=0 AND t.kind IN ('支出','收入') AND t.purpose IS NOT '公司代报销';

CREATE VIEW account_movements AS
SELECT day, account, CASE WHEN kind IN ('收入','退款','报销回款') THEN amount_cents ELSE -amount_cents END AS cents,
       id, kind, to_account AS other_account
FROM transactions WHERE voided=0
UNION ALL
SELECT day, to_account, amount_cents, id, kind, account
FROM transactions WHERE voided=0 AND kind IN ('转账','还款');

PRAGMA main.user_version=2;
COMMIT;
