/**
 * VAIRO EMPRESAS — esquema próprio (tabelas emp_*), separado das migrações do
 * app de passageiros: não usa a lista MIGRATIONS de db.ts, então não disputa
 * número de versão com ela e não altera nenhuma tabela existente.
 *
 * Histórico (emp_events) é só de inclusão: não há rota que altere ou apague.
 */
import { db } from '../db.ts';

const EMP_MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
    CREATE TABLE emp_deliveries (
      id                 TEXT PRIMARY KEY,
      sender_id          TEXT NOT NULL REFERENCES users(id),
      idem_key           TEXT NOT NULL,
      status             TEXT NOT NULL,
      -- remetente
      sender_name        TEXT NOT NULL,
      sender_doc         TEXT NOT NULL,          -- CPF ou CNPJ (só números)
      sender_phone       TEXT NOT NULL,
      pickup_text        TEXT NOT NULL,
      pickup_lat         REAL NOT NULL,
      pickup_lng         REAL NOT NULL,
      pickup_complement  TEXT,
      pickup_reference   TEXT,
      -- destinatário
      recipient_name     TEXT NOT NULL,
      recipient_phone    TEXT NOT NULL,
      dropoff_text       TEXT NOT NULL,
      dropoff_lat        REAL NOT NULL,
      dropoff_lng        REAL NOT NULL,
      dropoff_complement TEXT,
      dropoff_reference  TEXT,
      -- encomenda
      category           TEXT NOT NULL,
      description        TEXT NOT NULL,
      weight_g           INTEGER NOT NULL,
      dim_l_cm           INTEGER NOT NULL,
      dim_w_cm           INTEGER NOT NULL,
      dim_h_cm           INTEGER NOT NULL,
      declared_cents     INTEGER NOT NULL,
      care               TEXT NOT NULL,          -- comum, fragil, eletronico, vidro, nao_inclinar, vertical, outro
      care_notes         TEXT,
      notes              TEXT,
      -- operação
      distance_m         INTEGER NOT NULL,
      price_cents        INTEGER NOT NULL,
      payment_note       TEXT NOT NULL,
      driver_id          TEXT REFERENCES users(id),
      track_token        TEXT NOT NULL UNIQUE,
      -- códigos: só o hash (HMAC) fica guardado
      pickup_code_hash       TEXT NOT NULL,
      pickup_code_expires    INTEGER NOT NULL,
      pickup_attempts        INTEGER NOT NULL DEFAULT 0,
      pickup_locked_until    INTEGER,
      delivery_code_hash     TEXT NOT NULL,
      delivery_code_expires  INTEGER NOT NULL,
      delivery_attempts      INTEGER NOT NULL DEFAULT 0,
      delivery_locked_until  INTEGER,
      -- etapas
      created_at         INTEGER NOT NULL,
      accepted_at        INTEGER,
      fragile_ack_at     INTEGER,
      arrived_pickup_at  INTEGER,
      picked_up_at       INTEGER,
      checklist_json     TEXT,
      arrived_dropoff_at INTEGER,
      delivered_at       INTEGER,
      cancelled_at       INTEGER,
      cancelled_by       TEXT,
      cancel_reason      TEXT,
      returned_at        INTEGER,
      prev_status        TEXT,                   -- de onde veio quando entrou em análise
      UNIQUE (sender_id, idem_key)
    );
    CREATE INDEX idx_emp_deliveries_status ON emp_deliveries(status);
    CREATE INDEX idx_emp_deliveries_sender ON emp_deliveries(sender_id, created_at);
    CREATE INDEX idx_emp_deliveries_driver ON emp_deliveries(driver_id, status);

    CREATE TABLE emp_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT NOT NULL REFERENCES emp_deliveries(id),
      type        TEXT NOT NULL,
      actor_id    TEXT,
      actor_role  TEXT,
      details     TEXT,
      lat         REAL,
      lng         REAL,
      at          INTEGER NOT NULL
    );
    CREATE INDEX idx_emp_events_delivery ON emp_events(delivery_id, at);

    CREATE TABLE emp_photos (
      id          TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL REFERENCES emp_deliveries(id),
      stage       TEXT NOT NULL,                 -- envio, retirada, entrega
      file_name   TEXT NOT NULL,
      mime        TEXT NOT NULL,
      bytes       INTEGER NOT NULL,
      taken_by    TEXT NOT NULL,
      at          INTEGER NOT NULL
    );
    CREATE INDEX idx_emp_photos_delivery ON emp_photos(delivery_id);

    CREATE TABLE emp_issues (
      id           TEXT PRIMARY KEY,
      delivery_id  TEXT NOT NULL REFERENCES emp_deliveries(id),
      user_id      TEXT NOT NULL,
      role         TEXT NOT NULL,
      kind         TEXT NOT NULL,
      description  TEXT,
      status       TEXT NOT NULL DEFAULT 'aberta', -- aberta, resolvida
      resolution   TEXT,
      created_at   INTEGER NOT NULL,
      resolved_at  INTEGER,
      resolved_by  TEXT
    );
    CREATE INDEX idx_emp_issues_delivery ON emp_issues(delivery_id);

    -- contas autorizadas a testar enquanto o módulo está desligado
    CREATE TABLE emp_testers (
      user_id   TEXT PRIMARY KEY REFERENCES users(id),
      added_by  TEXT NOT NULL,
      added_at  INTEGER NOT NULL
    );
    `,
  },
];

export function initEmpresasDb(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS emp_schema (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`);
  const applied = new Set((db.prepare('SELECT version FROM emp_schema').all() as any[]).map(r => r.version));
  for (const m of EMP_MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO emp_schema (version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}
