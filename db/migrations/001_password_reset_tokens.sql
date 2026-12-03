-- Resetarea parolei („Ai uitat parola?”).
-- Se rulează o singură dată, după db/schema.sql sau după restore din backup:
--   psql -U postgres -d rrm_db -f db/migrations/001_password_reset_tokens.sql
-- (sau în pgAdmin: Query Tool pe rrm_db → deschideți fișierul → Execute)

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
    token_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    -- Salvăm doar hash-ul SHA-256 al token-ului din link, nu token-ul,
    -- ca un acces la baza de date să nu permită resetarea parolelor.
    token_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (token_id),
    CONSTRAINT password_reset_tokens_hash_key UNIQUE (token_hash),
    CONSTRAINT password_reset_tokens_user_fkey FOREIGN KEY (user_id)
        REFERENCES public.users (user_id) ON DELETE CASCADE,
    CONSTRAINT password_reset_tokens_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
    ON public.password_reset_tokens (user_id);
