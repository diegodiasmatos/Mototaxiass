import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { dataDir, now, encryptSecret, decryptSecret } from './util.ts';

export let db: DatabaseSync;

const MIGRATIONS: { version: number; sql: string; fkOff?: boolean }[] = [
  {
    version: 1,
    sql: `
    CREATE TABLE users (
      id            TEXT PRIMARY KEY,
      role          TEXT NOT NULL CHECK (role IN ('passenger','driver','admin')),
      name          TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone         TEXT,
      cpf           TEXT,
      password_hash TEXT NOT NULL,
      photo         TEXT,
      blocked       INTEGER NOT NULL DEFAULT 0,
      blocked_reason TEXT,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX idx_users_role ON users(role);

    CREATE TABLE sessions (
      token      TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX idx_sessions_user ON sessions(user_id);

    CREATE TABLE drivers (
      user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      status        TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','approved','rejected','correction')),
      birth_date    TEXT,
      address       TEXT,
      moto_plate    TEXT,
      moto_brand    TEXT,
      moto_model    TEXT,
      moto_year     TEXT,
      moto_color    TEXT,
      online        INTEGER NOT NULL DEFAULT 0,
      last_lat      REAL,
      last_lng      REAL,
      last_loc_at   INTEGER,
      submitted_at  INTEGER,
      deadline_at   INTEGER,
      reviewed_at   INTEGER,
      reviewed_by   TEXT,
      review_reason TEXT,
      rating_sum    INTEGER NOT NULL DEFAULT 0,
      rating_count  INTEGER NOT NULL DEFAULT 0,
      rides_count   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_drivers_status ON drivers(status);

    CREATE TABLE driver_documents (
      id          TEXT PRIMARY KEY,
      driver_id   TEXT NOT NULL REFERENCES drivers(user_id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('cnh','crlv','selfie')),
      file_path   TEXT NOT NULL,
      mime        TEXT NOT NULL,
      size        INTEGER NOT NULL,
      uploaded_at INTEGER NOT NULL
    );
    CREATE INDEX idx_docs_driver ON driver_documents(driver_id);

    CREATE TABLE fare_settings (
      category    TEXT PRIMARY KEY CHECK (category IN ('economica','prioridade')),
      label       TEXT NOT NULL,
      base_cents  INTEGER NOT NULL,
      included_m  INTEGER NOT NULL,
      per_km_cents INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );

    CREATE TABLE fare_history (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      category    TEXT NOT NULL,
      base_cents  INTEGER NOT NULL,
      included_m  INTEGER NOT NULL,
      per_km_cents INTEGER NOT NULL,
      changed_by  TEXT,
      changed_at  INTEGER NOT NULL
    );

    CREATE TABLE app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE ride_quotes (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users(id),
      category    TEXT NOT NULL CHECK (category IN ('economica','prioridade')),
      origin_text TEXT NOT NULL,
      origin_lat  REAL NOT NULL,
      origin_lng  REAL NOT NULL,
      dest_text   TEXT NOT NULL,
      dest_lat    REAL NOT NULL,
      dest_lng    REAL NOT NULL,
      distance_m  INTEGER NOT NULL,
      duration_s  INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      base_cents  INTEGER NOT NULL,
      included_m  INTEGER NOT NULL,
      per_km_cents INTEGER NOT NULL,
      route_geojson TEXT,
      route_estimated INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      used        INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_quotes_user ON ride_quotes(user_id);

    CREATE TABLE rides (
      id            TEXT PRIMARY KEY,
      quote_id      TEXT REFERENCES ride_quotes(id),
      passenger_id  TEXT NOT NULL REFERENCES users(id),
      driver_id     TEXT REFERENCES drivers(user_id),
      category      TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('requested','accepted','in_progress','completed','cancelled')),
      origin_text   TEXT NOT NULL,
      origin_lat    REAL NOT NULL,
      origin_lng    REAL NOT NULL,
      dest_text     TEXT NOT NULL,
      dest_lat      REAL NOT NULL,
      dest_lng      REAL NOT NULL,
      distance_m    INTEGER NOT NULL,
      duration_s    INTEGER NOT NULL,
      price_cents   INTEGER NOT NULL,
      commission_pct REAL NOT NULL,
      commission_cents INTEGER,
      driver_cents  INTEGER,
      payment_method TEXT NOT NULL DEFAULT 'dinheiro'
                    CHECK (payment_method IN ('dinheiro','pix','cartao')),
      payment_status TEXT NOT NULL DEFAULT 'pendente'
                    CHECK (payment_status IN ('pendente','recebido','nao_aplicavel')),
      route_geojson TEXT,
      requested_at  INTEGER NOT NULL,
      accepted_at   INTEGER,
      arrived_at    INTEGER,
      started_at    INTEGER,
      completed_at  INTEGER,
      cancelled_at  INTEGER,
      cancelled_by  TEXT,
      cancel_reason TEXT,
      cancel_prev_status TEXT
    );
    CREATE INDEX idx_rides_passenger ON rides(passenger_id);
    CREATE INDEX idx_rides_driver ON rides(driver_id);
    CREATE INDEX idx_rides_status ON rides(status);
    CREATE INDEX idx_rides_requested_at ON rides(requested_at);

    CREATE TABLE ride_events (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      ride_id  TEXT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      type     TEXT NOT NULL,
      actor_id TEXT,
      details  TEXT,
      at       INTEGER NOT NULL
    );
    CREATE INDEX idx_ride_events_ride ON ride_events(ride_id);

    CREATE TABLE ride_locations (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      ride_id TEXT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      who     TEXT NOT NULL CHECK (who IN ('driver','passenger')),
      lat     REAL NOT NULL,
      lng     REAL NOT NULL,
      at      INTEGER NOT NULL
    );
    CREATE INDEX idx_ride_locations_ride ON ride_locations(ride_id);

    CREATE TABLE ride_messages (
      id        TEXT PRIMARY KEY,
      ride_id   TEXT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id),
      body      TEXT NOT NULL,
      at        INTEGER NOT NULL
    );
    CREATE INDEX idx_ride_messages_ride ON ride_messages(ride_id);

    CREATE TABLE payments (
      id          TEXT PRIMARY KEY,
      ride_id     TEXT NOT NULL UNIQUE REFERENCES rides(id),
      method      TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('pendente','recebido','cancelado')),
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );

    CREATE TABLE ratings (
      id           TEXT PRIMARY KEY,
      ride_id      TEXT NOT NULL UNIQUE REFERENCES rides(id),
      passenger_id TEXT NOT NULL REFERENCES users(id),
      driver_id    TEXT NOT NULL REFERENCES drivers(user_id),
      stars        INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
      comment      TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX idx_ratings_driver ON ratings(driver_id);

    CREATE TABLE notifications (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL,
      title      TEXT NOT NULL,
      body       TEXT,
      ride_id    TEXT,
      read       INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_notifications_user ON notifications(user_id, read);

    CREATE TABLE favorites (
      id      TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label   TEXT NOT NULL,
      text    TEXT NOT NULL,
      lat     REAL NOT NULL,
      lng     REAL NOT NULL
    );

    CREATE TABLE support_messages (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject    TEXT NOT NULL,
      body       TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','respondido','fechado')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE support_replies (
      id         TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES support_messages(id) ON DELETE CASCADE,
      admin_id   TEXT NOT NULL,
      body       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE admin_audit_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id    TEXT NOT NULL,
      action      TEXT NOT NULL,
      target_type TEXT,
      target_id   TEXT,
      details     TEXT,
      created_at  INTEGER NOT NULL
    );
    `,
  },

  // ----------------------------------------------------------------
  // V2 — confirmação da corrida pelo passageiro, pagamento real com
  // provedor, livro-caixa imutável, repasses, ocorrências, push e GPS.
  // Rebuild de `rides`/`payments` é necessário porque os CHECK de status
  // mudaram; os dados existentes são copiados integralmente.
  // ----------------------------------------------------------------
  {
    version: 2,
    fkOff: true,
    sql: `
    -- ---------- rides: novos estados e campos de confirmação ----------
    CREATE TABLE rides_v2 (
      id            TEXT PRIMARY KEY,
      quote_id      TEXT REFERENCES ride_quotes(id),
      passenger_id  TEXT NOT NULL REFERENCES users(id),
      driver_id     TEXT REFERENCES drivers(user_id),
      category      TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('pending_payment','requested','accepted','in_progress',
                                      'awaiting_confirmation','completed','cancelled','disputed')),
      origin_text   TEXT NOT NULL,
      origin_lat    REAL NOT NULL,
      origin_lng    REAL NOT NULL,
      dest_text     TEXT NOT NULL,
      dest_lat      REAL NOT NULL,
      dest_lng      REAL NOT NULL,
      distance_m    INTEGER NOT NULL,
      duration_s    INTEGER NOT NULL,
      price_cents   INTEGER NOT NULL,
      commission_pct REAL NOT NULL,
      commission_cents INTEGER,
      driver_cents  INTEGER,
      payment_method TEXT NOT NULL DEFAULT 'dinheiro'
                    CHECK (payment_method IN ('dinheiro','pix','cartao')),
      payment_status TEXT NOT NULL DEFAULT 'pendente',
      payment_id    TEXT,
      route_geojson TEXT,
      requested_at  INTEGER NOT NULL,
      accepted_at   INTEGER,
      arrived_at    INTEGER,
      started_at    INTEGER,
      completion_requested_at INTEGER,
      auto_confirm_at INTEGER,
      confirmed_at  INTEGER,
      confirmed_by  TEXT,
      completed_at  INTEGER,
      cancelled_at  INTEGER,
      cancelled_by  TEXT,
      cancel_reason TEXT,
      cancel_prev_status TEXT,
      pickup_updated_at INTEGER
    );
    INSERT INTO rides_v2 (id, quote_id, passenger_id, driver_id, category, status,
      origin_text, origin_lat, origin_lng, dest_text, dest_lat, dest_lng,
      distance_m, duration_s, price_cents, commission_pct, commission_cents, driver_cents,
      payment_method, payment_status, route_geojson, requested_at, accepted_at, arrived_at,
      started_at, completed_at, cancelled_at, cancelled_by, cancel_reason, cancel_prev_status,
      confirmed_at, confirmed_by)
    SELECT id, quote_id, passenger_id, driver_id, category, status,
      origin_text, origin_lat, origin_lng, dest_text, dest_lat, dest_lng,
      distance_m, duration_s, price_cents, commission_pct, commission_cents, driver_cents,
      payment_method, payment_status, route_geojson, requested_at, accepted_at, arrived_at,
      started_at, completed_at, cancelled_at, cancelled_by, cancel_reason, cancel_prev_status,
      completed_at, CASE WHEN status = 'completed' THEN 'legado' ELSE NULL END
    FROM rides;
    DROP TABLE rides;
    ALTER TABLE rides_v2 RENAME TO rides;
    CREATE INDEX idx_rides_passenger ON rides(passenger_id);
    CREATE INDEX idx_rides_driver ON rides(driver_id);
    CREATE INDEX idx_rides_status ON rides(status);
    CREATE INDEX idx_rides_requested_at ON rides(requested_at);
    CREATE INDEX idx_rides_autoconfirm ON rides(auto_confirm_at)
      WHERE status = 'awaiting_confirmation';

    -- ---------- payments: integração real com provedor ----------
    CREATE TABLE payments_v2 (
      id            TEXT PRIMARY KEY,
      ride_id       TEXT NOT NULL REFERENCES rides(id),
      provider      TEXT NOT NULL DEFAULT 'dinheiro',
      provider_payment_id TEXT,
      method        TEXT NOT NULL,
      status        TEXT NOT NULL
                    CHECK (status IN ('criado','aguardando_pagamento','autorizado','pago',
                                      'recusado','estornado','cancelado','dinheiro_pendente',
                                      'dinheiro_recebido','expirado')),
      amount_cents  INTEGER NOT NULL,
      commission_cents INTEGER,
      driver_cents  INTEGER,
      provider_fee_cents INTEGER,
      test_mode     INTEGER NOT NULL DEFAULT 0,
      pix_qr_code   TEXT,
      pix_qr_base64 TEXT,
      pix_expires_at INTEGER,
      ticket_url    TEXT,
      failure_reason TEXT,
      idempotency_key TEXT,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL,
      paid_at       INTEGER,
      captured_at   INTEGER,
      refunded_at   INTEGER
    );
    INSERT INTO payments_v2 (id, ride_id, provider, method, status, amount_cents,
      created_at, updated_at, paid_at)
    SELECT id, ride_id, 'dinheiro', method,
      CASE status WHEN 'recebido' THEN 'dinheiro_recebido'
                  WHEN 'cancelado' THEN 'cancelado'
                  ELSE 'dinheiro_pendente' END,
      amount_cents, created_at, updated_at,
      CASE WHEN status = 'recebido' THEN updated_at ELSE NULL END
    FROM payments;
    DROP TABLE payments;
    ALTER TABLE payments_v2 RENAME TO payments;
    CREATE UNIQUE INDEX idx_payments_ride ON payments(ride_id);
    CREATE UNIQUE INDEX idx_payments_provider_id ON payments(provider_payment_id)
      WHERE provider_payment_id IS NOT NULL;
    CREATE INDEX idx_payments_status ON payments(status);

    -- vincula a corrida ao seu pagamento
    UPDATE rides SET payment_id = (SELECT p.id FROM payments p WHERE p.ride_id = rides.id);

    -- ---------- livro-caixa imutável ----------
    CREATE TABLE financial_transactions (
      id          TEXT PRIMARY KEY,
      ride_id     TEXT REFERENCES rides(id),
      payment_id  TEXT REFERENCES payments(id),
      driver_id   TEXT REFERENCES drivers(user_id),
      kind        TEXT NOT NULL
                  CHECK (kind IN ('cobranca','comissao','repasse_devido','repasse_pago',
                                  'estorno','taxa_provedor','divida_comissao','quitacao_divida')),
      amount_cents INTEGER NOT NULL,
      description TEXT,
      test_mode   INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_fintx_ride ON financial_transactions(ride_id);
    CREATE INDEX idx_fintx_driver ON financial_transactions(driver_id, kind);
    CREATE INDEX idx_fintx_created ON financial_transactions(created_at);

    -- lança o histórico financeiro das corridas já concluídas
    INSERT INTO financial_transactions (id, ride_id, payment_id, driver_id, kind, amount_cents, description, created_at)
    SELECT 'ftx_c_' || r.id, r.id, r.payment_id, r.driver_id, 'cobranca', r.price_cents,
           'Migrado da V1', COALESCE(r.completed_at, r.requested_at)
    FROM rides r WHERE r.status = 'completed';
    INSERT INTO financial_transactions (id, ride_id, payment_id, driver_id, kind, amount_cents, description, created_at)
    SELECT 'ftx_k_' || r.id, r.id, r.payment_id, r.driver_id, 'comissao', r.commission_cents,
           'Migrado da V1', COALESCE(r.completed_at, r.requested_at)
    FROM rides r WHERE r.status = 'completed' AND r.commission_cents IS NOT NULL;
    INSERT INTO financial_transactions (id, ride_id, payment_id, driver_id, kind, amount_cents, description, created_at)
    SELECT 'ftx_r_' || r.id, r.id, r.payment_id, r.driver_id, 'repasse_devido', r.driver_cents,
           'Migrado da V1', COALESCE(r.completed_at, r.requested_at)
    FROM rides r WHERE r.status = 'completed' AND r.driver_cents IS NOT NULL;

    -- ---------- repasses aos mototaxistas ----------
    CREATE TABLE payouts (
      id          TEXT PRIMARY KEY,
      driver_id   TEXT NOT NULL REFERENCES drivers(user_id),
      amount_cents INTEGER NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('pendente','pago','falhou')),
      method      TEXT,
      reference   TEXT,
      note        TEXT,
      created_by  TEXT,
      created_at  INTEGER NOT NULL,
      paid_at     INTEGER
    );
    CREATE INDEX idx_payouts_driver ON payouts(driver_id, status);

    -- ---------- webhooks: idempotência e auditoria ----------
    CREATE TABLE webhook_events (
      id           TEXT PRIMARY KEY,
      provider     TEXT NOT NULL,
      external_id  TEXT NOT NULL,
      topic        TEXT,
      payload      TEXT,
      signature_ok INTEGER NOT NULL DEFAULT 0,
      processed_at INTEGER,
      result       TEXT,
      received_at  INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_webhook_unique ON webhook_events(provider, external_id, topic);

    -- ---------- ocorrências / disputas ----------
    CREATE TABLE ride_issues (
      id          TEXT PRIMARY KEY,
      ride_id     TEXT NOT NULL REFERENCES rides(id),
      user_id     TEXT NOT NULL REFERENCES users(id),
      role        TEXT NOT NULL,
      kind        TEXT NOT NULL,
      description TEXT,
      status      TEXT NOT NULL DEFAULT 'aberta'
                  CHECK (status IN ('aberta','em_analise','resolvida','rejeitada')),
      resolution  TEXT,
      resolved_by TEXT,
      created_at  INTEGER NOT NULL,
      resolved_at INTEGER
    );
    CREATE INDEX idx_issues_status ON ride_issues(status);
    CREATE INDEX idx_issues_ride ON ride_issues(ride_id);

    -- ---------- notificações push (Web Push / VAPID) ----------
    CREATE TABLE push_subscriptions (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint   TEXT NOT NULL UNIQUE,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      user_agent TEXT,
      failures   INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_ok_at INTEGER
    );
    CREATE INDEX idx_push_user ON push_subscriptions(user_id);

    -- ---------- avaliações detalhadas ----------
    ALTER TABLE ratings ADD COLUMN score_atendimento INTEGER;
    ALTER TABLE ratings ADD COLUMN score_pontualidade INTEGER;
    ALTER TABLE ratings ADD COLUMN score_educacao INTEGER;
    ALTER TABLE ratings ADD COLUMN score_seguranca INTEGER;

    -- ---------- notificações: entrega e replay ----------
    ALTER TABLE notifications ADD COLUMN delivered_at INTEGER;
    ALTER TABLE notifications ADD COLUMN pushed_at INTEGER;

    -- ---------- GPS: qualidade e presença ----------
    ALTER TABLE drivers ADD COLUMN last_accuracy_m REAL;
    ALTER TABLE drivers ADD COLUMN last_seen_at INTEGER;
    ALTER TABLE ride_locations ADD COLUMN accuracy_m REAL;
    `,
  },

  // ----------------------------------------------------------------
  // V2.1 — credenciais do provedor guardadas (cifradas) no banco e
  // split automático: o mototaxista conecta a própria conta Mercado Pago
  // e recebe direto, com a comissão retida automaticamente.
  // ----------------------------------------------------------------
  {
    version: 3,
    fkOff: true,
    sql: `
    -- o livro-caixa ganha o lançamento do split automático
    CREATE TABLE financial_transactions_v3 (
      id          TEXT PRIMARY KEY,
      ride_id     TEXT REFERENCES rides(id),
      payment_id  TEXT REFERENCES payments(id),
      driver_id   TEXT REFERENCES drivers(user_id),
      kind        TEXT NOT NULL
                  CHECK (kind IN ('cobranca','comissao','repasse_devido','repasse_pago',
                                  'repasse_automatico','estorno','taxa_provedor',
                                  'divida_comissao','quitacao_divida')),
      amount_cents INTEGER NOT NULL,
      description TEXT,
      test_mode   INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL
    );
    INSERT INTO financial_transactions_v3
      SELECT id, ride_id, payment_id, driver_id, kind, amount_cents, description, test_mode, created_at
      FROM financial_transactions;
    DROP TABLE financial_transactions;
    ALTER TABLE financial_transactions_v3 RENAME TO financial_transactions;
    CREATE INDEX idx_fintx_ride ON financial_transactions(ride_id);
    CREATE INDEX idx_fintx_driver ON financial_transactions(driver_id, kind);
    CREATE INDEX idx_fintx_created ON financial_transactions(created_at);

    -- segredos do provedor (cifrados com AES-256-GCM)
    CREATE TABLE provider_credentials (
      key        TEXT PRIMARY KEY,
      value_enc  TEXT NOT NULL,
      updated_by TEXT,
      updated_at INTEGER NOT NULL
    );

    -- conta do mototaxista conectada via OAuth (split automático)
    ALTER TABLE drivers ADD COLUMN mp_user_id TEXT;
    ALTER TABLE drivers ADD COLUMN mp_access_token_enc TEXT;
    ALTER TABLE drivers ADD COLUMN mp_refresh_token_enc TEXT;
    ALTER TABLE drivers ADD COLUMN mp_expires_at INTEGER;
    ALTER TABLE drivers ADD COLUMN mp_connected_at INTEGER;
    ALTER TABLE drivers ADD COLUMN mp_nickname TEXT;

    -- qual conta recebeu a cobrança (nulo = conta da plataforma)
    ALTER TABLE payments ADD COLUMN seller_driver_id TEXT;
    ALTER TABLE payments ADD COLUMN application_fee_cents INTEGER;
    `,
  },

  // ----------------------------------------------------------------
  // V2.2 — Provedor de mapas pago: cache de respostas (corta custo) e
  // procedência da rota gravada em cada cotação/corrida.
  // ----------------------------------------------------------------
  {
    version: 4,
    sql: `
    CREATE TABLE geo_cache (
      key        TEXT PRIMARY KEY,
      kind       TEXT NOT NULL,
      payload    TEXT NOT NULL,
      hits       INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX idx_geo_cache_exp ON geo_cache(expires_at);
    CREATE INDEX idx_geo_cache_kind ON geo_cache(kind);

    -- de onde veio a rota e em que modo (drive / estimativa; two_wheeler em corridas antigas)
    ALTER TABLE ride_quotes ADD COLUMN route_provider TEXT;
    ALTER TABLE ride_quotes ADD COLUMN route_mode TEXT;
    ALTER TABLE rides ADD COLUMN route_provider TEXT;
    ALTER TABLE rides ADD COLUMN route_mode TEXT;
    `,
  },

  // ----------------------------------------------------------------
  // V2.3 — Base local de endereços: todas as ruas/bairros/locais da
  // cidade importados do OpenStreetMap (Overpass) para busca instantânea
  // e completa, sem depender do Nominatim online nem de token pago.
  // ----------------------------------------------------------------
  {
    version: 5,
    sql: `
    CREATE TABLE local_addresses (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL CHECK (kind IN ('rua','bairro','local')),
      name       TEXT NOT NULL,
      norm       TEXT NOT NULL,
      detail     TEXT,
      lat        REAL NOT NULL,
      lng        REAL NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (kind, norm)
    );
    CREATE INDEX idx_local_addr_norm ON local_addresses(norm);
    `,
  },

  // ----------------------------------------------------------------
  // V2.3.1 — busca por categoria e locais cadastrados à mão:
  //  - tags: palavras-chave em português ("hospital saude", "mercado
  //    supermercado") derivadas das categorias do OSM, pesquisáveis;
  //  - source: 'osm' (reimportável) ou 'manual' (cadastrado pelo admin,
  //    sobrevive à reimportação).
  // ----------------------------------------------------------------
  {
    version: 6,
    sql: `
    ALTER TABLE local_addresses ADD COLUMN tags TEXT;
    ALTER TABLE local_addresses ADD COLUMN source TEXT NOT NULL DEFAULT 'osm';
    `,
  },

  // ----------------------------------------------------------------
  // V2.3.2 — números de casa: o OSM da cidade tem só ~11 números
  // mapeados, então "rua + número" caía no centro da rua (longe do
  // ponto real). Esta tabela guarda posições de números: as poucas do
  // OSM + as confirmadas pelos próprios passageiros ao ajustar o pino.
  // Entre dois números conhecidos, a posição é interpolada.
  // ----------------------------------------------------------------
  {
    version: 7,
    sql: `
    CREATE TABLE address_points (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      street_norm TEXT NOT NULL,
      street_name TEXT NOT NULL,
      number      INTEGER NOT NULL,
      lat         REAL NOT NULL,
      lng         REAL NOT NULL,
      source      TEXT NOT NULL DEFAULT 'passageiro',
      hits        INTEGER NOT NULL DEFAULT 1,
      updated_at  INTEGER NOT NULL,
      UNIQUE (street_norm, number)
    );
    CREATE INDEX idx_addr_pts_street ON address_points(street_norm);
    `,
  },

  // ----------------------------------------------------------------
  // V8 — confirmação de embarque por código.
  // Só ADICIONA colunas (nenhum dado existente é alterado ou apagado).
  //  - boarding_code: 4 dígitos, mostrado só no app do passageiro;
  //    apagado depois de usado;
  //  - boarding_attempts / boarding_locked_until: erros de digitação e
  //    espera depois de muitos erros;
  //  - boarding_confirmed_at / _by / _method / _dist_m: quando, quem, como e
  //    a que distância do ponto de embarque o embarque foi confirmado.
  // ----------------------------------------------------------------
  {
    version: 8,
    sql: `
    ALTER TABLE rides ADD COLUMN boarding_code TEXT;
    ALTER TABLE rides ADD COLUMN boarding_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE rides ADD COLUMN boarding_locked_until INTEGER;
    ALTER TABLE rides ADD COLUMN boarding_confirmed_at INTEGER;
    ALTER TABLE rides ADD COLUMN boarding_confirmed_by TEXT;
    ALTER TABLE rides ADD COLUMN boarding_method TEXT;
    ALTER TABLE rides ADD COLUMN boarding_dist_m INTEGER;
    `,
  },

  // ----------------------------------------------------------------
  // V9 — conta do usuário: aceite dos termos (versão e data), links de
  // nova senha (só o hash do token é guardado) e pedidos de exclusão.
  // Só adiciona colunas e tabelas.
  // ----------------------------------------------------------------
  {
    version: 9,
    sql: `
    ALTER TABLE users ADD COLUMN terms_version TEXT;
    ALTER TABLE users ADD COLUMN terms_accepted_at INTEGER;
    CREATE TABLE password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER
    );
    CREATE INDEX idx_pwreset_user ON password_resets(user_id);
    CREATE TABLE account_deletion_requests (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id),
      reason     TEXT,
      status     TEXT NOT NULL DEFAULT 'pendente'
                 CHECK (status IN ('pendente','concluido','cancelado')),
      created_at INTEGER NOT NULL,
      handled_by TEXT,
      handled_at INTEGER,
      note       TEXT
    );
    CREATE INDEX idx_delreq_user ON account_deletion_requests(user_id);
    -- requisitos do mototaxista informados no cadastro (conferidos pela central)
    ALTER TABLE drivers ADD COLUMN cnh_expiry TEXT;
    ALTER TABLE drivers ADD COLUMN cnh_first_date TEXT;
    ALTER TABLE drivers ADD COLUMN decl_cat_a_ear INTEGER;
    ALTER TABLE drivers ADD COLUMN decl_course INTEGER;
    `,
  },

  // ----------------------------------------------------------------
  // V10 — prazos de guarda da Política de Privacidade: GPS e chat de
  // corridas encerradas são apagados 180 dias depois (corridas com ocorrência
  // aberta ficam). Só muda quem ainda estava no padrão antigo (0 = nunca);
  // um prazo já escolhido na central é mantido.
  // ----------------------------------------------------------------
  {
    version: 10,
    sql: `
    UPDATE app_settings SET value = '180'
      WHERE key IN ('gps_retention_days', 'messages_retention_days') AND value = '0';
    `,
  },

  // ----------------------------------------------------------------
  // V11 — central de notificações: categoria, prioridade, link, chave de
  // idempotência (evita duplicadas), data de leitura, status do push;
  // preferências por categoria; aparelhos já usados (aviso de acesso novo).
  // Só adiciona colunas e tabelas; notificações antigas ganham categoria.
  // ----------------------------------------------------------------
  {
    version: 11,
    sql: `
    ALTER TABLE notifications ADD COLUMN category TEXT;
    ALTER TABLE notifications ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
    ALTER TABLE notifications ADD COLUMN link TEXT;
    ALTER TABLE notifications ADD COLUMN event_key TEXT;
    ALTER TABLE notifications ADD COLUMN read_at INTEGER;
    ALTER TABLE notifications ADD COLUMN push_status TEXT;
    CREATE UNIQUE INDEX idx_notifications_event ON notifications(user_id, event_key) WHERE event_key IS NOT NULL;
    CREATE INDEX idx_notifications_user_time ON notifications(user_id, created_at);
    UPDATE notifications SET read_at = created_at WHERE read = 1;
    CREATE TABLE notification_prefs (
      user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      inapp    INTEGER NOT NULL DEFAULT 1,
      push     INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, category)
    );
    CREATE TABLE user_devices (
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_key TEXT NOT NULL,
      label      TEXT,
      first_seen INTEGER NOT NULL,
      last_seen  INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_key)
    );
    `,
  },
  // ----------------------------------------------------------------
  // v12 — consumo mensal das APIs pagas (Google Maps Platform), para o app
  // nunca passar da cota grátis sem querer.
  // ----------------------------------------------------------------
  {
    version: 12,
    sql: `
    CREATE TABLE api_usage (
      month TEXT NOT NULL,
      api   TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (month, api)
    );
    `,
  },
  // ----------------------------------------------------------------
  // v13 — carteira do mototaxista: saques pedidos pelo próprio parceiro,
  // com aprovação da central. Reaproveita o livro-caixa e a tabela de
  // repasses (nenhuma carteira paralela). Lançamentos novos:
  //   saque_reserva / saque_devolucao  reserva e devolução do saldo do saque
  //   saque_pago                       valor efetivamente transferido (informativo)
  //   quitacao_estorno                 devolve a dívida descontada num saque recusado
  //   ajuste_repasse (com sinal)       estorno de corrida já creditada
  //   estorno_comissao                 comissão desfeita por estorno
  // ----------------------------------------------------------------
  {
    version: 13,
    fkOff: true,
    sql: `
    CREATE TABLE financial_transactions_v13 (
      id          TEXT PRIMARY KEY,
      ride_id     TEXT REFERENCES rides(id),
      payment_id  TEXT REFERENCES payments(id),
      driver_id   TEXT REFERENCES drivers(user_id),
      payout_id   TEXT,
      kind        TEXT NOT NULL
                  CHECK (kind IN ('cobranca','comissao','repasse_devido','repasse_pago',
                                  'repasse_automatico','estorno','taxa_provedor',
                                  'divida_comissao','quitacao_divida',
                                  'saque_reserva','saque_devolucao','saque_pago',
                                  'quitacao_estorno','ajuste_repasse','estorno_comissao')),
      amount_cents INTEGER NOT NULL,
      description TEXT,
      test_mode   INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL
    );
    INSERT INTO financial_transactions_v13
      (id, ride_id, payment_id, driver_id, kind, amount_cents, description, test_mode, created_at)
      SELECT id, ride_id, payment_id, driver_id, kind, amount_cents, description, test_mode, created_at
      FROM financial_transactions;
    DROP TABLE financial_transactions;
    ALTER TABLE financial_transactions_v13 RENAME TO financial_transactions;
    CREATE INDEX idx_fintx_ride ON financial_transactions(ride_id);
    CREATE INDEX idx_fintx_driver ON financial_transactions(driver_id, kind);
    CREATE INDEX idx_fintx_created ON financial_transactions(created_at);
    CREATE INDEX idx_fintx_payout ON financial_transactions(payout_id);
    -- (um crédito por corrida é garantido no código, dentro de transação: um
    -- índice único poderia falhar em dados antigos e travar a subida)

    CREATE TABLE payouts_v13 (
      id           TEXT PRIMARY KEY,
      driver_id    TEXT NOT NULL REFERENCES drivers(user_id),
      origin       TEXT NOT NULL DEFAULT 'central' CHECK (origin IN ('central','motorista')),
      amount_cents INTEGER NOT NULL,             -- líquido transferido ao parceiro
      gross_cents  INTEGER NOT NULL,             -- reservado do saldo
      debt_cents   INTEGER NOT NULL DEFAULT 0,   -- comissão de dinheiro descontada
      status       TEXT NOT NULL CHECK (status IN ('aguardando_aprovacao','aprovado',
                     'em_processamento','pago','rejeitado','cancelado')),
      method       TEXT,
      pix_type     TEXT,
      pix_key_enc  TEXT,                         -- chave Pix cifrada (cópia do momento do pedido)
      pix_holder   TEXT,
      reference    TEXT,                         -- comprovante (ex.: identificador do Pix)
      note         TEXT,
      reason       TEXT,                         -- motivo de recusa/cancelamento
      idem_key     TEXT,
      created_by   TEXT,
      created_at   INTEGER NOT NULL,
      approved_at  INTEGER, approved_by TEXT,
      processing_at INTEGER, processing_by TEXT,
      paid_at      INTEGER, paid_by TEXT,
      rejected_at  INTEGER, rejected_by TEXT,
      cancelled_at INTEGER,
      updated_at   INTEGER
    );
    INSERT INTO payouts_v13 (id, driver_id, origin, amount_cents, gross_cents, debt_cents, status, method,
        reference, note, created_by, created_at, paid_at, updated_at)
      SELECT id, driver_id, 'central', amount_cents, amount_cents, 0,
        CASE status WHEN 'pago' THEN 'pago' WHEN 'falhou' THEN 'rejeitado' ELSE 'aprovado' END,
        method, reference, note, created_by, created_at, paid_at, COALESCE(paid_at, created_at)
      FROM payouts;
    DROP TABLE payouts;
    ALTER TABLE payouts_v13 RENAME TO payouts;
    CREATE INDEX idx_payouts_driver ON payouts(driver_id, status);
    CREATE INDEX idx_payouts_status ON payouts(status, created_at);
    -- no máximo UM saque do parceiro em aberto por vez (barra pedidos simultâneos)
    CREATE UNIQUE INDEX idx_payouts_one_open ON payouts(driver_id)
      WHERE origin = 'motorista' AND status IN ('aguardando_aprovacao','aprovado','em_processamento');
    CREATE UNIQUE INDEX idx_payouts_idem ON payouts(driver_id, idem_key) WHERE idem_key IS NOT NULL;
    CREATE INDEX idx_payouts_reference ON payouts(reference);

    ALTER TABLE drivers ADD COLUMN pix_type TEXT;
    ALTER TABLE drivers ADD COLUMN pix_key_enc TEXT;
    ALTER TABLE drivers ADD COLUMN pix_holder TEXT;
    ALTER TABLE drivers ADD COLUMN pix_updated_at INTEGER;
    `,
  },
  // ----------------------------------------------------------------
  // v14 — tarifa noturna: cada cotação e cada corrida guardam o valor
  // normal, o percentual aplicado e o adicional (price_cents = total).
  // Corridas antigas: valor normal = total, sem adicional.
  // ----------------------------------------------------------------
  {
    version: 14,
    sql: `
    ALTER TABLE ride_quotes ADD COLUMN base_price_cents INTEGER;
    ALTER TABLE ride_quotes ADD COLUMN night_pct REAL NOT NULL DEFAULT 0;
    ALTER TABLE ride_quotes ADD COLUMN night_cents INTEGER NOT NULL DEFAULT 0;
    UPDATE ride_quotes SET base_price_cents = price_cents;
    ALTER TABLE rides ADD COLUMN base_price_cents INTEGER;
    ALTER TABLE rides ADD COLUMN night_pct REAL NOT NULL DEFAULT 0;
    ALTER TABLE rides ADD COLUMN night_cents INTEGER NOT NULL DEFAULT 0;
    UPDATE rides SET base_price_cents = price_cents;
    `,
  },
  {
    // fotos de perfil em arquivo (volume de dados); o banco guarda só a referência.
    // As fotos antigas (base64 em users.photo) vão para arquivos na subida.
    version: 15,
    sql: `
    CREATE TABLE profile_photos (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name   TEXT NOT NULL,
      mime        TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
      bytes       INTEGER NOT NULL,
      width       INTEGER NOT NULL,
      height      INTEGER NOT NULL,
      sha256      TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_profile_photos_user ON profile_photos(user_id);
    ALTER TABLE users ADD COLUMN photo_id TEXT;
    `,
  },
  // ----------------------------------------------------------------
  // v16 — cupons de desconto. O cupom só reduz o que o PASSAGEIRO paga:
  // price_cents continua sendo o valor cheio da corrida (comissão e ganho
  // do mototaxista calculados sobre ele); discount_cents é bancado pela VAIRO.
  // ----------------------------------------------------------------
  {
    version: 16,
    sql: `
    CREATE TABLE coupons (
      id                 TEXT PRIMARY KEY,
      code               TEXT NOT NULL UNIQUE,          -- maiúsculas, sem espaço
      description        TEXT,                          -- o que o passageiro vê
      kind               TEXT NOT NULL CHECK (kind IN ('percentual','valor','gratis')),
      percent            REAL,                          -- percentual: 1 a 100
      amount_cents       INTEGER,                       -- valor: desconto fixo
      max_discount_cents INTEGER,                       -- teto do desconto (percentual e grátis)
      min_price_cents    INTEGER,                       -- só vale a partir deste preço
      starts_at          INTEGER,
      ends_at            INTEGER,
      max_uses           INTEGER,                       -- total de usos (todas as pessoas)
      max_per_user       INTEGER NOT NULL DEFAULT 1,
      first_ride_only    INTEGER NOT NULL DEFAULT 0,
      active             INTEGER NOT NULL DEFAULT 1,
      created_by         TEXT,
      created_at         INTEGER NOT NULL,
      updated_at         INTEGER NOT NULL
    );
    -- um uso por corrida; corrida cancelada não conta como uso
    CREATE TABLE coupon_redemptions (
      id            TEXT PRIMARY KEY,
      coupon_id     TEXT NOT NULL REFERENCES coupons(id),
      user_id       TEXT NOT NULL REFERENCES users(id),
      ride_id       TEXT NOT NULL UNIQUE REFERENCES rides(id),
      discount_cents INTEGER NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX idx_coupon_red_coupon ON coupon_redemptions(coupon_id);
    CREATE INDEX idx_coupon_red_user ON coupon_redemptions(user_id, coupon_id);
    -- cupons que o passageiro guardou na conta
    CREATE TABLE passenger_coupons (
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      coupon_id  TEXT NOT NULL REFERENCES coupons(id),
      added_at   INTEGER NOT NULL,
      PRIMARY KEY (user_id, coupon_id)
    );
    ALTER TABLE rides ADD COLUMN coupon_id TEXT;
    ALTER TABLE rides ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
    `,
  },
  // ----------------------------------------------------------------
  // v17 — Indique um amigo: código pessoal do passageiro, registro de quem
  // indicou quem (a prova) e cupons pessoais (só o dono usa).
  // ----------------------------------------------------------------
  {
    version: 17,
    sql: `
    ALTER TABLE users ADD COLUMN referral_code TEXT;
    CREATE UNIQUE INDEX idx_users_referral_code ON users(referral_code) WHERE referral_code IS NOT NULL;
    ALTER TABLE coupons ADD COLUMN owner_user_id TEXT;       -- cupom pessoal: só esta pessoa usa
    ALTER TABLE coupons ADD COLUMN origin TEXT NOT NULL DEFAULT 'central'; -- central, indicacao_premio, indicacao_amigo
    CREATE TABLE referrals (
      id               TEXT PRIMARY KEY,
      referrer_id      TEXT NOT NULL REFERENCES users(id),  -- quem indicou
      friend_id        TEXT NOT NULL UNIQUE REFERENCES users(id), -- o amigo (uma indicação por conta)
      code             TEXT NOT NULL,                       -- código usado
      status           TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','premiada','cancelada')),
      friend_coupon_id TEXT,                                -- desconto de boas-vindas do amigo
      reward_coupon_id TEXT,                                -- prêmio de quem indicou
      reward_ride_id   TEXT,                                -- 1ª corrida concluída do amigo (a prova)
      created_at       INTEGER NOT NULL,
      rewarded_at      INTEGER,
      cancelled_at     INTEGER,
      cancel_reason    TEXT
    );
    CREATE INDEX idx_referrals_referrer ON referrals(referrer_id, status);
    `,
  },
  {
    // Funil anônimo de instalação e cadastro: só contagens por dia, aparelho e
    // navegador (nada que identifique a pessoa).
    version: 18,
    sql: `
    CREATE TABLE app_metrics (
      day       TEXT NOT NULL,            -- AAAA-MM-DD (horário de Brasília)
      event     TEXT NOT NULL,
      platform  TEXT NOT NULL,            -- iphone, android, computador, outro
      browser   TEXT NOT NULL,            -- safari, chrome, samsung, app_embutido, outro…
      n         INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event, platform, browser)
    );
    `,
  },
];

const DEFAULT_SETTINGS: Record<string, string> = {
  // --- V2 ---
  confirm_window_s: '5',
  payment_provider: 'auto',        // auto = mercadopago se houver credencial, senão teste
  pix_enabled: '1',
  card_enabled: '1',
  cash_enabled: '1',
  pix_expires_min: '15',
  request_timeout_min: '15',
  min_driver_age: '21',
  backup_keep: '7',                // cópias diárias guardadas no disco
  profile_photo_max_mb: '5',       // tamanho máximo do arquivo da foto de perfil
  gps_retention_days: '180',       // GPS de corridas encerradas: apagar após N dias (0 = nunca) — Política de Privacidade
  messages_retention_days: '180',  // chat de corridas encerradas: apagar após N dias (0 = nunca) — Política de Privacidade            // idade mínima do mototaxista (0 = não confere)
  min_cnh_years: '2',              // anos mínimos de habilitação (0 = não confere)       // procurando mototaxista: cancela e estorna depois disso (0 = nunca)
  driver_debt_limit_cents: '5000', // dívida de comissão (corridas em dinheiro) que bloqueia novas corridas
  pickup_move_alert_m: '80',       // distância que dispara "você mudou de local?"
  gps_max_accuracy_m: '150',       // acima disso a posição é considerada imprecisa
  // Quando cobrar: 'antes' = cobra antes de chamar o parceiro (dinheiro garantido,
  // repasse manual) | 'apos_aceite' = cobra depois do aceite, permitindo o split
  // automático direto na conta do mototaxista.
  charge_timing: 'antes',
  payment_deadline_min: '10',      // prazo para pagar depois do aceite (modo split)
  // Mapas: 'auto' usa Mapbox quando há token; 'osm' força OpenStreetMap
  maps_provider: 'auto',
  mapbox_style: 'mapbox://styles/mapbox/streets-v12',
  cache_route_hours: '72',         // rota entre dois pontos muda pouco
  // Tetos MENSAIS de chamadas ao Google (abaixo da cota grátis de cada SKU);
  // passou do teto, o app usa OpenStreetMap/OSRM até o mês virar. Ver geo-usage.ts.
  google_cap_routes: '900',        // Compute Routes Enterprise (moto): 1.000 grátis/mês
  google_cap_autocomplete: '9000', // Autocomplete: 10.000 grátis/mês
  google_cap_details: '9000',      // Place Details Essentials: 10.000 grátis/mês
  google_cap_geocode: '9000',      // Geocoding: 10.000 grátis/mês
  google_cap_maploads: '9000',     // Dynamic Maps: 10.000 grátis/mês
  mapbox_cap_maploads: '45000',    // Mapbox GL JS: 50.000 grátis/mês (confirmado)
  mapbox_cap_directions: '50000',  // Directions: grátis declarado por terceiros, não confirmado
  mapbox_cap_geocode: '50000',     // Geocoding: idem

  city_name: 'Assis Chateaubriand - PR',
  center_lat: '-24.4156',
  center_lng: '-53.5216',
  coverage_radius_km: '12',
  // área onde dá para pedir corrida: 'estado' = Paraná inteiro (contorno do IBGE); 'raio' = coverage_radius_km do centro
  coverage_mode: 'estado',
  // Indique um amigo
  referral_enabled: '1',
  referral_reward_cents: '1000',   // prêmio de quem indica: corrida grátis até este valor
  referral_friend_cents: '500',    // desconto do amigo na 1ª corrida (0 = sem desconto)
  referral_max_month: '10',        // prêmios por pessoa por mês (trava contra abuso)
  dispatch_radius_km: '10',
  commission_pct: '15',
  quote_ttl_min: '10',
  loc_fresh_s: '120',
  // online com o app fechado (GPS parado): continua recebendo as chamadas por
  // notificação no celular por até N horas desde a última atividade (0 = nunca)
  standby_offer_h: '12',
  welcome_message: 'Olá! Para onde vamos?',
  review_sla_hours: '48',
  passenger_cancel_states: 'requested,accepted',
  driver_cancel_states: 'accepted,in_progress',
  withdrawal_interval_h: '48',     // intervalo mínimo entre saques pedidos pelo mototaxista
  // tarifa noturna: adicional sobre o preço normal, pelo horário de Assis (America/Sao_Paulo)
  night_fare_enabled: '1',
  night_fare_pct: '60',
  night_fare_start: '21:00',       // início incluído
  night_fare_end: '07:00',         // fim excluído (07:00 já é tarifa normal)
};

/**
 * Cópia de segurança do banco antes de aplicar migrações pendentes num banco
 * que já está em uso. Fica em <pasta do banco>/backups/. Banco novo (sem
 * migração nenhuma) não precisa de cópia.
 */
function backupBeforeMigrations(file: string, applied: Set<number>): void {
  const pending = MIGRATIONS.filter(m => !applied.has(m.version));
  if (!pending.length || !applied.size || file === ':memory:') return;
  const dir = path.join(path.dirname(file), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `antes-da-migracao-v${pending[0].version}-${stamp}.db`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  console.log(`[banco] cópia de segurança antes da migração: ${target}`);
}

let _dbFile = '';
/** Caminho do arquivo do banco em uso. */
export function dbFilePath(): string { return _dbFile; }

export function initDb(dbPath?: string): DatabaseSync {
  const file = dbPath || process.env.DB_PATH || path.join(dataDir(), 'assis.db');
  _dbFile = file;
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as any[]).map(r => r.version),
  );
  backupBeforeMigrations(file, applied);
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // Rebuild de tabela: as chaves estrangeiras precisam ficar desligadas
    // (fora da transação) para que o DROP não apague as linhas filhas.
    if (m.fkOff) db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(m.version, now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      if (m.fkOff) db.exec('PRAGMA foreign_keys = ON;');
      throw e;
    }
    if (m.fkOff) {
      db.exec('PRAGMA foreign_keys = ON;');
      const broken = db.prepare('PRAGMA foreign_key_check').all() as any[];
      if (broken.length) {
        throw new Error(`Migração ${m.version} deixou ${broken.length} referência(s) inválida(s).`);
      }
    }
  }
  seed();
  return db;
}

function seed(): void {
  const t = now();
  const insFare = db.prepare(`INSERT OR IGNORE INTO fare_settings
    (category, label, base_cents, included_m, per_km_cents, updated_at) VALUES (?, ?, ?, ?, ?, ?)`);
  insFare.run('economica', 'Econômica', 550, 2000, 200, t);
  insFare.run('prioridade', 'Prioridade', 650, 2000, 300, t);

  const insSetting = db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);
}

export function getSetting(key: string): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as any;
  return row ? row.value : (DEFAULT_SETTINGS[key] ?? '');
}
export function getSettingNum(key: string): number {
  const n = Number(getSetting(key));
  return Number.isFinite(n) ? n : Number(DEFAULT_SETTINGS[key] ?? 0);
}
export function setSetting(key: string, value: string): void {
  db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

/**
 * Credenciais do provedor: lidas primeiro do banco (configuradas pelo
 * administrador na central), depois das variáveis de ambiente.
 */
export function getCredential(key: string): string | null {
  const row = db.prepare('SELECT value_enc FROM provider_credentials WHERE key = ?').get(key) as any;
  if (row) {
    const v = decryptSecret(row.value_enc);
    if (v) return v;
  }
  return process.env[key] || null;
}

export function setCredential(key: string, value: string, adminId: string): void {
  if (!value) {
    db.prepare('DELETE FROM provider_credentials WHERE key = ?').run(key);
    return;
  }
  db.prepare(`INSERT INTO provider_credentials (key, value_enc, updated_by, updated_at)
    VALUES (?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_enc = excluded.value_enc,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(key, encryptSecret(value), adminId, now());
}

/** De onde veio cada credencial — mostrado na central para evitar confusão. */
export function credentialSource(key: string): 'banco' | 'ambiente' | 'ausente' {
  const row = db.prepare('SELECT 1 FROM provider_credentials WHERE key = ?').get(key);
  if (row) return 'banco';
  return process.env[key] ? 'ambiente' : 'ausente';
}

export function audit(adminId: string, action: string, targetType?: string,
  targetId?: string, details?: string): void {
  db.prepare(`INSERT INTO admin_audit_logs (admin_id, action, target_type, target_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(adminId, action, targetType ?? null, targetId ?? null, details ?? null, now());
}
