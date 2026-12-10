-- Schema do sistema de gestão de demandas e produtividade
-- Idempotente: pode ser executado a cada inicialização.

CREATE TABLE IF NOT EXISTS companies (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  timezone      TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  last_automation_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teams (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  team_id       INT REFERENCES teams(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','member')),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_uq ON users (lower(email));

CREATE TABLE IF NOT EXISTS categories (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#579bfc',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recurrences (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  frequency     TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  template      JSONB NOT NULL,
  next_date     DATE NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT true,
  created_by    INT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id                 SERIAL PRIMARY KEY,
  company_id         INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('daily','weekly')),
  title              TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  assignee_id        INT REFERENCES users(id) ON DELETE SET NULL,
  team_id            INT REFERENCES teams(id) ON DELETE SET NULL,
  category_id        INT REFERENCES categories(id) ON DELETE SET NULL,
  shared             BOOLEAN NOT NULL DEFAULT false,
  priority           TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  status             TEXT NOT NULL DEFAULT 'not_started'
                     CHECK (status IN ('not_started','in_progress','paused','done','late','cancelled')),
  due_date           DATE NOT NULL,           -- diária: data de execução atual; semanal: prazo
  planned_date       DATE NOT NULL,           -- data original planejada (base do atingimento)
  week_start         DATE,                    -- semanal: segunda-feira da semana planejada
  scheduled_time     TIME,
  estimated_minutes  INT NOT NULL DEFAULT 0,
  tracked_seconds    INT NOT NULL DEFAULT 0,  -- soma dos registros de tempo encerrados
  notes              TEXT NOT NULL DEFAULT '',
  rollover_count     INT NOT NULL DEFAULT 0,
  recurrence_id      INT REFERENCES recurrences(id) ON DELETE SET NULL,
  created_by         INT REFERENCES users(id) ON DELETE SET NULL,
  started_at         TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasks_company_due ON tasks (company_id, due_date);
CREATE INDEX IF NOT EXISTS tasks_company_planned ON tasks (company_id, planned_date);
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks (assignee_id);

CREATE TABLE IF NOT EXISTS time_entries (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  task_id     INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at  TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ,
  seconds     INT NOT NULL DEFAULT 0,
  source      TEXT NOT NULL DEFAULT 'timer' CHECK (source IN ('timer','manual')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at > started_at)
);
-- Regra: um colaborador só pode ter um cronômetro ativo por vez
CREATE UNIQUE INDEX IF NOT EXISTS one_active_timer_per_user ON time_entries (user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS time_entries_task ON time_entries (task_id);
CREATE INDEX IF NOT EXISTS time_entries_company_start ON time_entries (company_id, started_at);

CREATE TABLE IF NOT EXISTS task_notes (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  task_id     INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','difficulty','progress')),
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Histórico de auditoria (preservado mesmo se a tarefa for excluída)
CREATE TABLE IF NOT EXISTS task_events (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  task_id     INT,
  task_title  TEXT,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_events_task ON task_events (task_id);
CREATE INDEX IF NOT EXISTS task_events_company ON task_events (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS goals (
  id              SERIAL PRIMARY KEY,
  company_id      INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id         INT REFERENCES users(id) ON DELETE CASCADE,  -- NULL = meta da equipe
  period          TEXT NOT NULL CHECK (period IN ('daily','weekly')),
  target_percent  INT NOT NULL DEFAULT 90 CHECK (target_percent BETWEEN 1 AND 100),
  target_tasks    INT,               -- opcional: mínimo de tarefas concluídas no período
  target_minutes  INT,               -- opcional: horas apontadas no período
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS goals_uq ON goals (company_id, COALESCE(user_id, 0), period);

-- ===== v2: jornada, subtarefas =====
ALTER TABLE companies ADD COLUMN IF NOT EXISTS work_start TIME NOT NULL DEFAULT '08:00';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS work_end TIME NOT NULL DEFAULT '17:30';

CREATE TABLE IF NOT EXISTS subtasks (
  id              SERIAL PRIMARY KEY,
  company_id      INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  task_id         INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  done            BOOLEAN NOT NULL DEFAULT false,
  tracked_seconds INT NOT NULL DEFAULT 0,
  position        INT NOT NULL DEFAULT 0,
  created_by      INT REFERENCES users(id) ON DELETE SET NULL,
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subtasks_task ON subtasks (task_id);
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS subtask_id INT REFERENCES subtasks(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_recurrence ON tasks (recurrence_id, planned_date);

-- ===== v3: empresas atendidas, canais, permissões, almoço =====
CREATE TABLE IF NOT EXISTS businesses (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#0073ea',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS channels (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#fdab3d',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS business_id INT REFERENCES businesses(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS channel_id INT REFERENCES channels(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_business ON tasks (business_id);
CREATE INDEX IF NOT EXISTS tasks_channel ON tasks (channel_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS allowed_tabs TEXT[];
ALTER TABLE companies ADD COLUMN IF NOT EXISTS lunch_start TIME NOT NULL DEFAULT '12:00';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS lunch_end TIME NOT NULL DEFAULT '13:00';

-- ===== v4: apontamentos e lembretes pessoais (aba Resumo) =====
CREATE TABLE IF NOT EXISTS notes (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('note','reminder')),
  title         TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  pinned        BOOLEAN NOT NULL DEFAULT false,
  remind_date   DATE,
  remind_time   TIME,
  business_id   INT REFERENCES businesses(id) ON DELETE SET NULL,
  channel_id    INT REFERENCES channels(id) ON DELETE SET NULL,
  task_id       INT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind = 'note' OR remind_date IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS notes_user ON notes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notes_remind ON notes (company_id, remind_date) WHERE kind = 'reminder';

-- ===== v5: bloco de notas diário com resumo por IA =====
CREATE TABLE IF NOT EXISTS notepads (
  id             SERIAL PRIMARY KEY,
  company_id     INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id        INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day            DATE NOT NULL,
  content        TEXT NOT NULL DEFAULT '',
  summary        JSONB,
  summary_at     TIMESTAMPTZ,
  summary_error  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);
CREATE INDEX IF NOT EXISTS notepads_pending_summary ON notepads (day) WHERE content <> '';

-- Migração: o texto do bloco de notas vira lançamentos separados (uma linha = um lançamento; "HH:MM texto" usa o horário)
-- Executa uma vez: depois da conversão o texto do bloco é esvaziado.
WITH lines AS (
  SELECT p.company_id, p.user_id, l.line,
         CASE WHEN l.line ~ '^([01]\d|2[0-3]):[0-5]\d '
              THEN ((p.day::text || ' ' || substr(l.line, 1, 5))::timestamp AT TIME ZONE c.timezone)
              ELSE p.updated_at + l.n * interval '1 millisecond' END AS ts
  FROM notepads p JOIN companies c ON c.id = p.company_id
  CROSS JOIN LATERAL regexp_split_to_table(p.content, E'\n') WITH ORDINALITY AS l(line, n)
  WHERE p.content <> '' AND btrim(l.line) <> ''
)
INSERT INTO notes (company_id, user_id, kind, body, created_at, updated_at)
SELECT company_id, user_id, 'note', CASE WHEN line ~ '^\d{2}:\d{2} ' THEN substr(line, 7) ELSE line END, ts, ts FROM lines;
UPDATE notepads SET content = '' WHERE content <> '';

-- ===== v6: tarefas em grupo (entrega de parceiro ligada a uma tarefa principal) =====
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS parent_task_id INT REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;

-- ===== v7: tipo de tarefa "pontual" (avulsa com prazo, não diária nem semanal) =====
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tasks_kind_check' AND pg_get_constraintdef(oid) LIKE '%oneoff%') THEN
    ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_kind_check;
    ALTER TABLE tasks ADD CONSTRAINT tasks_kind_check CHECK (kind IN ('daily','weekly','oneoff'));
  END IF;
END $$;
-- migrações que rodam uma única vez
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now());
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v7_aba_pontuais') THEN
    -- quem já tinha acesso às tarefas diárias passa a ver também as pontuais
    UPDATE users SET allowed_tabs = array_append(allowed_tabs, 'pontuais')
      WHERE allowed_tabs IS NOT NULL AND 'diarias' = ANY(allowed_tabs) AND NOT 'pontuais' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v7_aba_pontuais');
  END IF;
END $$;

-- Início considerado de um dia específico (ex.: dia em que o sistema começou a ser usado à tarde).
-- Antes desse horário não conta atraso nem inatividade.
CREATE TABLE IF NOT EXISTS day_starts (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  start_time TIME NOT NULL,
  reason TEXT,
  PRIMARY KEY (company_id, day)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v8_inicio_04_11') THEN
    INSERT INTO day_starts (company_id, day, start_time, reason)
      SELECT id, DATE '2026-11-04', TIME '14:10', 'Início do uso do sistema' FROM companies
      ON CONFLICT (company_id, day) DO NOTHING;
    INSERT INTO app_meta (key) VALUES ('v8_inicio_04_11');
  END IF;
END $$;

-- v9: abas de tarefas unificadas em "tarefas"
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v9_aba_tarefas') THEN
    UPDATE users SET allowed_tabs = array_append(array_remove(array_remove(array_remove(allowed_tabs, 'diarias'), 'semanais'), 'pontuais'), 'tarefas')
      WHERE allowed_tabs IS NOT NULL AND allowed_tabs && ARRAY['diarias','semanais','pontuais'];
    UPDATE users SET allowed_tabs = array_remove(array_remove(array_remove(allowed_tabs, 'diarias'), 'semanais'), 'pontuais')
      WHERE allowed_tabs IS NOT NULL;
    INSERT INTO app_meta (key) VALUES ('v9_aba_tarefas');
  END IF;
END $$;

-- v9: tempo estimado (tarefa concluída sem cronômetro)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_entries_source_check' AND pg_get_constraintdef(oid) LIKE '%inferred%') THEN
    ALTER TABLE time_entries DROP CONSTRAINT IF EXISTS time_entries_source_check;
    ALTER TABLE time_entries ADD CONSTRAINT time_entries_source_check CHECK (source IN ('timer','manual','inferred'));
  END IF;
END $$;

-- v11: tarefa enviada a outro colaborador (começa no dia da criação, com data final)
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_date DATE;
-- v11: "Não realizada" só vale para dias que já passaram (tarefas transferidas antes ficaram 'late' no dia de hoje)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v11_nao_realizada') THEN
    UPDATE tasks t SET status = CASE WHEN t.tracked_seconds > 0 THEN 'paused' ELSE 'not_started' END
      FROM companies c WHERE c.id = t.company_id AND t.status = 'late' AND t.due_date >= (now() AT TIME ZONE c.timezone)::date;
    INSERT INTO app_meta (key) VALUES ('v11_nao_realizada');
  END IF;
END $$;

-- v13: mural de clientes (comentários gerais e pontos de reunião, visível a toda a equipe)
CREATE TABLE IF NOT EXISTS client_posts (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,  -- NULL = geral (todos os clientes)
  parent_id INTEGER REFERENCES client_posts(id) ON DELETE CASCADE,  -- resposta
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','meeting')),
  meeting_date DATE,
  body TEXT NOT NULL,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_posts_biz ON client_posts (company_id, business_id, created_at DESC);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v13_aba_clientes') THEN
    UPDATE users SET allowed_tabs = array_append(allowed_tabs, 'clientes') WHERE allowed_tabs IS NOT NULL AND NOT 'clientes' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v13_aba_clientes');
  END IF;
END $$;

-- v14: tarefas em grupo (atividade feita ao mesmo tempo por vários colaboradores, com itens de link + descrição)
CREATE TABLE IF NOT EXISTS group_tasks (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  link TEXT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE SET NULL,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS group_task_members (
  group_id INTEGER NOT NULL REFERENCES group_tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doing_since TIMESTAMPTZ,            -- preenchido = "fazendo isso" agora
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE IF NOT EXISTS group_items (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES group_tasks(id) ON DELETE CASCADE,
  link TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- quem está fazendo / fez
  started_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_items_group ON group_items (group_id, position, id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v14_aba_grupo') THEN
    UPDATE users SET allowed_tabs = array_append(allowed_tabs, 'grupo') WHERE allowed_tabs IS NOT NULL AND NOT 'grupo' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v14_aba_grupo');
  END IF;
END $$;

-- v15: itens de SKU nas tarefas em grupo (link do drive de fotos/vídeos e checklist)
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS drive_link TEXT;
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS checks JSONB NOT NULL DEFAULT '{}'::jsonb;

-- v17: tarefa em grupo fixa "Gestão de SKU" por cliente; cliente Next10
ALTER TABLE group_tasks ADD COLUMN IF NOT EXISTS fixed BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS group_tasks_fixed_biz ON group_tasks (business_id) WHERE fixed;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v17_next10') THEN
    INSERT INTO businesses (company_id, name, color)
      SELECT DISTINCT b.company_id, 'Next10', '#ff642e' FROM businesses b
      WHERE b.name IN ('Popper','Unicci','Gigante das Baterias')
        AND NOT EXISTS (SELECT 1 FROM businesses x WHERE x.company_id=b.company_id AND lower(x.name)='next10');
    INSERT INTO app_meta (key) VALUES ('v17_next10');
  END IF;
END $$;

-- v19: curva ABC por SKU (planilha de curva ABC importada nas tarefas em grupo)
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS curva TEXT;
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS faturamento NUMERIC(14,2);
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS abc JSONB;
ALTER TABLE group_tasks ADD COLUMN IF NOT EXISTS abc_period TEXT;
ALTER TABLE group_tasks ADD COLUMN IF NOT EXISTS abc_updated_at TIMESTAMPTZ;
ALTER TABLE group_tasks ADD COLUMN IF NOT EXISTS abc_file TEXT;

-- v20: anúncios por canal dentro de cada SKU (vários anúncios por canal)
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS listings JSONB NOT NULL DEFAULT '[]'::jsonb;

-- v22: avisos para todo o time (ex.: SKU com fotos e vídeos prontos)
CREATE TABLE IF NOT EXISTS team_notices (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  group_id INTEGER REFERENCES group_tasks(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES group_items(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_notices_company ON team_notices (company_id, created_at DESC);

-- v23: responsável por SKU (distribuição dos SKUs entre colaboradores)
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS group_items_assignee ON group_items (assignee_id) WHERE assignee_id IS NOT NULL;

-- v24: quadro de acompanhamento de clientes (situação, pontos, próximo passo, prioridade) + foco geral
CREATE TABLE IF NOT EXISTS client_status (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  situacao TEXT, pontos TEXT, proximo TEXT,
  prioridade TEXT CHECK (prioridade IN ('alta','media','baixa')),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_board (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  foco TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v25_aba_acompanhamento') THEN
    UPDATE users SET allowed_tabs = array_append(allowed_tabs, 'acompanhamento') WHERE allowed_tabs IS NOT NULL AND 'clientes' = ANY(allowed_tabs) AND NOT 'acompanhamento' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v25_aba_acompanhamento');
  END IF;
END $$;

-- v28: funções por SKU (quem anuncia, quem faz alta performance, quem faz o estratégico)
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS roles JSONB NOT NULL DEFAULT '{}'::jsonb;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v28_funcoes_sku') THEN
    UPDATE group_items SET roles = jsonb_build_object('anunciado', assignee_id, 'performance', assignee_id, 'estrategico', assignee_id)
      WHERE assignee_id IS NOT NULL AND roles = '{}'::jsonb;
    INSERT INTO app_meta (key) VALUES ('v28_funcoes_sku');
  END IF;
END $$;

-- v29: quem colou o link do Drive (para o volume de trabalho por pessoa no Resumo)
-- antes de mexer em qualquer coisa, guarda uma cópia de segurança dos SKUs como estão hoje
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v29_backup_group_items') THEN
    CREATE TABLE IF NOT EXISTS backup_group_items_v29 AS SELECT * FROM group_items;
    CREATE TABLE IF NOT EXISTS backup_group_tasks_v29 AS SELECT * FROM group_tasks;
    INSERT INTO app_meta (key) VALUES ('v29_backup_group_items');
  END IF;
END $$;
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS drive_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE group_items ADD COLUMN IF NOT EXISTS drive_at TIMESTAMPTZ;

-- ===================== v30: central de anúncios (cliente → marketplace → conta → anúncio) =====================
-- tabelas novas; nada das tabelas antigas é apagado ou alterado
CREATE TABLE IF NOT EXISTS mkt_accounts (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mkt_accounts_uniq ON mkt_accounts (business_id, channel_id, lower(name));
-- responsável pela parte estratégica de cada cliente em cada marketplace
CREATE TABLE IF NOT EXISTS client_channel_owners (
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, channel_id)
);
CREATE TABLE IF NOT EXISTS ads (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES mkt_accounts(id) ON DELETE RESTRICT,
  ad_code TEXT,
  link TEXT,
  sku TEXT,
  title TEXT,
  classification TEXT NOT NULL DEFAULT 'geral' CHECK (classification IN ('alta','estrategico','geral')),
  checks JSONB NOT NULL DEFAULT '{}'::jsonb,        -- { capa: { s: 'ok'|'na', by, name, at } } ; ausente = pendente
  responsible_id INT REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  extra JSONB NOT NULL DEFAULT '{}'::jsonb,         -- dados vindos da importação (status, preço, estoque…)
  legacy JSONB,                                     -- de onde veio na estrutura antiga (tarefa em grupo / SKU / anúncio)
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  link_by INT REFERENCES users(id) ON DELETE SET NULL,
  link_at TIMESTAMPTZ,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ads_company_biz ON ads (company_id, business_id);
CREATE INDEX IF NOT EXISTS ads_account_code ON ads (account_id, upper(ad_code));
-- informações do SKU (Drive, fotos/vídeos prontos da base) por cliente
CREATE TABLE IF NOT EXISTS sku_info (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  description TEXT,
  drive_link TEXT,
  drive_by INT REFERENCES users(id) ON DELETE SET NULL,
  drive_at TIMESTAMPTZ,
  checks JSONB NOT NULL DEFAULT '{}'::jsonb,
  legacy JSONB,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sku_info_uniq ON sku_info (business_id, lower(sku));
-- pesos da pontuação: padrão (sem marketplace/classificação) e ajustes por marketplace e/ou classificação
CREATE TABLE IF NOT EXISTS score_config (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  channel_id INT REFERENCES channels(id) ON DELETE CASCADE,
  classification TEXT,
  weights JSONB NOT NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS score_config_uniq ON score_config (company_id, COALESCE(channel_id, 0), COALESCE(classification, ''));
-- importações (anúncios agora; vendas e forecast depois) e o mapeamento de colunas salvo por marketplace
CREATE TABLE IF NOT EXISTS ad_imports (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'anuncios',
  business_id INT REFERENCES businesses(id) ON DELETE SET NULL,
  channel_id INT REFERENCES channels(id) ON DELETE SET NULL,
  account_id INT REFERENCES mkt_accounts(id) ON DELETE SET NULL,
  filename TEXT,
  mapping JSONB,
  counts JSONB,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS import_mappings (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'anuncios',
  header_row INT NOT NULL DEFAULT 0,
  mapping JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, channel_id, kind)
);
-- quem já tinha a aba Tarefas passa a ter também Anúncios e Volume
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v30_abas_anuncios') THEN
    UPDATE users SET allowed_tabs = allowed_tabs || ARRAY['anuncios','volume']
      WHERE allowed_tabs IS NOT NULL AND 'tarefas' = ANY(allowed_tabs) AND NOT 'anuncios' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v30_abas_anuncios');
  END IF;
END $$;

-- v31: responsável pela parte de anúncio (e alta performance) por cliente/canal, além do estratégico
ALTER TABLE client_channel_owners ADD COLUMN IF NOT EXISTS ad_user_id INT REFERENCES users(id) ON DELETE SET NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v31_resp_anuncio_canal') THEN
    -- começa com quem já é responsável pela maioria dos anúncios daquele cliente/canal
    INSERT INTO client_channel_owners (business_id, channel_id, company_id, ad_user_id)
      SELECT DISTINCT ON (business_id, channel_id) business_id, channel_id, company_id, responsible_id
      FROM (SELECT business_id, channel_id, company_id, responsible_id, count(*) AS c FROM ads
            WHERE responsible_id IS NOT NULL AND NOT archived GROUP BY 1,2,3,4) x
      ORDER BY business_id, channel_id, c DESC
    ON CONFLICT (business_id, channel_id) DO UPDATE SET ad_user_id = COALESCE(client_channel_owners.ad_user_id, EXCLUDED.ad_user_id);
    INSERT INTO app_meta (key) VALUES ('v31_resp_anuncio_canal');
  END IF;
END $$;

-- v32: clientes/canais removidos ficam guardados (arquivados), nunca apagados com os dados; catálogo de SKUs por cliente
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sku_info ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;

-- v33: base de vendas realizadas (diária por anúncio) — formato padrão: relatório consolidado
CREATE TABLE IF NOT EXISTS sales_daily (
  id BIGSERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES mkt_accounts(id) ON DELETE CASCADE,
  ad_id INT REFERENCES ads(id) ON DELETE SET NULL,
  ad_code TEXT, sku TEXT, title TEXT, category TEXT,
  day DATE NOT NULL,
  origin TEXT NOT NULL DEFAULT 'Organico',
  qty NUMERIC(14,3) NOT NULL DEFAULT 0, gross NUMERIC(14,2) NOT NULL DEFAULT 0, cancel NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax NUMERIC(14,2) NOT NULL DEFAULT 0, commission NUMERIC(14,2) NOT NULL DEFAULT 0, freight NUMERIC(14,2) NOT NULL DEFAULT 0,
  ads_cost NUMERIC(14,2) NOT NULL DEFAULT 0, rebate NUMERIC(14,2) NOT NULL DEFAULT 0, affiliate_fee NUMERIC(14,2) NOT NULL DEFAULT 0,
  cogs NUMERIC(14,2) NOT NULL DEFAULT 0, ads_rev NUMERIC(14,2) NOT NULL DEFAULT 0,
  clicks NUMERIC(14,2) NOT NULL DEFAULT 0, visits NUMERIC(14,2) NOT NULL DEFAULT 0,
  other JSONB,
  import_id INT REFERENCES ad_imports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS sales_daily_biz_day ON sales_daily (business_id, day);
CREATE INDEX IF NOT EXISTS sales_daily_ad_day ON sales_daily (ad_id, day);
CREATE INDEX IF NOT EXISTS sales_daily_acc_day ON sales_daily (account_id, day);
-- de/para da conta do relatório (ex.: "Gigantes das Baterias 1") para a conta do sistema
CREATE TABLE IF NOT EXISTS sales_account_map (
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  source_name TEXT NOT NULL,
  account_id INT NOT NULL REFERENCES mkt_accounts(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS sales_account_map_uniq ON sales_account_map (business_id, channel_id, lower(source_name));
-- configurações gerais (percentuais da curva ABC)
CREATE TABLE IF NOT EXISTS company_settings (
  company_id INT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  abc JSONB NOT NULL DEFAULT '{"a":80,"b":95}'::jsonb
);

-- v34: gestão de projetos por cliente (etapas, tarefas com responsável e prazo, anúncios ligados)
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  owner_id INT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'andamento' CHECK (status IN ('planejado','andamento','pausado','concluido','cancelado')),
  start_date DATE,
  due_date DATE,
  template TEXT,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_company ON projects (company_id, business_id);
CREATE TABLE IF NOT EXISTS project_stages (
  id SERIAL PRIMARY KEY,
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  due_date DATE
);
CREATE TABLE IF NOT EXISTS project_tasks (
  id SERIAL PRIMARY KEY,
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_id INT REFERENCES project_stages(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT,
  assignee_id INT REFERENCES users(id) ON DELETE SET NULL,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  done_at TIMESTAMPTZ,
  done_by INT REFERENCES users(id) ON DELETE SET NULL,
  position INT NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_tasks_project ON project_tasks (project_id);
CREATE INDEX IF NOT EXISTS project_tasks_assignee ON project_tasks (assignee_id) WHERE status <> 'done';
CREATE TABLE IF NOT EXISTS project_ads (
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ad_id INT NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  added_by INT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, ad_id)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v34_aba_projetos') THEN
    UPDATE users SET allowed_tabs = allowed_tabs || ARRAY['projetos']
      WHERE allowed_tabs IS NOT NULL AND ('tarefas' = ANY(allowed_tabs) OR 'anuncios' = ANY(allowed_tabs)) AND NOT 'projetos' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v34_aba_projetos');
  END IF;
END $$;

-- v35: tarefas de projeto com mais de um responsável
ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS assignee_ids INT[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v35_multi_resp_projeto') THEN
    UPDATE project_tasks SET assignee_ids = ARRAY[assignee_id] WHERE assignee_id IS NOT NULL AND assignee_ids = '{}';
    INSERT INTO app_meta (key) VALUES ('v35_multi_resp_projeto');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS project_tasks_assignees ON project_tasks USING gin (assignee_ids);

-- v36: notificações pessoais (cobranças, inclusão em tarefa de projeto)
CREATE TABLE IF NOT EXISTS user_notifications (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_notifications_user ON user_notifications (user_id, created_at DESC);

-- v37: vendas puxadas do Marketplace Dashboard (sem subir a mesma base duas vezes)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS dashboard_tenant TEXT;          -- slug do cliente no dashboard
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS dashboard_synced_at TIMESTAMPTZ;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS dashboard_sync JSONB;           -- resultado da última sincronização

-- v37: OKRs (objetivos e resultados-chave) ligados às tarefas e projetos
CREATE TABLE IF NOT EXISTS okr_objectives (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT REFERENCES businesses(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  period TEXT NOT NULL,
  owner_id INT REFERENCES users(id) ON DELETE SET NULL,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS okr_objectives_company ON okr_objectives (company_id, period);
CREATE TABLE IF NOT EXISTS okr_krs (
  id SERIAL PRIMARY KEY,
  objective_id INT NOT NULL REFERENCES okr_objectives(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'number' CHECK (kind IN ('number','percent','money','tasks')),
  start_value NUMERIC(16,2) NOT NULL DEFAULT 0,
  target_value NUMERIC(16,2) NOT NULL DEFAULT 100,
  current_value NUMERIC(16,2) NOT NULL DEFAULT 0,
  unit TEXT,
  owner_id INT REFERENCES users(id) ON DELETE SET NULL,
  position INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by INT REFERENCES users(id) ON DELETE SET NULL
);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kr_id INT REFERENCES okr_krs(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS kr_id INT REFERENCES okr_krs(id) ON DELETE SET NULL;
ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS kr_id INT REFERENCES okr_krs(id) ON DELETE SET NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v37_aba_okrs') THEN
    UPDATE users SET allowed_tabs = allowed_tabs || ARRAY['okrs']
      WHERE allowed_tabs IS NOT NULL AND ('tarefas' = ANY(allowed_tabs) OR 'projetos' = ANY(allowed_tabs)) AND NOT 'okrs' = ANY(allowed_tabs);
    INSERT INTO app_meta (key) VALUES ('v37_aba_okrs');
  END IF;
END $$;

-- v38: rotina diária — tarefas que se repetem todo dia em todos os clientes (ou em cada canal de cada cliente).
-- Cada conclusão exige um apontamento em texto do que foi visto. Só cria tabelas novas; nada é alterado ou apagado.
CREATE TABLE IF NOT EXISTS routines (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'cliente' CHECK (scope IN ('cliente','canal')),
  who TEXT NOT NULL DEFAULT 'estrategico' CHECK (who IN ('estrategico','anuncio','fixo','qualquer')),
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  weekdays INT[] NOT NULL DEFAULT '{1,2,3,4,5}',
  business_ids INT[],          -- NULL = todos os clientes
  channel_ids INT[],           -- NULL = todos os canais (quando é por canal)
  start_date DATE NOT NULL DEFAULT CURRENT_DATE,
  position INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS routine_checks (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  routine_id INT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT REFERENCES channels(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS routine_checks_uniq ON routine_checks (routine_id, business_id, COALESCE(channel_id, 0), day);
CREATE INDEX IF NOT EXISTS routine_checks_day ON routine_checks (company_id, day);

-- v39: tarefa simplificada — várias pessoas marcadas e a conta do cliente (só colunas novas; nada é alterado ou apagado)
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS member_ids INT[] NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS account_id INT REFERENCES mkt_accounts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_members ON tasks USING GIN (member_ids);

-- v40: rotina diária — prints anexados ao apontamento e intercorrências (só colunas/tabela novas; nada é alterado ou apagado)
ALTER TABLE routine_checks ADD COLUMN IF NOT EXISTS incident BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE routine_checks ADD COLUMN IF NOT EXISTS incident_resolved_at TIMESTAMPTZ;
ALTER TABLE routine_checks ADD COLUMN IF NOT EXISTS incident_resolved_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE routine_checks ADD COLUMN IF NOT EXISTS incident_resolution TEXT;
CREATE TABLE IF NOT EXISTS routine_files (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  check_id INT NOT NULL REFERENCES routine_checks(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'print',
  mime TEXT NOT NULL,
  size INT NOT NULL DEFAULT 0,
  data BYTEA NOT NULL,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS routine_files_check ON routine_files (check_id);

-- v41: acesso por cliente (igual ao Marketplace Dashboard). Só colunas/tabela novas; ninguém perde acesso:
-- colaboradores continuam vendo todos os clientes (all_clients = true) até o administrador restringir.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','member','client'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS business_id INT REFERENCES businesses(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS all_clients BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE IF NOT EXISTS user_businesses (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, business_id)
);
CREATE INDEX IF NOT EXISTS user_businesses_biz ON user_businesses (business_id);

-- v42: início e prazo original das tarefas (para o cronograma mostrar quem vive adiando). Só colunas novas.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS original_due_date DATE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS postpone_count INT NOT NULL DEFAULT 0;
ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS start_date DATE;
ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS original_due_date DATE;
ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS postpone_count INT NOT NULL DEFAULT 0;
-- guarda o primeiro prazo e conta cada adiamento; acerta a data de início (diária começa e termina no mesmo dia)
CREATE OR REPLACE FUNCTION track_task_dates() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.original_due_date := COALESCE(NEW.original_due_date, NEW.due_date);
  ELSIF NEW.due_date IS DISTINCT FROM OLD.due_date THEN
    IF OLD.original_due_date IS NULL THEN NEW.original_due_date := COALESCE(OLD.due_date, NEW.due_date); END IF;
    IF OLD.due_date IS NOT NULL AND NEW.due_date > OLD.due_date THEN NEW.postpone_count := COALESCE(OLD.postpone_count, 0) + 1; END IF;
  END IF;
  IF TG_TABLE_NAME = 'tasks' THEN
    IF NEW.kind = 'daily' THEN NEW.start_date := NEW.due_date;
    ELSIF NEW.start_date IS NULL THEN NEW.start_date := LEAST(COALESCE(NEW.week_start, (COALESCE(NEW.created_at, now()))::date), NEW.due_date);
    END IF;
  ELSIF NEW.start_date IS NULL AND NEW.due_date IS NOT NULL THEN
    NEW.start_date := LEAST((COALESCE(NEW.created_at, now()))::date, NEW.due_date);
  END IF;
  IF NEW.start_date IS NOT NULL AND NEW.due_date IS NOT NULL AND NEW.start_date > NEW.due_date THEN NEW.start_date := NEW.due_date; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tasks_track_dates ON tasks;
CREATE TRIGGER tasks_track_dates BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION track_task_dates();
DROP TRIGGER IF EXISTS project_tasks_track_dates ON project_tasks;
CREATE TRIGGER project_tasks_track_dates BEFORE INSERT OR UPDATE ON project_tasks FOR EACH ROW EXECUTE FUNCTION track_task_dates();
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'v42_datas_tarefas') THEN
    UPDATE tasks SET original_due_date = due_date WHERE original_due_date IS NULL;
    UPDATE project_tasks SET original_due_date = due_date WHERE original_due_date IS NULL AND due_date IS NOT NULL;
    INSERT INTO app_meta (key) VALUES ('v42_datas_tarefas');
  END IF;
END $$;

-- v43: Gestão de Contas (Claude + App + Grok). Só tabelas novas; nada existente é alterado.
CREATE TABLE IF NOT EXISTS ai_settings (
  company_id INT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  anthropic_key TEXT,                 -- criptografada (AES-256-GCM); nunca volta para a tela
  xai_key TEXT,                       -- criptografada
  claude_model TEXT NOT NULL DEFAULT 'claude-sonnet-5-5',
  grok_model TEXT NOT NULL DEFAULT 'grok-4',
  grok_image_model TEXT NOT NULL DEFAULT 'grok-2-image',
  prices JSONB NOT NULL DEFAULT '{"claude_in":3,"claude_out":15,"grok_in":3,"grok_out":15,"grok_image":0.07}',
  upload_enabled BOOLEAN NOT NULL DEFAULT FALSE,   -- piloto: não mexe em anúncio real
  monthly_limit_usd NUMERIC(10,2),
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ai_prompts (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  func TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, func)
);
CREATE TABLE IF NOT EXISTS ai_calls (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, func TEXT NOT NULL, model TEXT,
  input_tokens INT NOT NULL DEFAULT 0, output_tokens INT NOT NULL DEFAULT 0, cached_tokens INT NOT NULL DEFAULT 0, images INT NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12,6) NOT NULL DEFAULT 0, ok BOOLEAN NOT NULL DEFAULT TRUE, error TEXT, items INT NOT NULL DEFAULT 1,
  business_id INT REFERENCES businesses(id) ON DELETE SET NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_calls_company ON ai_calls (company_id, created_at);
-- fila única das abas (anúncio, foto, clip, promoção, ads, oportunidade, palavra-chave)
CREATE TABLE IF NOT EXISTS gc_items (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  tab TEXT NOT NULL,
  business_id INT REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT REFERENCES channels(id) ON DELETE SET NULL,
  ad_id INT REFERENCES ads(id) ON DELETE SET NULL,
  sku TEXT, title TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',
  note TEXT,
  attempts INT NOT NULL DEFAULT 0,
  locked_until DATE,
  history JSONB NOT NULL DEFAULT '[]',
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gc_items_tab ON gc_items (company_id, tab, stage);
CREATE TABLE IF NOT EXISTS gc_files (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  item_id INT NOT NULL REFERENCES gc_items(id) ON DELETE CASCADE,
  slot TEXT, mime TEXT NOT NULL, data BYTEA NOT NULL, status TEXT NOT NULL DEFAULT 'gerada',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gc_files_item ON gc_files (item_id);
CREATE TABLE IF NOT EXISTS gc_targets (
  business_id INT PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  acos_max NUMERIC(6,2), tacos_max NUMERIC(6,2), roas_min NUMERIC(6,2), margem_min NUMERIC(6,2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gc_coupons (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT REFERENCES channels(id) ON DELETE SET NULL,
  account_id INT REFERENCES mkt_accounts(id) ON DELETE SET NULL,
  percent NUMERIC(5,2) NOT NULL, renew TEXT NOT NULL DEFAULT 'diario', run_time TEXT NOT NULL DEFAULT '00:05',
  active BOOLEAN NOT NULL DEFAULT TRUE, last_run TIMESTAMPTZ, last_result TEXT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v44: agentes automáticos (o gestor só aprova ou reprova) e separação por canal. Só colunas/tabelas novas.
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS agents_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS daily_items INT NOT NULL DEFAULT 40;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS last_scan_at TIMESTAMPTZ;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS last_run_result TEXT;
ALTER TABLE gc_items ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE gc_items ADD COLUMN IF NOT EXISTS decided_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE gc_items ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
ALTER TABLE gc_items ADD COLUMN IF NOT EXISTS live_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS gc_items_biz_ch ON gc_items (business_id, channel_id);
ALTER TABLE gc_coupons ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'aprovado';
ALTER TABLE gc_coupons ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE gc_coupons ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS gc_channel_targets (
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  acos_max NUMERIC(6,2), tacos_max NUMERIC(6,2), roas_min NUMERIC(6,2), margem_min NUMERIC(6,2),
  updated_by INT REFERENCES users(id) ON DELETE SET NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, channel_id)
);

-- v45: chaves que o app gera para os agentes externos (Claude, Grok) se conectarem. Só o hash fica salvo.
CREATE TABLE IF NOT EXISTS agent_keys (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'claude', func TEXT NOT NULL,
  key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ, uses INT NOT NULL DEFAULT 0, revoked_at TIMESTAMPTZ, revoked_by INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS agent_keys_company ON agent_keys (company_id);

-- v46: ligação com o Relatório de Vendas (APIs dos marketplaces). Só acrescenta colunas e tabelas; nada é apagado.
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_cliente TEXT;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_conta TEXT;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_canal TEXT;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_sync_at TIMESTAMPTZ;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_sync_error TEXT;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_count INT;
ALTER TABLE mkt_accounts ADD COLUMN IF NOT EXISTS rv_envio_real BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS platform_listings (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES mkt_accounts(id) ON DELETE CASCADE,
  business_id INT NOT NULL, channel_id INT NOT NULL,
  item_id TEXT NOT NULL, sku TEXT, title TEXT, price NUMERIC(14,2), status TEXT,
  photos INT NOT NULL DEFAULT 0, photo_urls JSONB NOT NULL DEFAULT '[]', has_video BOOLEAN NOT NULL DEFAULT FALSE,
  link TEXT, data JSONB NOT NULL DEFAULT '{}', avaliacao JSONB NOT NULL DEFAULT '{}',
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), removed_at TIMESTAMPTZ,
  UNIQUE (account_id, item_id)
);
CREATE INDEX IF NOT EXISTS platform_listings_biz ON platform_listings (company_id, business_id, channel_id);
CREATE INDEX IF NOT EXISTS platform_listings_sku ON platform_listings (business_id, lower(sku));

-- v47: avaliações feitas pelo agente "Avaliar anúncios" (o que ele marcou no checklist, para conferir e desfazer)
CREATE TABLE IF NOT EXISTS ad_evaluations (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  ad_id INT NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  key_id INT REFERENCES agent_keys(id) ON DELETE SET NULL, agent_name TEXT,
  changes JSONB NOT NULL DEFAULT '[]', notes TEXT, skipped JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), undone_at TIMESTAMPTZ, undone_by INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ad_evaluations_company ON ad_evaluations (company_id, created_at DESC);

-- v48: pedidos de avaliação feitos pelo gestor (o agente Avaliar anúncios só trabalha no que foi pedido)
CREATE TABLE IF NOT EXISTS eval_requests (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT REFERENCES businesses(id) ON DELETE CASCADE,       -- vazio = todos os clientes
  ad_ids INT[],                                                       -- vazio = todos os anúncios do escopo
  total INT NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pendente',
  requested_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ, cancelled_by INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS eval_requests_company ON eval_requests (company_id, status);

-- v49: aviso (webhook) para cada agente: o sistema chama o endereço do agente quando entra trabalho na fila dele
CREATE TABLE IF NOT EXISTS agent_webhooks (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  func TEXT NOT NULL,
  url TEXT NOT NULL, secret_enc TEXT, active BOOLEAN NOT NULL DEFAULT TRUE,
  last_at TIMESTAMPTZ, last_status INT, last_error TEXT, sent INT NOT NULL DEFAULT 0,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, func)
);

-- v50: demandas sugeridas pelo agente Avaliar anúncios — só viram trabalho dos outros agentes depois que o gestor aprova
CREATE TABLE IF NOT EXISTS demand_suggestions (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  ad_id INT NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  business_id INT NOT NULL, channel_id INT,
  evaluation_id INT REFERENCES ad_evaluations(id) ON DELETE SET NULL,
  item TEXT NOT NULL, destino TEXT NOT NULL, o_que_melhorar TEXT NOT NULL, prioridade TEXT NOT NULL DEFAULT 'media', palavras_chave TEXT,
  agent_name TEXT, status TEXT NOT NULL DEFAULT 'aguardando', motivo TEXT,
  decided_by INT REFERENCES users(id) ON DELETE SET NULL, decided_at TIMESTAMPTZ, gc_item_id INT REFERENCES gc_items(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS demand_suggestions_company ON demand_suggestions (company_id, status);

-- v51: guia (.md) de cada agente, dentro do sistema: a IA lê pela API e o gestor vê/edita na tela
CREATE TABLE IF NOT EXISTS agent_guides (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  func TEXT NOT NULL, content TEXT NOT NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, func)
);

-- v52: ficha do produto, uma por SKU de cada cliente (o mesmo SKU em vários anúncios usa a mesma ficha)
CREATE TABLE IF NOT EXISTS product_sheets (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sku TEXT NOT NULL, sku_norm TEXT NOT NULL,
  conteudo JSONB NOT NULL DEFAULT '{}', versao INT NOT NULL DEFAULT 1, historico JSONB NOT NULL DEFAULT '[]',
  feita_por TEXT, aprovada_por TEXT, aprovada_em TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, sku_norm)
);

-- v53: regra dos 7 dias — depois de uma alteração enviada, o anúncio fica 7 dias sem nova alteração
ALTER TABLE ads ADD COLUMN IF NOT EXISTS agent_lock_until DATE;

-- v54: Google Drive conectado pela conta da agência (OAuth): o sistema salva os vídeos aprovados na pasta do SKU
CREATE TABLE IF NOT EXISTS google_drive_conn (
  company_id INT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT,
  refresh_token_enc TEXT NOT NULL,
  connected_by INT REFERENCES users(id) ON DELETE SET NULL,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT
);

-- v55: Drive organizado — pasta raiz → uma pasta por cliente → uma pasta por SKU (Fotos e Clips dentro)
CREATE TABLE IF NOT EXISTS drive_settings (
  company_id INT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  root_folder_id TEXT,
  root_folder_link TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS drive_folder_id TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS drive_status TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS drive_link TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS drive_erro TEXT;

-- v56: fotos do envio saem do Drive (link público só para leitura) em vez de saírem do servidor
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS drive_publico BOOLEAN NOT NULL DEFAULT false;

-- v57: status do anúncio na plataforma (ativo, pausado, em revisão, inativo, excluído) — vem da leitura pela API
ALTER TABLE ads ADD COLUMN IF NOT EXISTS plat_status TEXT;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS plat_status_raw TEXT;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS plat_status_sub JSONB;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS plat_status_at TIMESTAMPTZ;

-- v58: cadastro dos anúncios pela API das plataformas — SKU que a plataforma informa (para comparar) e SKU corrigido à mão
ALTER TABLE ads ADD COLUMN IF NOT EXISTS sku_api TEXT;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS sku_manual BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS origem TEXT;

-- v59: pedido de avaliação com filtro (marketplace, curva, status, pular avaliados recentes) — guardado para mostrar "o quê"
ALTER TABLE eval_requests ADD COLUMN IF NOT EXISTS filtro JSONB;

-- v60: fotos aprovadas/reprovadas uma a uma — o motivo e o ajuste pedido em cada foto reprovada
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS motivo TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS ajuste TEXT;

-- v61: tipo de produto do cliente (assessoria = o sistema de sempre; consultoria = versão simplificada)
--      e as abas da consultoria por colaborador (vazio = sem acesso à consultoria)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'assessoria';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='businesses_tipo_chk') THEN
    ALTER TABLE businesses ADD CONSTRAINT businesses_tipo_chk CHECK (tipo IN ('assessoria','consultoria'));
  END IF;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tabs_consultoria TEXT[] NOT NULL DEFAULT '{}';

-- v62: versão Consultoria — dados próprios, separados da Assessoria (agentes e Relatório de Vendas não enxergam estas tabelas)
CREATE TABLE IF NOT EXISTS cons_ml_contas (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  ml_user_id BIGINT NOT NULL,
  nickname TEXT,
  access_token TEXT,           -- criptografado
  refresh_token TEXT,          -- criptografado
  expires_at TIMESTAMPTZ,
  ativa BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'conectada',   -- conectada | lendo | erro | desconectada
  erro TEXT,
  ads_ok BOOLEAN,              -- null = ainda não testado; false = sem acesso à publicidade
  ultima_leitura TIMESTAMPTZ,
  conectada_por INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, ml_user_id)
);
CREATE TABLE IF NOT EXISTS cons_dia (
  conta_id INT NOT NULL REFERENCES cons_ml_contas(id) ON DELETE CASCADE,
  business_id INT NOT NULL,
  company_id INT NOT NULL,
  dia DATE NOT NULL,
  pedidos INT NOT NULL DEFAULT 0,
  unidades INT NOT NULL DEFAULT 0,
  faturamento NUMERIC(14,2) NOT NULL DEFAULT 0,     -- bruto: todos os pedidos do dia, inclusive os cancelados
  cancelados INT NOT NULL DEFAULT 0,
  cancelado_valor NUMERIC(14,2) NOT NULL DEFAULT 0,
  visitas INT,
  ads_invest NUMERIC(14,2),
  ads_fat NUMERIC(14,2),
  ads_unidades INT,
  PRIMARY KEY (conta_id, dia)
);
CREATE INDEX IF NOT EXISTS cons_dia_biz ON cons_dia (business_id, dia);
CREATE TABLE IF NOT EXISTS cons_anuncios (
  conta_id INT NOT NULL REFERENCES cons_ml_contas(id) ON DELETE CASCADE,
  business_id INT NOT NULL,
  company_id INT NOT NULL,
  ml_id TEXT NOT NULL,
  titulo TEXT, sku TEXT, preco NUMERIC(14,2), status TEXT, sub_status TEXT,
  estoque INT, vendidos_total INT, link TEXT, thumb TEXT,
  visitas_30 INT, vendas_30 INT, faturamento_30 NUMERIC(14,2),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conta_id, ml_id)
);
CREATE INDEX IF NOT EXISTS cons_anuncios_biz ON cons_anuncios (business_id);
CREATE TABLE IF NOT EXISTS cons_tarefas (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  titulo TEXT NOT NULL,
  descricao TEXT,
  prazo DATE,
  feita_em TIMESTAMPTZ,
  feita_por INT REFERENCES users(id) ON DELETE SET NULL,
  criada_por INT REFERENCES users(id) ON DELETE SET NULL,
  arquivada BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cons_tarefas_biz ON cons_tarefas (business_id) WHERE NOT arquivada;

-- v63: transcrições de reunião (PDF) por cliente: o Claude resume no padrão e sugere as tarefas; a equipe revisa e lança
CREATE TABLE IF NOT EXISTS reunioes (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  arquivo_nome TEXT,
  arquivo_mime TEXT,
  arquivo BYTEA,                       -- a transcrição original (fica guardada)
  analise JSONB,                       -- o que o Claude devolveu (resumo e tarefas sugeridas)
  status TEXT NOT NULL DEFAULT 'analisada',   -- analisada | lancada
  post_id INT REFERENCES client_posts(id) ON DELETE SET NULL,
  lancadas JSONB,                      -- o que foi lançado (tarefas da equipe e do aluno)
  criado_por INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lancada_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS reunioes_biz ON reunioes (business_id, created_at DESC);

-- v64: galeria completa — o agente decide cada foto (manter / trocar / criar / tirar); toda foto aprovada vai para o Drive
--      origem: agente | plataforma (já estava no anúncio) | antes_envio (cópia de segurança da foto que saiu)
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'agente';
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS url_origem TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS posicao INT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS funcao TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS acao TEXT;

-- v65: arquivos fora do banco — depois que o Drive confirma (existe e tem o mesmo tamanho), o banco fica só com o id do Drive
--      (fotos aprovadas, reprovadas em Fotos/reprovadas, cópias "antes do envio"; PDFs das reuniões em Cliente/Reuniões)
ALTER TABLE gc_files ALTER COLUMN data DROP NOT NULL;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS drive_id TEXT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS tamanho INT;
ALTER TABLE gc_files ADD COLUMN IF NOT EXISTS fora_do_banco_em TIMESTAMPTZ;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS drive_id TEXT;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS drive_link TEXT;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS drive_status TEXT;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS drive_erro TEXT;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS tamanho INT;
ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS fora_do_banco_em TIMESTAMPTZ;

-- v66: "Falta subir" — SKU vivo numa conta do cliente e sem anúncio em outra; "Não subir aqui" guarda o motivo (some da lista, não apaga nada)
CREATE TABLE IF NOT EXISTS ads_nao_subir (
  id SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES mkt_accounts(id) ON DELETE CASCADE,
  sku_norm TEXT NOT NULL,
  sku TEXT,
  motivo TEXT,
  por INT REFERENCES users(id) ON DELETE SET NULL,
  em TIMESTAMPTZ NOT NULL DEFAULT now(),
  ativo BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS ads_nao_subir_conta ON ads_nao_subir (account_id, sku_norm) WHERE ativo;

-- v67: aprovação automática por curva (B- para baixo e sem curva). Desligada: tudo passa pelo gestor, em qualquer curva
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS auto_aprovar_curva BOOLEAN NOT NULL DEFAULT false;

-- v68: registro de tudo o que a API do Claude consulta e faz (leitura e ações)
CREATE TABLE IF NOT EXISTS claude_api_log (
  id SERIAL PRIMARY KEY,
  company_id INT REFERENCES companies(id) ON DELETE CASCADE,
  em TIMESTAMPTZ NOT NULL DEFAULT now(),
  tipo TEXT NOT NULL,
  acao TEXT NOT NULL,
  alvo TEXT,
  detalhe JSONB NOT NULL DEFAULT '{}'::jsonb,
  ok BOOLEAN NOT NULL DEFAULT true,
  erro TEXT
);
CREATE INDEX IF NOT EXISTS claude_api_log_em ON claude_api_log (company_id, em DESC);

-- v69: vendas barradas por mistura de clientes (código de anúncio de outro cliente). Ficam guardadas aqui, fora dos números, até alguém decidir
CREATE TABLE IF NOT EXISTS sales_quarentena (
  id BIGSERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  business_id INT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  outro_business_id INT REFERENCES businesses(id) ON DELETE SET NULL,
  channel_id INT REFERENCES channels(id) ON DELETE SET NULL,
  account_id INT,
  source_name TEXT,
  ad_code TEXT, sku TEXT, title TEXT,
  day DATE NOT NULL,
  origin TEXT,
  valores JSONB NOT NULL DEFAULT '{}'::jsonb,
  gross NUMERIC(14,2) NOT NULL DEFAULT 0,
  tem_no_outro BOOLEAN,
  motivo TEXT NOT NULL,
  origem TEXT NOT NULL DEFAULT 'importacao',
  status TEXT NOT NULL DEFAULT 'pendente',
  em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_quarentena_biz ON sales_quarentena (business_id, day);
