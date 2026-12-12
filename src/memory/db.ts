import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

export type SqliteDatabase = Database.Database;

export interface Migration {
  version: number;
  name: string;
  up: (db: SqliteDatabase) => void;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'esquema_inicial',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          display_name TEXT,
          is_bot INTEGER NOT NULL DEFAULT 0,
          first_seen INTEGER NOT NULL,
          last_seen INTEGER NOT NULL,
          notes TEXT
        );

        CREATE TABLE IF NOT EXISTS channels (
          id TEXT PRIMARY KEY,
          guild_id TEXT,
          name TEXT,
          policy TEXT NOT NULL DEFAULT 'on-topic',
          last_reply_at INTEGER,
          last_chime_at INTEGER,
          last_react_at INTEGER,
          replies INTEGER NOT NULL DEFAULT 0,
          chimes INTEGER NOT NULL DEFAULT 0,
          reactions INTEGER NOT NULL DEFAULT 0,
          cost_cents REAL NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          guild_id TEXT,
          user_id TEXT NOT NULL,
          author_name TEXT,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_cents REAL NOT NULL DEFAULT 0,
          is_dm INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_messages_channel_time ON messages(channel_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_messages_user_time ON messages(user_id, created_at);

        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          content,
          content='messages',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
          INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
        END;

        CREATE TABLE IF NOT EXISTS processed_messages (
          message_id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          verdict TEXT
        );

        CREATE TABLE IF NOT EXISTS facts (
          id TEXT PRIMARY KEY,
          subject_id TEXT NOT NULL,
          subject_name TEXT,
          predicate TEXT NOT NULL,
          object TEXT NOT NULL,
          text TEXT NOT NULL,
          confidence REAL NOT NULL,
          source TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT 'guild',
          channel_id TEXT,
          origin_message_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          expires_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_facts_subject ON facts(subject_id, predicate);
        CREATE INDEX IF NOT EXISTS idx_facts_scope ON facts(scope, confidence);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_facts_unique
          ON facts(subject_id, predicate, lower(object), scope, ifnull(channel_id, ''));
        CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
          text,
          content='facts',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
          INSERT INTO facts_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
          INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        END;
        CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE ON facts BEGIN
          INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
          INSERT INTO facts_fts(rowid, text) VALUES (new.rowid, new.text);
        END;

        CREATE TABLE IF NOT EXISTS relations (
          id TEXT PRIMARY KEY,
          from_user_id TEXT NOT NULL,
          to_user_id TEXT NOT NULL,
          type TEXT NOT NULL,
          weight REAL NOT NULL DEFAULT 0.5,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(from_user_id, to_user_id, type)
        );
        CREATE INDEX IF NOT EXISTS idx_relations_from ON relations(from_user_id);
        CREATE INDEX IF NOT EXISTS idx_relations_to ON relations(to_user_id);

        CREATE TABLE IF NOT EXISTS episodes (
          id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          guild_id TEXT,
          day TEXT NOT NULL,
          summary TEXT NOT NULL,
          topics TEXT,
          message_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE(channel_id, day)
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
          summary,
          content='episodes',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN
          INSERT INTO episodes_fts(rowid, summary) VALUES (new.rowid, new.summary);
        END;
        CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN
          INSERT INTO episodes_fts(episodes_fts, rowid, summary) VALUES ('delete', old.rowid, old.summary);
        END;
        CREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE ON episodes BEGIN
          INSERT INTO episodes_fts(episodes_fts, rowid, summary) VALUES ('delete', old.rowid, old.summary);
          INSERT INTO episodes_fts(rowid, summary) VALUES (new.rowid, new.summary);
        END;

        CREATE TABLE IF NOT EXISTS embeddings (
          owner_type TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          model TEXT NOT NULL,
          dim INTEGER NOT NULL,
          vector BLOB NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(owner_type, owner_id)
        );

        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          run_at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, run_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_unique_key ON jobs(type, ifnull(json_extract(payload, '$.key'), id));

        CREATE TABLE IF NOT EXISTS capabilities (
          id TEXT PRIMARY KEY,
          manifest TEXT NOT NULL,
          code TEXT,
          status TEXT NOT NULL DEFAULT 'proposed',
          version INTEGER NOT NULL DEFAULT 1,
          proposed_by TEXT,
          approved_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS capability_versions (
          id TEXT PRIMARY KEY,
          capability_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          manifest TEXT NOT NULL,
          code TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cap_versions ON capability_versions(capability_id, version);

        CREATE TABLE IF NOT EXISTS capability_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          capability_id TEXT NOT NULL,
          actor TEXT,
          input TEXT,
          output TEXT,
          ok INTEGER NOT NULL,
          error TEXT,
          ms INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cap_runs ON capability_runs(capability_id, created_at);

        CREATE TABLE IF NOT EXISTS cost_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day TEXT NOT NULL,
          channel_id TEXT,
          kind TEXT NOT NULL,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_cents REAL NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cost_day ON cost_ledger(day, channel_id);

        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor TEXT,
          action TEXT NOT NULL,
          target TEXT,
          detail TEXT,
          ip TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(created_at);

        CREATE TABLE IF NOT EXISTS dashboard_users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'viewer',
          created_at INTEGER NOT NULL,
          disabled INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS dashboard_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          csrf TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          last_seen INTEGER NOT NULL,
          ip TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON dashboard_sessions(expires_at);
      `);
    },
  },
  {
    version: 2,
    name: 'indices_y_vistas',
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_channels_policy ON channels(policy);
        CREATE INDEX IF NOT EXISTS idx_messages_guild_time ON messages(guild_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_facts_channel ON facts(channel_id);
        CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor);
      `);
    },
  },
  {
    version: 3,
    name: 'propuestas_de_capacidades',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS capability_proposals (
          id TEXT PRIMARY KEY,
          capability_id TEXT NOT NULL,
          manifest TEXT NOT NULL,
          code TEXT,
          status TEXT NOT NULL DEFAULT 'proposed',
          proposed_by TEXT,
          created_at INTEGER NOT NULL,
          reviewed_by TEXT,
          reviewed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_cap_proposals_status ON capability_proposals(status, created_at);
      `);
    },
  },
  {
    version: 4,
    name: 'versiones_unicas_de_capacidades',
    up: (db) => {
      db.exec(`
        DELETE FROM capability_versions
        WHERE id NOT IN (
          SELECT MIN(id) FROM capability_versions GROUP BY capability_id, version
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_cap_version_unique
          ON capability_versions(capability_id, version);
      `);
    },
  },
  {
    version: 5,
    name: 'secretos_y_2fa',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS secrets (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        ALTER TABLE dashboard_users ADD COLUMN totp_secret TEXT;
        ALTER TABLE dashboard_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 6,
    name: 'servidores_multi_guild',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guilds (
          id TEXT PRIMARY KEY,
          name TEXT,
          icon TEXT,
          member_count INTEGER,
          joined_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 7,
    name: 'memoria_social_y_humanizacion',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_profiles (
          user_id TEXT NOT NULL,
          guild_id TEXT NOT NULL DEFAULT '',
          timezone TEXT,
          birthday TEXT,
          pronouns TEXT,
          language TEXT,
          interests TEXT,
          dislikes TEXT,
          boundaries TEXT,
          communication_style TEXT,
          notes TEXT,
          dm_consent INTEGER NOT NULL DEFAULT 0,
          proactive_consent INTEGER NOT NULL DEFAULT 0,
          memory_consent INTEGER NOT NULL DEFAULT 1,
          voice_consent INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(user_id, guild_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_profiles_guild ON user_profiles(guild_id);

        CREATE TABLE IF NOT EXISTS relationship_state (
          user_id TEXT NOT NULL,
          guild_id TEXT NOT NULL DEFAULT '',
          warmth REAL NOT NULL DEFAULT 0.5,
          familiarity REAL NOT NULL DEFAULT 0.1,
          trust REAL NOT NULL DEFAULT 0.5,
          mood TEXT,
          energy REAL NOT NULL DEFAULT 0.6,
          interactions INTEGER NOT NULL DEFAULT 0,
          last_interaction_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(user_id, guild_id)
        );
        CREATE INDEX IF NOT EXISTS idx_relationship_warmth ON relationship_state(guild_id, warmth DESC);

        CREATE TABLE IF NOT EXISTS commitments (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          guild_id TEXT,
          channel_id TEXT,
          kind TEXT NOT NULL DEFAULT 'follow_up',
          description TEXT NOT NULL,
          due_at INTEGER,
          follow_up_at INTEGER,
          status TEXT NOT NULL DEFAULT 'open',
          source_message_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_commitments_open
          ON commitments(status, follow_up_at);
        CREATE INDEX IF NOT EXISTS idx_commitments_user
          ON commitments(user_id, status);

        CREATE TABLE IF NOT EXISTS interaction_feedback (
          id TEXT PRIMARY KEY,
          message_id TEXT,
          reply_id TEXT,
          channel_id TEXT,
          guild_id TEXT,
          user_id TEXT,
          outcome TEXT NOT NULL,
          sentiment REAL,
          detail TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_feedback_channel
          ON interaction_feedback(channel_id, created_at);

        CREATE TABLE IF NOT EXISTS social_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_key TEXT NOT NULL UNIQUE,
          guild_id TEXT,
          channel_id TEXT,
          kind TEXT NOT NULL,
          actor_id TEXT,
          target_id TEXT,
          detail TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_social_events_guild
          ON social_events(guild_id, created_at);

        CREATE TABLE IF NOT EXISTS inside_jokes (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL DEFAULT '',
          user_id TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL,
          meaning TEXT,
          origin_message_id TEXT,
          uses INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(guild_id, user_id, text)
        );

        CREATE TABLE IF NOT EXISTS initiative_log (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          user_id TEXT,
          channel_id TEXT,
          guild_id TEXT,
          reason TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          payload TEXT,
          created_at INTEGER NOT NULL,
          sent_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_initiative_status
          ON initiative_log(status, created_at);

        CREATE TABLE IF NOT EXISTS channel_attention (
          channel_id TEXT PRIMARY KEY,
          last_seen_at INTEGER,
          last_backfill_at INTEGER,
          pending_reply_id TEXT,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 10,
    name: 'estado_de_animo',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bot_mood (
          guild_id TEXT PRIMARY KEY,
          valence REAL NOT NULL DEFAULT 0.5,
          energy REAL NOT NULL DEFAULT 0.5,
          irritation REAL NOT NULL DEFAULT 0.1,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 9,
    name: 'persona_por_servidor',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guild_personas (
          guild_id TEXT PRIMARY KEY,
          name TEXT,
          nickname TEXT,
          tone TEXT,
          system_prompt TEXT,
          language TEXT,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 8,
    name: 'iniciativa_idempotente',
    up: (db) => {
      db.exec(`
        ALTER TABLE initiative_log ADD COLUMN dedupe_key TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_initiative_dedupe
          ON initiative_log(dedupe_key)
          WHERE dedupe_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_social_events_kind
          ON social_events(kind, created_at);
      `);
    },
  },
  {
    version: 11,
    name: 'solicitudes_dm',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dm_approvals (
          id TEXT PRIMARY KEY,
          target_user_id TEXT NOT NULL,
          target_name TEXT,
          content TEXT NOT NULL,
          reason TEXT,
          source_channel_id TEXT,
          source_guild_id TEXT,
          request_message_id TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL,
          resolved_at INTEGER,
          resolved_by TEXT,
          error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_dm_approvals_status
          ON dm_approvals(status, created_at);
        CREATE INDEX IF NOT EXISTS idx_dm_approvals_request_message
          ON dm_approvals(request_message_id);
      `);
    },
  },
  {
    version: 12,
    name: 'jobs_clave_unica_solo_activos',
    up: (db) => {
      // La clave de un job solo debe bloquear mientras está pendiente o en
      // ejecución. Antes, un recordatorio o intent ya terminado impedía
      // volver a programar la misma clave.
      db.exec(`
        DROP INDEX IF EXISTS idx_jobs_unique_key;
        CREATE UNIQUE INDEX idx_jobs_unique_key
          ON jobs(type, ifnull(json_extract(payload, '$.key'), id))
          WHERE status IN ('pending', 'running');
      `);
    },
  },
  {
    version: 13,
    name: 'estado_humano',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS human_state (
          key TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS human_memories (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          guild_id TEXT,
          channel_id TEXT,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          emotion TEXT,
          salience REAL NOT NULL DEFAULT 0.5,
          source TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER,
          expires_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_human_memories_user
          ON human_memories(user_id, guild_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_human_memories_salience
          ON human_memories(salience, created_at);

        CREATE TABLE IF NOT EXISTS human_thoughts (
          id TEXT PRIMARY KEY,
          guild_id TEXT,
          channel_id TEXT,
          user_id TEXT,
          text TEXT NOT NULL,
          motive TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL,
          shared_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_human_thoughts_status
          ON human_thoughts(status, created_at);

        CREATE TABLE IF NOT EXISTS human_reflections (
          id TEXT PRIMARY KEY,
          guild_id TEXT,
          day TEXT NOT NULL,
          summary TEXT NOT NULL,
          insights TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_human_reflections_day
          ON human_reflections(guild_id, day, created_at);
      `);
    },
  },
  {
    version: 14,
    name: 'mensajes_citados',
    up: (db) => {
      db.exec(`
        ALTER TABLE messages ADD COLUMN reply_to_id TEXT;
      `);
    },
  },
  {
    version: 15,
    name: 'mensajes_superficie',
    up: (db) => {
      db.exec(`
        ALTER TABLE messages ADD COLUMN surface TEXT NOT NULL DEFAULT 'text';
      `);
    },
  },
  {
    version: 16,
    name: 'vida_humana',
    up: (db) => {
      db.exec(`
        ALTER TABLE user_profiles ADD COLUMN preferred_channel_id TEXT;

        -- Vínculos: bromas internas, apodos, momentos compartidos y rituales.
        CREATE TABLE IF NOT EXISTS bond_memories (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL DEFAULT '',
          user_id TEXT,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT,
          participants TEXT NOT NULL DEFAULT '[]',
          channel_id TEXT,
          source_message_id TEXT,
          strength REAL NOT NULL DEFAULT 0.5,
          uses INTEGER NOT NULL DEFAULT 0,
          last_used_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bond_memories_scope
          ON bond_memories(guild_id, kind, updated_at);
        CREATE INDEX IF NOT EXISTS idx_bond_memories_user
          ON bond_memories(user_id);

        -- Opiniones estables del bot; una por tema y ámbito.
        CREATE TABLE IF NOT EXISTS opinions (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL DEFAULT '',
          topic TEXT NOT NULL,
          topic_key TEXT NOT NULL,
          stance TEXT NOT NULL,
          reason TEXT,
          confidence REAL NOT NULL DEFAULT 0.6,
          previous_stance TEXT,
          changed_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(guild_id, topic_key)
        );

        -- Diario propio: lo que el bot hizo de verdad cada día.
        CREATE TABLE IF NOT EXISTS life_events (
          id TEXT PRIMARY KEY,
          day TEXT NOT NULL,
          guild_id TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          detail TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_life_events_day ON life_events(day, created_at);

        -- Estado emocional por ámbito ('' = global).
        CREATE TABLE IF NOT EXISTS emotion_state (
          scope TEXT PRIMARY KEY,
          valence REAL NOT NULL DEFAULT 0,
          arousal REAL NOT NULL DEFAULT 0.5,
          label TEXT NOT NULL DEFAULT 'tranquila',
          cause TEXT,
          updated_at INTEGER NOT NULL
        );

        -- Actividades de comunidad: juegos, retos y planes en curso.
        CREATE TABLE IF NOT EXISTS community_activities (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'open',
          started_by TEXT,
          closes_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_community_activities_open
          ON community_activities(guild_id, status, updated_at);
      `);
    },
  },
  {
    version: 17,
    name: 'memoria_propia',
    up: (db) => {
      db.exec(`
        -- Lo que el bot ha dicho de sí mismo, para no contradecirse.
        -- scope: id del servidor, o 'dm:<userId>' para un MD.
        CREATE TABLE IF NOT EXISTS self_statements (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          kind TEXT NOT NULL,
          topic_key TEXT NOT NULL,
          text TEXT NOT NULL,
          source_message_id TEXT,
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          UNIQUE(scope, kind, topic_key)
        );
        CREATE INDEX IF NOT EXISTS idx_self_statements_scope
          ON self_statements(scope, created_at);
      `);
    },
  },
  {
    version: 18,
    name: 'indices_de_ambito_y_borrado',
    up: (db) => {
      // recall() y el dossier del guild filtran episodios por guild antes del
      // LIMIT; sin este índice SQLite recorre la tabla entera.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_episodes_guild_day
          ON episodes(guild_id, day DESC);
        -- Borrado por ámbito y listado de hechos globales del autor.
        CREATE INDEX IF NOT EXISTS idx_facts_subject_scope
          ON facts(subject_id, scope, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_guild_user
          ON messages(guild_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_channels_guild
          ON channels(guild_id);
      `);
    },
  },
  {
    version: 19,
    name: 'alias_de_personas',
    up: (db) => {
      // Nombres alternativos de una misma persona ("también le dicen X").
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_aliases (
          user_id TEXT PRIMARY KEY,
          aliases TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 20,
    name: 'adjuntos_de_mensajes',
    up: (db) => {
      // Cada mensaje guarda sus adjuntos (imagen, gif, sticker, audio, archivo)
      // como JSON, para que el panel los pinte como en Discord.
      const columns = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === 'attachments')) {
        db.exec('ALTER TABLE messages ADD COLUMN attachments TEXT');
      }
    },
  },
  {
    version: 21,
    name: 'llamadas_de_voz',
    up: (db) => {
      // Registro consultable de llamadas de voz: cabecera con fecha, canal,
      // participantes, resumen y temas. Los mensajes de la llamada siguen en
      // `messages` (surface 'voice'); esta tabla solo guarda el contexto.
      db.exec(`
        CREATE TABLE IF NOT EXISTS voice_calls (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          participants TEXT NOT NULL DEFAULT '[]',
          summary TEXT,
          topics TEXT NOT NULL DEFAULT '[]',
          message_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_voice_calls_guild_started
          ON voice_calls(guild_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_voice_calls_channel_started
          ON voice_calls(channel_id, started_at DESC);
      `);
    },
  },
  {
    version: 25,
    name: 'personajes_de_referencia',
    up: (db) => {
      // Ficha de personajes que la gente usa para sus dibujos: cómo es su
      // cuerpo, su cara, su ropa. Se guarda por servidor o por MD (scope) para
      // que una referencia privada no se cuele en otro sitio.
      db.exec(`
        CREATE TABLE IF NOT EXISTS characters (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          name TEXT NOT NULL,
          aliases TEXT NOT NULL DEFAULT '[]',
          traits TEXT NOT NULL,
          reference_url TEXT,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_characters_scope_name
          ON characters(scope, name);
      `);
    },
  },
  {
    version: 24,
    name: 'hechos_archivados',
    up: (db) => {
      // Lo que la consolidación retira no se borra: se archiva y puede
      // recuperarse. Antes desaparecía para siempre.
      const columns = db.prepare('PRAGMA table_info(facts)').all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === 'archived_at')) {
        db.exec('ALTER TABLE facts ADD COLUMN archived_at INTEGER');
      }
    },
  },
  {
    version: 23,
    name: 'hilos_mentales',
    up: (db) => {
      // Cosas que Neisa quiere retomar por su cuenta: preguntar cómo le fue a
      // alguien, contar algo que le quedó pendiente. No son recordatorios del
      // usuario: son intenciones suyas con destinatario y fecha.
      db.exec(`
        CREATE TABLE IF NOT EXISTS open_threads (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL,
          user_id TEXT,
          channel_id TEXT,
          text TEXT NOT NULL,
          due_at INTEGER,
          status TEXT NOT NULL DEFAULT 'open',
          created_at INTEGER NOT NULL,
          closed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_open_threads_due
          ON open_threads(status, due_at);
        CREATE INDEX IF NOT EXISTS idx_open_threads_guild
          ON open_threads(guild_id, status);
      `);
    },
  },
  {
    version: 22,
    name: 'base_de_conocimiento',
    up: (db) => {
      // Documentos y normas del servidor troceados para búsqueda semántica.
      // El vector va en `embeddings` con owner_type 'knowledge'.
      db.exec(`
        CREATE TABLE IF NOT EXISTS knowledge (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL,
          document_id TEXT NOT NULL,
          title TEXT NOT NULL,
          source TEXT,
          chunk_index INTEGER NOT NULL,
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_guild ON knowledge(guild_id);
        CREATE INDEX IF NOT EXISTS idx_knowledge_document ON knowledge(document_id);
      `);
    },
  },
];

export interface DbOptions {
  readonly?: boolean;
  backupDir?: string;
  fileMustExist?: boolean;
  verbose?: boolean;
}

export class Db {
  readonly raw: SqliteDatabase;
  readonly path: string;

  constructor(path: string, options: DbOptions = {}) {
    this.path = path;
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }
    if (options.fileMustExist && path !== ':memory:' && !existsSync(path)) {
      throw new Error(`No existe la base de datos ${path}`);
    }
    this.raw = new Database(path, {
      readonly: options.readonly ?? false,
      fileMustExist: options.fileMustExist ?? false,
    });
    this.raw.pragma('journal_mode = WAL');
    this.raw.pragma('synchronous = NORMAL');
    this.raw.pragma('foreign_keys = ON');
    this.raw.pragma('busy_timeout = 5000');
    if (!options.readonly) {
      this.migrate(options.backupDir);
    }
  }

  prepare(sql: string): Database.Statement {
    return this.raw.prepare(sql);
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    return this.raw.transaction(fn)();
  }

  private migrate(backupDir?: string): void {
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
    const current =
      (this.raw.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
        version: number | null;
      })?.version ?? 0;
    const pending = MIGRATIONS.filter((migration) => migration.version > current).sort(
      (a, b) => a.version - b.version,
    );
    if (pending.length === 0) return;

    if (current > 0 && this.path !== ':memory:') {
      const dir = backupDir ?? dirname(this.path);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `pre-migration-v${current}-${Date.now()}.bak`);
      try {
        this.raw.prepare('VACUUM INTO ?').run(target);
      } catch {
        // El backup es defensivo: si falla, la migracion sigue y queda en logs.
      }
    }

    for (const migration of pending) {
      this.raw.transaction(() => {
        migration.up(this.raw);
        this.raw
          .prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, Date.now());
      })();
    }
  }

  async backup(target: string): Promise<void> {
    mkdirSync(dirname(target), { recursive: true });
    await this.raw.backup(target);
  }

  close(): void {
    if (this.raw.open) this.raw.close();
  }

  get version(): number {
    const row = this.raw
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number | null } | undefined;
    return row?.version ?? 0;
  }
}

export const migrations = MIGRATIONS;
