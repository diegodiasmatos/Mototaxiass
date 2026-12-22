/**
 * Corridas pelo WhatsApp — tabelas próprias (wa_*), com versão em wa_schema,
 * fora da lista de migrações do app (não disputa número de versão com ela).
 */
import { db } from '../db.ts';

const WA_MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
    -- cada número que fala com a VAIRO (passageiro ou mototaxista)
    CREATE TABLE wa_contacts (
      phone        TEXT PRIMARY KEY,          -- só dígitos, como o WhatsApp manda (ou "sim…" no simulador)
      user_id      TEXT REFERENCES users(id), -- conta de passageiro criada para o número
      name         TEXT,                      -- nome do perfil do WhatsApp
      terms_at     INTEGER,                   -- aceitou Termos e Privacidade
      last_in_at   INTEGER,                   -- última mensagem recebida (janela de 24 h)
      blocked      INTEGER NOT NULL DEFAULT 0,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX idx_wa_contacts_user ON wa_contacts(user_id);

    -- estado da conversa com o robô
    CREATE TABLE wa_sessions (
      phone      TEXT PRIMARY KEY,
      state      TEXT NOT NULL,
      data       TEXT,
      human      INTEGER NOT NULL DEFAULT 0, -- 1 = a central assumiu; o robô fica quieto
      updated_at INTEGER NOT NULL
    );

    -- tudo o que entrou e saiu (a central acompanha e responde)
    CREATE TABLE wa_messages (
      id         TEXT PRIMARY KEY,
      phone      TEXT NOT NULL,
      direction  TEXT NOT NULL,             -- in, out
      type       TEXT NOT NULL,
      body       TEXT,
      payload    TEXT,
      wa_id      TEXT UNIQUE,               -- id da mensagem no WhatsApp (entrada repetida é ignorada)
      status     TEXT,
      error      TEXT,
      by_user    TEXT,                      -- quem da central enviou (atendimento humano)
      at         INTEGER NOT NULL
    );
    CREATE INDEX idx_wa_messages_phone ON wa_messages(phone, at);

    -- chamadas de corrida enviadas ao WhatsApp dos mototaxistas
    CREATE TABLE wa_driver_offers (
      ride_id    TEXT NOT NULL,
      driver_id  TEXT NOT NULL,
      phone      TEXT NOT NULL,
      sent_at    INTEGER NOT NULL,
      status     TEXT NOT NULL DEFAULT 'enviada',  -- enviada, aceita, tarde, falhou
      PRIMARY KEY (ride_id, driver_id)
    );
    `,
  },
  {
    version: 2,
    sql: `
    -- 1 = o cliente disse o nome para o robô (o nome do perfil do WhatsApp não substitui mais)
    ALTER TABLE wa_contacts ADD COLUMN name_set INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 3,
    sql: `
    -- resultado de cada chamada ao mototaxista (para a central ver por que não chegou)
    ALTER TABLE wa_driver_offers ADD COLUMN via TEXT;        -- botao (janela de 24 h) ou modelo
    ALTER TABLE wa_driver_offers ADD COLUMN dist_m INTEGER;  -- distância do mototaxista até o embarque
    ALTER TABLE wa_driver_offers ADD COLUMN error TEXT;      -- motivo da recusa da Meta
    `,
  },
];

export function initWhatsappDb(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS wa_schema (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`);
  const applied = new Set((db.prepare('SELECT version FROM wa_schema').all() as any[]).map(r => r.version));
  for (const m of WA_MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO wa_schema (version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}
