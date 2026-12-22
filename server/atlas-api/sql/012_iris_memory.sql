BEGIN;
CREATE TABLE IF NOT EXISTS public.atlas_iris_memory (
  user_id uuid NOT NULL REFERENCES public.atlas_profiles(id) ON DELETE CASCADE,
  board_id uuid REFERENCES public.atlas_v2_boards(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('conversation','preference','board')),
  scope_key text GENERATED ALWAYS AS (coalesce(board_id::text,'home')) STORED,
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=2048),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,kind,scope_key),
  CHECK((kind <> 'preference' OR board_id IS NULL) AND (kind <> 'board' OR board_id IS NOT NULL))
);
ALTER TABLE public.atlas_iris_memory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.atlas_iris_memory FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.atlas_iris_memory TO atlas_app_user;
DROP POLICY IF EXISTS iris_owner ON public.atlas_iris_memory;
CREATE POLICY iris_owner ON public.atlas_iris_memory FOR ALL TO atlas_app_user
USING (user_id=public.atlas_current_user_id() AND public.atlas_v2_is_active_user()
  AND (board_id IS NULL OR EXISTS (SELECT 1 FROM public.atlas_v2_boards b WHERE b.id=atlas_iris_memory.board_id AND b.ativo)));
COMMIT;
