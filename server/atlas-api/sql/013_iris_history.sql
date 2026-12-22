BEGIN;
CREATE TABLE IF NOT EXISTS public.atlas_iris_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.atlas_profiles(id) ON DELETE CASCADE,
  board_id uuid REFERENCES public.atlas_v2_boards(id) ON DELETE CASCADE,
  question text NOT NULL CHECK(length(question) BETWEEN 1 AND 800),
  answer text NOT NULL CHECK(length(answer) BETWEEN 1 AND 16000),
  outcome text CHECK(length(outcome)<=4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS iris_history_scope ON public.atlas_iris_history(user_id,board_id,id DESC);
CREATE INDEX IF NOT EXISTS iris_history_user ON public.atlas_iris_history(user_id,id DESC);
ALTER TABLE public.atlas_iris_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.atlas_iris_history FROM PUBLIC;
GRANT SELECT,INSERT,DELETE,UPDATE(outcome) ON public.atlas_iris_history TO atlas_app_user;
DROP POLICY IF EXISTS iris_history_owner ON public.atlas_iris_history;
CREATE POLICY iris_history_owner ON public.atlas_iris_history FOR ALL TO atlas_app_user
USING (user_id=public.atlas_current_user_id() AND public.atlas_v2_is_active_user()
  AND (board_id IS NULL OR EXISTS (SELECT 1 FROM public.atlas_v2_boards b WHERE b.id=atlas_iris_history.board_id AND b.ativo)));
COMMIT;
