-- Short display numbers for LinePool. UUID primary and foreign keys are unchanged.
-- Order numbers keep their old value; only new LinePool orders use LP + YYMMDD + daily sequence.
CREATE TABLE order_number_counters (
  site_id text NOT NULL,
  day date NOT NULL,
  last_value integer NOT NULL CHECK (last_value >= 0),
  PRIMARY KEY (site_id, day)
);

-- Public user number: display-only, sequential by creation time. The internal key remains users.id.
CREATE SEQUENCE users_public_no_seq START 100001;
ALTER TABLE users ADD COLUMN public_no bigint UNIQUE;

-- row_number() makes the backfill order explicit; the example's nextval() ordering is not planner-guaranteed.
WITH numbered AS (
  SELECT id, 100000 + row_number() OVER (ORDER BY created_at, id) AS no FROM users
)
UPDATE users u SET public_no = n.no FROM numbered n WHERE u.id = n.id;

SELECT setval('users_public_no_seq', COALESCE((SELECT max(public_no) FROM users), 100000));

ALTER TABLE users ALTER COLUMN public_no SET DEFAULT nextval('users_public_no_seq'),
  ALTER COLUMN public_no SET NOT NULL;
